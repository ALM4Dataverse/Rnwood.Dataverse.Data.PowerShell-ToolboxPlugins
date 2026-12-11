using System.Diagnostics;

namespace Rnwood.Dataverse.Data.PowerShell.ToolboxWorker;

internal static class PowerShellLocator
{
    public static string Locate()
    {
        var candidate = FindOnPath(OperatingSystem.IsWindows() ? "pwsh.exe" : "pwsh");
        if (candidate != null)
            return candidate;

        foreach (var path in StandardPaths())
        {
            if (File.Exists(path))
                return path;
        }

        throw new FileNotFoundException(
            "PowerShell 7 or later (pwsh) was not found. Install PowerShell 7 and try again. " +
            "The workspace requires PowerShell 7 because it is cross-platform and supports the bundled module payload.");
    }

    public static string? FindOnPath(string executable)
    {
        var path = Environment.GetEnvironmentVariable("PATH");
        if (String.IsNullOrWhiteSpace(path))
            return null;

        foreach (var directory in path.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
        {
            try
            {
                var candidate = Path.Combine(directory.Trim().Trim('"'), executable);
                if (File.Exists(candidate))
                    return candidate;
            }
            catch
            {
                // Ignore malformed PATH entries.
            }
        }

        return null;
    }

    private static IEnumerable<string> StandardPaths()
    {
        if (OperatingSystem.IsWindows())
        {
            yield return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "PowerShell", "7", "pwsh.exe");
            yield return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "PowerShell", "7", "pwsh.exe");
            yield return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Microsoft", "PowerShell", "7", "pwsh.exe");
            yield return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Microsoft", "WindowsApps", "pwsh.exe");
        }
        else if (OperatingSystem.IsMacOS())
        {
            yield return "/usr/local/bin/pwsh";
            yield return "/opt/homebrew/bin/pwsh";
            yield return "/usr/local/microsoft/powershell/7/pwsh";
        }
        else
        {
            yield return "/usr/bin/pwsh";
            yield return "/usr/local/bin/pwsh";
            yield return "/opt/microsoft/powershell/7/pwsh";
        }
    }

    public static string Describe(Process process) => $"pwsh (PID {process.Id})";
}
