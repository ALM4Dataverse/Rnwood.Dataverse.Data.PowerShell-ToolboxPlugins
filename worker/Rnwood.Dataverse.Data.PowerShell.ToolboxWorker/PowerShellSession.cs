using System.Text;
using Porta.Pty;

namespace Rnwood.Dataverse.Data.PowerShell.ToolboxWorker;

internal sealed class PowerShellSession : IAsyncDisposable
{
    private readonly IPtyConnection _pty;
    private readonly SemaphoreSlim _writeLock = new(1, 1);
    private readonly CancellationTokenSource _cancellation = new();
    private readonly Task _readTask;

    private PowerShellSession(string id, string title, string connectionUrl, string connectionName, IPtyConnection pty, string readyPath)
    {
        Id = id;
        Title = title;
        ConnectionUrl = connectionUrl;
        ConnectionName = connectionName;
        ReadyPath = readyPath;
        _pty = pty;
        Pid = pty.Pid;
        StartedAt = DateTimeOffset.UtcNow;
        _readTask = Task.Run(() => ReadLoopAsync(_cancellation.Token));
        pty.ProcessExited += (_, args) =>
        {
            TryDeleteReadyFile();
            try
            {
                Exited?.Invoke(args.ExitCode);
            }
            catch
            {
            }
        };
    }

    public string Id { get; }
    public string Title { get; }
    public string ConnectionUrl { get; }
    public string ConnectionName { get; }
    public string ReadyPath { get; }
    public int Pid { get; }
    public DateTimeOffset StartedAt { get; }

    public event Action<byte[]>? Output;
    public event Action<int>? Exited;

    public static async Task<PowerShellSession> StartAsync(
        string id,
        string title,
        string pwshPath,
        string bootstrapPath,
        string workspaceDirectory,
        string modulePath,
        string connectionUrl,
        string connectionName,
        string? accessToken,
        bool hostProxy,
        string? proxyBaseUrl,
        string? proxyToken,
        string readyPath,
        int columns,
        int rows,
        CancellationToken cancellationToken)
    {
        var environment = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (System.Collections.DictionaryEntry entry in Environment.GetEnvironmentVariables())
        {
            if (entry.Key is string key && entry.Value is string value)
                environment[key] = value;
        }

        environment["TERM"] = "xterm-256color";
        environment["COLORTERM"] = "truecolor";
        environment["POWERSHELL_TELEMETRY_OPTOUT"] = "1";
        environment["POWERSHELL_UPDATECHECK"] = "Off";
        environment["RNWOOD_MODULE_PATH"] = modulePath;
        environment["RNWOOD_CONNECTION_URL"] = connectionUrl;
        environment["RNWOOD_CONNECTION_NAME"] = connectionName;
        environment["RNWOOD_WORKSPACE_DIR"] = workspaceDirectory;
        environment["RNWOOD_TERMINAL_READY_FILE"] = readyPath;
        if (hostProxy)
        {
            environment["RNWOOD_PROXY"] = "1";
            environment["RNWOOD_PROXY_URL"] = proxyBaseUrl ?? "";
            environment["RNWOOD_PROXY_TOKEN"] = proxyToken ?? "";
        }
        if (!String.IsNullOrEmpty(accessToken))
        {
            // Each console is created against the connection that is current at the
            // time it opens. Passing the token per session means a later connection
            // switch only affects new consoles, not the existing ones.
            environment["RNWOOD_CONNECTION_TOKEN"] = accessToken;
        }

        var options = new PtyOptions
        {
            Name = title,
            Cols = Math.Clamp(columns, 20, 400),
            Rows = Math.Clamp(rows, 5, 200),
            Cwd = workspaceDirectory,
            App = pwshPath,
            CommandLine = new[]
            {
                "-NoLogo",
                "-NoProfile",
                "-NoExit",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                bootstrapPath
            },
            Environment = environment
        };

        var pty = await PtyProvider.SpawnAsync(options, cancellationToken).ConfigureAwait(false);
        return new PowerShellSession(id, title, connectionUrl, connectionName, pty, readyPath);
    }

    private async Task ReadLoopAsync(CancellationToken cancellationToken)
    {
        var buffer = new byte[8192];
        try
        {
            while (!cancellationToken.IsCancellationRequested)
            {
                var read = await _pty.ReaderStream.ReadAsync(buffer, 0, buffer.Length, cancellationToken).ConfigureAwait(false);
                if (read <= 0)
                    break;

                var chunk = new byte[read];
                Buffer.BlockCopy(buffer, 0, chunk, 0, read);
                try
                {
                    Output?.Invoke(chunk);
                }
                catch
                {
                }
            }
        }
        catch (OperationCanceledException)
        {
        }
        catch (Exception ex)
        {
            System.Diagnostics.Debug.WriteLine($"PowerShell session {Id} read failed: {ex}");
        }
    }

    public async Task WriteAsync(byte[] data, CancellationToken cancellationToken)
    {
        if (data.Length == 0)
            return;

        await _writeLock.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            await _pty.WriterStream.WriteAsync(data, 0, data.Length, cancellationToken).ConfigureAwait(false);
            await _pty.WriterStream.FlushAsync(cancellationToken).ConfigureAwait(false);
        }
        finally
        {
            _writeLock.Release();
        }
    }

    public Task WriteAsync(string text, CancellationToken cancellationToken)
        => WriteAsync(new UTF8Encoding(false).GetBytes(text), cancellationToken);

    public void Resize(int columns, int rows)
    {
        try
        {
            _pty.Resize(Math.Clamp(columns, 20, 400), Math.Clamp(rows, 5, 200));
        }
        catch
        {
        }
    }

    public async ValueTask DisposeAsync()
    {
        _cancellation.Cancel();
        try
        {
            _pty.Kill();
        }
        catch
        {
        }

        try
        {
            await _readTask.WaitAsync(TimeSpan.FromSeconds(5)).ConfigureAwait(false);
        }
        catch
        {
        }

        try
        {
            _pty.Dispose();
        }
        catch
        {
        }

        _cancellation.Dispose();
        _writeLock.Dispose();
        TryDeleteReadyFile();
    }

    private void TryDeleteReadyFile()
    {
        try
        {
            if (!String.IsNullOrWhiteSpace(ReadyPath))
                File.Delete(ReadyPath);
        }
        catch
        {
        }
    }
}
