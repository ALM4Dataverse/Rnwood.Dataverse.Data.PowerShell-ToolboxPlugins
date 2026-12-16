using System.Text.Json.Serialization;
using Newtonsoft.Json.Linq;
using StreamJsonRpc;

namespace Rnwood.Dataverse.Data.PowerShell.ToolboxWorker;

internal sealed class WorkspaceStartRequest
{
    public string? ConnectionUrl { get; set; }
    public string? ConnectionName { get; set; }
    public string? ConnectionId { get; set; }
    public int ConnectionSlot { get; set; }
    public string? Transport { get; set; }
}

internal sealed class WorkspaceStartResult
{
    public string Url { get; set; } = "";
    public string WorkspaceDirectory { get; set; } = "";
    public string HandshakePath { get; set; } = "";
    public string ConnectionUrl { get; set; } = "";
    public string ConnectionName { get; set; } = "";
    public int Port { get; set; }
}

internal sealed class WorkspaceConnectionResult
{
    public string ConnectionUrl { get; set; } = "";
    public string ConnectionName { get; set; } = "";
}

internal sealed class WorkspaceStatus
{
    public string State { get; set; } = "stopped";
    public string? Url { get; set; }
    public string? WorkspaceDirectory { get; set; }
    public string? HandshakePath { get; set; }
    public string? ConnectionUrl { get; set; }
    public string? ConnectionName { get; set; }
    public int? Port { get; set; }
    public int Pid { get; set; }
    public string? StartedAt { get; set; }
    public string? Error { get; set; }
}

internal sealed class WorkerMethods : IDisposable
{
    private readonly JsonRpc _rpc;
    private readonly SemaphoreSlim _gate = new(1, 1);
    private WorkspaceHost? _host;

    public WorkerMethods(JsonRpc rpc)
    {
        _rpc = rpc;
    }

    [JsonRpcMethod("platform/initialize")]
    public object Initialize(string protocol, int protocolVersion)
    {
        if (!String.Equals(protocol, "jsonrpc-stdio-v1", StringComparison.Ordinal) || protocolVersion != 1)
            throw new InvalidOperationException("Unsupported Power Platform ToolBox worker protocol.");

        return new { protocol, protocolVersion };
    }

    [JsonRpcMethod("workspace/start")]
    public async Task<WorkspaceStartResult> StartAsync(string connectionUrl, string? connectionName, string? connectionId, int connectionSlot, string? accessToken = null, string? transport = null)
    {
        // XrmToolBox can open the tool before the user selects a connection. Start the
        // workspace without a connection in that case; the host restarts it with the URL
        // when a connection is selected.
        Uri? uri = null;
        if (!String.IsNullOrWhiteSpace(connectionUrl))
        {
            if (!Uri.TryCreate(connectionUrl, UriKind.Absolute, out uri) ||
                (uri.Scheme != Uri.UriSchemeHttps && uri.Scheme != Uri.UriSchemeHttp))
                throw new ArgumentException("The Dataverse connection URL must be an absolute HTTP or HTTPS URL.", nameof(connectionUrl));
        }

        var hostProxy = String.Equals(transport, "hostApi", StringComparison.OrdinalIgnoreCase);
        if (hostProxy && String.IsNullOrWhiteSpace(connectionUrl))
            throw new ArgumentException("The ToolBox connection API transport requires a connection URL.", nameof(connectionUrl));

        await _gate.WaitAsync().ConfigureAwait(false);
        try
        {
            if (_host != null)
                throw new InvalidOperationException("The workspace is already running.");

            var trimmedUrl = (connectionUrl ?? "").TrimEnd('/');
            var resolvedName = String.IsNullOrWhiteSpace(connectionName)
                ? (uri?.Host ?? "XrmToolBox")
                : connectionName;

            Func<JObject, CancellationToken, Task<JToken>>? hostBatchInvoker = null;
            if (hostProxy)
            {
                hostBatchInvoker = async (payload, cancellationToken) =>
                    await _rpc.InvokeWithParameterObjectAsync<JToken>("dataverse/executeBatch", payload, cancellationToken).ConfigureAwait(false);
            }

            _host = new WorkspaceHost(
                trimmedUrl,
                resolvedName,
                connectionId,
                Math.Clamp(connectionSlot, 0, 9),
                accessToken,
                hostProxy,
                hostBatchInvoker);

            await _host.StartAsync().ConfigureAwait(false);

            return new WorkspaceStartResult
            {
                Url = _host.Url,
                WorkspaceDirectory = _host.WorkspaceDirectory,
                HandshakePath = _host.HandshakePath,
                ConnectionUrl = trimmedUrl,
                ConnectionName = resolvedName,
                Port = _host.Port
            };
        }
        catch
        {
            if (_host != null)
            {
                await _host.DisposeAsync().ConfigureAwait(false);
                _host = null;
            }
            throw;
        }
        finally
        {
            _gate.Release();
        }
    }

    [JsonRpcMethod("workspace/setConnection")]
    public async Task<WorkspaceConnectionResult> SetConnectionAsync(string connectionUrl, string? connectionName, string? connectionId, string? accessToken = null, string? transport = null, CancellationToken cancellationToken = default)
    {
        if (!Uri.TryCreate(connectionUrl, UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttps && uri.Scheme != Uri.UriSchemeHttp))
            throw new ArgumentException("The Dataverse connection URL must be an absolute HTTP or HTTPS URL.", nameof(connectionUrl));

        var trimmedUrl = connectionUrl.TrimEnd('/');
        var resolvedName = String.IsNullOrWhiteSpace(connectionName) ? uri.Host : connectionName;

        await _gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            if (_host == null)
                throw new InvalidOperationException("The workspace is not running.");

            // The transport is chosen when the workspace starts. Ignore a stale value from
            // the UI rather than mixing a token into a host-API workspace or vice versa.
            await _host.SetConnectionAsync(trimmedUrl, resolvedName, connectionId, accessToken, cancellationToken).ConfigureAwait(false);

            return new WorkspaceConnectionResult
            {
                ConnectionUrl = trimmedUrl,
                ConnectionName = resolvedName
            };
        }
        finally
        {
            _gate.Release();
        }
    }

    [JsonRpcMethod("workspace/status")]
    public WorkspaceStatus Status()
    {
        var host = _host;
        return host == null
            ? new WorkspaceStatus { State = "stopped", Pid = Environment.ProcessId }
            : new WorkspaceStatus
            {
                State = host.State,
                Url = host.Url,
                WorkspaceDirectory = host.WorkspaceDirectory,
                HandshakePath = host.HandshakePath,
                ConnectionUrl = host.ConnectionUrl,
                ConnectionName = host.ConnectionName,
                Port = host.Port,
                Pid = Environment.ProcessId,
                StartedAt = host.StartedAt,
                Error = host.Error
            };
    }

    [JsonRpcMethod("workspace/stop")]
    public async Task StopAsync()
    {
        await _gate.WaitAsync().ConfigureAwait(false);
        try
        {
            if (_host != null)
            {
                await _host.DisposeAsync().ConfigureAwait(false);
                _host = null;
            }
        }
        finally
        {
            _gate.Release();
        }
    }

    private async Task<JToken> ExecuteBatchAsync(int connectionSlot, JToken requests, bool continueOnError, JToken headers, CancellationToken cancellationToken)
    {
        var result = await _rpc.InvokeWithParameterObjectAsync<JToken>(
            "dataverse/executeBatch",
            new
            {
                target = connectionSlot,
                requests,
                continueOnError,
                headers
            },
            cancellationToken).ConfigureAwait(false);

        return result ?? new JArray();
    }

    public void Dispose()
    {
        try
        {
            _host?.DisposeAsync().AsTask().GetAwaiter().GetResult();
        }
        catch
        {
            // Best-effort shutdown.
        }
        _gate.Dispose();
    }
}



