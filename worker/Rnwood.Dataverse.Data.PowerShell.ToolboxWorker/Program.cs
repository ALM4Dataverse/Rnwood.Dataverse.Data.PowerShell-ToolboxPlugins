using Newtonsoft.Json;
using Newtonsoft.Json.Serialization;
using StreamJsonRpc;

namespace Rnwood.Dataverse.Data.PowerShell.ToolboxWorker;

internal static class Program
{
    private static async Task<int> Main()
    {
        // stdout is reserved for the JSON-RPC protocol. All diagnostics go to stderr.
        Console.SetOut(Console.Error);

        var formatter = new JsonMessageFormatter
        {
            JsonSerializer =
            {
                ContractResolver = new CamelCasePropertyNamesContractResolver(),
                NullValueHandling = NullValueHandling.Include
            }
        };

        using var handler = new HeaderDelimitedMessageHandler(
            Console.OpenStandardOutput(),
            Console.OpenStandardInput(),
            formatter);
        using var rpc = new JsonRpc(handler);
        using var worker = new WorkerMethods(rpc);
        rpc.AddLocalRpcTarget(worker);
        rpc.StartListening();

        Console.Error.WriteLine("PowerShell workspace worker ready; stdout is reserved for JSON-RPC.");
        await rpc.Completion.ConfigureAwait(false);
        return 0;
    }
}
