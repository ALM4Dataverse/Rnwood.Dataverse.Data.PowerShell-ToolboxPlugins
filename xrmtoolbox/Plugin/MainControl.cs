using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Threading.Tasks;
using System.Linq;
using System.Xml.Linq;
using System.Windows.Forms;
using McTools.Xrm.Connection;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Xrm.Sdk;
using Microsoft.Xrm.Sdk.Discovery;
using Microsoft.Xrm.Tooling.Connector;
using XrmToolBox.Extensibility;
using XrmToolBox.Extensibility.Interfaces;

namespace Rnwood.Dataverse.Data.PowerShell.XrmToolboxPlugin
{
    public class MainControl : PluginControlBase, IGitHubPlugin, IPayPalPlugin
    {
        private readonly WebView2 webView;
        private readonly System.Windows.Forms.Label waitingLabel;
        private readonly Timer connectionTimer;
        private WorkerClient worker;
        private ConnectionDetail latestDetail;
        private IOrganizationService latestService;
        private string startedUrl = "";
        private string startedToken = "";
        private bool starting;
        private bool restartPending;
        private bool newWindowHooked;
        private bool requestedConnection;

        public MainControl()
        {
            webView = new WebView2
            {
                Dock = DockStyle.Fill,
                DefaultBackgroundColor = Color.White,
                Visible = false
            };
            waitingLabel = new System.Windows.Forms.Label
            {
                Dock = DockStyle.Fill,
                TextAlign = ContentAlignment.MiddleCenter,
                Padding = new Padding(40),
                Text = "Waiting for an XrmToolBox connection...\r\n\r\nSelect a Dataverse environment in XrmToolBox to start the PowerShell workspace."
            };
            Controls.Add(waitingLabel);
            Controls.Add(webView);
            Load += OnPluginLoad;
            connectionTimer = new Timer { Interval = 1000 };
            connectionTimer.Tick += async (_, __) =>
            {
                if (worker == null && !starting)
                {
                    await TryStartWorkspaceAsync();
                }
            };
            connectionTimer.Start();
            Disposed += (_, __) =>
            {
                connectionTimer.Stop();
                connectionTimer.Dispose();
                worker?.Dispose();
            };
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

            await TryStartWorkspaceAsync();
        }

        public override void UpdateConnection(IOrganizationService newService, ConnectionDetail detail, string actionName, object parameter)
        {
            base.UpdateConnection(newService, detail, actionName, parameter);
            latestDetail = detail;
            latestService = newService;
            if (!IsHandleCreated)
            {
                return;
            }

            if (starting)
            {
                restartPending = true;
                return;
            }

            BeginInvoke(new Action(async () => await TryStartWorkspaceAsync()));
        }

        protected override void OnConnectionUpdated(ConnectionUpdatedEventArgs e)
        {
            base.OnConnectionUpdated(e);
            latestService = e.Service;
            latestDetail = e.ConnectionDetail;
            _ = TryStartWorkspaceAsync();
        }

        private async Task TryStartWorkspaceAsync()
        {
            if (starting)
            {
                restartPending = true;
                return;
            }

            var detail = latestDetail ?? ConnectionDetail;
            var url = ResolveConnectionUrl(detail);
            var service = detail?.ServiceClient ?? latestService as CrmServiceClient ?? Service as CrmServiceClient;
            var token = service?.CurrentAccessToken ?? "";
            if (string.IsNullOrWhiteSpace(url) || string.IsNullOrWhiteSpace(token))
            {
                ShowWaiting();
                if (!requestedConnection && IsHandleCreated)
                {
                    requestedConnection = true;
                    // Ask XrmToolBox to show its connection picker and call UpdateConnection
                    // with the selected environment. Opening the tool from the command line
                    // or before connecting otherwise leaves Service empty.
                    BeginInvoke(new Action(RequestConnection));
                }
                return;
            }

            if (worker != null &&
                string.Equals(url, startedUrl, StringComparison.OrdinalIgnoreCase) &&
                string.Equals(token, startedToken, StringComparison.Ordinal))
            {
                ShowWorkspace();
                return;
            }

            if (worker != null)
            {
                starting = true;
                try
                {
                    // Keep the existing consoles. The worker records the connection on
                    // each console when it opens, so only new tabs move to the new
                    // environment.
                    await worker.SetConnectionAsync(url, detail?.ConnectionName ?? "XrmToolBox", token);
                    startedUrl = url;
                    startedToken = token;
                    ShowWorkspace();
                }
                catch (Exception ex)
                {
                    waitingLabel.Text = $"Failed to switch the PowerShell workspace connection.\r\n\r\n{ex.Message}\r\n\r\nSelect the environment again to retry.";
                    MessageBox.Show(
                        this,
                        $"Failed to switch the PowerShell workspace connection.\r\n\r\n{ex.Message}",
                        "PowerShell Scripting Workspace",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error);
                }
                finally
                {
                    starting = false;
                    if (restartPending)
                    {
                        restartPending = false;
                        BeginInvoke(new Action(async () => await TryStartWorkspaceAsync()));
                    }
                }
                return;
            }

            starting = true;
            try
            {
                worker?.Dispose();
                worker = null;

                var pluginDirectory = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location) ?? "";
                var workerPath = Path.Combine(pluginDirectory, "worker", "Rnwood.Dataverse.Data.PowerShell.ToolboxWorker.exe");
                if (!File.Exists(workerPath))
                {
                    throw new FileNotFoundException("The bundled workspace worker was not found.", workerPath);
                }

                worker = new WorkerClient(workerPath, FindForm()?.Handle ?? Handle);
                var workspaceUrl = await worker.StartAsync(
                    url,
                    detail?.ConnectionName ?? "XrmToolBox",
                    token);
                startedUrl = url;
                startedToken = token;

                await webView.EnsureCoreWebView2Async();
                if (!newWindowHooked)
                {
                    webView.CoreWebView2.NewWindowRequested += (_, args) =>
                    {
                        args.Handled = true;
                        OpenExternal(args.Uri);
                    };
                    newWindowHooked = true;
                }
                webView.Source = new Uri(workspaceUrl);
                ShowWorkspace();
            }
            catch (Exception ex)
            {
                worker?.Dispose();
                worker = null;
                waitingLabel.Text = $"Failed to start the PowerShell workspace.\r\n\r\n{ex.Message}\r\n\r\nSelect an environment in XrmToolBox to retry.";
                MessageBox.Show(
                    this,
                    $"Failed to start the PowerShell workspace.\r\n\r\n{ex.Message}",
                    "PowerShell Scripting Workspace",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
            }
            finally
            {
                starting = false;
                if (restartPending)
                {
                    restartPending = false;
                    BeginInvoke(new Action(async () => await TryStartWorkspaceAsync()));
                }
            }
        }

        private void RequestConnection()
        {
            try
            {
                RaiseRequestConnectionEvent(new RequestConnectionEventArgs { ActionName = "WorkspaceConnection" });
            }
            catch
            {
                // XrmToolBox may not be ready to show the picker yet; the timer retries.
                requestedConnection = false;
            }
        }

        private static void OpenExternal(string uri)
        {
            if (!Uri.TryCreate(uri, UriKind.Absolute, out var parsed) ||
                (parsed.Scheme != Uri.UriSchemeHttps && parsed.Scheme != Uri.UriSchemeHttp))
            {
                return;
            }

            try
            {
                Process.Start(new ProcessStartInfo(parsed.AbsoluteUri) { UseShellExecute = true });
            }
            catch
            {
                // The browser may be unavailable; leave the URI visible in the UI.
            }
        }

        private void ShowWaiting()
        {
            waitingLabel.Visible = true;
            webView.Visible = false;
        }

        private void ShowWorkspace()
        {
            waitingLabel.Visible = false;
            webView.Visible = true;
        }

        private string ResolveConnectionUrl(ConnectionDetail detail)
        {
            var url = GetConnectionUrl(detail);
            if (!string.IsNullOrWhiteSpace(url))
            {
                return url;
            }

            var service = detail?.ServiceClient ?? Service as CrmServiceClient;
            if (service != null)
            {
                url = GetConnectionUrl(service);
                if (!string.IsNullOrWhiteSpace(url))
                {
                    return url;
                }
            }

            url = GetServiceEndpointUrl(latestService ?? Service);
            return !string.IsNullOrWhiteSpace(url) ? url : ResolveXrmToolBoxConnectionUrl();
        }

        private static string ResolveXrmToolBoxConnectionUrl()
        {
            try
            {
                var root = GetXrmToolBoxRoot();
                if (string.IsNullOrWhiteSpace(root))
                {
                    return "";
                }

                var settingsPath = Path.Combine(root, "Settings", "XrmToolBox.Settings.xml");
                var connectionsPath = Path.Combine(root, "Connections", "ConnectionsList.Default.xml");
                if (!File.Exists(settingsPath) || !File.Exists(connectionsPath))
                {
                    return "";
                }

                var lastConnection = XDocument.Load(settingsPath).Root?.Element("LastConnection")?.Value;
                var details = XDocument.Load(connectionsPath).Root?.Element("Connections")?.Elements("ConnectionDetail");
                if (details == null)
                {
                    return "";
                }

                XElement selected = null;
                if (!string.IsNullOrWhiteSpace(lastConnection))
                {
                    selected = details.FirstOrDefault(detail =>
                        string.Equals((string)detail.Element("ConnectionName"), lastConnection, StringComparison.OrdinalIgnoreCase));
                }

                selected = selected ?? details.FirstOrDefault();
                if (selected == null)
                {
                    return "";
                }

                var url = (string)selected.Element("WebApplicationUrl");
                if (string.IsNullOrWhiteSpace(url))
                {
                    url = (string)selected.Element("OriginalUrl");
                }

                if (string.IsNullOrWhiteSpace(url))
                {
                    var serviceUrl = (string)selected.Element("OrganizationServiceUrl");
                    if (Uri.TryCreate(serviceUrl, UriKind.Absolute, out var uri))
                    {
                        url = uri.GetLeftPart(UriPartial.Authority);
                    }
                }

                return (url ?? "").TrimEnd('/');
            }
            catch
            {
                return "";
            }
        }

        private static string GetXrmToolBoxRoot()
        {
            foreach (var argument in Environment.GetCommandLineArgs())
            {
                if (argument.StartsWith("/overridepath:", StringComparison.OrdinalIgnoreCase))
                {
                    return argument.Substring("/overridepath:".Length).Trim('"');
                }
            }

            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "MscrmTools", "XrmToolBox");
        }

        private static string GetServiceEndpointUrl(IOrganizationService service)
        {
            if (service == null)
            {
                return "";
            }

            var type = service.GetType();
            foreach (var propertyName in new[] { "Endpoint", "ServiceUrl" })
            {
                var property = type.GetProperty(propertyName);
                if (property == null)
                {
                    continue;
                }

                var value = property.GetValue(service);
                if (value is Uri uri)
                {
                    return uri.GetLeftPart(UriPartial.Authority).TrimEnd('/');
                }

                if (value is string text && Uri.TryCreate(text, UriKind.Absolute, out var parsed))
                {
                    return parsed.GetLeftPart(UriPartial.Authority).TrimEnd('/');
                }
            }

            return "";
        }

        private static string GetConnectionUrl(ConnectionDetail detail)
        {
            if (detail == null)
            {
                return "";
            }

            if (!String.IsNullOrWhiteSpace(detail.WebApplicationUrl))
            {
                return detail.WebApplicationUrl.TrimEnd('/');
            }

            return GetConnectionUrl(detail.ServiceClient);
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
