using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Rnwood.Dataverse.Data.PowerShell.ToolboxWorker;

internal sealed class CompletionHost : IAsyncDisposable
{
    private readonly ConcurrentDictionary<int, TaskCompletionSource<JObject>> _pending = new();
    private readonly SemaphoreSlim _writeLock = new(1, 1);
    private Process? _process;
    private StreamWriter? _stdin;
    private CancellationTokenSource? _readCancellation;
    private Task? _readTask;
    private int _nextId;

    public string State { get; private set; } = "stopped";
    public string? Error { get; private set; }
    public string? ModuleVersion { get; private set; }
    public bool Connected { get; private set; }

    public event Action<string>? Diagnostic;

    public async Task StartAsync(
        string pwshPath,
        string scriptPath,
        string modulePath,
        string? connectionUrl,
        string? connectionName,
        string? accessToken,
        bool hostProxy,
        string? proxyBaseUrl,
        string? proxyToken,
        CancellationToken cancellationToken)
    {
        if (_process != null)
            return;

        State = "starting";
        Error = null;

        var startInfo = new ProcessStartInfo
        {
            FileName = pwshPath,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = new UTF8Encoding(false),
            StandardErrorEncoding = new UTF8Encoding(false)
        };

        startInfo.ArgumentList.Add("-NoLogo");
        startInfo.ArgumentList.Add("-NoProfile");
        startInfo.ArgumentList.Add("-ExecutionPolicy");
        startInfo.ArgumentList.Add("Bypass");
        startInfo.ArgumentList.Add("-File");
        startInfo.ArgumentList.Add(scriptPath);
        startInfo.ArgumentList.Add("-ModulePath");
        startInfo.ArgumentList.Add(modulePath);

        if (!String.IsNullOrWhiteSpace(connectionUrl))
            startInfo.Environment["RNDWOOD_WORKSPACE_CONNECTION_URL"] = connectionUrl;

        if (!String.IsNullOrWhiteSpace(connectionName))
            startInfo.Environment["RNDWOOD_CONNECTION_NAME"] = connectionName;

        if (!String.IsNullOrWhiteSpace(accessToken))
            startInfo.Environment["RNDWOOD_WORKSPACE_ACCESS_TOKEN"] = accessToken;

        if (hostProxy)
        {
            startInfo.Environment["RNDWOOD_PROXY"] = "1";
            startInfo.Environment["RNDWOOD_PROXY_URL"] = proxyBaseUrl ?? "";
            startInfo.Environment["RNDWOOD_PROXY_TOKEN"] = proxyToken ?? "";
        }

        _process = new Process { StartInfo = startInfo, EnableRaisingEvents = true };
        _process.ErrorDataReceived += (_, args) =>
        {
            if (!String.IsNullOrWhiteSpace(args.Data))
                Diagnostic?.Invoke(args.Data);
        };
        _process.Exited += (_, _) => OnExited();

        if (!_process.Start())
            throw new InvalidOperationException("Could not start the PowerShell completion host.");

        _process.BeginErrorReadLine();
        _stdin = new StreamWriter(_process.StandardInput.BaseStream, new UTF8Encoding(false)) { AutoFlush = true };
        _readCancellation = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        _readTask = Task.Run(() => ReadLoopAsync(_readCancellation.Token));

        var deadline = DateTime.UtcNow.AddSeconds(60);
        while (DateTime.UtcNow < deadline)
        {
            try
            {
                var response = await RequestAsync("ping", null, TimeSpan.FromSeconds(2), cancellationToken).ConfigureAwait(false);
                ModuleVersion = response.Value<string>("module");
                Connected = response.Value<bool?>("connected") == true;
                State = "ready";
                return;
            }
            catch (TimeoutException)
            {
                await Task.Delay(250, cancellationToken).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                State = "error";
                Error = ex.Message;
                throw;
            }
        }

        State = "error";
        Error = "The PowerShell completion host did not become ready in time.";
        throw new TimeoutException(Error);
    }

    public Task<JObject> CompleteAsync(string script, int cursor, CancellationToken cancellationToken)
        => RequestAsync("complete", new Dictionary<string, object?> { ["script"] = script, ["cursor"] = cursor }, TimeSpan.FromSeconds(30), cancellationToken);

    public async Task SetConnectionAsync(
        string connectionUrl,
        string connectionName,
        string? accessToken,
        bool hostProxy,
        string? proxyBaseUrl,
        string? proxyToken,
        CancellationToken cancellationToken)
    {
        if (State != "ready")
            return;

        var response = await RequestAsync(
            "connect",
            new Dictionary<string, object?>
            {
                ["url"] = connectionUrl,
                ["connectionName"] = connectionName,
                ["accessToken"] = accessToken,
                ["proxy"] = hostProxy,
                ["proxyUrl"] = proxyBaseUrl,
                ["proxyToken"] = proxyToken
            },
            TimeSpan.FromSeconds(60),
            cancellationToken).ConfigureAwait(false);

        Connected = response.Value<bool?>("connected") == true;
    }

    public Task<JObject> GetCommandsAsync(CancellationToken cancellationToken)
        => RequestAsync("commands", null, TimeSpan.FromSeconds(30), cancellationToken);

    public Task<JObject> GetHelpAsync(string name, CancellationToken cancellationToken)
        => RequestAsync("help", new Dictionary<string, object?> { ["name"] = name }, TimeSpan.FromSeconds(30), cancellationToken);

    public Task<JObject> GetHelpContextAsync(string script, int cursor, CancellationToken cancellationToken)
        => RequestAsync("helpcontext", new Dictionary<string, object?> { ["script"] = script, ["cursor"] = cursor }, TimeSpan.FromSeconds(30), cancellationToken);

    private async Task<JObject> RequestAsync(string type, object? payload, TimeSpan timeout, CancellationToken cancellationToken)
    {
        var process = _process;
        var stdin = _stdin;
        if (process == null || process.HasExited || stdin == null)
            throw new InvalidOperationException("The PowerShell completion host is not running.");

        var id = Interlocked.Increment(ref _nextId);
        var completion = new TaskCompletionSource<JObject>(TaskCreationOptions.RunContinuationsAsynchronously);
        _pending[id] = completion;

        var request = new JObject
        {
            ["id"] = id,
            ["type"] = type
        };

        if (payload != null)
        {
            foreach (var property in JObject.FromObject(payload).Properties())
                request[property.Name] = property.Value;
        }

        try
        {
            await _writeLock.WaitAsync(cancellationToken).ConfigureAwait(false);
            try
            {
                await stdin.WriteLineAsync(request.ToString(Formatting.None)).ConfigureAwait(false);
            }
            finally
            {
                _writeLock.Release();
            }

            using var timeoutSource = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            timeoutSource.CancelAfter(timeout);

            JObject result;
            try
            {
                result = await completion.Task.WaitAsync(timeoutSource.Token).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
            {
                throw new TimeoutException($"The PowerShell completion host did not respond to '{type}' within {timeout.TotalSeconds:0} seconds.");
            }

            if (result.Value<bool?>("ok") != true)
                throw new InvalidOperationException(result.Value<string>("error") ?? "The PowerShell completion host returned an error.");

            return result;
        }
        finally
        {
            _pending.TryRemove(id, out _);
        }
    }

    private async Task ReadLoopAsync(CancellationToken cancellationToken)
    {
        var stdout = _process?.StandardOutput;
        if (stdout == null)
            return;

        try
        {
            while (!cancellationToken.IsCancellationRequested)
            {
                var line = await stdout.ReadLineAsync(cancellationToken).ConfigureAwait(false);
                if (line == null)
                    break;
                if (String.IsNullOrWhiteSpace(line))
                    continue;

                JObject response;
                try
                {
                    response = JObject.Parse(line);
                }
                catch (JsonException)
                {
                    Diagnostic?.Invoke(line);
                    continue;
                }

                if (response.Value<int?>("id") is int id && _pending.TryRemove(id, out var pending))
                {
                    pending.TrySetResult(response);
                }
                else if (response.Value<string>("type") == "ready")
                {
                    ModuleVersion = response.Value<string>("module");
                }
            }
        }
        catch (OperationCanceledException)
        {
        }
        catch (Exception ex)
        {
            Diagnostic?.Invoke($"Completion host read loop failed: {ex.Message}");
        }
        finally
        {
            State = "stopped";
            foreach (var pending in _pending.Values)
                pending.TrySetException(new InvalidOperationException("The PowerShell completion host stopped."));
            _pending.Clear();
        }
    }

    private void OnExited()
    {
        State = "stopped";
        Error = "The PowerShell completion host exited.";
        foreach (var pending in _pending.Values)
            pending.TrySetException(new InvalidOperationException(Error));
        _pending.Clear();
    }

    public async ValueTask DisposeAsync()
    {
        try
        {
            _readCancellation?.Cancel();
            if (_process != null && !_process.HasExited)
            {
                try
                {
                    await _stdin!.WriteLineAsync("{\"id\":0,\"type\":\"exit\"}").ConfigureAwait(false);
                }
                catch
                {
                }

                try
                {
                    _process.Kill(entireProcessTree: true);
                }
                catch
                {
                }
            }

            if (_readTask != null)
            {
                try
                {
                    await _readTask.WaitAsync(TimeSpan.FromSeconds(5)).ConfigureAwait(false);
                }
                catch
                {
                }
            }
        }
        finally
        {
            _stdin?.Dispose();
            _process?.Dispose();
            _readCancellation?.Dispose();
            _writeLock.Dispose();
            _process = null;
            _stdin = null;
            State = "stopped";
        }
    }
}
