using System.Text;

namespace TallyConnector.Core.Services;

// Only the current native response and one record remain in memory. The XML
// envelope and record separators match JoinCollectionNodes byte for byte.
public sealed class TallyVoucherSpool : IAsyncDisposable
{
    private readonly string temporary;
    private readonly string completed;
    private StreamWriter? writer;
    public int Count { get; private set; }

    public TallyVoucherSpool(string directory)
    {
        Directory.CreateDirectory(directory);
        temporary = Path.Combine(directory, "vouchers-" + Guid.NewGuid().ToString("N") + ".partial");
        completed = Path.Combine(directory, "date-vouchers.xml");
        Open();
    }
    private void Open()
    {
        writer = new StreamWriter(new FileStream(temporary, FileMode.Create, FileAccess.Write, FileShare.None, 65536, true), new UTF8Encoding(false), 65536);
        writer.Write(TallyService.CollectionPrefix);
        Count = 0;
    }
    public async Task AppendAsync(string record, CancellationToken token)
    {
        if (writer is null) throw new InvalidOperationException("Voucher export is already complete.");
        if (Count > 0) await writer.WriteAsync("\n".AsMemory(), token);
        await writer.WriteAsync(record.AsMemory(), token);
        Count = checked(Count + 1);
    }
    public async Task ResetAsync()
    {
        if (writer is not null) await writer.DisposeAsync();
        Open();
    }
    public async Task<string> CompleteAsync(CancellationToken token)
    {
        if (writer is null) throw new InvalidOperationException("Voucher export is already complete.");
        await writer.WriteAsync(TallyService.CollectionSuffix.AsMemory(), token);
        await writer.DisposeAsync();
        writer = null;
        token.ThrowIfCancellationRequested();
        File.Move(temporary, completed, true);
        return completed;
    }
    public async ValueTask DisposeAsync()
    {
        if (writer is not null) await writer.DisposeAsync();
        // An interrupted partial export never replaces the prior completed source.
        if (File.Exists(temporary)) File.Delete(temporary);
    }
}
