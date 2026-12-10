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

sealed class CaptureHandler(HttpStatusCode rejection,string message) : HttpMessageHandler {
    public List<JsonElement> Calls { get; }=[];
    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request,CancellationToken ct) {
        CheckUri(request.RequestUri!);
        await using var input=await request.Content!.ReadAsStreamAsync(ct);
        await using var gzip=new GZipStream(input,CompressionMode.Decompress);
        using var document=await JsonDocument.ParseAsync(gzip,cancellationToken:ct);
        var body=document.RootElement.Clone();Calls.Add(body);
        var response=Calls.Count==1?new HttpResponseMessage(rejection) {Content=new StringContent(JsonSerializer.Serialize(new {error=message}))}:
            new HttpResponseMessage(HttpStatusCode.OK) {Content=new StringContent(body.GetProperty("action").GetString()=="start"?"{\"ok\":true,\"sessionId\":\"session\",\"syncJobId\":\"current-job\",\"receivedChunks\":{}}":"{\"ok\":true,\"status\":\"stored\"}")};
        return response;
    }
    static void CheckUri(Uri uri) { if(uri.Host!="example.invalid"||uri.AbsolutePath!="/api/ingest/tally/chunks")throw new Exception("Unexpected request target"); }
}
