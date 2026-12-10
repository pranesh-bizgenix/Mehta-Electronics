using System.Drawing;
using System.Net;
using System.Reflection;
using System.Text.Json;
using System.Windows.Forms;
using Microsoft.Extensions.Logging.Abstractions;
using TallyConnector.Core.Models;
using TallyConnector.Core.Services;
using TallyConnector.Setup;

// Explicit installed-profile verification: real configuration/service reads,
// captured pairing transport, no network, save, installation or restart.
internal static class PairingUiVerification
{
    private const BindingFlags Private = BindingFlags.Instance | BindingFlags.NonPublic;
    private const string GuardMessage = "An import is actively progressing on this installation. Leave the current connector running; re-pair after completion. If the existing connection genuinely needs recovery, the Owner must disable it first. No pairing was changed.";

    [STAThread]
    private static void Main(string[] args)
    {
        if (args.Length != 2) throw new ArgumentException("Provide an existing profile and evidence directory.");
        string profile = args[0], output = Path.GetFullPath(args[1]);
        if (ConnectorPaths.NormalizeProfileId(profile) != profile) throw new ArgumentException("Use an exact existing profile ID.");
        ConnectorPaths.SetCurrentProfile(profile);
        if (!File.Exists(ConnectorPaths.ConnectorConfigFile) || !File.Exists(ConnectorPaths.InstallationIdFile))
            throw new InvalidOperationException("An existing paired profile is required; no profile will be created.");
        var before = Identity();
        Directory.CreateDirectory(output);
        var checks = new List<string>();
        Application.SetHighDpiMode(HighDpiMode.SystemAware);
        Application.EnableVisualStyles();
        var configuration = new ConnectorConfigurationService();
        var transport = new RejectedPairing(HttpStatusCode.Conflict, GuardMessage);
        using var client = new HttpClient(transport);
        using var form = new PairingForm(configuration, new ConnectorProfileCatalogService(),
            new ApiService(configuration, client), new TallyService(NullLogger<TallyService>.Instance))
            { ShowInTaskbar = false, Opacity = 0, ClientSize = new Size(1300, 820) };
        using var timeout = new System.Windows.Forms.Timer { Interval = 45000 };
        bool finished = false;
        void Finish(Exception? error)
        {
            if (finished) return;
            finished = true;
            timeout.Stop();
            File.WriteAllText(Path.Combine(output, "report.json"), JsonSerializer.Serialize(new {
                mode = "CAPTURED_PAIRING_TRANSPORT_READ_ONLY_INSTALLED_PROFILE", passed = error is null,
                checks, error = error is InvalidOperationException ? error.Message : error?.GetType().Name
            }, new JsonSerializerOptions { WriteIndented = true }));
            Environment.ExitCode = error is null ? 0 : 1;
            Console.WriteLine(error is null ? $"PASS {checks.Count} Windows pairing UI checks; no network or service changes" : $"FAIL Windows pairing UI check: {error.GetType().Name}");
            form.Close();
        }
        timeout.Tick += (_, _) => Finish(new TimeoutException());
        form.Shown += async (_, _) => {
            try
            {
                await Task.Delay(500);
                await Invoke(form, "LoadProfilesAsync", profile);
                await Invoke(form, "LoadCurrentConfigurationAsync");
                Check(ConnectorPaths.CurrentProfileId == profile, "Wrong installed profile selected.");
                Field<TextBox>(form, "_pairingCodeTextBox").Text = "BGX-000000";
                await Invoke(form, "PairAndInstallAsync");
                var status = Field<Label>(form, "_statusLabel");
                Check(transport.Calls == 1, "Pairing was retried."); checks.Add("One captured pairing request; no real request or automatic retry");
                Check(status.Text == "Status: Existing sync is running" && status.ForeColor == Color.DarkGreen, "Healthy reader shown as a failed pairing.");
                checks.Add("Active-import safeguard shows green existing-sync status");
                Check(Field<Label>(form, "_detailsLabel").Text.Contains("No pairing was changed."), "Existing connection preservation is not explained.");
                Check(Field<TextBox>(form, "_pairingCodeTextBox").Text == "", "Obsolete attempted code remains in the form.");
                checks.Add("Unchanged connection and CRM monitor guidance; attempted code cleared");
                using (var bitmap = new Bitmap(form.Width, form.Height)) {
                    form.DrawToBitmap(bitmap, new Rectangle(Point.Empty, bitmap.Size));
                    bitmap.Save(Path.Combine(output, "existing-sync-guard.png"));
                }
                transport.Status = HttpStatusCode.Forbidden;
                transport.Message = "TEST permission denied";
                Field<TextBox>(form, "_pairingCodeTextBox").Text = "BGX-000000";
                await Invoke(form, "PairAndInstallAsync");
                Check(transport.Calls == 2 && status.Text == "Status: Re-pairing failed" && status.ForeColor == Color.DarkRed, "Genuine failure was hidden.");
                checks.Add("Real rejection remains an error; permissions are not bypassed");
                Check(Identity() == before, "Installed pairing or scope changed.");
                checks.Add("Installed pairing, installation identity and scope unchanged");
                Finish(null);
            }
            catch (Exception error) { Finish(error); }
        };
        timeout.Start();
        Application.Run(form);
    }

    private static T Field<T>(PairingForm form, string name) => (T)typeof(PairingForm).GetField(name, Private)!.GetValue(form)!;
    private static async Task Invoke(PairingForm form, string method, params object[] args) =>
        await (Task)typeof(PairingForm).GetMethod(method, Private)!.Invoke(form, args)!;
    private static void Check(bool condition, string message) { if (!condition) throw new InvalidOperationException(message); }
    private static string Identity()
    {
        using var json = JsonDocument.Parse(File.ReadAllText(ConnectorPaths.ConnectorConfigFile));
        string[] keys = ["connectorId", "installationId", "apiBaseUrl", "preferredCompany", "tallyBaseUrl"];
        return string.Join("\n", keys.Select(key => json.RootElement.TryGetProperty(key, out var value) ? value.ToString() : ""))
            + "\n" + File.ReadAllText(ConnectorPaths.InstallationIdFile);
    }
    private sealed class RejectedPairing(HttpStatusCode status, string message) : HttpMessageHandler
    {
        public int Calls { get; private set; }
        public HttpStatusCode Status { get; set; } = status;
        public string Message { get; set; } = message;
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            Check(request.RequestUri?.AbsolutePath == "/api/connectors/pair" && request.Headers.Authorization is null, "Unexpected captured request.");
            Calls++;
            return Task.FromResult(new HttpResponseMessage(Status) { Content = new StringContent(JsonSerializer.Serialize(new { error = Message })) });
        }
    }
}
