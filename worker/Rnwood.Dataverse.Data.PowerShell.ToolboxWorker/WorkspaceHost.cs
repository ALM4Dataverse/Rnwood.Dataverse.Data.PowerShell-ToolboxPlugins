using System.Collections.Concurrent;
using System.Net;
using System.Net.WebSockets;
using System.Runtime.Serialization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using MarkMpn.Sql4Cds.LanguageServer.Pptb;
using Microsoft.Xrm.Sdk;
using Newtonsoft.Json.Linq;
using Newtonsoft.Json.Serialization;
using Rnwood.Dataverse.Data.PowerShell.ScriptGallery;

namespace Rnwood.Dataverse.Data.PowerShell.ToolboxWorker;

internal sealed class WorkspaceHost : IAsyncDisposable
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };

    private readonly object _connectionLock = new();
    private string _connectionUrl;
    private string _connectionName;
    private string? _connectionId;
    private readonly int _connectionSlot;
    private string? _accessToken;
    private readonly bool _hostProxy;
    private readonly Func<JObject, CancellationToken, Task<JToken>>? _hostBatchInvoker;
    private PptbOrganizationService? _hostProxyService;
    private readonly WorkspacePaths _paths = new();
    private readonly ConcurrentDictionary<string, PowerShellSession> _sessions = new();
    private readonly CompletionHost _completion = new();
    private readonly GitHubService _gallery = new();
    private readonly CancellationTokenSource _cancellation = new();
    private readonly string _token = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32))
        .TrimEnd('=').Replace('+', '-').Replace('/', '_');
    private HttpListener? _listener;
    private Task? _acceptTask;
    private Task? _completionTask;
    private DateTimeOffset _lastHandshakeUpdate = DateTimeOffset.MinValue;

    public WorkspaceHost(
        string connectionUrl,
        string connectionName,
        string? connectionId,
        int connectionSlot,
        string? accessToken = null,
        bool hostProxy = false,
        Func<JObject, CancellationToken, Task<JToken>>? hostBatchInvoker = null)
    {
        _connectionUrl = connectionUrl;
        _connectionName = connectionName;
        _connectionId = connectionId;
        _connectionSlot = connectionSlot;
        _accessToken = accessToken;
        _hostProxy = hostProxy;
        _hostBatchInvoker = hostBatchInvoker;
    }

    public string State { get; private set; } = "starting";
    public string? Error { get; private set; }
    public string Url { get; private set; } = "";
    public string ProxyBaseUrl { get; private set; } = "";
    public int Port { get; private set; }
    public string WorkspaceDirectory => _paths.WorkspaceDirectory;
    public string HandshakePath => _paths.HandshakePath;
    public string StartedAt { get; } = DateTimeOffset.UtcNow.ToString("o");
    public string ConnectionUrl => _connectionUrl;
    public string ConnectionName => _connectionName;
    public string? CompletionState => _completion.State;
    public string? CompletionError => _completion.Error;
    public string? ModuleVersion => _completion.ModuleVersion;
    public int TerminalCount => _sessions.Count;

    private (string Url, string Name, string? Token, string? Id) GetCurrentConnection()
    {
        lock (_connectionLock)
        {
            return (_connectionUrl, _connectionName, _accessToken, _connectionId);
        }
    }

    public async Task SetConnectionAsync(string connectionUrl, string connectionName, string? connectionId, string? accessToken, CancellationToken cancellationToken)
    {
        var url = connectionUrl.TrimEnd('/');
        lock (_connectionLock)
        {
            _connectionUrl = url;
            _connectionName = connectionName;
            _connectionId = connectionId;
            _accessToken = accessToken;
        }

        EnsureHostProxyService();

        if (_completion.State == "ready")
        {
            try
            {
                await _completion.SetConnectionAsync(url, connectionName, accessToken, _hostProxy, ProxyBaseUrl, _token, cancellationToken).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine($"PowerShell completion host could not switch connection: {ex.Message}");
            }
        }
    }

    private void LogHostProxy(string message)
    {
        try
        {
            File.AppendAllText(
                Path.Combine(_paths.WorkspaceDirectory, "hostproxy.log"),
                $"{DateTimeOffset.UtcNow:o} {message}{Environment.NewLine}");
        }
        catch
        {
        }
    }

    private void EnsureHostProxyService()
    {
        if (!_hostProxy)
        {
            return;
        }

        if (_hostBatchInvoker == null)
        {
            throw new InvalidOperationException("The ToolBox host API transport was selected but no host request channel is available.");
        }

        _hostProxyService = HostProxyServiceFactory.Create(_connectionUrl, _connectionName, "primary", _hostBatchInvoker);
    }

    public async Task StartAsync()
    {
        if (!Directory.Exists(_paths.ModuleDirectory))
            throw new DirectoryNotFoundException($"The bundled PowerShell module was not found at '{_paths.ModuleDirectory}'.");
        if (!File.Exists(_paths.ModuleManifest))
            throw new FileNotFoundException("The bundled PowerShell module manifest was not found.", _paths.ModuleManifest);
        if (!Directory.Exists(_paths.WwwRoot) || !File.Exists(Path.Combine(_paths.WwwRoot, "index.html")))
            throw new DirectoryNotFoundException($"The workspace web assets were not found at '{_paths.WwwRoot}'.");

        // Tokens are passed to each console through its environment. Remove any
        // token file left by an older worker so it cannot be consumed by mistake.
        if (File.Exists(_paths.AccessTokenPath))
        {
            File.Delete(_paths.AccessTokenPath);
        }

        EnsureHostProxyService();

        ExtractResource("Scripts.bootstrap.ps1", _paths.BootstrapPath);
        var completionScript = Path.Combine(_paths.WorkspaceDirectory, "completion-host.ps1");
        ExtractResource("Scripts.completion-host.ps1", completionScript);

        var pwsh = PowerShellLocator.Locate();
        Port = FindFreePort();
        var authority = "127.0.0.1";
        _listener = new HttpListener();
        _listener.Prefixes.Add($"http://{authority}:{Port}/");
        try
        {
            _listener.Start();
        }
        catch (HttpListenerException)
        {
            _listener.Close();
            authority = "localhost";
            _listener = new HttpListener();
            _listener.Prefixes.Add($"http://{authority}:{Port}/");
            _listener.Start();
        }

        Url = $"http://{authority}:{Port}/?token={Uri.EscapeDataString(_token)}";
        ProxyBaseUrl = $"http://{authority}:{Port}";
        State = "running";
        Error = null;

        WriteHandshake();
        _acceptTask = Task.Run(() => AcceptLoopAsync(_cancellation.Token));
        _completionTask = Task.Run(() => StartCompletionHostAsync(pwsh, completionScript, _cancellation.Token));

        Console.Error.WriteLine($"PowerShell workspace listening on {Url}");
        await Task.CompletedTask.ConfigureAwait(false);
    }

    private async Task StartCompletionHostAsync(string pwsh, string completionScript, CancellationToken cancellationToken)
    {
        try
        {
            var snapshot = GetCurrentConnection();
            await _completion.StartAsync(pwsh, completionScript, _paths.ModuleManifest, snapshot.Url, snapshot.Name, snapshot.Token, _hostProxy, ProxyBaseUrl, _token, cancellationToken).ConfigureAwait(false);

            // A connection switch may have arrived while the helper was starting.
            var latest = GetCurrentConnection();
            if (!String.Equals(latest.Url, snapshot.Url, StringComparison.OrdinalIgnoreCase) ||
                !String.Equals(latest.Token, snapshot.Token, StringComparison.Ordinal))
            {
                await _completion.SetConnectionAsync(latest.Url, latest.Name, latest.Token, _hostProxy, ProxyBaseUrl, _token, cancellationToken).ConfigureAwait(false);
            }

            Console.Error.WriteLine($"PowerShell completion host ready (module {_completion.ModuleVersion}).");
        }
        catch (OperationCanceledException)
        {
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"PowerShell completion host failed: {ex.Message}");
        }
    }

    private static int FindFreePort()
    {
        var listener = new System.Net.Sockets.TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        listener.Stop();
        return port;
    }

    private void ExtractResource(string name, string destination)
    {
        var assembly = typeof(WorkspaceHost).Assembly;
        var fullName = assembly.GetManifestResourceNames()
            .FirstOrDefault(n => n.EndsWith(name, StringComparison.Ordinal));
        if (fullName == null)
            throw new InvalidOperationException($"Embedded resource '{name}' was not found.");

        using var stream = assembly.GetManifestResourceStream(fullName)
            ?? throw new InvalidOperationException($"Embedded resource '{name}' could not be opened.");
        using var file = File.Create(destination);
        stream.CopyTo(file);
    }

    private async Task AcceptLoopAsync(CancellationToken cancellationToken)
    {
        while (!cancellationToken.IsCancellationRequested && _listener != null)
        {
            HttpListenerContext context;
            try
            {
                context = await _listener.GetContextAsync().ConfigureAwait(false);
            }
            catch (HttpListenerException) when (cancellationToken.IsCancellationRequested)
            {
                break;
            }
            catch (ObjectDisposedException)
            {
                break;
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine($"Workspace listener error: {ex.Message}");
                continue;
            }

            _ = Task.Run(() => HandleContextAsync(context, cancellationToken), cancellationToken);
        }
    }

    private async Task HandleContextAsync(HttpListenerContext context, CancellationToken cancellationToken)
    {
        try
        {
            var request = context.Request;
            var response = context.Response;
            var path = request.Url?.AbsolutePath ?? "/";

            var hasQueryToken = IsToken(request.QueryString["token"]);
            // The workspace is embedded in a cross-origin iframe, so a SameSite cookie cannot be
            // relied on for subresources. Static UI files are not sensitive: every API and terminal
            // request still requires the bearer token, while the shell and its assets must load for
            // the UI to exist at all.
            var isPublicAsset = request.HttpMethod == "GET" &&
                (path.StartsWith("/assets/", StringComparison.OrdinalIgnoreCase) ||
                 path.StartsWith("/icon/", StringComparison.OrdinalIgnoreCase));
            var authorized = hasQueryToken || IsAuthorized(request) || isPublicAsset;

            if (!authorized)
            {
                await WriteTextAsync(response, 403, "Forbidden", "text/plain; charset=utf-8").ConfigureAwait(false);
                return;
            }

            response.Headers.Add("X-Content-Type-Options", "nosniff");
            response.Headers.Add("Referrer-Policy", "no-referrer");

            if (path.Equals("/", StringComparison.Ordinal) || path.Equals("/index.html", StringComparison.Ordinal))
            {
                response.Headers.Add("Cache-Control", "no-store");
                await WriteFileAsync(response, Path.Combine(_paths.WwwRoot, "index.html"), "text/html; charset=utf-8").ConfigureAwait(false);
                return;
            }

            if (path.StartsWith("/api/", StringComparison.OrdinalIgnoreCase))
            {
                await HandleApiAsync(context, path, cancellationToken).ConfigureAwait(false);
                return;
            }

            if (path.StartsWith("/ws/terminal/", StringComparison.OrdinalIgnoreCase))
            {
                if (!context.Request.IsWebSocketRequest)
                {
                    await WriteTextAsync(response, 400, "WebSocket required", "text/plain; charset=utf-8").ConfigureAwait(false);
                    return;
                }

                await HandleTerminalWebSocketAsync(context, path, cancellationToken).ConfigureAwait(false);
                return;
            }

            await ServeStaticAsync(response, path).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"Workspace request failed: {ex}");
            try
            {
                if (context.Response.OutputStream.CanWrite)
                    await WriteTextAsync(context.Response, 500, ex.Message, "text/plain; charset=utf-8").ConfigureAwait(false);
            }
            catch
            {
            }
        }
    }

    private async Task HandleApiAsync(HttpListenerContext context, string path, CancellationToken cancellationToken)
    {
        var request = context.Request;
        var response = context.Response;

        if (path.StartsWith("/api/gallery", StringComparison.OrdinalIgnoreCase))
        {
            await HandleGalleryAsync(context, path, cancellationToken).ConfigureAwait(false);
            return;
        }

        if (path.Equals("/api/status", StringComparison.OrdinalIgnoreCase) && request.HttpMethod == "GET")
        {
            var status = new
            {
                state = State,
                url = Url,
                port = Port,
                pid = Environment.ProcessId,
                connectionUrl = _connectionUrl,
                connectionName = _connectionName,
                connection = ReadConnectionStatus(),
                tokenProvided = !String.IsNullOrEmpty(_accessToken),
                workspaceDirectory = _paths.WorkspaceDirectory,
                handshakePath = _paths.HandshakePath,
                completion = new
                {
                    state = _completion.State,
                    error = _completion.Error,
                    moduleVersion = _completion.ModuleVersion
                },
                terminals = _sessions.Values.Select(session => new
                {
                    id = session.Id,
                    title = session.Title,
                    pid = session.Pid,
                    connectionUrl = session.ConnectionUrl,
                    connectionName = session.ConnectionName,
                    startedAt = session.StartedAt.ToString("o")
                }).ToArray(),
                startedAt = StartedAt
            };

            TouchHandshake();
            await WriteJsonAsync(response, 200, status).ConfigureAwait(false);
            return;
        }

        if (path.Equals("/api/completion", StringComparison.OrdinalIgnoreCase) && request.HttpMethod == "POST")
        {
            var body = await ReadJsonAsync<CompletionRequest>(request, cancellationToken).ConfigureAwait(false);
            if (body == null)
            {
                await WriteJsonAsync(response, 400, new { error = "A completion request is required." }).ConfigureAwait(false);
                return;
            }

            try
            {
                var result = await _completion.CompleteAsync(body.Script ?? "", body.Cursor, cancellationToken).ConfigureAwait(false);
                // Keep the items as a JToken. Wrapping a JToken in an anonymous object makes
                // System.Text.Json serialize its enumerable structure instead of its JSON.
                // The replacement span is what the UI must replace, so parameter completions
                // keep their leading '-' instead of producing '--Name'.
                await WriteJsonAsync(response, 200, new Newtonsoft.Json.Linq.JObject
                {
                    ["items"] = result["items"],
                    ["replacementIndex"] = result["replacementIndex"],
                    ["replacementLength"] = result["replacementLength"]
                }).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                await WriteJsonAsync(response, 503, new { error = ex.Message }).ConfigureAwait(false);
            }
            return;
        }

        if (path.Equals("/api/host/sdk", StringComparison.OrdinalIgnoreCase) && request.HttpMethod == "POST")
        {
            if (!_hostProxy || _hostProxyService == null)
            {
                await WriteJsonAsync(response, 404, new { error = "The ToolBox host API transport is not enabled." }).ConfigureAwait(false);
                return;
            }

            var body = await ReadBodyBytesAsync(request, cancellationToken).ConfigureAwait(false);
            if (body == null || body.Length == 0)
            {
                await WriteJsonAsync(response, 400, new { error = "An SDK request is required." }).ConfigureAwait(false);
                return;
            }

            try
            {
                OrganizationRequest? sdkRequest;
                try
                {
                    sdkRequest = Rnwood.Dataverse.Data.PowerShell.HostProxy.Shared.HostProxySerialization.DeserializeRequest(body);
                }
                catch (SerializationException)
                {
                    sdkRequest = null;
                }
                if (sdkRequest == null)
                {
                    await WriteJsonAsync(response, 400, new { error = "The SDK request could not be read." }).ConfigureAwait(false);
                    return;
                }

                var sdkResponse = await Task.Run(() => _hostProxyService.Execute(sdkRequest), cancellationToken).ConfigureAwait(false);
                await WriteBytesAsync(response, 200, Rnwood.Dataverse.Data.PowerShell.HostProxy.Shared.HostProxySerialization.SerializeResponse(sdkResponse), "application/octet-stream").ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                LogHostProxy("SDK error: " + ex);
                var json = Newtonsoft.Json.JsonConvert.SerializeObject(new { error = ex.Message });
                await WriteTextAsync(response, 500, json, "application/json; charset=utf-8").ConfigureAwait(false);
            }
            return;
        }

        if (path.Equals("/api/help/commands", StringComparison.OrdinalIgnoreCase) && request.HttpMethod == "GET")
        {
            try
            {
                var result = await _completion.GetCommandsAsync(cancellationToken).ConfigureAwait(false);
                await WriteJsonAsync(response, 200, new Newtonsoft.Json.Linq.JObject { ["items"] = result["items"] }).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                await WriteJsonAsync(response, 503, new { error = ex.Message }).ConfigureAwait(false);
            }
            return;
        }

        if (path.Equals("/api/help/context", StringComparison.OrdinalIgnoreCase) && request.HttpMethod == "POST")
        {
            var body = await ReadJsonAsync<CompletionRequest>(request, cancellationToken).ConfigureAwait(false);
            if (body == null)
            {
                await WriteJsonAsync(response, 400, new { error = "A script and cursor are required." }).ConfigureAwait(false);
                return;
            }

            try
            {
                var result = await _completion.GetHelpContextAsync(body.Script ?? "", body.Cursor, cancellationToken).ConfigureAwait(false);
                await WriteJsonAsync(response, 200, new Newtonsoft.Json.Linq.JObject
                {
                    ["command"] = result["command"],
                    ["parameter"] = result["parameter"]
                }).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                await WriteJsonAsync(response, 503, new { error = ex.Message }).ConfigureAwait(false);
            }
            return;
        }

        if (path.Equals("/api/help/command", StringComparison.OrdinalIgnoreCase) && request.HttpMethod == "GET")
        {
            var name = request.QueryString["name"];
            if (String.IsNullOrWhiteSpace(name))
            {
                await WriteJsonAsync(response, 400, new { error = "A command name is required." }).ConfigureAwait(false);
                return;
            }

            try
            {
                var result = await _completion.GetHelpAsync(name, cancellationToken).ConfigureAwait(false);
                await WriteJsonAsync(response, 200, result).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                await WriteJsonAsync(response, 503, new { error = ex.Message }).ConfigureAwait(false);
            }
            return;
        }

        if (path.Equals("/api/scripts", StringComparison.OrdinalIgnoreCase))
        {
            if (request.HttpMethod == "GET")
            {
                if (File.Exists(_paths.ScriptsPath))
                    await WriteFileAsync(response, _paths.ScriptsPath, "application/json; charset=utf-8").ConfigureAwait(false);
                else
                    await WriteJsonAsync(response, 200, Array.Empty<object>()).ConfigureAwait(false);
                return;
            }

            if (request.HttpMethod == "PUT")
            {
                var body = await ReadTextAsync(request, cancellationToken).ConfigureAwait(false);
                File.WriteAllText(_paths.ScriptsPath, body ?? "[]", new UTF8Encoding(false));
                await WriteJsonAsync(response, 200, new { ok = true }).ConfigureAwait(false);
                return;
            }
        }

        if (path.Equals("/api/sessions", StringComparison.OrdinalIgnoreCase) && request.HttpMethod == "GET")
        {
            await WriteJsonAsync(response, 200, new
            {
                items = _sessions.Values.Select(session => new
                {
                    id = session.Id,
                    title = session.Title,
                    pid = session.Pid,
                    startedAt = session.StartedAt.ToString("o")
                }).ToArray()
            }).ConfigureAwait(false);
            return;
        }

        if (path.StartsWith("/api/sessions/", StringComparison.OrdinalIgnoreCase))
        {
            var suffix = path.Substring("/api/sessions/".Length).Trim('/');
            var parts = suffix.Split('/', StringSplitOptions.RemoveEmptyEntries);
            var sessionId = parts.Length > 0 ? parts[0] : null;

            if (sessionId != null && parts.Length == 2 && parts[1].Equals("run", StringComparison.OrdinalIgnoreCase) && request.HttpMethod == "POST")
            {
                if (!_sessions.TryGetValue(sessionId, out var session))
                {
                    await WriteJsonAsync(response, 404, new { error = "The terminal session was not found." }).ConfigureAwait(false);
                    return;
                }

                var body = await ReadJsonAsync<RunRequest>(request, cancellationToken).ConfigureAwait(false);
                if (body == null || String.IsNullOrWhiteSpace(body.Script))
                {
                    await WriteJsonAsync(response, 400, new { error = "A script is required." }).ConfigureAwait(false);
                    return;
                }

                var runPath = WriteRunScript(body.Script, body.ConfirmPreference);
                await WaitForSessionReadyAsync(session, cancellationToken).ConfigureAwait(false);
                var command = body.SendBlock
                    ? $"& '{runPath.Replace("'", "''")}'\r"
                    : $". '{runPath.Replace("'", "''")}'\r";
                await session.WriteAsync(command, cancellationToken).ConfigureAwait(false);
                await WriteJsonAsync(response, 200, new { ok = true, path = runPath }).ConfigureAwait(false);
                return;
            }

            if (sessionId != null && parts.Length == 2 && parts[1].Equals("command", StringComparison.OrdinalIgnoreCase) && request.HttpMethod == "POST")
            {
                if (!_sessions.TryGetValue(sessionId, out var session))
                {
                    await WriteJsonAsync(response, 404, new { error = "The terminal session was not found." }).ConfigureAwait(false);
                    return;
                }

                var body = await ReadJsonAsync<RunRequest>(request, cancellationToken).ConfigureAwait(false);
                if (body == null || String.IsNullOrWhiteSpace(body.Command))
                {
                    await WriteJsonAsync(response, 400, new { error = "A command is required." }).ConfigureAwait(false);
                    return;
                }

                await WaitForSessionReadyAsync(session, cancellationToken).ConfigureAwait(false);
                await session.WriteAsync(body.Command + "\r", cancellationToken).ConfigureAwait(false);
                await WriteJsonAsync(response, 200, new { ok = true }).ConfigureAwait(false);
                return;
            }
        }

        await WriteJsonAsync(response, 404, new { error = "Not found." }).ConfigureAwait(false);
    }

    private async Task HandleTerminalWebSocketAsync(HttpListenerContext context, string path, CancellationToken cancellationToken)
    {
        var id = path.Substring("/ws/terminal/".Length).Trim('/');
        if (String.IsNullOrWhiteSpace(id))
            id = Guid.NewGuid().ToString("N");

        var title = context.Request.QueryString["title"] ?? "PowerShell";
        var columns = Int32.TryParse(context.Request.QueryString["cols"], out var cols) ? cols : 120;
        var rows = Int32.TryParse(context.Request.QueryString["rows"], out var parsedRows) ? parsedRows : 30;

        var webSocket = await context.AcceptWebSocketAsync(null).ConfigureAwait(false);
        var socket = webSocket.WebSocket;

        var pwsh = PowerShellLocator.Locate();
        var current = GetCurrentConnection();
        var readyPath = GetSessionReadyPath(id);
        try { File.Delete(readyPath); } catch { }
        var session = await PowerShellSession.StartAsync(
            id,
            title,
            pwsh,
            _paths.BootstrapPath,
            _paths.WorkspaceDirectory,
            _paths.ModuleManifest,
            current.Url,
            current.Name,
            current.Token,
            _hostProxy,
            ProxyBaseUrl,
            _token,
            readyPath,
            columns,
            rows,
            cancellationToken).ConfigureAwait(false);

        _sessions[id] = session;
        var sendLock = new SemaphoreSlim(1, 1);
        var closed = 0;

        async Task SendAsync(byte[] data, WebSocketMessageType type)
        {
            await sendLock.WaitAsync(CancellationToken.None).ConfigureAwait(false);
            try
            {
                if (socket.State == WebSocketState.Open)
                    await socket.SendAsync(data, type, true, CancellationToken.None).ConfigureAwait(false);
            }
            catch
            {
            }
            finally
            {
                sendLock.Release();
            }
        }

        session.Output += chunk =>
        {
            _ = SendAsync(chunk, WebSocketMessageType.Binary);
        };

        session.Exited += code =>
        {
            if (Interlocked.Exchange(ref closed, 1) == 0)
            {
                var message = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new { type = "exit", code }, JsonOptions));
                _ = SendAsync(message, WebSocketMessageType.Text).ContinueWith(_ =>
                {
                    try { socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "Process exited", CancellationToken.None).GetAwaiter().GetResult(); } catch { }
                });
            }
        };

        try
        {
            var buffer = new byte[8192];
            while (socket.State == WebSocketState.Open)
            {
                var result = await socket.ReceiveAsync(buffer, cancellationToken).ConfigureAwait(false);
                if (result.MessageType == WebSocketMessageType.Close)
                    break;

                if (result.MessageType == WebSocketMessageType.Binary)
                {
                    if (result.Count > 0)
                    {
                        var data = new byte[result.Count];
                        Buffer.BlockCopy(buffer, 0, data, 0, result.Count);
                        await session.WriteAsync(data, cancellationToken).ConfigureAwait(false);
                    }
                    continue;
                }

                if (result.MessageType == WebSocketMessageType.Text && result.Count > 0)
                {
                    var text = Encoding.UTF8.GetString(buffer, 0, result.Count);
                    try
                    {
                        using var document = JsonDocument.Parse(text);
                        var root = document.RootElement;
                        if (root.TryGetProperty("type", out var type))
                        {
                            if (type.GetString() == "resize" &&
                                root.TryGetProperty("cols", out var colsElement) &&
                                root.TryGetProperty("rows", out var rowsElement))
                            {
                                session.Resize(colsElement.GetInt32(), rowsElement.GetInt32());
                            }
                            else if (type.GetString() == "input" && root.TryGetProperty("data", out var dataElement))
                            {
                                await session.WriteAsync(dataElement.GetString() ?? "", cancellationToken).ConfigureAwait(false);
                            }
                        }
                    }
                    catch (JsonException)
                    {
                        await session.WriteAsync(text, cancellationToken).ConfigureAwait(false);
                    }
                }
            }
        }
        catch (OperationCanceledException)
        {
        }
        catch (WebSocketException)
        {
        }
        finally
        {
            _sessions.TryRemove(id, out _);
            await session.DisposeAsync().ConfigureAwait(false);
            sendLock.Dispose();
            try
            {
                socket.Dispose();
            }
            catch
            {
            }
        }
    }

    private async Task HandleGalleryAsync(HttpListenerContext context, string path, CancellationToken cancellationToken)
    {
        var request = context.Request;
        var response = context.Response;

        try
        {
            if (path.Equals("/api/gallery/auth", StringComparison.OrdinalIgnoreCase) && request.HttpMethod == "GET")
            {
                await WriteJsonAsync(response, 200, new
                {
                    authenticated = _gallery.IsAuthenticated,
                    username = _gallery.CurrentUsername
                }).ConfigureAwait(false);
                return;
            }

            if (path.Equals("/api/gallery/auth/device", StringComparison.OrdinalIgnoreCase) && request.HttpMethod == "POST")
            {
                var result = await _gallery.InitiateDeviceFlowAsync().ConfigureAwait(false);
                await WriteJsonAsync(response, 200, new
                {
                    success = result.Success,
                    message = result.Message,
                    userCode = result.UserCode,
                    verificationUri = result.VerificationUri
                }).ConfigureAwait(false);
                return;
            }

            if (path.Equals("/api/gallery/auth/poll", StringComparison.OrdinalIgnoreCase) && request.HttpMethod == "POST")
            {
                var result = await _gallery.PollDeviceFlowAsync().ConfigureAwait(false);
                await WriteJsonAsync(response, 200, new
                {
                    success = result.Success,
                    message = result.Message,
                    pending = result.Pending,
                    username = _gallery.CurrentUsername
                }).ConfigureAwait(false);
                return;
            }

            if (path.Equals("/api/gallery/auth/token", StringComparison.OrdinalIgnoreCase) && request.HttpMethod == "POST")
            {
                var body = await ReadJsonAsync<GalleryTokenRequest>(request, cancellationToken).ConfigureAwait(false);
                if (body == null || String.IsNullOrWhiteSpace(body.Token))
                {
                    await WriteJsonAsync(response, 400, new { error = "A GitHub token is required." }).ConfigureAwait(false);
                    return;
                }
                var result = await _gallery.AuthenticateWithTokenAsync(body.Token).ConfigureAwait(false);
                await WriteJsonAsync(response, 200, new { success = result.Success, message = result.Message, username = _gallery.CurrentUsername }).ConfigureAwait(false);
                return;
            }

            if (path.Equals("/api/gallery/auth/logout", StringComparison.OrdinalIgnoreCase) && request.HttpMethod == "POST")
            {
                _gallery.Logout();
                await WriteJsonAsync(response, 200, new { ok = true }).ConfigureAwait(false);
                return;
            }

            if (path.Equals("/api/gallery/tags", StringComparison.OrdinalIgnoreCase) && request.HttpMethod == "GET")
            {
                var tags = await _gallery.GetAvailableTagsAsync().ConfigureAwait(false);
                await WriteJsonAsync(response, 200, new { items = tags }).ConfigureAwait(false);
                return;
            }

            if (path.Equals("/api/gallery/items", StringComparison.OrdinalIgnoreCase) && request.HttpMethod == "GET")
            {
                var query = request.QueryString;
                var tags = (query["tags"] ?? "")
                    .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                    .ToList();
                var items = await _gallery.GetDiscussionsAsync(query["search"], tags, String.Equals(query["mine"], "true", StringComparison.OrdinalIgnoreCase)).ConfigureAwait(false);
                await WriteJsonAsync(response, 200, new { items }).ConfigureAwait(false);
                return;
            }

            if (path.Equals("/api/gallery/items", StringComparison.OrdinalIgnoreCase) && request.HttpMethod == "POST")
            {
                var body = await ReadJsonAsync<GallerySaveRequest>(request, cancellationToken).ConfigureAwait(false);
                if (body == null || String.IsNullOrWhiteSpace(body.Title) || String.IsNullOrWhiteSpace(body.Script))
                {
                    await WriteJsonAsync(response, 400, new { error = "A title and script are required." }).ConfigureAwait(false);
                    return;
                }
                var item = await _gallery.CreateDiscussionAsync(body.Title, BuildGalleryBody(body.Description, body.Script), body.Tags ?? new List<string>()).ConfigureAwait(false);
                await WriteJsonAsync(response, 200, new { item }).ConfigureAwait(false);
                return;
            }

            if (path.Equals("/api/gallery/items/update", StringComparison.OrdinalIgnoreCase) && request.HttpMethod == "POST")
            {
                var body = await ReadJsonAsync<GalleryUpdateRequest>(request, cancellationToken).ConfigureAwait(false);
                if (body == null || String.IsNullOrWhiteSpace(body.Id) || String.IsNullOrWhiteSpace(body.Title) || String.IsNullOrWhiteSpace(body.Script))
                {
                    await WriteJsonAsync(response, 400, new { error = "A discussion id, title and script are required." }).ConfigureAwait(false);
                    return;
                }
                await _gallery.UpdateDiscussionAsync(body.Id, body.Title, BuildGalleryBody(body.Description, body.Script), body.Tags ?? new List<string>()).ConfigureAwait(false);
                await WriteJsonAsync(response, 200, new { ok = true }).ConfigureAwait(false);
                return;
            }

            if (path.StartsWith("/api/gallery/items/", StringComparison.OrdinalIgnoreCase))
            {
                var suffix = path.Substring("/api/gallery/items/".Length).Trim('/');
                var parts = suffix.Split('/', StringSplitOptions.RemoveEmptyEntries);

                if (parts.Length == 1 && Int32.TryParse(parts[0], out var number) && request.HttpMethod == "GET")
                {
                    var item = await _gallery.GetDiscussionAsync(number).ConfigureAwait(false);
                    await WriteJsonAsync(response, 200, new { item }).ConfigureAwait(false);
                    return;
                }

                if (parts.Length == 2 && request.HttpMethod == "POST")
                {
                    var action = parts[1].ToLowerInvariant();
                    var body = await ReadJsonAsync<GalleryActionRequest>(request, cancellationToken).ConfigureAwait(false);
                    if (body == null || String.IsNullOrWhiteSpace(body.Id))
                    {
                        await WriteJsonAsync(response, 400, new { error = "A discussion id is required." }).ConfigureAwait(false);
                        return;
                    }

                    switch (action)
                    {
                        case "upvote":
                            await _gallery.UpvoteDiscussionAsync(body.Id).ConfigureAwait(false);
                            break;
                        case "reaction":
                            await _gallery.AddReactionAsync(body.Id, body.Reaction ?? "THUMBS_DOWN").ConfigureAwait(false);
                            break;
                        case "close":
                            await _gallery.CloseDiscussionAsync(body.Id).ConfigureAwait(false);
                            break;
                        case "comments":
                            if (String.IsNullOrWhiteSpace(body.Body))
                            {
                                await WriteJsonAsync(response, 400, new { error = "A comment body is required." }).ConfigureAwait(false);
                                return;
                            }
                            await _gallery.AddCommentAsync(body.Id, body.Body, body.ReplyToId).ConfigureAwait(false);
                            break;
                        default:
                            await WriteJsonAsync(response, 404, new { error = "Unknown gallery action." }).ConfigureAwait(false);
                            return;
                    }

                    await WriteJsonAsync(response, 200, new { ok = true }).ConfigureAwait(false);
                    return;
                }
            }

            await WriteJsonAsync(response, 404, new { error = "Unknown gallery endpoint." }).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            await WriteJsonAsync(response, 400, new { error = ex.Message }).ConfigureAwait(false);
        }
    }

    private static string BuildGalleryBody(string? description, string script)
    {
        var text = (description ?? "").Trim();
        return String.IsNullOrEmpty(text) ? $"```powershell\n{script}\n```" : $"{text}\n\n```powershell\n{script}\n```";
    }

    private async Task ServeStaticAsync(HttpListenerResponse response, string path)
    {
        var relative = path.TrimStart('/').Replace('/', Path.DirectorySeparatorChar);
        if (relative.Length == 0)
            relative = "index.html";

        var root = Path.GetFullPath(_paths.WwwRoot);
        var fullPath = Path.GetFullPath(Path.Combine(root, relative));
        if (!fullPath.StartsWith(root, StringComparison.OrdinalIgnoreCase) || !File.Exists(fullPath))
        {
            await WriteTextAsync(response, 404, "Not found", "text/plain; charset=utf-8").ConfigureAwait(false);
            return;
        }

        response.Headers.Add("Cache-Control", "public, max-age=3600");
        await WriteFileAsync(response, fullPath, GetContentType(fullPath)).ConfigureAwait(false);
    }

    private static string GetContentType(string path)
    {
        return Path.GetExtension(path).ToLowerInvariant() switch
        {
            ".html" => "text/html; charset=utf-8",
            ".js" => "text/javascript; charset=utf-8",
            ".mjs" => "text/javascript; charset=utf-8",
            ".css" => "text/css; charset=utf-8",
            ".json" => "application/json; charset=utf-8",
            ".map" => "application/json; charset=utf-8",
            ".svg" => "image/svg+xml",
            ".png" => "image/png",
            ".ico" => "image/x-icon",
            ".woff" => "font/woff",
            ".woff2" => "font/woff2",
            ".ttf" => "font/ttf",
            _ => "application/octet-stream"
        };
    }

    private string GetSessionReadyPath(string id)
    {
        var safe = new string(id.Where(char.IsLetterOrDigit).ToArray());
        return Path.Combine(_paths.WorkspaceDirectory, "sessions", $"ready-{safe}.ready");
    }

    private static async Task WaitForSessionReadyAsync(PowerShellSession session, CancellationToken cancellationToken)
    {
        var deadline = DateTime.UtcNow.AddSeconds(60);
        while (!File.Exists(session.ReadyPath) && DateTime.UtcNow < deadline)
        {
            await Task.Delay(100, cancellationToken).ConfigureAwait(false);
        }
    }

    private string WriteRunScript(string script, string? confirmPreference)
    {
        var name = $"run-{DateTimeOffset.UtcNow:yyyyMMdd-HHmmssfff}-{Guid.NewGuid():N}.ps1";
        var path = Path.Combine(_paths.RunsDirectory, name);
        var level = new[] { "None", "Low", "Medium", "High" }
            .FirstOrDefault(candidate => String.Equals(candidate, confirmPreference, StringComparison.OrdinalIgnoreCase));
        var content = level == null ? script : $"$ConfirmPreference = '{level}'\r\n{script}";
        File.WriteAllText(path, content, new UTF8Encoding(false));
        return path;
    }

    private bool IsAuthorized(HttpListenerRequest request)
    {
        return IsToken(request.Headers["X-Workspace-Token"]);
    }

    private bool IsToken(string? value)
    {
        if (String.IsNullOrEmpty(value))
            return false;

        var expected = Encoding.UTF8.GetBytes(_token);
        var provided = Encoding.UTF8.GetBytes(value);
        return expected.Length == provided.Length &&
               CryptographicOperations.FixedTimeEquals(expected, provided);
    }

    private object? ReadConnectionStatus()
    {
        var path = Path.Combine(_paths.WorkspaceDirectory, "connection-status.json");
        if (!File.Exists(path))
            return null;

        try
        {
            return JsonSerializer.Deserialize<JsonElement>(File.ReadAllText(path));
        }
        catch
        {
            return null;
        }
    }

    private void WriteHandshake()
    {
        var handshake = new WorkspaceHandshake
        {
            State = State,
            Url = State == "running" ? Url : null,
            Token = State == "running" ? _token : null,
            Port = Port,
            Pid = Environment.ProcessId,
            ConnectionUrl = _connectionUrl,
            ConnectionName = _connectionName,
            WorkingDirectory = _paths.WorkspaceDirectory,
            StartedAt = StartedAt,
            UpdatedAt = DateTimeOffset.UtcNow.ToString("o"),
            Error = Error
        };

        _paths.WriteUserOnlyFile(_paths.HandshakePath, handshake.ToJson());
        _paths.TouchHeartbeat();
        _lastHandshakeUpdate = DateTimeOffset.UtcNow;
    }

    private void TouchHandshake()
    {
        if (DateTimeOffset.UtcNow - _lastHandshakeUpdate < TimeSpan.FromSeconds(5))
        {
            _paths.TouchHeartbeat();
            return;
        }

        WriteHandshake();
    }

    private static async Task<T?> ReadJsonAsync<T>(HttpListenerRequest request, CancellationToken cancellationToken)
    {
        if (!request.HasEntityBody)
            return default;

        using var reader = new StreamReader(request.InputStream, request.ContentEncoding ?? Encoding.UTF8);
        var text = await reader.ReadToEndAsync(cancellationToken).ConfigureAwait(false);
        if (String.IsNullOrWhiteSpace(text))
            return default;

        return JsonSerializer.Deserialize<T>(text, JsonOptions);
    }

    private static async Task<string?> ReadTextAsync(HttpListenerRequest request, CancellationToken cancellationToken)
    {
        if (!request.HasEntityBody)
            return null;

        using var reader = new StreamReader(request.InputStream, request.ContentEncoding ?? Encoding.UTF8);
        return await reader.ReadToEndAsync(cancellationToken).ConfigureAwait(false);
    }

    private static async Task<byte[]?> ReadBodyBytesAsync(HttpListenerRequest request, CancellationToken cancellationToken)
    {
        if (!request.HasEntityBody)
            return null;

        using var stream = new MemoryStream();
        await request.InputStream.CopyToAsync(stream, cancellationToken).ConfigureAwait(false);
        return stream.ToArray();
    }

    private static async Task WriteBytesAsync(HttpListenerResponse response, int status, byte[] bytes, string contentType)
    {
        response.StatusCode = status;
        response.ContentType = contentType;
        response.ContentLength64 = bytes.Length;
        await response.OutputStream.WriteAsync(bytes).ConfigureAwait(false);
        response.Close();
    }

    private static async Task WriteJsonAsync(HttpListenerResponse response, int status, object value)
    {
        byte[] bytes;
        if (value is Newtonsoft.Json.Linq.JToken token)
        {
            bytes = Encoding.UTF8.GetBytes(token.ToString(Newtonsoft.Json.Formatting.None));
        }
        else
        {
            bytes = JsonSerializer.SerializeToUtf8Bytes(value, JsonOptions);
        }

        response.StatusCode = status;
        response.ContentType = "application/json; charset=utf-8";
        response.ContentLength64 = bytes.Length;
        await response.OutputStream.WriteAsync(bytes).ConfigureAwait(false);
        response.Close();
    }

    private static async Task WriteTextAsync(HttpListenerResponse response, int status, string text, string contentType)
    {
        var bytes = Encoding.UTF8.GetBytes(text);
        response.StatusCode = status;
        response.ContentType = contentType;
        response.ContentLength64 = bytes.Length;
        await response.OutputStream.WriteAsync(bytes).ConfigureAwait(false);
        response.Close();
    }

    private static async Task WriteFileAsync(HttpListenerResponse response, string path, string contentType)
    {
        var bytes = await File.ReadAllBytesAsync(path).ConfigureAwait(false);
        response.StatusCode = 200;
        response.ContentType = contentType;
        response.ContentLength64 = bytes.Length;
        await response.OutputStream.WriteAsync(bytes).ConfigureAwait(false);
        response.Close();
    }

    public async ValueTask DisposeAsync()
    {
        State = "stopped";
        _cancellation.Cancel();

        try
        {
            _listener?.Stop();
            _listener?.Close();
        }
        catch
        {
        }

        foreach (var session in _sessions.Values)
        {
            try
            {
                await session.DisposeAsync().ConfigureAwait(false);
            }
            catch
            {
            }
        }
        _sessions.Clear();

        try
        {
            await _completion.DisposeAsync().ConfigureAwait(false);
        }
        catch
        {
        }

        try
        {
            _gallery.Dispose();
        }
        catch
        {
        }

        try
        {
            if (_acceptTask != null)
                await _acceptTask.WaitAsync(TimeSpan.FromSeconds(5)).ConfigureAwait(false);
        }
        catch
        {
        }

        WriteHandshake();
        try
        {
            File.Delete(_paths.HeartbeatPath);
        }
        catch
        {
        }

        _cancellation.Dispose();
        _listener = null;
    }

    private sealed class CompletionRequest
    {
        public string? Script { get; set; }
        public int Cursor { get; set; }
    }

    private sealed class RunRequest
    {
        public string? Script { get; set; }
        public string? Command { get; set; }
        public string? ConfirmPreference { get; set; }
        public bool SendBlock { get; set; }
    }

    private sealed class GalleryTokenRequest
    {
        public string? Token { get; set; }
    }

    private class GallerySaveRequest
    {
        public string? Title { get; set; }
        public string? Description { get; set; }
        public string? Script { get; set; }
        public List<string>? Tags { get; set; }
    }

    private sealed class GalleryUpdateRequest : GallerySaveRequest
    {
        public string? Id { get; set; }
    }

    private sealed class GalleryActionRequest
    {
        public string? Id { get; set; }
        public string? Body { get; set; }
        public string? ReplyToId { get; set; }
        public string? Reaction { get; set; }
    }

}



