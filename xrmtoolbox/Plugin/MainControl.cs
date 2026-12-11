using System;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Windows.Forms;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Xrm.Sdk.Discovery;
using Microsoft.Xrm.Tooling.Connector;
using XrmToolBox.Extensibility;
using XrmToolBox.Extensibility.Interfaces;

namespace Rnwood.Dataverse.Data.PowerShell.XrmToolboxPlugin
{
    public class MainControl : PluginControlBase, IGitHubPlugin, IPayPalPlugin
    {
        private readonly WebView2 webView;
        private WorkerClient worker;

        public MainControl()
        {
            webView = new WebView2
            {
                Dock = DockStyle.Fill,
                DefaultBackgroundColor = Color.White
            };
            Controls.Add(webView);
            Load += OnPluginLoad;
            Disposed += (_, __) => worker?.Dispose();
        }

        public string RepositoryName => "Rnwood.Dataverse.Data.PowerShell";
        public string UserName => "rnwood";
        public string DonationDescription => "Support development of this PowerShell module";
        public string EmailAccount => "rob@rnwood.co.uk";

        private async void OnPluginLoad(object sender, EventArgs e)
        {
            if (DesignMode)
            {
                return;
            }

            try
            {
                var service = Service as CrmServiceClient;
                var url = GetConnectionUrl(service);
                var token = service?.CurrentAccessToken;
                var pluginDirectory = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location) ?? "";
                var workerPath = Path.Combine(pluginDirectory, "worker", "Rnwood.Dataverse.Data.PowerShell.ToolboxWorker.exe");
                if (!File.Exists(workerPath))
                {
                    throw new FileNotFoundException("The bundled workspace worker was not found.", workerPath);
                }

                worker = new WorkerClient(workerPath, FindForm()?.Handle ?? Handle);
                var workspaceUrl = await worker.StartAsync(url, service?.ConnectedOrgFriendlyName ?? "XrmToolBox", token);
                await webView.EnsureCoreWebView2Async();
                webView.Source = new Uri(workspaceUrl);
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    this,
                    $"Failed to start the PowerShell workspace.\r\n\r\n{ex.Message}",
                    "PowerShell Scripting Workspace",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
            }
        }

        private static string GetConnectionUrl(CrmServiceClient service)
        {
            if (service == null)
            {
                return "";
            }

            if (service.ConnectedOrgPublishedEndpoints != null &&
                service.ConnectedOrgPublishedEndpoints.TryGetValue(EndpointType.WebApplication, out var webApplication) &&
                !String.IsNullOrWhiteSpace(webApplication))
            {
                return webApplication.TrimEnd('/');
            }

            return service.CrmConnectOrgUriActual?.ToString().TrimEnd('/') ?? "";
        }
    }
}
