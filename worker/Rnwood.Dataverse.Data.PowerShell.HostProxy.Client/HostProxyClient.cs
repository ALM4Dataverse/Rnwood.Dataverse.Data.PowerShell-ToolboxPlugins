using System.IO;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Runtime.Serialization;
using Microsoft.Xrm.Sdk;
using Microsoft.Xrm.Sdk.Messages;
using Microsoft.Xrm.Sdk.Query;

namespace Rnwood.Dataverse.Data.PowerShell.HostProxy.Client
{
    /// <summary>
    /// An <see cref="IOrganizationService"/> that forwards SDK requests to the workspace
    /// worker, which translates them to Dataverse Web API calls executed by Power Platform
    /// ToolBox. The PowerShell process never receives an access token.
    /// </summary>
    public sealed class HostProxyOrganizationService : IOrganizationService
    {
        private readonly HttpClient _http;
        private readonly string _endpoint;
        private readonly string _workspaceToken;

        public HostProxyOrganizationService(string endpoint, string workspaceToken)
        {
            _endpoint = endpoint;
            _workspaceToken = workspaceToken;
            _http = new HttpClient { Timeout = TimeSpan.FromMinutes(10) };
        }

        public Guid Create(Entity entity)
            => ((CreateResponse)Execute(new CreateRequest { Target = entity })).id;

        public Entity Retrieve(string entityName, Guid id, ColumnSet columnSet)
            => ((RetrieveResponse)Execute(new RetrieveRequest { Target = new EntityReference(entityName, id), ColumnSet = columnSet })).Entity;

        public void Update(Entity entity)
            => Execute(new UpdateRequest { Target = entity });

        public void Delete(string entityName, Guid id)
            => Execute(new DeleteRequest { Target = new EntityReference(entityName, id) });

        public void Associate(string entityName, Guid entityId, Relationship relationship, EntityReferenceCollection relatedEntities)
            => Execute(new AssociateRequest
            {
                Target = new EntityReference(entityName, entityId),
                Relationship = relationship,
                RelatedEntities = relatedEntities
            });

        public void Disassociate(string entityName, Guid entityId, Relationship relationship, EntityReferenceCollection relatedEntities)
            => Execute(new DisassociateRequest
            {
                Target = new EntityReference(entityName, entityId),
                Relationship = relationship,
                RelatedEntities = relatedEntities
            });

        public EntityCollection RetrieveMultiple(QueryBase query)
            => ((RetrieveMultipleResponse)Execute(new RetrieveMultipleRequest { Query = query })).EntityCollection;

        public OrganizationResponse Execute(OrganizationRequest request)
        {
            if (request == null)
                throw new ArgumentNullException(nameof(request));

            using var message = new HttpRequestMessage(HttpMethod.Post, _endpoint)
            {
                Content = new ByteArrayContent(Rnwood.Dataverse.Data.PowerShell.HostProxy.Shared.HostProxySerialization.SerializeRequest(request))
            };
            message.Content.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
            message.Headers.TryAddWithoutValidation("X-Workspace-Token", _workspaceToken);

            using var response = _http.Send(message);
            if (!response.IsSuccessStatusCode)
            {
                var errorBody = response.Content.ReadAsStringAsync().GetAwaiter().GetResult();
                throw new InvalidOperationException(ReadError(errorBody, response.ReasonPhrase));
            }

            var payload = response.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult();
            return Rnwood.Dataverse.Data.PowerShell.HostProxy.Shared.HostProxySerialization.DeserializeResponse(payload)
                ?? throw new InvalidOperationException("The workspace worker returned an empty SDK response.");
        }

        private static string ReadError(string body, string fallback)
        {
            try
            {
                var error = System.Text.Json.JsonSerializer.Deserialize<ErrorPayload>(body, new System.Text.Json.JsonSerializerOptions { PropertyNameCaseInsensitive = true });
                if (!String.IsNullOrWhiteSpace(error?.Error))
                    return error.Error;
            }
            catch
            {
            }

            return String.IsNullOrWhiteSpace(body) ? fallback : body;
        }

        private sealed class ErrorPayload
        {
            public string Error { get; set; }
        }
    }

    /// <summary>
    /// Creates a real <see cref="Microsoft.PowerPlatform.Dataverse.Client.ServiceClient"/>
    /// backed by <see cref="HostProxyOrganizationService"/>.
    /// </summary>
    public static class HostProxyConnectionFactory
    {
        public static Microsoft.PowerPlatform.Dataverse.Client.ServiceClient Create(
            string dataverseUrl,
            string connectionName,
            string workerBaseUrl,
            string workspaceToken,
            string target = "primary")
        {
            // The ServiceClient's internal test constructor asks the service for its
            // instance details. Force it to go through the injected IOrganizationService
            // instead of its direct Web API login flow, which would require a token.
            var providersType = typeof(Microsoft.PowerPlatform.Dataverse.Client.ServiceClient).Assembly
                .GetType("Microsoft.PowerPlatform.Dataverse.Client.Utils.ClientServiceProviders");
            var provider = providersType?
                .GetProperty("Instance", System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic)?
                .GetValue(null) as IServiceProvider;
            var optionsDefinition = AppDomain.CurrentDomain.GetAssemblies()
                .Select(assembly => assembly.GetType("Microsoft.Extensions.Options.IOptions`1"))
                .FirstOrDefault(type => type != null);
            var optionsType = optionsDefinition?.MakeGenericType(typeof(Microsoft.PowerPlatform.Dataverse.Client.Model.ConfigurationOptions));
            var options = optionsType == null ? null : provider?.GetService(optionsType);
            var configuration = options?.GetType().GetProperty("Value")?.GetValue(options);
            configuration?.GetType().GetProperty("UseWebApiLoginFlow")?.SetValue(configuration, false);

            var service = new HostProxyOrganizationService(
                workerBaseUrl.TrimEnd('/') + "/api/host/sdk",
                workspaceToken);

            // ServiceClient's public API is sealed, but its internal constructor accepts an
            // IOrganizationService and delegates every SDK operation to it.
            var constructor = typeof(Microsoft.PowerPlatform.Dataverse.Client.ServiceClient).GetConstructor(
                System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic,
                binder: null,
                new[]
                {
                    typeof(IOrganizationService),
                    typeof(HttpClient),
                    typeof(string),
                    typeof(Version),
                    typeof(Microsoft.Extensions.Logging.ILogger)
                },
                modifiers: null);

            if (constructor == null)
            {
                throw new InvalidOperationException("The Dataverse ServiceClient proxy constructor was not found.");
            }

            return (Microsoft.PowerPlatform.Dataverse.Client.ServiceClient)constructor.Invoke(new object[]
            {
                service,
                new HttpClient { Timeout = TimeSpan.FromMinutes(10) },
                dataverseUrl,
                null,
                null
            });
        }
    }
}
