using System.Text;
using System.Text.RegularExpressions;
using System.Globalization;
using Microsoft.Extensions.Logging;
using TallyConnector.Core.Models;

namespace TallyConnector.Core.Services;

public sealed partial class TallyService
{
    private const string TallyRequestSemaphoreName = @"Local\BizgenixTallyConnector.TallyHttp";
    private static readonly TimeSpan TallyRequestSemaphoreTimeout = TimeSpan.FromMinutes(3);

    public sealed record PreparedSyncContext(
        string CompanyName,
        string? CompanyGuid,
        TallySyncPlan Plan,
        DateOnly SalesDocumentsFrom,
        VoucherCheckpoint? Checkpoint = null,
        bool TryIncremental = false);

    public sealed record TallyCollectionProgress(
        string Step,
        int ProgressPct,
        int RecordCount,
        string Message);

    private readonly HttpClient _httpClient;
    private readonly ILogger<TallyService> _logger;

    public TallyService(ILogger<TallyService> logger)
    {
        _logger = logger;
        _httpClient = new HttpClient
        {
            Timeout = Timeout.InfiniteTimeSpan,
        };
    }

    public async Task<bool> IsAvailableAsync(ConnectorConfiguration configuration, CancellationToken cancellationToken)
    {
        try
        {
            string xml = await PostTallyAsync(configuration.TallyBaseUrl, TallyXmlRequests.CompaniesRequest(), cancellationToken);
            return xml.Contains("<ENVELOPE", StringComparison.OrdinalIgnoreCase);
        }
        catch
        {
            return false;
        }
    }

    public async Task<IReadOnlyList<string>> ListOpenCompanyNamesAsync(string tallyBaseUrl, CancellationToken cancellationToken)
    {
        IReadOnlyList<OpenCompanyIdentity> companies = await ListOpenCompaniesAsync(tallyBaseUrl, cancellationToken);
        return companies
            .Select(company => company.Name)
            .Where(name => !string.IsNullOrWhiteSpace(name))
            .Distinct(StringComparer.Ordinal)
            .OrderBy(name => name, StringComparer.CurrentCultureIgnoreCase)
            .ToList();
    }

    public async Task<IReadOnlyList<OpenCompanyIdentity>> ListOpenCompaniesAsync(string tallyBaseUrl, CancellationToken cancellationToken)
    {
        ConnectorConfiguration configuration = new()
        {
            TallyBaseUrl = tallyBaseUrl.Trim(),
        };
        IReadOnlyList<TallyCompany> companies = await GetOpenCompaniesAsync(configuration, cancellationToken);
        return companies
            .Where(company => !string.IsNullOrWhiteSpace(company.Name))
            .Select(company => new OpenCompanyIdentity
            {
                Name = company.Name,
                Guid = company.Guid,
            })
            .ToList();
    }

    public async Task<TallySnapshot> CollectSnapshotAsync(
        ConnectorConfiguration configuration,
        SyncState state,
        CancellationToken cancellationToken)
    {
        PreparedSyncContext prepared = await PrepareSyncAsync(configuration, state, cancellationToken);
        return await CollectSnapshotAsync(configuration, prepared, cancellationToken);
    }

    public async Task<PreparedSyncContext> PrepareSyncAsync(
        ConnectorConfiguration configuration,
        SyncState state,
        CancellationToken cancellationToken)
    {
        IReadOnlyList<TallyCompany> companies = await GetOpenCompaniesAsync(configuration, cancellationToken);
        TallyCompany selected = ResolveSelectedCompany(configuration, companies);
        TallySyncPlan plan = TallyXmlRequests.BuildSyncPlan(state, configuration.HistoryFinancialYears, selected.BooksFrom, selected.LastEntry);
        return new PreparedSyncContext(selected.Name, selected.Guid, plan, selected.BooksFrom ?? plan.SnapshotFrom,
            state.VoucherCheckpoint, state.InitialHistoryComplete && !string.IsNullOrWhiteSpace(selected.Guid));
    }

    public async Task<TallySnapshot> CollectSnapshotAsync(
        ConnectorConfiguration configuration,
        PreparedSyncContext prepared,
        CancellationToken cancellationToken,
        Func<TallyCollectionProgress, CancellationToken, Task>? progressCallback = null)
    {
        string selectedCompany = prepared.CompanyName;
        TallySyncPlan plan = prepared.Plan;
        string capturedAt = DateTimeOffset.UtcNow.ToString("O", CultureInfo.InvariantCulture);

        _logger.LogInformation(
            "Collecting Tally snapshot for {CompanyName}: vouchers {VoucherFrom} -> {VoucherTo}; flow reports {FlowFrom} -> {FlowTo}; snapshots {SnapshotFrom} -> {SnapshotTo}.",
            selectedCompany,
            plan.VoucherFrom,
            plan.VoucherTo,
            plan.FlowReportFrom,
            plan.FlowReportTo,
            plan.SnapshotFrom,
            plan.SnapshotTo);

        VoucherCheckpoint? nextCheckpoint = null;
        bool usedIncremental = false;
        string checkpointAfter = "0";
        string? recoveredVouchers = null, captureKey = null;
        int recoveredCount = 0;
        string captureDirectory = Path.Combine(ConnectorPaths.QueueDirectory, "capture");
        await using var voucherSpool = new TallyVoucherSpool(captureDirectory);
        if (prepared.TryIncremental)
        {
            try
            {
                string probeXml = await PostTallyAsync(configuration.TallyBaseUrl,
                    TallyXmlRequests.VoucherAlterationProbe(prepared.SalesDocumentsFrom, plan.SnapshotTo, selectedCompany), cancellationToken);
                var probe = VoucherIncremental.Identities(probeXml);
                string upper = VoucherIncremental.UpperBound(probe);
                VoucherCheckpoint? previous = prepared.Checkpoint;
                bool sameWindow = previous is not null && previous.CompanyGuid == prepared.CompanyGuid
                    && previous.From == prepared.SalesDocumentsFrom && previous.ThroughDate == plan.SnapshotTo;
                string lower = sameWindow && System.Numerics.BigInteger.TryParse(previous!.AlterId, out var prior) && prior >= 0
                    && prior <= System.Numerics.BigInteger.Parse(upper) ? previous.AlterId : "0";
                checkpointAfter = lower;
                // Include the actual export contract: a wider field request must
                // never reuse an older, narrower successful extraction.
                captureKey = TallyCaptureCache.Key(System.Text.Json.JsonSerializer.Serialize(new[] {prepared.CompanyGuid ?? selectedCompany, prepared.SalesDocumentsFrom.ToString("O"), plan.SnapshotTo.ToString("O"), lower, upper,
                    TallyXmlRequests.IncrementalVouchersRequest(prepared.SalesDocumentsFrom, plan.SnapshotTo, selectedCompany, lower, upper)}), probe);
                recoveredCount = probe.Count(row => row.Value > System.Numerics.BigInteger.Parse(lower) && row.Value <= System.Numerics.BigInteger.Parse(upper));
                recoveredVouchers = await TallyCaptureCache.ReadFileAsync(captureDirectory, captureKey, recoveredCount, cancellationToken);
                var windows = VoucherIncremental.Windows(probe, lower, upper).ToList();
                for (int index = 0; recoveredVouchers is null && index < windows.Count; index++)
                {
                    var window = windows[index];
                    string changed = await PostTallyAsync(configuration.TallyBaseUrl,
                        TallyXmlRequests.IncrementalVouchersRequest(prepared.SalesDocumentsFrom, plan.SnapshotTo, selectedCompany, window.After, window.Through), cancellationToken);
                    VoucherIncremental.Validate(changed, probe, window.After, window.Through);
                    foreach (string node in ExtractVoucherNodes(changed)) await voucherSpool.AppendAsync(node, cancellationToken);
                    if (progressCallback is not null)
                        await progressCallback(new TallyCollectionProgress("Reading updated vouchers", 5 + (int)(65L * (index + 1) / windows.Count), voucherSpool.Count, $"Verified voucher batch {index + 1} of {windows.Count}."), cancellationToken);
                }
                nextCheckpoint = new VoucherCheckpoint { CompanyGuid = prepared.CompanyGuid!, From = prepared.SalesDocumentsFrom, ThroughDate = plan.SnapshotTo, AlterId = upper };
                usedIncremental = true;
                _logger.LogInformation("Validated voucher alteration pull {After} -> {Through}; {Count} changed vouchers. Masters, orders and reports remain snapshot reads.", lower, upper, recoveredVouchers is null ? voucherSpool.Count : recoveredCount);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
            catch (Exception exception)
            {
                await voucherSpool.ResetAsync();
                recoveredVouchers = null; captureKey = null;
                _logger.LogWarning(exception, "Voucher alteration pull unavailable; reverting to date-window export without advancing its checkpoint.");
            }
        }
        List<(DateOnly From, DateOnly To)> voucherRanges = TallyXmlRequests.MonthRanges(plan.VoucherFrom, plan.VoucherTo).ToList();
        for (int index = 0; !usedIncremental && index < voucherRanges.Count; index++)
        {
            (DateOnly rangeFrom, DateOnly rangeTo) = voucherRanges[index];
            string xml = await PostTallyAsync(
                configuration.TallyBaseUrl,
                TallyXmlRequests.AllVouchersRequest(rangeFrom, rangeTo, selectedCompany),
                cancellationToken);

            int rangeVoucherCount = 0;
            foreach (string node in ExtractVoucherNodes(xml))
            {
                await voucherSpool.AppendAsync(node, cancellationToken);
                rangeVoucherCount++;
            }

            _logger.LogInformation(
                "Collected {VoucherCount} vouchers for {CompanyName} in {RangeFrom} -> {RangeTo}.",
                rangeVoucherCount,
                selectedCompany,
                rangeFrom,
                rangeTo);

            if (progressCallback is not null)
            {
                int progressPct = 5 + (int)Math.Round(((index + 1) / (double)Math.Max(1, voucherRanges.Count)) * 65);
                await progressCallback(
                    new TallyCollectionProgress(
                        "Reading vouchers",
                        Math.Min(70, progressPct),
                        voucherSpool.Count,
                        $"Read vouchers through {rangeTo:yyyy-MM-dd}."),
                    cancellationToken);
            }
        }

        int voucherCount = recoveredVouchers is null ? voucherSpool.Count : recoveredCount;
        string voucherSourceFile = recoveredVouchers ?? await voucherSpool.CompleteAsync(cancellationToken);
        if (usedIncremental && recoveredVouchers is null && captureKey is not null)
        {
            await TallyCaptureCache.SaveFileAsync(captureDirectory, captureKey, voucherSourceFile, voucherCount, cancellationToken);
            voucherSourceFile = Path.Combine(captureDirectory, "vouchers.xml");
        }
        if (progressCallback is not null)
        {
            await progressCallback(
                new TallyCollectionProgress(
                    "Reading reports",
                    75,
                    voucherCount,
                    "Voucher read complete. Reading ledgers, bills, stock and financial reports."),
                cancellationToken);
        }

        async Task<string> ReadRequiredAsync(string label, string request)
        {
            if (progressCallback is not null)
                await progressCallback(new TallyCollectionProgress("Reading " + label, 75, voucherCount, "Reading " + label + "."), cancellationToken);
            return await RequireAsync(label, configuration.TallyBaseUrl, request, cancellationToken);
        }

        async Task<string> ReadMasterAsync(string type, string label, string fallback)
        {
            try
            {
                string probeXml = await PostTallyAsync(configuration.TallyBaseUrl, TallyXmlRequests.MasterProbeRequest(type, plan.SnapshotFrom, plan.SnapshotTo, selectedCompany), cancellationToken);
                string tag = type.ToUpperInvariant(); var probe = VoucherIncremental.Identities(probeXml, tag);
                var windows = VoucherIncremental.Windows(probe, "0", VoucherIncremental.UpperBound(probe)).ToList();
                List<string> nodes = [];
                for (int index = 0; index < windows.Count; index++)
                {
                    var window = windows[index];
                    string xml = await PostTallyAsync(configuration.TallyBaseUrl, TallyXmlRequests.MasterWindowRequest(type, plan.SnapshotFrom, plan.SnapshotTo, selectedCompany, window.After, window.Through), cancellationToken);
                    VoucherIncremental.Validate(xml, probe, window.After, window.Through, tag);
                    nodes.AddRange(ExtractCollectionNodes(xml, tag));
                    if (progressCallback is not null)
                        await progressCallback(new TallyCollectionProgress("Reading " + label, 75, voucherCount, $"Verified {label} batch {index + 1} of {windows.Count}; {nodes.Count} source masters."), cancellationToken);
                }
                return JoinCollectionNodes(nodes);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
            catch (Exception exception)
            {
                _logger.LogWarning(exception, "Bounded master read unavailable for {Type}; retaining a full source export instead.", type);
                return await PostTallyAsync(configuration.TallyBaseUrl, fallback, cancellationToken, TimeSpan.FromMinutes(10), 1);
            }
        }

        string stockXml = await ReadMasterAsync("StockItem", "stock items", TallyXmlRequests.StockRequest(plan.SnapshotFrom, plan.SnapshotTo, selectedCompany));
        string balanceSheetXml = await ReadRequiredAsync("balance sheet", TallyXmlRequests.ReportEnvelope("Balance Sheet", plan.SnapshotFrom, plan.SnapshotTo, selectedCompany));
        string profitAndLossXml = await ReadRequiredAsync("profit and loss", TallyXmlRequests.ReportEnvelope("Profit and Loss", plan.FlowReportFrom, plan.FlowReportTo, selectedCompany));
        string billsReceivableXml = await ReadRequiredAsync("bills receivable", TallyXmlRequests.ReportEnvelope("Bills Receivable", plan.SnapshotFrom, plan.SnapshotTo, selectedCompany));
        string billsPayableXml = await ReadRequiredAsync("bills payable", TallyXmlRequests.ReportEnvelope("Bills Payable", plan.SnapshotFrom, plan.SnapshotTo, selectedCompany));
        string ledgersXml = await ReadMasterAsync("Ledger", "ledgers", TallyXmlRequests.LedgersRequest(plan.SnapshotFrom, plan.SnapshotTo, selectedCompany));
        string groupsXml = await ReadRequiredAsync("groups", TallyXmlRequests.GroupsRequest(plan.SnapshotFrom, plan.SnapshotTo, selectedCompany));
        string salesDocumentsXml = await ReadRequiredAsync("quotation and enquiry history", TallyXmlRequests.SalesDocumentsRequest(prepared.SalesDocumentsFrom, plan.SnapshotTo, selectedCompany));
        string salesOrdersXml = await ReadRequiredAsync("Sales Orders", TallyXmlRequests.SalesOrdersRequest(prepared.SalesDocumentsFrom, plan.SnapshotTo, selectedCompany));
        string purchaseOrdersXml = await ReadRequiredAsync("Purchase Orders", TallyXmlRequests.PurchaseOrdersRequest(prepared.SalesDocumentsFrom, plan.SnapshotTo, selectedCompany));
        bool includeControlReports = plan.InitialHistoryCompleteAfterUpload || plan.HistoryCoveredFrom is not null;
        string logisticsDocumentsXml = await RequireAsync("logistics movements", configuration.TallyBaseUrl,
            TallyXmlRequests.LogisticsDocumentsRequest(prepared.SalesDocumentsFrom, plan.SnapshotTo, selectedCompany), cancellationToken);
        string salesRegisterXml = includeControlReports
            ? await OptionalAsync("Sales Register", configuration.TallyBaseUrl, TallyXmlRequests.SalesRegisterRequest(plan.FlowReportFrom, plan.FlowReportTo, selectedCompany), cancellationToken)
            : "";
        string purchaseRegisterXml = includeControlReports
            ? await OptionalAsync("Purchase Register", configuration.TallyBaseUrl, TallyXmlRequests.PurchaseRegisterRequest(plan.FlowReportFrom, plan.FlowReportTo, selectedCompany), cancellationToken)
            : "";
        string dayBookReportXml = includeControlReports
            ? await OptionalAsync("Day Book", configuration.TallyBaseUrl, TallyXmlRequests.DayBookControlRequest(plan.FlowReportFrom, plan.FlowReportTo, selectedCompany), cancellationToken)
            : "";
        string trialBalanceXml = includeControlReports
            ? await OptionalAsync("Trial Balance", configuration.TallyBaseUrl, TallyXmlRequests.TrialBalanceRequest(plan.FlowReportFrom, plan.FlowReportTo, selectedCompany), cancellationToken)
            : "";
        string cashBankControlXml = includeControlReports
            ? await OptionalAsync("Cash/Bank ledger control", configuration.TallyBaseUrl, TallyXmlRequests.CashBankControlRequest(plan.SnapshotFrom, plan.SnapshotTo, selectedCompany), cancellationToken)
            : "";
        string stockSummaryReportXml = includeControlReports
            ? await OptionalAsync("Stock Summary", configuration.TallyBaseUrl, TallyXmlRequests.StockSummaryRequest(plan.SnapshotFrom, plan.SnapshotTo, selectedCompany), cancellationToken)
            : "";

        TallySnapshot snapshot = new()
        {
            VoucherCheckpoint = nextCheckpoint,
            CompanyName = selectedCompany,
            CompanyGuid = prepared.CompanyGuid,
            From = plan.VoucherFrom,
            To = plan.VoucherTo,
            AsOf = plan.AsOf,
            PublicationMode = plan.PublicationMode,
            HistoryCoveredFrom = plan.HistoryCoveredFrom,
            NextHistoryFrom = plan.NextHistoryFrom,
            InitialHistoryCompleteAfterUpload = plan.InitialHistoryCompleteAfterUpload,
            VoucherCount = voucherCount,
            Fields = new Dictionary<string, string>(StringComparer.Ordinal)
            {
                ["stockXml"] = stockXml,
                ["balanceSheetXml"] = balanceSheetXml,
                ["profitAndLossXml"] = profitAndLossXml,
                ["billsReceivableXml"] = billsReceivableXml,
                ["billsPayableXml"] = billsPayableXml,
                ["ledgersXml"] = ledgersXml,
                ["groupsXml"] = groupsXml,
                ["salesDocumentsXml"] = salesDocumentsXml,
                ["salesOrdersXml"] = salesOrdersXml,
                ["purchaseOrdersXml"] = purchaseOrdersXml,
                ["logisticsDocumentsXml"] = logisticsDocumentsXml,
                ["salesRegisterXml"] = salesRegisterXml,
                ["purchaseRegisterXml"] = purchaseRegisterXml,
                ["dayBookReportXml"] = dayBookReportXml,
                ["trialBalanceXml"] = trialBalanceXml,
                ["cashBankControlXml"] = cashBankControlXml,
                ["stockSummaryReportXml"] = stockSummaryReportXml,
            },
        };
        foreach ((string field, string request) in TallyXmlRequests.VisibilityMasterRequests(plan.SnapshotFrom, plan.SnapshotTo, selectedCompany))
        {
            if (progressCallback is not null)
                await progressCallback(new TallyCollectionProgress("Reading " + field, 85, voucherCount, "Reading " + field + "."), cancellationToken);
            string xml = await OptionalAsync(field, configuration.TallyBaseUrl, request, cancellationToken);
            if (!string.IsNullOrWhiteSpace(xml)) snapshot.Fields[field] = xml;
        }
        snapshot.SourceFiles["vouchersXml"] = voucherSourceFile;
        foreach (string field in snapshot.Fields.Keys.Where(key => !string.IsNullOrWhiteSpace(snapshot.Fields[key])).Concat(snapshot.SourceFiles.Keys))
        {
            bool document = field is "salesDocumentsXml" or "salesOrdersXml" or "purchaseOrdersXml" or "logisticsDocumentsXml";
            bool voucher = field == "vouchersXml";
            bool flow = field is "profitAndLossXml" or "salesRegisterXml" or "purchaseRegisterXml" or "dayBookReportXml";
            DateOnly from = document || voucher && usedIncremental ? prepared.SalesDocumentsFrom : voucher ? plan.VoucherFrom : flow ? plan.FlowReportFrom : plan.SnapshotFrom;
            DateOnly to = voucher && !usedIncremental ? plan.VoucherTo : flow ? plan.FlowReportTo : plan.SnapshotTo;
            snapshot.CollectionMetadata[field] = new Dictionary<string, object?>
            {
                ["mode"] = voucher && usedIncremental ? "ALTER_ID" : document || voucher ? "DATE_WINDOW" : "SNAPSHOT",
                ["from"] = from.ToString("yyyy-MM-dd"), ["to"] = to.ToString("yyyy-MM-dd"),
                ["capturedAt"] = capturedAt, ["sourceTimestamp"] = null,
            };
            if (voucher && usedIncremental)
            {
                snapshot.CollectionMetadata[field]["after"] = checkpointAfter;
                snapshot.CollectionMetadata[field]["through"] = nextCheckpoint!.AlterId;
            }
        }
        return snapshot;
    }

    private async Task<IReadOnlyList<TallyCompany>> GetOpenCompaniesAsync(
        ConnectorConfiguration configuration,
        CancellationToken cancellationToken)
    {
        string xml = await PostTallyAsync(configuration.TallyBaseUrl, TallyXmlRequests.CompaniesRequest(), cancellationToken);
        return ParseCompanyCollection(xml);
    }

    public static IReadOnlyList<TallyCompany> ParseCompanyCollection(string xml)
    {
        MatchCollection matches = CompanyRegex().Matches(xml);
        List<TallyCompany> companies = [];
        foreach (Match match in matches)
        {
            string attributes = match.Groups[1].Value;
            string body = match.Groups[2].Value;
            string name = DecodeXmlText(
                ExtractFirst(attributes, "\\bNAME=\"([^\"]+)\"")
                ?? CompanyField(body, "NAME")
                ?? CompanyField(body, "SVCURRENTCOMPANY")
                ?? CompanyField(body, "REMOTECMPNAME")
                ?? CompanyField(body, "COMPANYNAME")
                ?? CompanyField(body, "CURRENTCOMPANY")
                ?? "")
                .Trim();
            if (string.IsNullOrWhiteSpace(name))
            {
                continue;
            }

            string? guid = DecodeXmlText(CompanyField(body, "GUID") ?? "").Trim();
            if (string.IsNullOrWhiteSpace(guid))
            {
                string masterId = DecodeXmlText(CompanyField(body, "MASTERID") ?? "").Trim();
                string companyNumber = DecodeXmlText(CompanyField(body, "COMPANYNUMBER") ?? "").Trim();
                string alterId = DecodeXmlText(CompanyField(body, "ALTERID") ?? "").Trim();
                guid = !string.IsNullOrWhiteSpace(masterId)
                    ? $"masterid:{masterId}"
                    : !string.IsNullOrWhiteSpace(companyNumber)
                        ? $"companynumber:{companyNumber}"
                        : !string.IsNullOrWhiteSpace(alterId)
                            ? $"alterid:{alterId}"
                            : null;
            }

            string booksFromText = DecodeXmlText(CompanyField(body, "BOOKSFROM") ?? CompanyField(body, "STARTINGFROM") ?? "").Trim();
            DateOnly? booksFrom = DateOnly.TryParseExact(booksFromText, "yyyyMMdd", CultureInfo.InvariantCulture, DateTimeStyles.None, out DateOnly parsedBooksFrom) ? parsedBooksFrom : null;
            string endingText = DecodeXmlText(CompanyField(body, "ENDINGAT") ?? "").Trim();
            DateOnly? lastEntry = DateOnly.TryParseExact(endingText, "yyyyMMdd", CultureInfo.InvariantCulture, DateTimeStyles.None, out DateOnly parsedEnding) ? parsedEnding : null;
            companies.Add(new TallyCompany(name, string.IsNullOrWhiteSpace(guid) ? null : guid, booksFrom, lastEntry));
        }

        return companies;
    }

    // TallyPrime emits scalar attributes such as <GUID TYPE="String">.
    // Preserve the delivered identity/date instead of treating typed scalars as missing.
    private static string? CompanyField(string body, string name) =>
        ExtractFirst(body, $"<{name}\\b[^>]*>([\\s\\S]*?)</{name}>");

    private TallyCompany ResolveSelectedCompany(ConnectorConfiguration configuration, IReadOnlyList<TallyCompany> companies)
    {
        string preferred = configuration.PreferredCompany?.Trim() ?? "";
        if (!string.IsNullOrWhiteSpace(preferred))
        {
            TallyCompany? exact = companies.FirstOrDefault(company => string.Equals(company.Name, preferred, StringComparison.OrdinalIgnoreCase));
            if (exact is not null)
            {
                return exact;
            }

            throw new InvalidOperationException($"Configured company \"{preferred}\" is not open in Tally.");
        }

        if (companies.Count == 1)
        {
            return companies[0];
        }

        throw new InvalidOperationException($"{companies.Count} companies are open in Tally. Set the preferred company in setup.");
    }

    private async Task<string> RequireAsync(string label, string tallyBaseUrl, string requestXml, CancellationToken cancellationToken)
    {
        try
        {
            return await PostTallyAsync(tallyBaseUrl, requestXml, cancellationToken);
        }
        catch (Exception exception)
        {
            throw new InvalidOperationException($"{label} extraction failed; no partial snapshot was published: {exception.Message}", exception);
        }
    }

    private async Task<string> OptionalAsync(string label, string tallyBaseUrl, string requestXml, CancellationToken cancellationToken)
    {
        try
        {
            return await PostTallyAsync(tallyBaseUrl, requestXml, cancellationToken);
        }
        catch (Exception exception)
        {
            _logger.LogWarning(exception, "Optional Tally control report {Label} was unavailable.", label);
            return "";
        }
    }

    private async Task<string> PostTallyAsync(string tallyBaseUrl, string requestXml, CancellationToken cancellationToken, TimeSpan? timeout = null, int maximumAttempts = 3)
    {
        using Semaphore semaphore = new(1, 1, TallyRequestSemaphoreName);
        bool acquired = false;
        int signaled = WaitHandle.WaitAny([semaphore, cancellationToken.WaitHandle], TallyRequestSemaphoreTimeout);
        if (signaled == WaitHandle.WaitTimeout)
        {
            throw new TimeoutException("Timed out waiting for another connector profile to finish its Tally request.");
        }

        if (signaled == 1)
        {
            throw new OperationCanceledException(cancellationToken);
        }

        acquired = true;

        try
        {
            Exception? lastError = null;
            for (int attempt = 1; attempt <= maximumAttempts; attempt += 1)
            {
                try
                {
                    using StringContent content = new(requestXml, Encoding.UTF8, "application/xml");
                    using CancellationTokenSource deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                    deadline.CancelAfter(timeout ?? TimeSpan.FromMinutes(2));
                    using HttpResponseMessage response = await _httpClient.PostAsync(tallyBaseUrl, content, deadline.Token);
                    byte[] bytes = await response.Content.ReadAsByteArrayAsync(deadline.Token);
                    string xml = DecodeTallyResponse(bytes);

                    if (!response.IsSuccessStatusCode)
                    {
                        throw new InvalidOperationException($"Tally HTTP {(int)response.StatusCode}");
                    }

                    if (!xml.Contains("<ENVELOPE", StringComparison.OrdinalIgnoreCase)
                        || !xml.Contains("</ENVELOPE>", StringComparison.OrdinalIgnoreCase))
                    {
                        throw new InvalidOperationException("Tally closed the response before the XML was complete.");
                    }

                    string? lineError = ExtractFirst(xml, "<LINEERROR>([\\s\\S]*?)</LINEERROR>");
                    if (!string.IsNullOrWhiteSpace(lineError))
                    {
                        throw new InvalidOperationException($"Tally: {lineError.Trim()}");
                    }

                    return xml;
                }
                catch (Exception exception) when (attempt < maximumAttempts && !cancellationToken.IsCancellationRequested)
                {
                    lastError = exception;
                    await Task.Delay(TimeSpan.FromMilliseconds(attempt * 500), cancellationToken);
                }
                catch (Exception exception)
                {
                    lastError = exception;
                    break;
                }
            }

            throw lastError ?? new InvalidOperationException("Tally request failed.");
        }
        finally
        {
            if (acquired)
            {
                semaphore.Release();
            }
        }
    }

    private static string DecodeTallyResponse(byte[] buffer)
    {
        if (buffer.Length >= 2 && buffer[0] == 0xFF && buffer[1] == 0xFE)
        {
            return Encoding.Unicode.GetString(buffer);
        }

        if (buffer.Length >= 2 && buffer[0] == 0xFE && buffer[1] == 0xFF)
        {
            return Encoding.BigEndianUnicode.GetString(buffer);
        }

        int sampleLength = Math.Min(buffer.Length, 400);
        int nullCount = 0;
        for (int index = 0; index < sampleLength; index += 1)
        {
            if (buffer[index] == 0)
            {
                nullCount += 1;
            }
        }

        return nullCount > sampleLength * 0.2
            ? Encoding.Unicode.GetString(buffer)
            : Encoding.UTF8.GetString(buffer);
    }

    private static string DecodeXmlText(string value) =>
        value
            .Replace("&amp;", "&", StringComparison.OrdinalIgnoreCase)
            .Replace("&quot;", "\"", StringComparison.OrdinalIgnoreCase)
            .Replace("&apos;", "'", StringComparison.OrdinalIgnoreCase)
            .Replace("&lt;", "<", StringComparison.OrdinalIgnoreCase)
            .Replace("&gt;", ">", StringComparison.OrdinalIgnoreCase);

    private static string? ExtractFirst(string text, string pattern)
    {
        Match match = Regex.Match(text, pattern, RegexOptions.IgnoreCase);
        return match.Success ? match.Groups[1].Value : null;
    }

    [GeneratedRegex("<COMPANY\\b([^>]*)>([\\s\\S]*?)</COMPANY>", RegexOptions.IgnoreCase)]
    private static partial Regex CompanyRegex();

    [GeneratedRegex("<VOUCHER\\b[\\s\\S]*?</VOUCHER>", RegexOptions.IgnoreCase)]
    private static partial Regex VoucherRegex();

    [GeneratedRegex("<COLLECTION\\b[^>]*>([\\s\\S]*?)</COLLECTION>", RegexOptions.IgnoreCase)]
    private static partial Regex CollectionRegex();

    public static IEnumerable<string> ExtractVoucherNodes(string xml)
        => ExtractCollectionNodes(xml, "VOUCHER");

    public static IEnumerable<string> ExtractCollectionNodes(string xml, string tag)
    {
        if (!new[] {"VOUCHER", "STOCKITEM", "LEDGER", "GROUP"}.Contains(tag)) throw new ArgumentException("Unsupported source record tag.");
        xml = xml.TrimStart('\uFEFF');
        var lineStarts = new List<int> {0};
        for (int index = 0; index < xml.Length; index++) if (xml[index] == '\n') lineStarts.Add(index + 1);
        var namespaces = new System.Xml.XmlNamespaceManager(new System.Xml.NameTable()); namespaces.AddNamespace("UDF", "TallyUDF");
        using var input = new StringReader(VoucherIncremental.ParsingView(xml, preservePositions: true));
        using var reader = System.Xml.XmlReader.Create(input, new System.Xml.XmlReaderSettings { DtdProcessing = System.Xml.DtdProcessing.Prohibit, XmlResolver = null, CheckCharacters = false }, new System.Xml.XmlParserContext(null, namespaces, null, System.Xml.XmlSpace.None));
        var path = new List<string>(); bool found = false; int start = -1, recordDepth = -1;
        int Position(int prefix) { var info = (System.Xml.IXmlLineInfo)reader; return lineStarts[info.LineNumber - 1] + info.LinePosition - prefix; }
        while (reader.Read())
        {
            if (reader.NodeType == System.Xml.XmlNodeType.Element)
            {
                if (reader.Depth == 0 && reader.Name != "ENVELOPE") throw new InvalidOperationException("Missing Tally envelope.");
                if (reader.Name == "LINEERROR") throw new InvalidOperationException("Tally returned a source extraction error.");
                if (reader.Name == "COLLECTION" && path.SequenceEqual(new[] {"ENVELOPE", "BODY", "DATA"})) found = true;
                if (reader.Name == tag && path.SequenceEqual(new[] {"ENVELOPE", "BODY", "DATA", "COLLECTION"}))
                {
                    start = Position(2); recordDepth = reader.Depth;
                    if (reader.IsEmptyElement) { int end = xml.IndexOf('>', start) + 1; yield return xml[start..end]; start = -1; }
                }
                if (!reader.IsEmptyElement) path.Add(reader.Name);
            }
            else if (reader.NodeType == System.Xml.XmlNodeType.EndElement)
            {
                if (start >= 0 && reader.Depth == recordDepth && reader.Name == tag)
                {
                    int closing = Position(3), end = xml.IndexOf('>', closing) + 1;
                    if (start < 0 || closing < start || end <= closing || !xml.AsSpan(closing).StartsWith(("</" + tag).AsSpan(), StringComparison.Ordinal)) throw new InvalidOperationException("Invalid original source boundary.");
                    yield return xml[start..end]; start = -1;
                }
                path.RemoveAt(path.Count - 1);
            }
        }
        if (!found)
            throw new InvalidOperationException("Tally did not return a complete voucher collection.");
    }

    internal const string CollectionPrefix = "<ENVELOPE><BODY><DATA><COLLECTION>";
    internal const string CollectionSuffix = "</COLLECTION></DATA></BODY></ENVELOPE>";
    public static string JoinCollectionNodes(IReadOnlyList<string> nodes)
    {
        int length = checked(CollectionPrefix.Length + CollectionSuffix.Length + Math.Max(0, nodes.Count - 1));
        foreach (string node in nodes) length = checked(length + node.Length);
        return string.Create(length, nodes, static (target, records) =>
        {
            CollectionPrefix.AsSpan().CopyTo(target); int position = CollectionPrefix.Length;
            for (int index = 0; index < records.Count; index++)
            {
                if (index > 0) target[position++] = '\n';
                records[index].AsSpan().CopyTo(target[position..]); position += records[index].Length;
            }
            CollectionSuffix.AsSpan().CopyTo(target[position..]);
        });
    }

    public sealed record TallyCompany(string Name, string? Guid, DateOnly? BooksFrom, DateOnly? LastEntry = null);
}
