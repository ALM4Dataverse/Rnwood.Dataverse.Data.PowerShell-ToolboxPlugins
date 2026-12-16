using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace Rnwood.Dataverse.Data.PowerShell.XrmToolboxPlugin
{
    internal sealed class WorkerClient : IDisposable
    {
        private readonly Process process;
        private readonly StreamWriter input;
        private readonly StreamReader output;
        private readonly object writeLock = new object();
        private readonly Dictionary<int, TaskCompletionSource<JsonElement>> pending = new Dictionary<int, TaskCompletionSource<JsonElement>>();
        private readonly Task readLoop;
        private int nextId = 1;
        private bool disposed;

        public WorkerClient(string executablePath, IntPtr parentWindowHandle)
        {
            var startInfo = new ProcessStartInfo(executablePath)
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                WorkingDirectory = Path.GetDirectoryName(executablePath) ?? ""
            };
            if (parentWindowHandle != IntPtr.Zero)
            {
                startInfo.EnvironmentVariables["RNWOOD_WAM_PARENT_HWND"] = parentWindowHandle.ToInt64().ToString();
            }
            process = Process.Start(startInfo) ?? throw new InvalidOperationException("The workspace worker did not start.");
            input = new StreamWriter(process.StandardInput.BaseStream, new UTF8Encoding(false)) { AutoFlush = true };
            output = new StreamReader(process.StandardOutput.BaseStream, Encoding.UTF8);
            process.ErrorDataReceived += (_, args) =>
            {
                if (!String.IsNullOrWhiteSpace(args.Data))
                {
                    Debug.WriteLine($"[workspace worker] {args.Data}");
                }
            };
            process.BeginErrorReadLine();
            readLoop = Task.Run(ReadLoop);
        }

        public async Task<string> StartAsync(string connectionUrl, string connectionName, string accessToken)
        {            await SendAsync("platform/initialize", new { protocol = "jsonrpc-stdio-v1", protocolVersion = 1 }).ConfigureAwait(false);
            var result = await SendAsync("workspace/start", new
            {
                connectionUrl,
                connectionName,
                connectionId = "xrmtoolbox",
                connectionSlot = 0,
                accessToken
            }).ConfigureAwait(false);

            if (!result.TryGetProperty("url", out var urlElement) &&
                !result.TryGetProperty("Url", out urlElement))
            {
                throw new InvalidOperationException("The workspace worker did not return a workspace URL.");
            }

            return urlElement.GetString() ?? throw new InvalidOperationException("The workspace worker returned an empty URL.");
        }

        public async Task SetConnectionAsync(string connectionUrl, string connectionName, string accessToken)
        {
            await SendAsync("workspace/setConnection", new
            {
                connectionUrl,
                connectionName,
                connectionId = "xrmtoolbox",
                accessToken
            }).ConfigureAwait(false);
        }

        private async Task<JsonElement> SendAsync(string method, object parameters)
        {
            var id = Interlocked.Increment(ref nextId);
            var completion = new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
            lock (pending)
            {
                pending[id] = completion;
            }

            var payload = JsonSerializer.Serialize(new { jsonrpc = "2.0", id, method, @params = parameters });
            var bytes = Encoding.UTF8.GetByteCount(payload);
            lock (writeLock)
            {
                input.Write($"Content-Length: {bytes}\r\n\r\n{payload}");
                input.Flush();
            }

            var completed = await Task.WhenAny(completion.Task, Task.Delay(TimeSpan.FromMinutes(3))).ConfigureAwait(false);
            if (completed != completion.Task)
            {
                lock (pending)
                {
                    pending.Remove(id);
                }
                throw new TimeoutException($"The workspace worker did not answer '{method}'.");
            }

            return await completion.Task.ConfigureAwait(false);
        }

        private async Task ReadLoop()
        {
            try
            {
                while (!disposed)
                {
                    var contentLength = -1;
                    string line;
                    while (!String.IsNullOrEmpty(line = await output.ReadLineAsync().ConfigureAwait(false)))
                    {
                        if (line.StartsWith("Content-Length:", StringComparison.OrdinalIgnoreCase))
                        {
                            contentLength = Int32.Parse(line.Substring("Content-Length:".Length).Trim());
                        }
                    }

                    if (contentLength < 0)
                    {
                        continue;
                    }

                    var buffer = new char[contentLength];
                    var read = 0;
                    while (read < contentLength)
                    {
                        var count = await output.ReadAsync(buffer, read, contentLength - read).ConfigureAwait(false);
                        if (count == 0)
                        {
                            return;
                        }
                        read += count;
                    }

                    using (var document = JsonDocument.Parse(new string(buffer, 0, read)))
                    {
                        var root = document.RootElement;
                        if (root.TryGetProperty("id", out var idElement) && idElement.TryGetInt32(out var id))
                        {
                            TaskCompletionSource<JsonElement> completion;
                            lock (pending)
                            {
                                if (!pending.TryGetValue(id, out completion))
                                {
                                    continue;
                                }
                                pending.Remove(id);
                            }

                            if (root.TryGetProperty("error", out var error))
                            {
                                completion.SetException(new InvalidOperationException(error.ToString()));
                            }
                            else if (root.TryGetProperty("result", out var result))
                            {
                                completion.SetResult(result.Clone());
                            }
                            else
                            {
                                completion.SetResult(default);
                            }
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                lock (pending)
                {
                    foreach (var completion in pending.Values)
                    {
                        completion.TrySetException(ex);
                    }
                    pending.Clear();
                }
            }
        }

        public void Dispose()
        {
            if (disposed)
            {
                return;
            }
            disposed = true;
            try
            {
                if (!process.HasExited)
                {
                    process.Kill();
                }
            }
            catch
            {
            }
            input.Dispose();
            output.Dispose();
            process.Dispose();
        }
    }
}
