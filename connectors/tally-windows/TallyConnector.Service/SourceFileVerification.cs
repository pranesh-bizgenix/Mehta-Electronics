using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using TallyConnector.Core.Models;
using TallyConnector.Core.Services;

namespace TallyConnector.Service;

internal static class SourceFileVerification
{
    public static int Run()
    {
        int passed = 0;
        void Check(bool valid) { if (!valid) throw new InvalidOperationException("Source-file verification failed."); passed++; }
        string root = Path.Combine(Path.GetTempPath(), "ZZTEST_tally_spool_" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try
        {
            async Task Verify()
            {
                string[] nodes = ["<VOUCHER NAME=\"&amp;\"><GUID>a</GUID><UDF:TEXT>Hindi \u0939\u093f\u0902\u0926\u0940</UDF:TEXT></VOUCHER>", "<VOUCHER><GUID>b</GUID><NOTE><![CDATA[a < b]]></NOTE></VOUCHER>"];
                string completed;
                await using (var spool = new TallyVoucherSpool(root))
                {
                    foreach (string node in nodes) await spool.AppendAsync(node, CancellationToken.None);
                    Check(spool.Count == 2);
                    completed = await spool.CompleteAsync(CancellationToken.None);
                    Check(await File.ReadAllTextAsync(completed) == TallyService.JoinCollectionNodes(nodes));
                    Check(!(await File.ReadAllBytesAsync(completed)).Take(3).SequenceEqual(new byte[] {239,187,191}));
                }
                string prior = await File.ReadAllTextAsync(completed);
                await using (var interrupted = new TallyVoucherSpool(root))
                {
                    await interrupted.AppendAsync(nodes[0], CancellationToken.None);
                }
                Check(await File.ReadAllTextAsync(completed) == prior);
                await using (var reset = new TallyVoucherSpool(root))
                {
                    await reset.AppendAsync(nodes[0], CancellationToken.None);
                    await reset.ResetAsync();
                    Check(reset.Count == 0);
                    completed = await reset.CompleteAsync(CancellationToken.None);
                    Check(await File.ReadAllTextAsync(completed) == TallyService.JoinCollectionNodes([]));
                }
                await TallyCaptureCache.SaveFileAsync(root, "scope-one", completed, 0, CancellationToken.None);
                string? cached = await TallyCaptureCache.ReadFileAsync(root, "scope-one", 0, CancellationToken.None);
                Check(cached is not null && File.Exists(cached));
                Check(await TallyCaptureCache.ReadFileAsync(root, "other-scope", 0, CancellationToken.None) is null);
                Check(await TallyCaptureCache.ReadFileAsync(root, "scope-one", 1, CancellationToken.None) is null);
                await File.AppendAllTextAsync(cached!, "corrupt");
                Check(await TallyCaptureCache.ReadFileAsync(root, "scope-one", 0, CancellationToken.None) is null);
                string repeated = "<VOUCHER><GUID>fixture</GUID><NOTE>" + new string('x', 1024) + "</NOTE></VOUCHER>";
                long before = GC.GetTotalAllocatedBytes(true);
                await using (var large = new TallyVoucherSpool(root))
                {
                    for (int index = 0; index < 20000; index++) await large.AppendAsync(repeated, CancellationToken.None);
                    completed = await large.CompleteAsync(CancellationToken.None);
                    Check(large.Count == 20000);
                }
                Check(GC.GetTotalAllocatedBytes(true) - before < 8 * 1024 * 1024);
                Check(new FileInfo(completed).Length > 20 * 1024 * 1024);
                string copy = Path.Combine(root, "queued.xml");
                await QueueService.CopySourceFileAsync(completed, copy, CancellationToken.None);
                await using (var a = File.OpenRead(completed))
                await using (var b = File.OpenRead(copy))
                    Check((await SHA256.HashDataAsync(a)).SequenceEqual(await SHA256.HashDataAsync(b)));
                bool rejected = false;
                try { await QueueService.CopySourceFileAsync(completed, completed, CancellationToken.None); } catch (InvalidOperationException) { rejected = true; }
                Check(rejected && File.Exists(completed));
                var package = new PendingSyncPackage { SourceFiles = new() { ["vouchersXml"] = completed }, FieldNames = ["vouchersXml"] };
                string json = JsonSerializer.Serialize(package);
                Check(!json.Contains(completed) && !json.Contains("SourceFiles"));
                Check(Directory.GetFiles(root, "*.partial").Length == 0);
            }
            Verify().GetAwaiter().GetResult();
        }
        finally { Directory.Delete(root, true); }
        return passed;
    }
}
