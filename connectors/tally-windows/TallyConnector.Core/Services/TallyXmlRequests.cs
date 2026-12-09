using System.Globalization;
using System.Text;
using TallyConnector.Core.Models;

namespace TallyConnector.Core.Services;

public static class TallyXmlRequests
{
    private static readonly string[] VoucherFetch =
    [
        "*", // Preserve every exported voucher method, nested allocation and custom field.
        "ISOPTIONAL", "ISCANCELLED", "ISDELETED", "ISINVOICE", "PARTYGSTIN", "CURRENCYNAME",
        "GUID", "ALTERID", "MASTERID",
        "DATE", "EFFECTIVEDATE", "BASICVOUCHERDATE", "BASICINVOICEDATE", "BILLDATE", "REFERENCEDATE",
        "VOUCHERTYPENAME", "VOUCHERNUMBER", "REFERENCE", "PARTYLEDGERNAME", "PARTYNAME",
        "BASICBUYERNAME", "BASICBUYERSTATE", "PLACEOFSUPPLY", "NARRATION", "AMOUNT",
        "ALLLEDGERENTRIES.LIST",
        "ALLLEDGERENTRIES.LIST.LEDGERNAME",
        "ALLLEDGERENTRIES.LIST.ISDEEMEDPOSITIVE",
        "ALLLEDGERENTRIES.LIST.AMOUNT",
        "ALLLEDGERENTRIES.LIST.BILLALLOCATIONS.LIST",
        "ALLLEDGERENTRIES.LIST.BANKALLOCATIONS.LIST",
        "LEDGERENTRIES.LIST.BANKALLOCATIONS.LIST",
        "BANKALLOCATIONS.LIST", "INSTRUMENTNUMBER", "INSTRUMENTDATE",
        "PARTYLEDGERID", "PARTYLEDGERGUID",
        "ALLLEDGERENTRIES.LIST.COSTCENTREALLOCATIONS.LIST",
        "ALLLEDGERENTRIES.LIST.CATEGORYALLOCATIONS.LIST",
        "ALLLEDGERENTRIES.LIST.CATEGORYALLOCATIONS.LIST.COSTCENTREALLOCATIONS.LIST",
        "ALLINVENTORYENTRIES.LIST",
        "ALLINVENTORYENTRIES.LIST.STOCKITEMNAME",
        "ALLINVENTORYENTRIES.LIST.ACTUALQTY",
        "ALLINVENTORYENTRIES.LIST.BILLEDQTY",
        "ALLINVENTORYENTRIES.LIST.RATE",
        "ALLINVENTORYENTRIES.LIST.AMOUNT",
        "BASICSHIPPEDBY", "BASICSHIPDOCUMENTNO", "BASICSHIPVESSELNO",
        "ALLINVENTORYENTRIES.LIST.BATCHALLOCATIONS.LIST",
        "ALLINVENTORYENTRIES.LIST.ACCOUNTINGALLOCATIONS.LIST.CATEGORYALLOCATIONS.LIST.COSTCENTREALLOCATIONS.LIST",
        "INVENTORYENTRIES.LIST.BATCHALLOCATIONS.LIST",
        "INVENTORYENTRIESIN.LIST", "INVENTORYENTRIESOUT.LIST",
    ];

    private static readonly string[] CompanyFetch =
    [
        "NAME", "GUID", "MASTERID", "ALTERID", "COMPANYNUMBER",
        "SVCURRENTCOMPANY", "REMOTECMPNAME", "COMPANYNAME", "CURRENTCOMPANY", "BOOKSFROM", "STARTINGFROM", "ENDINGAT",
    ];

    private static readonly string[] LedgerFetch =
    [
        "*", // All delivered methods and nested collections, including custom fields.
        "NAME", "PARENT", "OPENINGBALANCE", "CLOSINGBALANCE", "CURRENCYNAME", "ISBILLWISEON",
        "GUID", "ALTERID", "MASTERID", "CREATEDDATE", "MODIFYDATE",
        "LEDGERMOBILE", "LEDGERMOBILENO", "LEDGERMOBILENUMBER", "LEDMOBILE", "LEDMOBILENO",
        "MOBILENUMBER", "MOBILE", "PRIMARYMOBILE", "PRIMARYMOBILENO", "PRIMARYMOBILENUMBER",
        "LEDGERPHONE", "LEDGERPHONENO", "LEDPHONE", "LEDPHONENO", "PHONENUMBER", "PHONE",
        "EMAIL", "EMAILID", "LEDGERCONTACT", "CONTACTPERSON",
        "CONTACTDETAILS.LIST", "CONTACTDETAILS.LIST.MOBILE", "CONTACTDETAILS.LIST.PHONE", "CONTACTDETAILS.LIST.EMAIL",
        "ADDRESS", "ADDRESS.LIST", "ADDRESS.LIST.ADDRESS",
    ];
    private static readonly string[] StockFetch = ["*", "NAME", "GUID", "MASTERID", "ALTERID", "PARENT", "BASEUNITS", "ADDITIONALUNITS", "CONVERSION", "DENOMINATOR", "OPENINGBALANCE", "OPENINGVALUE", "OPENINGRATE", "CLOSINGBALANCE", "CLOSINGVALUE", "CLOSINGRATE", "BATCHALLOCATIONS.LIST", "GSTDETAILS.LIST", "HSNDETAILS.LIST", "FULLPRICELIST.LIST", "STANDARDPRICELIST.LIST", "STANDARDCOSTLIST.LIST"];

    public static TallySyncPlan BuildSyncPlan(SyncState state, int historyFinancialYears, DateOnly? booksFrom = null, DateOnly? lastEntry = null)
    {
        DateOnly today = DateOnly.FromDateTime(DateTime.Today);
        DateOnly historyStart = InitialHistoryStart(today, historyFinancialYears);
        // Restored books can start later than the configured history window and
        // contain entries after the PC date. Use actual source dates for reads;
        // never change Tally/Windows dates or treat capture time as source time.
        if (booksFrom.HasValue && booksFrom.Value > historyStart) historyStart = booksFrom.Value;
        DateOnly through = lastEntry.HasValue && lastEntry.Value > today ? lastEntry.Value : today;
        if (historyStart > through) throw new InvalidOperationException("Company books start after the available source date.");
        DateOnly currentFinancialYearStart = StartOfFinancialYear(today);
        if (historyStart > currentFinancialYearStart) currentFinancialYearStart = historyStart;
        if (!state.InitialHistoryComplete)
        {
            DateOnly from = state.NextHistoryFrom ?? historyStart;
            if (from < historyStart)
            {
                from = historyStart;
            }
            else if (!state.NextHistoryFrom.HasValue)
            {
                from = StartOfFinancialYear(from);
            }

            if (from > through)
            {
                from = through;
            }

            DateOnly to = EndOfHistoricalBatch(from, through, state.HistoryBatchMonths);
            bool completesInitialHistory = to >= through;
            return new TallySyncPlan
            {
                VoucherFrom = from,
                VoucherTo = to,
                FlowReportFrom = from,
                FlowReportTo = to,
                SnapshotFrom = historyStart,
                SnapshotTo = through,
                AsOf = through,
                PublicationMode = "merge-window",
                HistoryCoveredFrom = completesInitialHistory ? historyStart : null,
                NextHistoryFrom = completesInitialHistory ? null : to.AddDays(1),
                InitialHistoryCompleteAfterUpload = completesInitialHistory,
            };
        }

        return new TallySyncPlan
        {
            VoucherFrom = currentFinancialYearStart,
            VoucherTo = through,
            FlowReportFrom = currentFinancialYearStart,
            FlowReportTo = through,
            SnapshotFrom = historyStart,
            SnapshotTo = through,
            AsOf = through,
            PublicationMode = "merge-window",
            HistoryCoveredFrom = historyStart,
            NextHistoryFrom = null,
            InitialHistoryCompleteAfterUpload = true,
        };
    }

    public static IEnumerable<(DateOnly From, DateOnly To)> MonthRanges(DateOnly from, DateOnly to)
    {
        DateOnly cursor = new(from.Year, from.Month, 1);
        while (cursor <= to)
        {
            DateOnly rangeFrom = cursor == new DateOnly(from.Year, from.Month, 1) ? from : cursor;
            DateOnly rangeTo = new DateOnly(cursor.Year, cursor.Month, DateTime.DaysInMonth(cursor.Year, cursor.Month));
            if (rangeTo > to)
            {
                rangeTo = to;
            }

            yield return (rangeFrom, rangeTo);
            cursor = cursor.AddMonths(1);
        }
    }

    private static DateOnly EndOfHistoricalBatch(DateOnly from, DateOnly maxTo, int? batchMonths)
    {
        int normalizedBatchMonths = NormalizeHistoryBatchMonths(batchMonths);
        if (normalizedBatchMonths > 0)
        {
            DateOnly rangeEnd = from.AddMonths(normalizedBatchMonths).AddDays(-1);
            return rangeEnd > maxTo ? maxTo : rangeEnd;
        }

        int financialYearEnd = from.Month >= 4 ? from.Year + 1 : from.Year;
        DateOnly candidate = new(financialYearEnd, 3, 31);
        return candidate > maxTo ? maxTo : candidate;
    }

    private static int NormalizeHistoryBatchMonths(int? value) =>
        value switch
        {
            1 => 1,
            3 => 3,
            _ => 0,
        };

    public static DateOnly InitialHistoryStart(DateOnly today, int historyFinancialYears) =>
        StartOfFinancialYear(today).AddYears(-(ConnectorMetadata.NormalizeHistoryFinancialYears(historyFinancialYears) - 1));

    private static DateOnly StartOfFinancialYear(DateOnly value) =>
        value.Month >= 4
            ? new DateOnly(value.Year, 4, 1)
            : new DateOnly(value.Year - 1, 4, 1);

    public static string CompaniesRequest() =>
        CollectionRequest("GISCompanies", "Company", CompanyFetch, null, null, null);

    public static string AllVouchersRequest(DateOnly from, DateOnly to, string company) =>
        WindowCollectionRequest("GISAllVouchers","Voucher",VoucherFetch,from,to,company,VoucherDateFilter(from,to));

    public static string VoucherAlterationProbe(DateOnly from, DateOnly to, string company) =>
        CollectionRequest("GISVoucherAlterations", "Voucher", ["GUID", "MASTERID", "ALTERID"], from, to, company,
            "<FILTER>GISVoucherDateFilter</FILTER>",
            $"<SYSTEM TYPE=\"Formulae\" NAME=\"GISVoucherDateFilter\">{VoucherDateFilter(from,to)}</SYSTEM>");

    public static string IncrementalVouchersRequest(DateOnly from, DateOnly to, string company, string after, string through)
    {
        foreach (string id in new[] { after, through })
            if (id.Length == 0 || id.Length > 30 || id.Any(c => c < '0' || c > '9')) throw new ArgumentException("Invalid alteration checkpoint.");
        return WindowCollectionRequest("GISChangedVouchers", "Voucher", VoucherFetch, from, to, company,
            $"{VoucherDateFilter(from,to)} AND $AlterID &gt; {after} AND $AlterID &lt;= {through}");
    }

    public static string LedgersRequest(DateOnly from, DateOnly to, string company) =>
        CollectionRequest(
            "GISLedgers",
            "Ledger",
            LedgerFetch,
            from,
            to,
            company);

    public static string MasterProbeRequest(string type, DateOnly from, DateOnly to, string company)
    {
        if (!new[] {"StockItem", "Ledger", "Group"}.Contains(type)) throw new ArgumentException("Unsupported master type.");
        return CollectionRequest("GISMasterProbe" + type, type, ["GUID", "MASTERID", "ALTERID"], from, to, company);
    }

    public static string MasterWindowRequest(string type, DateOnly from, DateOnly to, string company, string after, string through)
    {
        if (!new[] {"StockItem", "Ledger", "Group"}.Contains(type)) throw new ArgumentException("Unsupported master type.");
        foreach (string id in new[] {after, through})
            if (id.Length == 0 || id.Length > 30 || id.Any(c => c < '0' || c > '9')) throw new ArgumentException("Invalid master boundary.");
        string[] fields = type == "StockItem" ? StockFetch : type == "Ledger" ? LedgerFetch : ["*", "NAME", "PARENT", "OPENINGBALANCE", "CLOSINGBALANCE", "GUID", "MASTERID", "ALTERID"];
        return WindowCollectionRequest("GISMasterWindow" + type, type, fields, from, to, company,
            $"$AlterID &gt; {after} AND $AlterID &lt;= {through}");
    }

    private static string WindowCollectionRequest(string output, string type, string[] fields, DateOnly from, DateOnly to, string company, string filter)
    {
        string filterName = output + "Filter";
        // Fetch from native objects. Re-fetching a thin Source Collection loses
        // nested ledger/inventory/batch methods even when every GUID matches.
        // Keep bounded identity filters, but never trade source completeness for speed.
        return "<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>" + output + "</ID></HEADER><BODY><DESC><STATICVARIABLES>" +
            StaticVariables(from,to,company) + "</STATICVARIABLES><TDL><TDLMESSAGE>" +
            $"<COLLECTION NAME=\"{output}\" ISMODIFY=\"No\" ISINITIALIZE=\"Yes\"><TYPE>{type}</TYPE><FETCH>{string.Join(',',fields)}</FETCH><FILTER>{filterName}</FILTER></COLLECTION>" +
            $"<SYSTEM TYPE=\"Formulae\" NAME=\"{filterName}\">{filter}</SYSTEM>" +
            "</TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>";
    }

    // Refresh from the company's books-start date on every cycle: older quotations can be altered.
    // Sales documents remain read-only source records, separate from CRM approval workflows.
    public static string SalesDocumentsRequest(DateOnly from, DateOnly to, string company) =>
        WindowCollectionRequest("GISSalesDocuments", "Voucher", VoucherFetch, from, to, company,
            VoucherDateFilter(from,to) + " AND (" +
            "$VoucherTypeName = &quot;Sales Quotation&quot; OR $VoucherTypeName = &quot;Quotation1&quot; OR " +
            "$VoucherTypeName = &quot;Quotation&quot; OR $VoucherTypeName = &quot;Enquiry&quot; OR " +
            "$VoucherTypeName = &quot;Inquiry&quot; OR ($VoucherTypeName = &quot;Sales Order&quot; AND $IsOptional)" +
            ")");

    public static string SalesOrdersRequest(DateOnly from, DateOnly to, string company) =>
        OrderDocumentsRequest("GISSalesOrders", "Sales Order", from, to, company);

    public static string PurchaseOrdersRequest(DateOnly from, DateOnly to, string company) =>
        OrderDocumentsRequest("GISPurchaseOrders", "Purchase Order", from, to, company);

    // A full books-start snapshot each cycle also refreshes unchanged historical movements.
    // No stock balance is inferred from this movement collection.
    public static string LogisticsDocumentsRequest(DateOnly from, DateOnly to, string company) =>
        WindowCollectionRequest("GISLogisticsDocuments", "Voucher", VoucherFetch, from, to, company,
            VoucherDateFilter(from,to) + " AND (" +
            "$VoucherTypeName = &quot;Delivery Note&quot; OR $VoucherTypeName = &quot;Receipt Note&quot; OR " +
            "$VoucherTypeName = &quot;Stock Journal&quot; OR $VoucherTypeName = &quot;Physical Stock&quot; OR " +
            "$VoucherTypeName = &quot;Rejections In&quot; OR $VoucherTypeName = &quot;Rejections Out&quot; OR " +
            "$VoucherTypeName = &quot;Material In&quot; OR $VoucherTypeName = &quot;Material Out&quot;)");

    // Filter exported transaction dates directly. A native SVToDate can be
    // empty in restored/educational books and silently discard an entire month.
    // Numeric calendar components preserve the exact requested bounds without
    // changing the source period, source dates or Tally licensing/settings.
    private static string VoucherDateFilter(DateOnly from, DateOnly to)
    {
        if (from > to) throw new ArgumentException("Invalid voucher date range.");
        const string calendarDate = "(($$YearOfDate:$Date) * 10000 + ($$MonthOfDate:$Date) * 100 + ($$DayOfDate:$Date))";
        return $"{calendarDate} &gt;= {Ymd(from)} AND {calendarDate} &lt;= {Ymd(to)}";
    }

    private static string OrderDocumentsRequest(string collection, string voucherType, DateOnly from, DateOnly to, string company) =>
        WindowCollectionRequest(collection, "Voucher", VoucherFetch, from, to, company,
            $"{VoucherDateFilter(from,to)} AND $VoucherTypeName = &quot;{voucherType}&quot;");

    public static string GroupsRequest(DateOnly from, DateOnly to, string company) =>
        CollectionRequest(
            "GISGroups",
            "Group",
            ["*", "NAME", "PARENT", "OPENINGBALANCE", "CLOSINGBALANCE", "GUID", "ALTERID", "MASTERID", "CREATEDDATE", "MODIFYDATE"],
            from,
            to,
            company);

    public static string StockRequest(DateOnly from, DateOnly to, string company) =>
        CollectionRequest(
            "GISStock",
            "StockItem",
            StockFetch,
            from,
            to,
            company);

    // Export-only collections. No import/create/alter request is sent to Tally.
    public static IEnumerable<(string Field, string Request)> VisibilityMasterRequests(DateOnly from, DateOnly to, string company)
    {
        (string Field, string Type)[] masters =
        [
            ("companiesXml", "Company"), ("stockGroupsXml", "StockGroup"),
            ("stockCategoriesXml", "StockCategory"), ("unitsXml", "Unit"),
            ("godownsXml", "Godown"), ("priceLevelsXml", "PriceLevel"),
            ("costCentresXml", "CostCentre"), ("voucherTypesXml", "VoucherType"),
        ];
        foreach ((string field, string type) in masters)
        {
            // Price levels belong to the selected Company; PriceLevel is not
            // a standalone Tally object type and can open a fatal native dialog.
            string objectType = field == "priceLevelsXml" ? "Price Level : Company" : type;
            string childOf = field == "priceLevelsXml" ? "<CHILDOF>##SVCurrentCompany</CHILDOF>" : "";
            yield return (field, CollectionRequest("GISVisibility" + type, objectType, ["*"], from, to, company, childOf));
        }
    }

    public static string CashBankControlRequest(DateOnly from, DateOnly to, string company) =>
        CollectionRequest(
            "GISCashBankControl",
            "Ledger",
            ["NAME", "PARENT", "CLOSINGBALANCE"],
            from,
            to,
            company,
            "<FILTER>GISCashBankFilter</FILTER>",
            "<SYSTEM TYPE=\"Formulae\" NAME=\"GISCashBankFilter\">$$IsLedOfGrp:$Name:$$GroupBank OR $$IsLedOfGrp:$Name:$$GroupCash</SYSTEM>");

    public static string SalesRegisterRequest(DateOnly from, DateOnly to, string company) =>
        ReportEnvelope("Sales Register", from, to, company, explode: true);

    public static string PurchaseRegisterRequest(DateOnly from, DateOnly to, string company) =>
        ReportEnvelope("Purchase Register", from, to, company, explode: true);

    public static string DayBookControlRequest(DateOnly from, DateOnly to, string company) =>
        ReportEnvelope("Day Book", from, to, company, explode: true);

    public static string TrialBalanceRequest(DateOnly from, DateOnly to, string company) =>
        ReportEnvelope("Trial Balance", from, to, company);

    public static string StockSummaryRequest(DateOnly from, DateOnly to, string company) =>
        ReportEnvelope("Stock Summary", from, to, company);

    public static string ReportEnvelope(string reportId, DateOnly from, DateOnly to, string company, bool explode = false)
    {
        StringBuilder builder = new();
        builder.Append("<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Data</TYPE><ID>");
        builder.Append(reportId);
        builder.Append("</ID></HEADER><BODY><DESC><STATICVARIABLES>");
        builder.Append(StaticVariables(from, to, company));
        if (explode)
        {
            builder.Append("<EXPLODEFLAG>Yes</EXPLODEFLAG>");
        }

        builder.Append("</STATICVARIABLES></DESC></BODY></ENVELOPE>");
        return builder.ToString();
    }

    private static string CollectionRequest(
        string id,
        string type,
        IEnumerable<string> fetchFields,
        DateOnly? from,
        DateOnly? to,
        string? company,
        string filterXml = "",
        string systemXml = "")
    {
        StringBuilder builder = new();
        builder.Append("<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>");
        builder.Append(id);
        builder.Append("</ID></HEADER><BODY><DESC><STATICVARIABLES>");
        builder.Append(StaticVariables(from, to, company));
        builder.Append("</STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION NAME=\"");
        builder.Append(id);
        builder.Append("\" ISMODIFY=\"No\" ISINITIALIZE=\"Yes\"><TYPE>");
        builder.Append(type);
        builder.Append("</TYPE>");
        builder.Append(filterXml);
        builder.Append("<FETCH>");
        builder.Append(string.Join(",", fetchFields));
        builder.Append("</FETCH></COLLECTION>");
        builder.Append(systemXml);
        builder.Append("</TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>");
        return builder.ToString();
    }

    private static string StaticVariables(DateOnly? from, DateOnly? to, string? company)
    {
        StringBuilder builder = new();
        builder.Append("<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>");
        if (from.HasValue && to.HasValue)
        {
            builder.Append("<SVFROMDATE TYPE=\"Date\">");
            builder.Append(Ymd(from.Value));
            builder.Append("</SVFROMDATE><SVTODATE TYPE=\"Date\">");
            builder.Append(Ymd(to.Value));
            builder.Append("</SVTODATE>");
        }

        if (!string.IsNullOrWhiteSpace(company))
        {
            builder.Append("<SVCURRENTCOMPANY>");
            builder.Append(XmlEscape(company));
            builder.Append("</SVCURRENTCOMPANY>");
        }

        return builder.ToString();
    }

    private static string XmlEscape(string value) =>
        value
            .Replace("&", "&amp;", StringComparison.Ordinal)
            .Replace("<", "&lt;", StringComparison.Ordinal)
            .Replace(">", "&gt;", StringComparison.Ordinal)
            .Replace("\"", "&quot;", StringComparison.Ordinal)
            .Replace("'", "&apos;", StringComparison.Ordinal);

    private static string Ymd(DateOnly value) =>
        value.ToString("yyyyMMdd", CultureInfo.InvariantCulture);
}
