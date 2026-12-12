using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.Serialization;
using Microsoft.Xrm.Sdk;

namespace Rnwood.Dataverse.Data.PowerShell.HostProxy.Shared
{
    /// <summary>
    /// Serializes SDK requests and responses for the host proxy.
    /// </summary>
    /// <remarks>
    /// <see cref="DataContractSerializer"/> preserves the exact CLR types of SDK parameters
    /// (Guids, dates, enums and entity attribute values). JSON with type names cannot do this
    /// reliably, so the wire format is the SDK's own data contract representation.
    /// </remarks>
    public static class HostProxySerialization
    {
        private static readonly object Gate = new object();
        private static readonly Lazy<DataContractSerializer> RequestSerializer = new Lazy<DataContractSerializer>(() => CreateSerializer(typeof(OrganizationRequest)));
        private static readonly Lazy<DataContractSerializer> ResponseSerializer = new Lazy<DataContractSerializer>(() => CreateSerializer(typeof(OrganizationResponse)));

        public static byte[] SerializeRequest(OrganizationRequest request)
        {
            lock (Gate)
            {
                using var stream = new MemoryStream();
                RequestSerializer.Value.WriteObject(stream, request);
                return stream.ToArray();
            }
        }

        public static OrganizationRequest DeserializeRequest(byte[] payload)
        {
            lock (Gate)
            {
                using var stream = new MemoryStream(payload);
                return (OrganizationRequest)RequestSerializer.Value.ReadObject(stream);
            }
        }

        public static byte[] SerializeResponse(OrganizationResponse response)
        {
            lock (Gate)
            {
                using var stream = new MemoryStream();
                ResponseSerializer.Value.WriteObject(stream, response);
                return stream.ToArray();
            }
        }

        public static OrganizationResponse DeserializeResponse(byte[] payload)
        {
            lock (Gate)
            {
                using var stream = new MemoryStream(payload);
                return (OrganizationResponse)ResponseSerializer.Value.ReadObject(stream);
            }
        }

        private static DataContractSerializer CreateSerializer(Type rootType)
        {
            // Force the SDK proxy assembly to load so its request/response types are known.
            _ = typeof(Microsoft.Crm.Sdk.Messages.RetrieveCurrentOrganizationRequest).Assembly;

            var knownTypes = new HashSet<Type>();
            foreach (var assembly in AppDomain.CurrentDomain.GetAssemblies())
            {
                var name = assembly.GetName().Name ?? "";
                if (!name.StartsWith("Microsoft.Xrm.Sdk", StringComparison.Ordinal) &&
                    !name.StartsWith("Microsoft.Crm.Sdk", StringComparison.Ordinal))
                {
                    continue;
                }

                foreach (var type in GetLoadableTypes(assembly))
                {
                    if (type != null && type.IsPublic && !type.IsAbstract && rootType.IsAssignableFrom(type))
                    {
                        knownTypes.Add(type);
                    }
                }
            }

            return new DataContractSerializer(rootType, new DataContractSerializerSettings
            {
                MaxItemsInObjectGraph = int.MaxValue,
                KnownTypes = knownTypes
            });
        }

        private static IEnumerable<Type> GetLoadableTypes(Assembly assembly)
        {
            try
            {
                return assembly.GetTypes();
            }
            catch (ReflectionTypeLoadException ex)
            {
                return ex.Types.Where(type => type != null)!;
            }
        }
    }
}
