using System;
using System.IO;
using System.Reflection;
using System.Linq;
using System.IO.Compression;
using System.Windows.Forms;
using System.Threading.Tasks;
using System.Drawing;
using XrmToolBox.Extensibility;
using XrmToolBox.Extensibility.Interfaces;

namespace Rnwood.Dataverse.Data.PowerShell.XrmToolboxPluginLoader
{
    public partial class PluginLoadingControl : PluginControlBase, IGitHubPlugin, IPayPalPlugin
    {
        private Panel mainPanel;
        private ProgressBar progressBar;
        private Label statusLabel;
        private PluginControlBase realControl;
        private PictureBox pictureBox1;
        private Label titleLabel;
        private Label subtitleLabel;
        private Label hintLabel;
        private string pluginSubdir;

        public PluginLoadingControl()
        {
            InitializeComponent();

        }

        protected override void OnLoad(EventArgs e)
        {
            base.OnLoad(e);
            StartLoading();
        }

        private void InitializeComponent()
        {
            this.mainPanel = new System.Windows.Forms.Panel
            {
                Dock = System.Windows.Forms.DockStyle.Fill,
                BackColor = System.Drawing.Color.FromArgb(250, 249, 248)
            };
            this.pictureBox1 = new System.Windows.Forms.PictureBox
            {
                Image = Image.FromStream(Assembly.GetExecutingAssembly().GetManifestResourceStream("Rnwood.Dataverse.Data.PowerShell.XrmToolboxPluginLoader.module.png")),
                Size = new System.Drawing.Size(72, 72),
                SizeMode = System.Windows.Forms.PictureBoxSizeMode.Zoom,
                BackColor = System.Drawing.Color.Transparent
            };
            this.titleLabel = new System.Windows.Forms.Label
            {
                AutoSize = true,
                Font = new System.Drawing.Font("Segoe UI Semibold", 14F),
                ForeColor = System.Drawing.Color.FromArgb(36, 36, 36),
                BackColor = System.Drawing.Color.Transparent,
                Text = "Dataverse PowerShell Scripting Workspace"
            };
            this.subtitleLabel = new System.Windows.Forms.Label
            {
                AutoSize = true,
                Font = new System.Drawing.Font("Segoe UI", 9F),
                ForeColor = System.Drawing.Color.FromArgb(96, 94, 92),
                BackColor = System.Drawing.Color.Transparent,
                Text = "Rnwood.Dataverse.Data.PowerShell"
            };
            this.statusLabel = new System.Windows.Forms.Label
            {
                AutoSize = true,
                Font = new System.Drawing.Font("Segoe UI", 9F),
                ForeColor = System.Drawing.Color.FromArgb(15, 108, 189),
                BackColor = System.Drawing.Color.Transparent,
                Text = "Preparing PowerShell 7 and the module..."
            };
            this.hintLabel = new System.Windows.Forms.Label
            {
                AutoSize = true,
                Font = new System.Drawing.Font("Segoe UI", 8.25F),
                ForeColor = System.Drawing.Color.FromArgb(120, 120, 120),
                BackColor = System.Drawing.Color.Transparent,
                Text = "The first launch extracts the workspace and may take a moment."
            };
            this.progressBar = new System.Windows.Forms.ProgressBar
            {
                Size = new System.Drawing.Size(320, 4),
                Style = System.Windows.Forms.ProgressBarStyle.Marquee,
                MarqueeAnimationSpeed = 30
            };

            this.mainPanel.Controls.Add(this.pictureBox1);
            this.mainPanel.Controls.Add(this.titleLabel);
            this.mainPanel.Controls.Add(this.subtitleLabel);
            this.mainPanel.Controls.Add(this.statusLabel);
            this.mainPanel.Controls.Add(this.progressBar);
            this.mainPanel.Controls.Add(this.hintLabel);
            this.mainPanel.Resize += (_, __) => CenterContent();
            this.Controls.Add(this.mainPanel);
            this.Name = "PluginLoadingControl";
            this.Size = new System.Drawing.Size(720, 420);
            CenterContent();
        }

        private void CenterContent()
        {
            int width = Math.Max(320, mainPanel.ClientSize.Width);
            int y = Math.Max(24, (mainPanel.ClientSize.Height - 220) / 2);

            pictureBox1.SetBounds((width - 72) / 2, y, 72, 72);
            y += 84;
            titleLabel.Location = new Point(Math.Max(12, (width - titleLabel.PreferredWidth) / 2), y);
            y += titleLabel.PreferredHeight + 4;
            subtitleLabel.Location = new Point(Math.Max(12, (width - subtitleLabel.PreferredWidth) / 2), y);
            y += subtitleLabel.PreferredHeight + 20;
            statusLabel.Location = new Point(Math.Max(12, (width - statusLabel.PreferredWidth) / 2), y);
            y += statusLabel.PreferredHeight + 10;
            progressBar.SetBounds((width - 320) / 2, y, 320, 4);
            y += 16;
            hintLabel.Location = new Point(Math.Max(12, (width - hintLabel.PreferredWidth) / 2), y);
        }
        private void StartLoading()
        {
            Task.Run(() =>
            {
                try
                {
                    string pluginsDir = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
                    pluginSubdir = Path.Combine(pluginsDir, "Rnwood.Dataverse.Data.PowerShell.XrmToolboxPluginLoader");


                    // Look for an o.zip in the plugin folder; if present, extract to per-user LocalAppData and use that path to avoid long path name issues
                    var zipPath = Path.Combine(pluginSubdir, "o.zip");

                    // In debug builds, allow running directly from build output without needing the zip

#if !DEBUG
                    pluginSubdir = EnsureUnzipped(zipPath, "net48");       
#endif


                    // Set up assembly resolve
                    AppDomain.CurrentDomain.AssemblyResolve += (sender, args) =>
                    {
                        string assemblyName = new AssemblyName(args.Name).Name;
                        string dllPath = Path.Combine(pluginSubdir, assemblyName + ".dll");

                        if (File.Exists(dllPath))
                        {
                            return Assembly.LoadFrom(dllPath);
                        }

                        return null;
                    };

                    // Load the real control assembly and type
                    var assembly = Assembly.LoadFrom(Path.Combine(pluginSubdir, "Rnwood.Dataverse.Data.PowerShell.XrmToolboxPlugin.dll"));
                    var type = assembly.GetType("Rnwood.Dataverse.Data.PowerShell.XrmToolboxPlugin.MainControl");

                    //Ensure we were visible for at least 2 seconds
                    System.Threading.Thread.Sleep(2000);

                    // Update UI on UI thread
                    this.Invoke(new Action(() =>
                    {
                        realControl = (PluginControlBase)Activator.CreateInstance(type);

                        mainPanel.Controls.Clear();
                        realControl.Dock = DockStyle.Fill;
                        mainPanel.Controls.Add(realControl);

                        // Forward any pending connection updates
                        if (Service != null)
                        {
                            var method = realControl.GetType().GetMethod("OnConnectionUpdated", BindingFlags.NonPublic | BindingFlags.Instance);
                            if (method != null)
                            {
                                method.Invoke(realControl, new object[] { new ConnectionUpdatedEventArgs(Service, ConnectionDetail) });
                            }
                        }
                    }));
                }
                catch (Exception ex)
                {

                    MessageBox.Show($"Failed to load plugin: {ex.Message}", "Plugin Load Error", MessageBoxButtons.OK, MessageBoxIcon.Error);

                }
            });
        }

        private static string EnsureUnzipped(string zipPath, string targetFramework)
        {
            var pluginsBase = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Rnwood.Dataverse.Data.PowerShell", "Plugins", targetFramework);

            // Compute expected stamp from zip entry (prefer an 'assemblyversion.stamp' file inside the zip)
            string expectedStamp = null;
            try
            {
                using (var z = ZipFile.OpenRead(zipPath))
                {
                    var stampEntry = z.Entries.FirstOrDefault(e => e.Name.Equals("assemblyversion.stamp", StringComparison.OrdinalIgnoreCase));

                    using (var sr = new StreamReader(stampEntry.Open()))
                    {
                        expectedStamp = sr.ReadToEnd().Trim();
                    }
                }
            }
            catch (Exception ex)
            {
                MessageBox.Show($"Failed to read version from plugin zip: {ex.Message}", "Plugin Load Error", MessageBoxButtons.OK, MessageBoxIcon.Error);
                throw;
            }

            if (string.IsNullOrEmpty(expectedStamp))
            {
                MessageBox.Show("Could not determine plugin version from zip file.", "Plugin Load Error", MessageBoxButtons.OK, MessageBoxIcon.Error);
                throw new InvalidOperationException("Could not determine plugin version from zip file.");
            }

            // Extract into a folder named after the plugin version. XrmToolBox keeps the
            // previously loaded assemblies locked for the life of the process, so an
            // in-place replace after an update would fail. A per-version folder means a
            // new package never has to overwrite files that are still in use.
            var safeStamp = string.Join("_", expectedStamp.Split(Path.GetInvalidFileNameChars()));
            var localBase = Path.Combine(pluginsBase, safeStamp);
            var stampFilePath = Path.Combine(localBase, "assemblyversion.stamp");

            // Check if already extracted and stamp matches; treat absence of stamp as non-matching
            bool isValid = false;
            if (Directory.Exists(localBase) && File.Exists(stampFilePath))
            {
                try
                {
                    var existing = File.ReadAllText(stampFilePath).Trim();
                    if (existing == expectedStamp)
                    {
                        isValid = true;
                    }
                }
                catch (Exception ex)
                {
                    MessageBox.Show($"Failed to read existing plugin stamp: {ex.Message}", "Plugin Load Error", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    throw;
                }
            }

            if (!isValid)
            {
                // A partially extracted folder can exist if a previous run was killed.
                // Delete it if possible; if it is locked, fall back to a unique folder.
                if (Directory.Exists(localBase))
                {
                    try { Directory.Delete(localBase, true); } catch { }
                }

                // Extract to temp dir atomically
                var tmpDir = Path.Combine(Path.GetTempPath(), "Rnwood.Dataverse.Data.PowerShell", Guid.NewGuid().ToString());
                try
                {
                    Directory.CreateDirectory(tmpDir);
                    ZipFile.ExtractToDirectory(zipPath, tmpDir);
                    // Ensure parent directory exists
                    Directory.CreateDirectory(Path.GetDirectoryName(localBase));
                    if (Directory.Exists(localBase))
                    {
                        localBase = localBase + "_" + Guid.NewGuid().ToString("N");
                    }
                    // Move temp to final (atomic rename)
                    Directory.Move(tmpDir, localBase);
                    stampFilePath = Path.Combine(localBase, "assemblyversion.stamp");
                    File.WriteAllText(stampFilePath, expectedStamp);

                    // Best-effort cleanup of older versions. Files loaded by this process
                    // are locked, so failures here are expected and harmless.
                    foreach (var dir in Directory.GetDirectories(Path.GetDirectoryName(localBase)))
                    {
                        if (!string.Equals(dir, localBase, StringComparison.OrdinalIgnoreCase))
                        {
                            try { Directory.Delete(dir, true); } catch { }
                        }
                    }
                }
                catch (Exception ex)
                {
                    try { Directory.Delete(tmpDir, true); } catch { }
                    MessageBox.Show($"Failed to extract plugin files: {ex.Message}", "Plugin Load Error", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    throw;
                }
            }

            return localBase;
        }

        // Forward interface properties
        public string RepositoryName => "Rnwood.Dataverse.Data.PowerShell";
        public string UserName => "rnwood";
        public string DonationDescription => "Support development of this PowerShell module";
        public string EmailAccount => "rob@rnwood.co.uk";

        // Forward virtual methods
        protected override void OnConnectionUpdated(ConnectionUpdatedEventArgs e)
        {
            base.OnConnectionUpdated(e);
            if (realControl != null)
            {
                var method = realControl.GetType().GetMethod("OnConnectionUpdated", BindingFlags.NonPublic | BindingFlags.Instance);
                if (method != null)
                {
                    method.Invoke(realControl, new object[] { e });
                }
            }
        }

        public override void ClosingPlugin(PluginCloseInfo info)
        {
            if (realControl != null)
            {
                realControl.ClosingPlugin(info);
            }
            base.ClosingPlugin(info);
        }
    }
}