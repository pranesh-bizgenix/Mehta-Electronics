using System.Numerics;
using System.Xml;
using System.Xml.Linq;
using System.Text.RegularExpressions;

namespace TallyConnector.Core.Services;

// Pure validation: no Tally writes, IO, HTTP or database connections.
public static class VoucherIncremental
{
    private static readonly Regex InvalidSourceCharacters = new(@"&#(?:0*[0-8]|0*11|0*12|0*1[4-9]|0*2[0-9]|0*3[01]|[xX](?:0*[0-8bBcCeEfF]|0*1[0-9a-fA-F]));|[\u0000-\u0008\u000b\u000c\u000e-\u001f]", RegexOptions.Compiled);

    // Boundary scanning replaces illegal characters with equal-width spaces so
    // XmlReader's line positions still slice the untouched original source.
    public static string ParsingView(string xml, bool preservePositions = false) =>
        InvalidSourceCharacters.Replace(xml, match => preservePositions ? new string(' ', match.Length) : "");

    public static Dictionary<string, BigInteger> Identities(string xml, string tag = "VOUCHER")
    {
        if (!new[] {"VOUCHER", "STOCKITEM", "LEDGER", "GROUP"}.Contains(tag)) throw new ArgumentException("Unsupported source collection.");
        // Tally can omit the UDF prefix declaration and emit XML 1.0 control
        // references. Supply parsing context only; never rewrite retained XML.
        string parseView = ParsingView(xml);
        XmlNamespaceManager namespaces = new(new NameTable());
        namespaces.AddNamespace("UDF", "TallyUDF");
        XmlParserContext context = new(null, namespaces, null, XmlSpace.None);
        using StringReader input = new(parseView);
        using XmlReader reader = XmlReader.Create(input, new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null }, context);
        XDocument document = XDocument.Load(reader);
        if (document.Root?.Name.LocalName != "ENVELOPE" || !document.Descendants("COLLECTION").Any() || document.Descendants("LINEERROR").Any())
            throw new InvalidOperationException("A complete voucher collection is required for an alteration checkpoint.");
        Dictionary<string, BigInteger> result = new(StringComparer.Ordinal);
        // CMPINFO also contains a numeric VOUCHER counter; it is not a document.
        foreach (XElement voucher in document.Descendants("COLLECTION").Elements(tag))
        {
            string guid = voucher.Element("GUID")?.Value.Trim() ?? "";
            string master = voucher.Element("MASTERID")?.Value.Trim() ?? "";
            string identity = guid.Length > 0 ? "guid:" + guid : master.Length > 0 ? "master:" + master : "";
            string alter = voucher.Element("ALTERID")?.Value.Trim() ?? "";
            if (identity.Length == 0 || alter.Length == 0 || alter.Length > 30 || alter.Any(c => c < '0' || c > '9') || !BigInteger.TryParse(alter, out BigInteger id) || id <= 0 || !result.TryAdd(identity, id))
                throw new InvalidOperationException("Stable voucher IDs and valid unique alteration IDs are required; use the date-window fallback.");
        }
        return result;
    }

    public static string UpperBound(Dictionary<string, BigInteger> source) => source.Count == 0 ? "0" : source.Values.Max().ToString(System.Globalization.CultureInfo.InvariantCulture);

    public static IEnumerable<(string After, string Through)> Windows(Dictionary<string, BigInteger> source, string after, string through, int maximumRecords = 500)
    {
        if (maximumRecords < 1 || maximumRecords > 1000) throw new ArgumentOutOfRangeException(nameof(maximumRecords));
        BigInteger lower = BigInteger.Parse(after), upper = BigInteger.Parse(through);
        if (lower < 0 || upper < lower) throw new ArgumentException("Invalid alteration window.");
        int count = 0; BigInteger boundary = lower;
        // Equal alteration IDs stay together; splitting them would lose rows.
        foreach (var group in source.Values.Where(id => id > lower && id <= upper).GroupBy(id => id).OrderBy(group => group.Key))
        {
            int records = group.Count();
            if (count > 0 && count + records > maximumRecords)
            {
                yield return (lower.ToString(), boundary.ToString());
                lower = boundary; count = 0;
            }
            count += records; boundary = group.Key;
        }
        if (count > 0) yield return (lower.ToString(), upper.ToString());
    }

    public static void Validate(string xml, Dictionary<string, BigInteger> probe, string after, string through, string tag = "VOUCHER")
    {
        BigInteger lower = BigInteger.Parse(after), upper = BigInteger.Parse(through);
        var expected = probe.Where(row => row.Value > lower && row.Value <= upper).ToDictionary(row => row.Key, row => row.Value, StringComparer.Ordinal);
        var actual = Identities(xml, tag);
        if (actual.Count != expected.Count || actual.Any(row => !expected.TryGetValue(row.Key, out BigInteger id) || id != row.Value))
            throw new InvalidOperationException("Voucher identities changed during extraction or the alteration filter was not honoured; use the date-window fallback.");
    }
}
