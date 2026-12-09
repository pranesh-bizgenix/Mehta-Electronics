using TallyConnector.Core.Services;

namespace TallyConnector.Service;

internal static class IncrementalVerification
{
    public static void Run()
    {
        int passed = 0;
        string Collection(string value) => "<ENVELOPE><BODY><DATA><COLLECTION>" + value + "</COLLECTION></DATA></BODY></ENVELOPE>";
        string Voucher(string guid, string id) => $"<VOUCHER><GUID>{guid}</GUID><ALTERID>{id}</ALTERID></VOUCHER>";
        void Assert(bool valid) { if (!valid) throw new InvalidOperationException("Incremental verification failed."); passed++; }
        void Reject(Action action) { try { action(); } catch { passed++; return; } throw new InvalidOperationException("Unsafe incremental input was accepted."); }
        string typedCompany = Collection("<COMPANY NAME=\"ZZTEST_Mehta &amp; Co\"><GUID TYPE=\"String\">source-company-guid</GUID><BOOKSFROM TYPE=\"Date\">20230401</BOOKSFROM></COMPANY>");
        var company = TallyService.ParseCompanyCollection(typedCompany).Single();
        Assert(company.Name == "ZZTEST_Mehta & Co");
        Assert(company.Guid == "source-company-guid");
        Assert(company.BooksFrom == new DateOnly(2023, 4, 1));
        var datedCompany = TallyService.ParseCompanyCollection(Collection("<COMPANY NAME=\"ZZTEST_source_dates\"><BOOKSFROM TYPE=\"Date\">20260401</BOOKSFROM><ENDINGAT TYPE=\"Date\">20270303</ENDINGAT></COMPANY>")).Single();
        Assert(datedCompany.LastEntry == new DateOnly(2027, 3, 3));
        DateOnly now = DateOnly.FromDateTime(DateTime.Today);
        DateOnly sourceStart = new(now.Month >= 4 ? now.Year : now.Year - 1, 4, 1);
        DateOnly sourceEnd = now.AddMonths(3);
        var restoredPlan = TallyXmlRequests.BuildSyncPlan(new TallyConnector.Core.Models.SyncState { NextHistoryFrom = new DateOnly(2021,4,1) }, 6, sourceStart, sourceEnd);
        Assert(restoredPlan.VoucherFrom == sourceStart && restoredPlan.SnapshotFrom == sourceStart);
        Assert(restoredPlan.SnapshotTo == sourceEnd && restoredPlan.AsOf == sourceEnd);
        Assert(TallyXmlRequests.BuildSyncPlan(new TallyConnector.Core.Models.SyncState {InitialHistoryComplete=true},6,sourceStart,sourceEnd).VoucherTo == sourceEnd);
        foreach (string xml in new[] {
            TallyXmlRequests.AllVouchersRequest(new(2026,4,1),new(2027,3,3),"ZZTEST_dates"),
            TallyXmlRequests.VoucherAlterationProbe(new(2026,4,1),new(2027,3,3),"ZZTEST_dates"),
            TallyXmlRequests.IncrementalVouchersRequest(new(2026,4,1),new(2027,3,3),"ZZTEST_dates","0","99"),
            TallyXmlRequests.LogisticsDocumentsRequest(new(2026,4,1),new(2027,3,3),"ZZTEST_dates") })
        {
            string filter = System.Xml.Linq.XDocument.Parse(xml).Descendants("SYSTEM").Single().Value;
            Assert(filter.Contains("$$YearOfDate:$Date") && filter.Contains(">= 20260401") && filter.Contains("<= 20270303") && !filter.Contains("##SVToDate"));
        }
        Reject(()=>TallyXmlRequests.AllVouchersRequest(new(2027,3,3),new(2026,4,1),"ZZTEST_dates"));
        foreach (string request in new[] { TallyXmlRequests.AllVouchersRequest(sourceStart,now,"ZZTEST_source"), TallyXmlRequests.IncrementalVouchersRequest(sourceStart,now,"ZZTEST_source","0","1") })
            Assert(System.Xml.Linq.XDocument.Parse(request).Descendants("FETCH").Last().Value.Split(',').Contains("*"));
        Assert(TallyXmlRequests.VisibilityMasterRequests(sourceStart,now,"ZZTEST_source").Any(x=>x.Field=="voucherTypesXml" && x.Request.Contains("<TYPE>VoucherType</TYPE>")));
        Assert(TallyService.ParseCompanyCollection(Collection("<COMPANY><NAME TYPE=\"String\">ZZTEST_fallback</NAME><GUID>plain-guid</GUID></COMPANY>")).Single().Guid == "plain-guid");
        Assert(TallyService.ParseCompanyCollection(Collection("<COMPANY><NAME TYPE=\"String\">ZZTEST_fallback</NAME></COMPANY>")).Single().Name == "ZZTEST_fallback");
        Assert(TallyService.ParseCompanyCollection(Collection("<COMPANY NAME=\"ZZTEST_missing\"><GUID TYPE=\"String\"></GUID></COMPANY>")).Single().Guid is null);
        Assert(TallyService.ParseCompanyCollection(Collection("<COMPANY NAME=\"ZZTEST_legacy\"><MASTERID TYPE=\"Number\">42</MASTERID></COMPANY>")).Single().Guid == "masterid:42");
        Assert(TallyService.ParseCompanyCollection("<ENVELOPE><BODY><DESC><CMPINFO><COMPANY>1</COMPANY></CMPINFO></DESC><DATA><COLLECTION/></DATA></BODY></ENVELOPE>").Count == 0);
        var priceRequest = System.Xml.Linq.XDocument.Parse(TallyXmlRequests.VisibilityMasterRequests(new DateOnly(2026, 4, 1), new DateOnly(2026, 12, 7), "ZZTEST_<&").Single(x => x.Field == "priceLevelsXml").Request);
        var priceCollection = priceRequest.Descendants("COLLECTION").Single();
        Assert(priceCollection.Element("TYPE")?.Value == "Price Level : Company");
        Assert(priceCollection.Element("CHILDOF")?.Value == "##SVCurrentCompany");
        Assert(priceRequest.Descendants("SVCURRENTCOMPANY").Single().Value == "ZZTEST_<&");
        var source = VoucherIncremental.Identities(Collection(Voucher("a", "9007199254740993") + Voucher("b", "9007199254740994")));
        Assert(VoucherIncremental.UpperBound(source) == "9007199254740994");
        var custom = VoucherIncremental.Identities(Collection(Voucher("custom", "123").Replace("</VOUCHER>", "<UDF:CODE>&#4;original</UDF:CODE></VOUCHER>")));
        Assert(custom["guid:custom"] == 123);
        var hexadecimal = VoucherIncremental.Identities(Collection(Voucher("hex-control", "124").Replace("</VOUCHER>", "<UDF:CODE>&#x05;&#x001F;&#5;&#x09;original</UDF:CODE></VOUCHER>")));
        Assert(hexadecimal["guid:hex-control"] == 124);
        string literalControl = "<VOUCHER><GUID>literal-control</GUID><ALTERID>125</ALTERID><NOTE>A\u0005B&#x05;C&#5;D&#x09;E</NOTE></VOUCHER>";
        Assert(TallyService.ExtractVoucherNodes(Collection(literalControl)).Single() == literalControl);
        Assert(VoucherIncremental.Identities(Collection(literalControl))["guid:literal-control"] == 125);
        Assert(VoucherIncremental.ParsingView(literalControl,true).Length == literalControl.Length);
        var windows = VoucherIncremental.Windows(source,"0","9007199254740994",1).ToList();
        Assert(windows.Count == 2 && windows[0].After == "0" && windows[0].Through == "9007199254740993" && windows[1].After == windows[0].Through && windows[1].Through == "9007199254740994");
        Assert(!VoucherIncremental.Windows(source,"9007199254740994","9007199254740994").Any());
        var equalIds = VoucherIncremental.Identities(Collection(Voucher("a","1")+Voucher("b","1")+Voucher("c","2")));
        Assert(VoucherIncremental.Windows(equalIds,"0","2",1).First().Through == "1");
        Reject(()=>VoucherIncremental.Windows(source,"2","1").ToList());
        Reject(()=>VoucherIncremental.Windows(source,"0","9",1001).ToList());
        string master = "<STOCKITEM NAME=\"ZZTEST_source\"><GUID>stock-guid</GUID><ALTERID>123</ALTERID><CLOSINGBALANCE>2 Nos</CLOSINGBALANCE><UDF:DETAIL>&#4;original</UDF:DETAIL></STOCKITEM>";
        var masters = VoucherIncremental.Identities(Collection(master), "STOCKITEM");
        Assert(masters.Count == 1 && masters["guid:stock-guid"] == 123);
        VoucherIncremental.Validate(Collection(master), masters, "0", "123", "STOCKITEM"); passed++;
        Assert(TallyService.JoinCollectionNodes(TallyService.ExtractCollectionNodes(Collection(master), "STOCKITEM").ToList()) == Collection(master));
        Assert(TallyService.JoinCollectionNodes([]) == Collection(""));
        string cdataMaster = master.Replace("original", "<![CDATA[original </STOCKITEM> text]]>");
        Assert(TallyService.ExtractCollectionNodes(Collection(cdataMaster), "STOCKITEM").Single() == cdataMaster);
        Assert(TallyService.ExtractCollectionNodes(Collection(master).Replace("><", ">\r\n<"), "STOCKITEM").Single() == master.Replace("><", ">\r\n<"));
        foreach (string type in new[] {"StockItem", "Ledger"})
        {
            var request = System.Xml.Linq.XDocument.Parse(TallyXmlRequests.MasterWindowRequest(type, new(2026,4,1), new(2027,3,3), "ZZTEST_<&", "0", "9007199254740994"));
            Assert(request.Descendants("FETCH").Last().Value.Contains('*'));
            Assert(!request.Descendants("SOURCECOLLECTION").Any() && request.Descendants("COLLECTION").Single().Element("TYPE")?.Value == type);
            Assert(request.Descendants("SYSTEM").Single().Value.Contains("$AlterID > 0") && request.Descendants("SYSTEM").Single().Value.Contains("<= 9007199254740994"));
            Assert(request.Descendants("SVCURRENTCOMPANY").Single().Value == "ZZTEST_<&");
        }
        Reject(()=>TallyXmlRequests.MasterWindowRequest("StockItem",new(2026,4,1),new(2027,3,3),"ZZTEST_source","0 OR 1","9"));
        var stockFields = System.Xml.Linq.XDocument.Parse(TallyXmlRequests.StockRequest(new(2026,4,1),new(2027,3,3),"ZZTEST_fields")).Descendants("FETCH").Single().Value.Split(',');
        Assert(stockFields.Contains("FULLPRICELIST.LIST") && stockFields.Contains("BATCHALLOCATIONS.LIST") && stockFields.Contains("CONVERSION"));
        Assert(stockFields.Contains("OPENINGBALANCE") && stockFields.Contains("CLOSINGBALANCE") && stockFields.Contains("HSNDETAILS.LIST"));
        Assert(!System.Xml.Linq.XDocument.Parse(TallyXmlRequests.CompaniesRequest()).Descendants("FETCH").Single().Value.Split(',').Contains("*"));
        string voucherContract = TallyXmlRequests.IncrementalVouchersRequest(new(2026,4,1),new(2027,3,3),"ZZTEST_fields","0","9");
        Assert(voucherContract.Contains("CATEGORYALLOCATIONS.LIST.COSTCENTREALLOCATIONS.LIST"));
        var boundedVoucher = System.Xml.Linq.XDocument.Parse(voucherContract);
        Assert(!boundedVoucher.Descendants("SOURCECOLLECTION").Any() && boundedVoucher.Descendants("COLLECTION").Single().Element("TYPE")?.Value == "Voucher");
        Assert(boundedVoucher.Descendants("FETCH").Single().Value.Contains('*'));
        Assert(TallyCaptureCache.Key(voucherContract,source) != TallyCaptureCache.Key(voucherContract.Replace("CATEGORYALLOCATIONS.LIST.COSTCENTREALLOCATIONS.LIST","COSTCENTREALLOCATIONS.LIST"),source));
        string cache = Path.Combine(Path.GetTempPath(), "mehta-capture-verification-" + Guid.NewGuid());
        try
        {
            string key = TallyCaptureCache.Key("same-source-window", source);
            Assert(TallyCaptureCache.ReadAsync(cache,key,1,CancellationToken.None).GetAwaiter().GetResult() is null);
            TallyCaptureCache.SaveAsync(cache,key,Collection(master),1,CancellationToken.None).GetAwaiter().GetResult();
            Assert(TallyCaptureCache.ReadAsync(cache,key,1,CancellationToken.None).GetAwaiter().GetResult() == Collection(master));
            Assert(TallyCaptureCache.ReadAsync(cache,TallyCaptureCache.Key("other-company",source),1,CancellationToken.None).GetAwaiter().GetResult() is null);
            Assert(TallyCaptureCache.ReadAsync(cache,key,2,CancellationToken.None).GetAwaiter().GetResult() is null);
            var changedProbe = new Dictionary<string,System.Numerics.BigInteger>(source); changedProbe["guid:a"]++;
            Assert(TallyCaptureCache.ReadAsync(cache,TallyCaptureCache.Key("same-source-window",changedProbe),1,CancellationToken.None).GetAwaiter().GetResult() is null);
            File.AppendAllText(Path.Combine(cache,"vouchers.xml"),"corrupt");
            Assert(TallyCaptureCache.ReadAsync(cache,key,1,CancellationToken.None).GetAwaiter().GetResult() is null);
        }
        finally { if (Directory.Exists(cache)) Directory.Delete(cache,true); }
        VoucherIncremental.Validate(Collection(Voucher("b", "9007199254740994")), source, "9007199254740993", "9007199254740994"); passed++;
        Reject(() => VoucherIncremental.Validate(Collection(""), source, "9007199254740993", "9007199254740994"));
        Reject(() => VoucherIncremental.Validate(Collection(Voucher("b", "9007199254740995")), source, "9007199254740993", "9007199254740994"));
        Reject(() => VoucherIncremental.Identities(Collection(Voucher("a", "1") + Voucher("a", "2"))));
        Reject(() => VoucherIncremental.Identities(Collection(Voucher("", "1"))));
        Reject(() => VoucherIncremental.Identities(Collection(Voucher("a", "0"))));
        Reject(() => VoucherIncremental.Identities(Collection(Voucher("a", "bad"))));
        Reject(() => VoucherIncremental.Identities("<!DOCTYPE ENVELOPE [<!ENTITY x 'bad'>]>" + Collection("")));
        Reject(() => VoucherIncremental.Identities("<ENVELOPE/>"));
        Reject(() => TallyXmlRequests.IncrementalVouchersRequest(new DateOnly(2026, 1, 1), new DateOnly(2026, 12, 31), "ZZTEST_company", "0 OR 1", "2"));
        Assert(TallyXmlRequests.IncrementalVouchersRequest(new DateOnly(2026, 1, 1), new DateOnly(2026, 12, 31), "ZZTEST_<&", "1", "2").Contains("$AlterID &gt; 1 AND $AlterID &lt;= 2"));
        Assert(VoucherIncremental.UpperBound(VoucherIncremental.Identities(Collection(""))) == "0");
        string withCounter = Collection(Voucher("a", "1")).Replace("<BODY>", "<BODY><DESC><CMPINFO><VOUCHER>98765</VOUCHER></CMPINFO></DESC>");
        Assert(VoucherIncremental.Identities(withCounter).Count == 1);
        Assert(TallyService.ExtractVoucherNodes(withCounter).Count() == 1);
        string emptyWithCounter = Collection("").Replace("<BODY>", "<BODY><DESC><CMPINFO><VOUCHER>98765</VOUCHER></CMPINFO></DESC>");
        Assert(VoucherIncremental.Identities(emptyWithCounter).Count == 0);
        Assert(TallyService.ExtractVoucherNodes(emptyWithCounter).Count() == 0);
        Assert(TallyService.ExtractVoucherNodes(Collection(Voucher("a", "1") + Voucher("b", "2"))).Count() == 2);
        Reject(() => TallyService.ExtractVoucherNodes("<ENVELOPE><LINEERROR>error</LINEERROR></ENVELOPE>").ToList());
        Reject(() => TallyService.ExtractVoucherNodes("<ENVELOPE/>").ToList());
        string logistics = TallyXmlRequests.LogisticsDocumentsRequest(new DateOnly(2026, 1, 1), new DateOnly(2026, 11, 4), "ZZTEST_<&");
        var logisticsXml = System.Xml.Linq.XDocument.Parse(logistics);
        Assert(logistics.Contains("Export") && !logistics.Contains("Import"));
        Assert(logistics.Contains("BATCHALLOCATIONS.LIST") && logistics.Contains("INVENTORYENTRIESIN.LIST") && logistics.Contains("BASICSHIPDOCUMENTNO"));
        Assert(logistics.Contains("Delivery Note") && logistics.Contains("Receipt Note") && logistics.Contains("Stock Journal") && logistics.Contains("Physical Stock"));
        Assert(logistics.Contains("&gt;= 20260101") && logistics.Contains("&lt;= 20261104"));
        Assert(logisticsXml.Descendants("SVCURRENTCOMPANY").Single().Value == "ZZTEST_<&");
        int transportCalls = 0;
        var delays = new List<TimeSpan>();
        Task Pause(TimeSpan delay, CancellationToken token) { delays.Add(delay); return Task.CompletedTask; }
        int recovered = ApiService.WithTransportRetryAsync<int>(_ => {
            transportCalls++;
            return transportCalls < 3 ? Task.FromException<int>(new HttpRequestException("simulated reset")) : Task.FromResult(42);
        }, CancellationToken.None, Pause).GetAwaiter().GetResult();
        Assert(recovered == 42 && transportCalls == 3);
        Assert(delays.SequenceEqual(new[] {TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(2)}));
        transportCalls = 0;
        Reject(() => ApiService.WithTransportRetryAsync<int>(_ => { transportCalls++; return Task.FromException<int>(new HttpRequestException("persistent reset")); }, CancellationToken.None, Pause).GetAwaiter().GetResult());
        Assert(transportCalls == 3);
        transportCalls = 0;
        Reject(() => ApiService.WithTransportRetryAsync<int>(_ => { transportCalls++; return Task.FromException<int>(new InvalidOperationException("business failure")); }, CancellationToken.None, Pause).GetAwaiter().GetResult());
        Assert(transportCalls == 1);
        using var cancelled = new CancellationTokenSource();
        cancelled.Cancel(); transportCalls = 0;
        Reject(() => ApiService.WithTransportRetryAsync<int>(_ => { transportCalls++; return Task.FromResult(1); }, cancelled.Token, Pause).GetAwaiter().GetResult());
        Assert(transportCalls == 0);
        var original = new TallyConnector.Core.Models.ConnectorConfiguration { InstallationId="same-installation",ConnectorId="same-connector",ApiBaseUrl="https://example.invalid",ProtectedRefreshToken="old-protected-value" };
        var refreshed = new TallyConnector.Core.Models.ConnectorConfiguration { InstallationId=original.InstallationId,ConnectorId=original.ConnectorId,ApiBaseUrl=original.ApiBaseUrl,ProtectedRefreshToken="new-protected-value",AccessTokenExpiresAt=DateTimeOffset.UtcNow.AddMinutes(10) };
        Assert(ApiService.CanReuseRefreshedPairing(original,refreshed));
        Assert(!ApiService.CanReuseRefreshedPairing(original,original));
        refreshed.ConnectorId="different-connector";Assert(!ApiService.CanReuseRefreshedPairing(original,refreshed));refreshed.ConnectorId=original.ConnectorId;
        refreshed.ApiBaseUrl="https://other.invalid";Assert(!ApiService.CanReuseRefreshedPairing(original,refreshed));refreshed.ApiBaseUrl=original.ApiBaseUrl;
        refreshed.AccessTokenExpiresAt=DateTimeOffset.UtcNow.AddSeconds(30);Assert(!ApiService.CanReuseRefreshedPairing(original,refreshed));
        passed += SourceFileVerification.Run();
        Console.WriteLine($"PASS: {passed} incremental/transport/cache checks. Cache fixtures used a temporary directory only; no profile, service, network or database was accessed.");
    }
}
