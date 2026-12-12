using Newtonsoft.Json.Linq;

namespace MarkMpn.Sql4Cds.LanguageServer.Pptb
{
    /// <summary>
    /// Sends Web API batches to the Power Platform ToolBox tool over the worker JSON-RPC
    /// channel. The tool executes them with its own connection.
    /// </summary>
    public sealed class JsonRpcWebApiTransport : IWebApiTransport
    {
        private readonly string _target;
        private readonly Func<JObject, CancellationToken, Task<JToken>> _invoke;
        private readonly Action<string> _log;

        public JsonRpcWebApiTransport(string target, Func<JObject, CancellationToken, Task<JToken>> invoke, Action<string> log = null)
        {
            _target = target;
            _invoke = invoke;
            _log = log;
        }

        public async Task<IReadOnlyList<WebApiResponse>> ExecuteBatchAsync(
            IReadOnlyList<WebApiRequest> requests,
            bool continueOnError,
            IReadOnlyDictionary<string, string> headers,
            CancellationToken cancellationToken)
        {
            for (var i = 0; i < requests.Count; i++)
            {
                if (String.IsNullOrEmpty(requests[i].ContentId))
                    requests[i].ContentId = (i + 1).ToString();
            }

            var payload = new JObject
            {
                ["target"] = _target,
                // The ToolBox batch contract uses camelCase names and must not touch header
                // casing, so build the array explicitly instead of using FromObject.
                ["requests"] = new JArray(requests.Select(request =>
                {
                    var item = new JObject
                    {
                        ["method"] = request.Method,
                        ["url"] = request.Url
                    };

                    if (request.Headers != null && request.Headers.Count > 0)
                        item["headers"] = JObject.FromObject(request.Headers);
                    if (request.Body != null)
                        item["body"] = request.Body;
                    if (request.ContentId != null)
                        item["contentId"] = request.ContentId;
                    // ToolBox rejects a null changeset id, so omit it entirely.
                    if (request.ChangesetId != null)
                        item["changesetId"] = request.ChangesetId;

                    return item;
                })),
                ["continueOnError"] = continueOnError,
                ["headers"] = JObject.FromObject(headers ?? new Dictionary<string, string>())
            };

            _log?.Invoke("request " + requests.Count + " -> " + String.Join(", ", requests.Select(r => r.Method + " " + r.Url)));
            var result = await _invoke(payload, cancellationToken).ConfigureAwait(false);
            return result?.ToObject<WebApiResponse[]>() ?? Array.Empty<WebApiResponse>();
        }
    }

    /// <summary>
    /// Creates the PPTB-backed organization service used by the workspace worker.
    /// </summary>
    public static class HostProxyServiceFactory
    {
        public static PptbOrganizationService Create(
            string dataverseUrl,
            string connectionName,
            string target,
            Func<JObject, CancellationToken, Task<JToken>> invoke,
            Action<string> log = null)
        {
            return new PptbOrganizationService(
                new JsonRpcWebApiTransport(target, invoke, log),
                dataverseUrl,
                connectionName);
        }
    }
}
