using System.Security.AccessControl;
using System.Security.Principal;
using System.Text.Json;

namespace Rnwood.Dataverse.Data.PowerShell.ToolboxWorker;

internal sealed class WorkspacePaths
{
    public WorkspacePaths()
    {
        Root = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Rnwood.Dataverse.Data.PowerShell.Toolbox");

        Directory.CreateDirectory(Root);
        WorkspaceDirectory = Path.Combine(Root, "workspace");
        Directory.CreateDirectory(WorkspaceDirectory);
        RunsDirectory = Path.Combine(WorkspaceDirectory, "runs");
        Directory.CreateDirectory(RunsDirectory);
        HandshakePath = Path.Combine(WorkspaceDirectory, "workspace-host.json");
        HeartbeatPath = Path.Combine(WorkspaceDirectory, "workspace-host.heartbeat");
        ScriptsPath = Path.Combine(WorkspaceDirectory, "scripts.json");
        SettingsPath = Path.Combine(WorkspaceDirectory, "settings.json");
        BootstrapPath = Path.Combine(WorkspaceDirectory, "bootstrap.ps1");
        AccessTokenPath = Path.Combine(WorkspaceDirectory, "access-token.txt");
        ModuleDirectory = Path.Combine(AppContext.BaseDirectory, "module");
        WwwRoot = Path.Combine(AppContext.BaseDirectory, "wwwroot");
    }

    public string Root { get; }
    public string WorkspaceDirectory { get; }
    public string RunsDirectory { get; }
    public string HandshakePath { get; }
    public string HeartbeatPath { get; }
    public string ScriptsPath { get; }
    public string SettingsPath { get; }
    public string BootstrapPath { get; }
    public string AccessTokenPath { get; }
    public string ModuleDirectory { get; }
    public string WwwRoot { get; }

    public string ModuleManifest => Path.Combine(ModuleDirectory, "Rnwood.Dataverse.Data.PowerShell.psd1");

    public void WriteUserOnlyFile(string path, string content)
    {
        var temp = path + ".tmp";
        File.WriteAllText(temp, content, new System.Text.UTF8Encoding(false));

        if (OperatingSystem.IsWindows())
        {
            try
            {
                var identity = WindowsIdentity.GetCurrent();
                var security = new FileSecurity();
                security.SetAccessRuleProtection(true, false);
                security.AddAccessRule(new FileSystemAccessRule(identity.Name, FileSystemRights.FullControl, AccessControlType.Allow));
                new FileInfo(temp).SetAccessControl(security);
            }
            catch
            {
                // Permissions are best-effort; the data contains no credentials.
            }
        }
        else
        {
            try
            {
                File.SetUnixFileMode(temp, UnixFileMode.UserRead | UnixFileMode.UserWrite);
            }
            catch
            {
                // Best-effort.
            }
        }

        for (var attempt = 0; attempt < 5; attempt++)
        {
            try
            {
                File.Move(temp, path, overwrite: true);
                return;
            }
            catch (IOException) when (attempt < 4)
            {
                Thread.Sleep(50);
            }
        }

        File.Move(temp, path, overwrite: true);
    }

    public void TouchHeartbeat()
    {
        try
        {
            File.WriteAllText(HeartbeatPath, DateTimeOffset.UtcNow.ToString("o"));
        }
        catch
        {
            // Best-effort.
        }
    }
}

internal sealed class WorkspaceHandshake
{
    public int SchemaVersion { get; set; } = 1;
    public string Product { get; set; } = "Rnwood.Dataverse.Data.PowerShell";
    public string State { get; set; } = "starting";
    public string? Url { get; set; }
    public string? Token { get; set; }
    public int Port { get; set; }
    public int Pid { get; set; }
    public string? ConnectionUrl { get; set; }
    public string? ConnectionName { get; set; }
    public string WorkingDirectory { get; set; } = "";
    public string StartedAt { get; set; } = "";
    public string UpdatedAt { get; set; } = "";
    public string? Error { get; set; }

    public string ToJson() => JsonSerializer.Serialize(this, new JsonSerializerOptions
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull
    });
}

