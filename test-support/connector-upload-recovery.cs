using System.IO.Compression;
using System.Net;
using System.Text;
using System.Text.Json;
using TallyConnector.Core.Models;
using TallyConnector.Core.Services;

// In-process HTTP transport only. No sockets, installed profiles, Tally or CRM.
static void Check(bool condition, string message) { if (!condition) throw new Exception(message); }
static ConnectorConfiguration Config() => new() {
    InstallationId="TEST-installation",ConnectorId="TEST-connector",ProtectedRefreshToken="TEST-never-read",
    ApiBaseUrl="https://example.invalid", AccessTokenExpiresAt=DateTimeOffset.UtcNow.AddHours(1),
    ProtectedAccessToken=CredentialProtector.ProtectToBase64("TEST_ONLY_NOT_A_REAL_TOKEN")
};
static PendingSyncPackage Package(string? job="old-job") => new() {
    SyncJobId=job, SyncId="same-immutable-package", CompanyName="TEST company", CompanyGuid="TEST-guid",
    From=new DateOnly(2026,4,1), To=new DateOnly(2026,12,10),
    Fields=new() { ["ledgersXml"]="<ENVELOPE>TEST</ENVELOPE>" }
};
var transport=new CaptureHandler(HttpStatusCode.NotFound,"Sync job is unavailable.");
var api=new ApiService(new ConnectorConfigurationService(),new HttpClient(transport));
var package=Package();
await api.UploadPackageAsync(Config(),package,CancellationToken.None);
Check(transport.Calls.Count==4,"Expected rejected start, recovered start, append and finalize.");
Check(transport.Calls[0].GetProperty("syncJobId").GetString()=="old-job","Original job must be tried first.");
Check(!transport.Calls[1].TryGetProperty("syncJobId",out _),"Only the stale job hint is removed.");
foreach(var field in new[]{"syncId","company","companyGuid","from","to","asOf","collectionMetadata","readRequestIds"})
    Check(transport.Calls[0].GetProperty(field).ToString()==transport.Calls[1].GetProperty(field).ToString(),"Package scope changed: "+field);
Check(package.SyncJobId=="current-job","Current job must survive a later queue retry.");
Console.WriteLine("PASS stale job recovery preserves package identity and scope, sends one append and finalizes once");
foreach(var rejection in new[]{(HttpStatusCode.Forbidden,"Wrong company"),(HttpStatusCode.NotFound,"Other unavailable source"),(HttpStatusCode.NotFound,"Sync job is unavailable.")}) {
    var capture=new CaptureHandler(rejection.Item1,rejection.Item2);
    var candidate=Package(rejection.Item1==HttpStatusCode.NotFound&&rejection.Item2=="Sync job is unavailable."?null:"old-job");
    var original=candidate.SyncJobId;
    try {await new ApiService(new ConnectorConfigurationService(),new HttpClient(capture)).UploadPackageAsync(Config(),candidate,CancellationToken.None);throw new Exception("Unexpected upload success");}
    catch(Exception error) when(error.Message==rejection.Item2) { }
    Check(capture.Calls.Count==1&&candidate.SyncJobId==original,"Unrelated errors must not trigger job recovery.");
}
Console.WriteLine("PASS forbidden company, unrelated 404 and missing original job cannot bypass rejection");

var pendingTransport=new CaptureHandler(HttpStatusCode.NotFound,"Sync job is unavailable.",pending:true);
var pendingPackage=Package();pendingPackage.AttemptCount=7;pendingPackage.LastError="Previous network error";
pendingPackage.VoucherCheckpoint=new() {CompanyGuid="TEST-guid",From=pendingPackage.From,ThroughDate=pendingPackage.To,AlterId="12345"};
var checkpoint=pendingPackage.VoucherCheckpoint;
var pendingApi=new ApiService(new ConnectorConfigurationService(),new HttpClient(pendingTransport));
try {await pendingApi.UploadPackageAsync(Config(),pendingPackage,CancellationToken.None,TimeSpan.Zero);throw new Exception("Pending indexing must not acknowledge success");}
catch(IndexingInProgressException pending) {Check(pending.Configuration.ConnectorId=="TEST-connector","Retain the refreshed configuration for the next heartbeat.");}
Check(pendingTransport.Calls.Count==4,"Pending indexing must retain the same single upload and stop at its bounded poll budget.");
Check(pendingPackage.SyncJobId=="current-job"&&pendingPackage.AttemptCount==7,"Pending indexing must not create a failed attempt or lose the resumed job.");
var retryAt=DateTimeOffset.Parse("2026-12-10T08:00:00Z");
QueueService.ScheduleIndexingRetry(pendingPackage,retryAt);
Check(pendingPackage.NextAttemptAt==retryAt.AddMinutes(1),"Pending indexing should resume on the existing one-minute cycle.");
Check(pendingPackage.LastError is null&&pendingPackage.AttemptCount==7,"Normal indexing must clear a stale error without changing failure history.");
Check(ReferenceEquals(pendingPackage.VoucherCheckpoint,checkpoint)&&pendingPackage.SyncId=="same-immutable-package"&&pendingPackage.CompanyGuid=="TEST-guid"&&pendingPackage.Fields["ledgersXml"]=="<ENVELOPE>TEST</ENVELOPE>","Source identity, XML and checkpoints must remain unchanged.");
try {await pendingApi.UploadPackageAsync(Config(),Package(),CancellationToken.None,TimeSpan.FromMinutes(6));throw new Exception("Unbounded indexing budget accepted");}
catch(ArgumentOutOfRangeException) { }
Console.WriteLine("PASS bounded indexing is retained for the next minute without failed attempts, lost source, checkpoint advancement or success acknowledgement");

var unavailable = new CaptureHandler(HttpStatusCode.ServiceUnavailable,"Database is unavailable.");
var temporaryPackage = Package();
await new ApiService(new ConnectorConfigurationService(),new HttpClient(unavailable)).UploadPackageAsync(Config(),temporaryPackage,CancellationToken.None);
Check(unavailable.Calls.Count==4,"A recovered 503 must retry start once, append once and finalize once.");
Check(unavailable.Calls[0].ToString()==unavailable.Calls[1].ToString(),"A temporary failure must not change the idempotent start payload or remove its job hint.");
Console.WriteLine("PASS temporary database outage retries the identical request without duplicate append or changed identity");

foreach(var status in new[]{HttpStatusCode.RequestTimeout,HttpStatusCode.BadGateway,HttpStatusCode.ServiceUnavailable,HttpStatusCode.GatewayTimeout}) {
    var failed = new CaptureHandler(status,"TEST temporary failure",failures:10);
    Exception? result=null;
    try {await new ApiService(new ConnectorConfigurationService(),new HttpClient(failed)).UploadPackageAsync(Config(),Package(),CancellationToken.None);}
    catch(Exception error) { result=error; }
    Check(result is not null&&failed.Calls.Count==3,"Temporary HTTP retries must stop after three identical requests.");
    Check(ApiService.DeliveryRetryDelay(result!,1)==TimeSpan.FromMinutes(1)&&ApiService.DeliveryRetryDelay(result!,100)==TimeSpan.FromMinutes(5),"Pending delivery retry must be bounded between one and five minutes.");
}
var limited=new CaptureHandler(HttpStatusCode.TooManyRequests,"TEST rate limit",failures:10,retryAfter:TimeSpan.FromMinutes(8));
Exception? limitedError=null;
try {await new ApiService(new ConnectorConfigurationService(),new HttpClient(limited)).UploadPackageAsync(Config(),Package(),CancellationToken.None);}
catch(Exception error) {limitedError=error;}
Check(limitedError is not null&&limited.Calls.Count==1&&ApiService.DeliveryRetryDelay(limitedError!,1)==TimeSpan.FromMinutes(8),"Respect a longer Retry-After without immediate retries.");
foreach(var status in new[]{HttpStatusCode.BadRequest,HttpStatusCode.Forbidden,HttpStatusCode.UnprocessableEntity,HttpStatusCode.InternalServerError}) {
    var rejected=new CaptureHandler(status,"TEST permanent failure",failures:10);
    Exception? result=null;
    try {await new ApiService(new ConnectorConfigurationService(),new HttpClient(rejected)).UploadPackageAsync(Config(),Package(),CancellationToken.None);}
    catch(Exception error) {result=error;}
    Check(result is not null&&rejected.Calls.Count==1&&ApiService.DeliveryRetryDelay(result!,1) is null,"Permanent errors must keep existing rejection/backoff behavior.");
}
var delayed=Package();delayed.AttemptCount=6;delayed.VoucherCheckpoint=checkpoint;
QueueService.ScheduleFailureRetry(delayed,"TEST temporary failure",retryAt,TimeSpan.FromMinutes(5));
Check(delayed.AttemptCount==7&&delayed.LastError=="TEST temporary failure"&&delayed.NextAttemptAt==retryAt.AddMinutes(5),"Failure history and diagnostic must survive a shorter retry.");
Check(delayed.SyncJobId=="old-job"&&delayed.SyncId=="same-immutable-package"&&ReferenceEquals(delayed.VoucherCheckpoint,checkpoint),"A failed delivery must not acknowledge or replace the retained package/checkpoint.");
var ordinary=Package();QueueService.ScheduleFailureRetry(ordinary,"TEST permanent failure",retryAt);
Check(ordinary.NextAttemptAt==retryAt.AddMinutes(20),"Existing permanent-failure delay must remain unchanged.");
try {QueueService.ScheduleFailureRetry(ordinary,"TEST invalid",retryAt,TimeSpan.Zero);throw new Exception("Zero retry delay accepted");}
catch(ArgumentOutOfRangeException) {Check(ordinary.AttemptCount==1,"Invalid retry delay must not alter failure history.");}
Console.WriteLine("PASS bounded temporary retries, Retry-After, permanent rejection boundaries, retained source and unchanged default backoff");

const string activeImportMessage="An import is actively progressing on this installation. Leave the current connector running; re-pair after completion. If the existing connection genuinely needs recovery, the Owner must disable it first. No pairing was changed.";
foreach(var sample in new[]{
    (HttpStatusCode.Conflict,"Existing import",(string?)"SYNC_IN_PROGRESS",true),
    (HttpStatusCode.Conflict,activeImportMessage,(string?)null,true),
    (HttpStatusCode.Conflict,"Another conflict",(string?)"VERSION_CONFLICT",false),
    (HttpStatusCode.Forbidden,"Existing import",(string?)"SYNC_IN_PROGRESS",false)}) {
    var pairing=new PairingRejectionHandler(sample.Item1,sample.Item2,sample.Item3);
    Exception? error=null;
    try {await new ApiService(new ConnectorConfigurationService(),new HttpClient(pairing)).PairAsync("https://example.invalid",new PairingRequest {PairingCode="BGX-000000",InstallationId="TEST",ProfileName="TEST",MachineName="TEST",AgentVersion="TEST"},CancellationToken.None);}
    catch(Exception caught) {error=caught;}
    Check(error is not null&&ApiService.IsPairingInProgress(error)==sample.Item4,"Only the exact server-side active-import conflict may keep a healthy connection status.");
    Check(pairing.Calls==1,"A pairing refusal must never retry or restart the existing reader.");
}
Check(!ApiService.IsPairingInProgress(new InvalidOperationException(activeImportMessage)),"An unrelated local failure must not be presented as a server pairing safeguard.");
foreach(string raw in new[]{"\"upstream unavailable\"","null","[]","{\"error\":\"unavailable\",\"code\":5}","<html>unavailable</html>"}) {
    var malformed=new PairingRejectionHandler(HttpStatusCode.ServiceUnavailable,"unused",null,raw);
    Exception? error=null;
    try {await new ApiService(new ConnectorConfigurationService(),new HttpClient(malformed)).PairAsync("https://example.invalid",new PairingRequest(),CancellationToken.None);}
    catch(Exception caught) {error=caught;}
    Check(error is not null&&ApiService.IsTransientDeliveryFailure(error)&&!ApiService.IsPairingInProgress(error)&&malformed.Calls==1,"Malformed error JSON must retain HTTP classification without replaying pairing.");
}
Console.WriteLine("PASS active-import pairing refusal is distinct from genuine failure, supports the deployed legacy response and performs no retries");

sealed class PairingRejectionHandler(HttpStatusCode status,string message,string? code,string? raw=null) : HttpMessageHandler {
    public int Calls {get;private set;}
    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request,CancellationToken ct) {
        if(request.RequestUri?.Host!="example.invalid"||request.RequestUri.AbsolutePath!="/api/connectors/pair"||request.Headers.Authorization is not null)throw new Exception("Unexpected pairing target or credential.");
        Calls++;
        return Task.FromResult(new HttpResponseMessage(status){Content=new StringContent(raw??JsonSerializer.Serialize(new {error=message,code}))});
    }
}

sealed class CaptureHandler(HttpStatusCode rejection,string message,bool pending=false,int failures=1,TimeSpan? retryAfter=null) : HttpMessageHandler {
    public List<JsonElement> Calls { get; }=[];
    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request,CancellationToken ct) {
        CheckUri(request.RequestUri!);
        await using var input=await request.Content!.ReadAsStreamAsync(ct);
        await using var gzip=new GZipStream(input,CompressionMode.Decompress);
        using var document=await JsonDocument.ParseAsync(gzip,cancellationToken:ct);
        var body=document.RootElement.Clone();Calls.Add(body);
        bool indexing=pending&&body.GetProperty("action").GetString()=="finalize";
        var response=Calls.Count<=failures?new HttpResponseMessage(rejection) {Content=new StringContent(JsonSerializer.Serialize(new {error=message}))}:
            new HttpResponseMessage(indexing?HttpStatusCode.Accepted:HttpStatusCode.OK) {Content=new StringContent(body.GetProperty("action").GetString()=="start"?"{\"ok\":true,\"sessionId\":\"session\",\"syncJobId\":\"current-job\",\"receivedChunks\":{}}":JsonSerializer.Serialize(new {ok=true,status=indexing?"indexing":"stored"}))};
        if(Calls.Count<=failures&&retryAfter is not null)response.Headers.RetryAfter=new System.Net.Http.Headers.RetryConditionHeaderValue(retryAfter.Value);
        return response;
    }
    static void CheckUri(Uri uri) { if(uri.Host!="example.invalid"||uri.AbsolutePath!="/api/ingest/tally/chunks")throw new Exception("Unexpected request target"); }
}
