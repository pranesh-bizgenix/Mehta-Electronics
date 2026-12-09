using System.Numerics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace TallyConnector.Core.Services;

// One recoverable extraction in the existing profile queue. This is not an
// upload receipt or a sync checkpoint, and never advances either of them.
public static class TallyCaptureCache
{
    private sealed record Receipt(string Key, string Hash, int Count);
    public static string Key(string scope, Dictionary<string, BigInteger> probe) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(scope + "\n" + string.Join('\n', probe.OrderBy(p => p.Key, StringComparer.Ordinal).Select(p => p.Key + ":" + p.Value.ToString(System.Globalization.CultureInfo.InvariantCulture))))));

    public static async Task<string?> ReadAsync(string directory, string key, int count, CancellationToken token)
    {
        string? file = await ReadFileAsync(directory, key, count, token);
        return file is null ? null : await File.ReadAllTextAsync(file, token);
    }

    public static async Task<string?> ReadFileAsync(string directory, string key, int count, CancellationToken token)
    {
        string file = Path.Combine(directory, "vouchers.xml"), receipt = Path.Combine(directory, "vouchers.json");
        try
        {
            if (!File.Exists(file) || !File.Exists(receipt)) return null;
            var saved = JsonSerializer.Deserialize<Receipt>(await File.ReadAllTextAsync(receipt, token));
            if (saved is null || saved.Key != key || saved.Count != count || new FileInfo(file).Length > 2L * 1024 * 1024 * 1024) return null;
            await using (var stream = File.OpenRead(file))
                if (Convert.ToHexString(await SHA256.HashDataAsync(stream, token)) != saved.Hash) return null;
            return file;
        }
        catch (IOException) { return null; }
        catch (JsonException) { return null; }
    }

    public static async Task SaveAsync(string directory, string key, string xml, int count, CancellationToken token)
    {
        Directory.CreateDirectory(directory);
        string file = Path.Combine(directory, "vouchers.xml"), receipt = Path.Combine(directory, "vouchers.json");
        await File.WriteAllTextAsync(file + ".tmp", xml, new UTF8Encoding(false), token);
        string hash;
        await using (var stream = File.OpenRead(file + ".tmp")) hash = Convert.ToHexString(await SHA256.HashDataAsync(stream, token));
        File.Move(file + ".tmp", file, true);
        await File.WriteAllTextAsync(receipt + ".tmp", JsonSerializer.Serialize(new Receipt(key, hash, count)), token);
        File.Move(receipt + ".tmp", receipt, true);
    }

    public static async Task SaveFileAsync(string directory, string key, string source, int count, CancellationToken token)
    {
        Directory.CreateDirectory(directory);
        string file = Path.Combine(directory, "vouchers.xml"), receipt = Path.Combine(directory, "vouchers.json");
        string hash;
        await using (var stream = File.OpenRead(source)) hash = Convert.ToHexString(await SHA256.HashDataAsync(stream, token));
        if (!Path.GetFullPath(source).Equals(Path.GetFullPath(file), StringComparison.OrdinalIgnoreCase)) File.Move(source, file, true);
        await File.WriteAllTextAsync(receipt + ".tmp", JsonSerializer.Serialize(new Receipt(key, hash, count)), token);
        File.Move(receipt + ".tmp", receipt, true);
    }
}
