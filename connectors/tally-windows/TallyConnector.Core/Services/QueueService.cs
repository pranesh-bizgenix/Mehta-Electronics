using System.Text.Json;
using System.Text;
using TallyConnector.Core.Models;

namespace TallyConnector.Core.Services;

public sealed class QueueService
{
    private static readonly Encoding FileEncoding = new UTF8Encoding(encoderShouldEmitUTF8Identifier: false);
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        WriteIndented = true,
    };

    public async Task EnqueueAsync(PendingSyncPackage package, CancellationToken cancellationToken)
    {
        ConnectorPaths.EnsureDirectories();
        if (package.CreatedAt == default)
        {
            package.CreatedAt = DateTimeOffset.UtcNow;
        }

        package.NextAttemptAt ??= DateTimeOffset.UtcNow;
        await MaterializeFieldFilesAsync(package, cancellationToken);

        string path = ConnectorPaths.QueuePackageFile(package.PackageId);
        string tempPath = $"{path}.tmp";
        await using (FileStream stream = File.Create(tempPath))
        {
            await JsonSerializer.SerializeAsync(stream, package, JsonOptions, cancellationToken);
        }

        File.Move(tempPath, path, overwrite: true);
    }

    public async Task<IReadOnlyList<PendingSyncPackage>> GetDuePackagesAsync(DateTimeOffset now, CancellationToken cancellationToken)
    {
        ConnectorPaths.EnsureDirectories();
        List<PendingSyncPackage> packages = [];
        foreach (string file in Directory.EnumerateFiles(ConnectorPaths.QueueDirectory, "*.json", SearchOption.TopDirectoryOnly))
        {
            await using FileStream stream = File.OpenRead(file);
            PendingSyncPackage? package = await JsonSerializer.DeserializeAsync<PendingSyncPackage>(stream, JsonOptions, cancellationToken);
            if (package is null)
            {
                continue;
            }

            if ((package.NextAttemptAt ?? package.CreatedAt) <= now)
            {
                packages.Add(package);
            }
        }

        return packages
            .OrderBy(package => package.NextAttemptAt ?? package.CreatedAt)
            .ThenBy(package => package.CreatedAt)
            .ToList();
    }

    public async Task<IReadOnlyList<PendingSyncPackage>> GetAllPendingAsync(CancellationToken cancellationToken)
    {
        ConnectorPaths.EnsureDirectories();
        List<PendingSyncPackage> packages = [];
        foreach (string file in Directory.EnumerateFiles(ConnectorPaths.QueueDirectory, "*.json", SearchOption.TopDirectoryOnly))
        {
            await using FileStream stream = File.OpenRead(file);
            PendingSyncPackage? package = await JsonSerializer.DeserializeAsync<PendingSyncPackage>(stream, JsonOptions, cancellationToken);
            if (package is not null)
            {
                packages.Add(package);
            }
        }

        return packages
            .OrderBy(package => package.NextAttemptAt ?? package.CreatedAt)
            .ThenBy(package => package.CreatedAt)
            .ToList();
    }

    public async Task<int> DeleteLegacyOversizedPackagesAsync(CancellationToken cancellationToken)
    {
        ConnectorPaths.EnsureDirectories();
        int deleted = 0;
        foreach (string file in Directory.EnumerateFiles(ConnectorPaths.QueueDirectory, "*.json", SearchOption.TopDirectoryOnly))
        {
            PendingSyncPackage? package;
            await using (FileStream stream = File.OpenRead(file))
            {
                package = await JsonSerializer.DeserializeAsync<PendingSyncPackage>(stream, JsonOptions, cancellationToken);
            }

            if (package is null)
            {
                continue;
            }

            bool oversized = package.LastError?.Contains("300 MB", StringComparison.OrdinalIgnoreCase) == true
                || package.LastError?.Contains("10,000 chunk session safety budget", StringComparison.OrdinalIgnoreCase) == true;
            bool legacy = package.AsOf == default
                && package.HistoryCoveredFrom is null
                && package.NextHistoryFrom is null
                && !package.InitialHistoryCompleteAfterUpload;
            if (!oversized || !legacy)
            {
                continue;
            }

            await DeletePackageAsync(package.PackageId, cancellationToken);
            deleted += 1;
        }

        return deleted;
    }

    public Task<int> CountPendingAsync(CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        ConnectorPaths.EnsureDirectories();
        int count = Directory.EnumerateFiles(ConnectorPaths.QueueDirectory, "*.json", SearchOption.TopDirectoryOnly).Count();
        return Task.FromResult(count);
    }

    public Task MarkSucceededAsync(string packageId, CancellationToken cancellationToken)
    {
        return DeletePackageAsync(packageId, cancellationToken);
    }

    // Progress is not a transport failure. Preserve attempt history and every
    // source/checkpoint field; use the existing worker's one-minute cadence.
    public static void ScheduleIndexingRetry(PendingSyncPackage package, DateTimeOffset now)
    {
        package.NextAttemptAt = now.AddMinutes(1);
        package.LastError = null;
    }

    public Task MarkFailedAsync(PendingSyncPackage package, string error, CancellationToken cancellationToken, TimeSpan? retryDelay = null)
    {
        cancellationToken.ThrowIfCancellationRequested();
        ScheduleFailureRetry(package, error, DateTimeOffset.UtcNow, retryDelay);
        return EnqueueAsync(package, cancellationToken);
    }

    public static void ScheduleFailureRetry(PendingSyncPackage package, string error, DateTimeOffset now, TimeSpan? retryDelay = null)
    {
        if (retryDelay <= TimeSpan.Zero) throw new ArgumentOutOfRangeException(nameof(retryDelay));
        package.AttemptCount += 1;
        package.LastError = error;
        package.NextAttemptAt = now.Add(retryDelay ?? ComputeRetryDelay(package.AttemptCount));
    }

    private static string PackagePath(string packageId) =>
        ConnectorPaths.QueuePackageFile(packageId);

    private static Task DeletePackageAsync(string packageId, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        string path = PackagePath(packageId);
        if (File.Exists(path))
        {
            File.Delete(path);
        }

        string packageDirectory = ConnectorPaths.QueuePackageDirectory(packageId);
        if (Directory.Exists(packageDirectory))
        {
            Directory.Delete(packageDirectory, recursive: true);
        }

        return Task.CompletedTask;
    }

    private static async Task MaterializeFieldFilesAsync(PendingSyncPackage package, CancellationToken cancellationToken)
    {
        if (package.Fields.Count == 0 && package.SourceFiles.Count == 0)
        {
            return;
        }

        string packageDirectory = ConnectorPaths.QueuePackageDirectory(package.PackageId);
        Directory.CreateDirectory(packageDirectory);
        List<string> fieldNames = new(package.FieldNames);
        foreach ((string fieldName, string content) in package.Fields)
        {
            if (string.IsNullOrWhiteSpace(content))
            {
                continue;
            }

            string fieldPath = ConnectorPaths.QueuePackageFieldFile(package.PackageId, fieldName);
            string tempPath = $"{fieldPath}.tmp";
            await File.WriteAllTextAsync(tempPath, content, FileEncoding, cancellationToken);
            File.Move(tempPath, fieldPath, overwrite: true);
            if (!fieldNames.Contains(fieldName, StringComparer.Ordinal)) fieldNames.Add(fieldName);
        }

        foreach ((string fieldName, string source) in package.SourceFiles)
        {
            if (package.Fields.TryGetValue(fieldName, out string? text) && !string.IsNullOrWhiteSpace(text))
                throw new InvalidOperationException("A source field cannot have both inline and file content.");
            string fieldPath = ConnectorPaths.QueuePackageFieldFile(package.PackageId, fieldName);
            string tempPath = $"{fieldPath}.tmp";
            await CopySourceFileAsync(source, tempPath, cancellationToken);
            File.Move(tempPath, fieldPath, overwrite: true);
            if (!fieldNames.Contains(fieldName, StringComparer.Ordinal)) fieldNames.Add(fieldName);
        }

        package.FieldNames = fieldNames;
        package.Fields = new Dictionary<string, string>(StringComparer.Ordinal);
        package.SourceFiles.Clear();
    }

    public static async Task CopySourceFileAsync(string source, string destination, CancellationToken token)
    {
        if (Path.GetFullPath(source).Equals(Path.GetFullPath(destination), StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Source export cannot be overwritten while queueing.");
        await using var input = new FileStream(source, FileMode.Open, FileAccess.Read, FileShare.Read, 65536, true);
        await using var output = new FileStream(destination, FileMode.Create, FileAccess.Write, FileShare.None, 65536, true);
        await input.CopyToAsync(output, 65536, token);
        await output.FlushAsync(token);
    }

    private static TimeSpan ComputeRetryDelay(int attemptCount)
    {
        double minutes = Math.Min(20 * Math.Max(1, attemptCount), 6 * 60);
        return TimeSpan.FromMinutes(minutes);
    }
}
