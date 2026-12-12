using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace LocalGravityTray
{
    static class Program
    {
        private static Mutex mutex = null;

        [STAThread]
        static void Main()
        {
            try
            {
                const string appName = "LocalGravityTray_SingleInstance_App";
                bool createdNew;
                mutex = new Mutex(true, appName, out createdNew);

                if (!createdNew)
                {
                    // Already running: open desktop app or localhost workspace and exit cleanly
                    try
                    {
                        string localExe = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "LocalGravity.exe");
                        if (File.Exists(localExe))
                        {
                            Process.Start(new ProcessStartInfo(localExe) { UseShellExecute = true });
                        }
                        else
                        {
                            Process.Start(new ProcessStartInfo("http://localhost:3390") { UseShellExecute = true });
                        }
                    }
                    catch { }
                    return;
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.ThreadException += delegate(object s, ThreadExceptionEventArgs te)
                {
                    WriteFatalError("ThreadException", te.Exception);
                };
                AppDomain.CurrentDomain.UnhandledException += delegate(object s, UnhandledExceptionEventArgs ue)
                {
                    WriteFatalError("UnhandledException", ue.ExceptionObject);
                };

                Application.Run(new TrayApplicationContext());
            }
            catch (Exception ex)
            {
                WriteFatalError("MainException", ex);
                try
                {
                    string errFile = Path.Combine(Path.GetTempPath(), "LocalGravity_tray_error.log");
                    MessageBox.Show(
                        string.Format("LocalGravity Tray Error:\n{0}\n\nDetails saved to: {1}", ex.Message, errFile),
                        "LocalGravity",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                }
                catch { }
            }
            finally
            {
                if (mutex != null)
                {
                    try { mutex.ReleaseMutex(); } catch { }
                    try { mutex.Dispose(); } catch { }
                }
            }
        }

        private static void WriteFatalError(string kind, object err)
        {
            try
            {
                string errFile = Path.Combine(Path.GetTempPath(), "LocalGravity_tray_error.log");
                File.AppendAllText(errFile, string.Format("[{0:yyyy-MM-dd HH:mm:ss}] [{1}] {2}\r\n", DateTime.Now, kind, err));
            }
            catch { }
        }
    }

    public class TrayApplicationContext : ApplicationContext
    {
        [DllImport("user32.dll", SetLastError = true)]
        static extern bool DestroyIcon(IntPtr hIcon);

        private NotifyIcon trayIcon;
        private ContextMenuStrip contextMenu;
        private System.Windows.Forms.Timer pollTimer;

        private readonly object spawnLock = new object();
        private Process brainProcess = null;
        private bool attachedExternalBrain = false;
        private int consecutiveFailures = 0;
        private bool isIntentionalShutdown = false;
        private int pollInFlight = 0;

        private readonly object logLock = new object();
        private readonly List<string> rollingLogs = new List<string>();
        private const int MaxLogLines = 1500;
        private const long MaxLogFileBytes = 2 * 1024 * 1024;
        private readonly SynchronizationContext uiContext;

        // Pre-cached static icons (prevents GDI/USER handle leaks)
        private Icon baseAppIcon;
        private Icon iconActive;
        private Icon iconStandby;
        private Icon iconWaking;
        private Icon iconLocked;
        private Icon iconOffline;
        private string currentIconState = "";

        private string repoDir;
        private string localUrl = "http://localhost:3390";
        private string gpuState = "offline"; // "active" | "standby" | "waking" | "locked" | "offline"
        private bool gpuLocked = false;
        private string activeModelName = "Qwen4-35B-A3B";
        private int secondsRemaining = 0;
        private int idleTimeoutMinutes = 15;
        private LogViewerForm logViewer = null;

        // Dynamic Menu Items
        private ToolStripMenuItem statusHeaderItem;
        private ToolStripMenuItem gpuStateItem;
        private ToolStripMenuItem gamingModeItem;
        private ToolStripMenuItem offloadGpuItem;
        private ToolStripMenuItem wakeGpuItem;
        private ToolStripMenuItem timerSubmenu;
        private ToolStripMenuItem autoStartItem;

        public TrayApplicationContext()
        {
            uiContext = SynchronizationContext.Current ?? new WindowsFormsSynchronizationContext();
            repoDir = ResolveRepoDirectory();

            LoadBaseIconAndPrecacheStatusIcons();
            InitializeContextMenu();

            trayIcon = new NotifyIcon
            {
                Icon = iconOffline,
                ContextMenuStrip = contextMenu,
                Visible = true,
                Text = "LocalGravity — Initializing..."
            };

            trayIcon.DoubleClick += delegate(object s, EventArgs e) { OpenWorkspace(); };

            // Attach to running Central Brain or spawn managed Brain cleanly
            EnsureBrainRunning();

            pollTimer = new System.Windows.Forms.Timer { Interval = 2000 };
            pollTimer.Tick += OnPollTick;
            pollTimer.Start();
        }

        private static string GetTrayConfigPath()
        {
            string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
            return Path.Combine(appData, "LocalGravity", "tray-config.json");
        }

        private string ResolveRepoDirectory()
        {
            List<string> candidates = new List<string>();

            // 1. Saved path in %APPDATA%\LocalGravity\tray-config.json
            try
            {
                string cfgPath = GetTrayConfigPath();
                if (File.Exists(cfgPath))
                {
                    string raw = File.ReadAllText(cfgPath, Encoding.UTF8);
                    Match m = Regex.Match(raw, "\"repoDir\"\\s*:\\s*\"([^\"]+)\"");
                    if (m.Success)
                    {
                        candidates.Add(m.Groups[1].Value.Replace("\\\\", "\\"));
                    }
                }
            }
            catch { }

            // 2. Next to executable or parent folder
            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            candidates.Add(baseDir);
            candidates.Add(Path.GetFullPath(Path.Combine(baseDir, "..")));

            // 3. Common workspace locations
            string userProfile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            candidates.Add(Path.Combine(userProfile, @".gemini\antigravity\scratch\LocalGravity"));
            candidates.Add(Path.Combine(userProfile, "LocalGravity"));

            foreach (string dir in candidates)
            {
                try
                {
                    if (!string.IsNullOrEmpty(dir) && File.Exists(Path.Combine(dir, "launch.mjs")))
                    {
                        SaveTrayRepoDirectory(dir);
                        return dir;
                    }
                }
                catch { }
            }

            return baseDir;
        }

        private static void SaveTrayRepoDirectory(string dir)
        {
            try
            {
                string cfgPath = GetTrayConfigPath();
                string cfgDir = Path.GetDirectoryName(cfgPath);
                if (!Directory.Exists(cfgDir)) Directory.CreateDirectory(cfgDir);
                string escaped = dir.Replace("\\", "\\\\").Replace("\"", "\\\"");
                File.WriteAllText(cfgPath, string.Format("{{\"repoDir\":\"{0}\"}}", escaped), Encoding.UTF8);
            }
            catch { }
        }

        private void LoadBaseIconAndPrecacheStatusIcons()
        {
            try
            {
                string[] iconCandidates = new string[]
                {
                    Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "icon.ico"),
                    Path.Combine(repoDir, @"client\src-tauri\icons\icon.ico")
                };
                foreach (string iconPath in iconCandidates)
                {
                    if (File.Exists(iconPath))
                    {
                        baseAppIcon = new Icon(iconPath, SystemInformation.SmallIconSize);
                        break;
                    }
                }
                if (baseAppIcon == null)
                {
                    baseAppIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                }
            }
            catch { }

            if (baseAppIcon == null)
            {
                baseAppIcon = SystemIcons.Application;
            }

            // Generate and clone icons ONCE, immediately freeing unmanaged HICON handles
            iconActive = CreateStatusIconSafe(Color.FromArgb(52, 211, 153));   // Emerald green
            iconStandby = CreateStatusIconSafe(Color.FromArgb(56, 189, 248));  // Sky blue
            iconWaking = CreateStatusIconSafe(Color.FromArgb(251, 191, 36));   // Amber
            iconLocked = CreateStatusIconSafe(Color.FromArgb(168, 85, 247));   // Violet (Gaming Mode Lock)
            iconOffline = CreateStatusIconSafe(Color.FromArgb(248, 113, 113)); // Red
        }

        private Icon CreateStatusIconSafe(Color dotColor)
        {
            try
            {
                int size = Math.Max(16, SystemInformation.SmallIconSize.Width);
                using (Bitmap bmp = new Bitmap(size, size))
                using (Graphics g = Graphics.FromImage(bmp))
                {
                    g.SmoothingMode = SmoothingMode.AntiAlias;
                    g.InterpolationMode = InterpolationMode.HighQualityBicubic;

                    if (baseAppIcon != null)
                    {
                        g.DrawIcon(baseAppIcon, new Rectangle(0, 0, size, size));
                    }
                    else
                    {
                        using (Brush b = new SolidBrush(Color.FromArgb(30, 31, 34)))
                            g.FillEllipse(b, 1, 1, size - 2, size - 2);
                    }

                    int dotSize = Math.Max(5, (int)(size * 0.38f));
                    int dotX = size - dotSize - 1;
                    int dotY = size - dotSize - 1;

                    using (Brush halo = new SolidBrush(Color.FromArgb(16, 17, 19)))
                    {
                        g.FillEllipse(halo, dotX - 1, dotY - 1, dotSize + 2, dotSize + 2);
                    }

                    using (Brush b = new SolidBrush(dotColor))
                    {
                        g.FillEllipse(b, dotX, dotY, dotSize, dotSize);
                    }

                    IntPtr hIcon = bmp.GetHicon();
                    Icon managedIcon;
                    using (Icon temp = Icon.FromHandle(hIcon))
                    {
                        managedIcon = (Icon)temp.Clone();
                    }
                    DestroyIcon(hIcon);
                    return managedIcon;
                }
            }
            catch
            {
                return baseAppIcon ?? SystemIcons.Application;
            }
        }

        private void InitializeContextMenu()
        {
            contextMenu = new ContextMenuStrip();
            contextMenu.Renderer = new DarkMenuRenderer();
            contextMenu.ShowImageMargin = false;
            contextMenu.Opening += OnContextMenuOpening;

            // 1. App Title
            statusHeaderItem = new ToolStripMenuItem("LocalGravity AI Studio")
            {
                Enabled = false,
                Font = new Font("Segoe UI", 9.5f, FontStyle.Bold)
            };
            contextMenu.Items.Add(statusHeaderItem);

            // 2. Live Status Badge Item
            gpuStateItem = new ToolStripMenuItem("● Central Brain Offline (Connecting...)")
            {
                Enabled = false,
                Font = new Font("Segoe UI", 9f, FontStyle.Regular)
            };
            contextMenu.Items.Add(gpuStateItem);

            contextMenu.Items.Add(new ToolStripSeparator());

            // 3. Open Workspace / Desktop App
            var openItem = new ToolStripMenuItem("Open LocalGravity Workspace", null, delegate(object s, EventArgs e) { OpenWorkspace(); })
            {
                Font = new Font("Segoe UI", 9.25f, FontStyle.Bold)
            };
            contextMenu.Items.Add(openItem);

            contextMenu.Items.Add(new ToolStripSeparator());

            // 4. Gaming Mode (GPU Lock) + GPU Power Controls
            gamingModeItem = new ToolStripMenuItem("Gaming Mode (Lock GPU Off — 0 MB VRAM)", null, delegate(object s, EventArgs e) { ToggleGamingMode(); })
            {
                Font = new Font("Segoe UI", 9f, FontStyle.Bold)
            };
            offloadGpuItem = new ToolStripMenuItem("Offload GPU Now (Free 100% VRAM)", null, delegate(object s, EventArgs e) { OffloadGpuManual(); });
            wakeGpuItem = new ToolStripMenuItem("Wake Strata GPU Engine", null, delegate(object s, EventArgs e) { WakeGpuManual(); });
            contextMenu.Items.Add(gamingModeItem);
            contextMenu.Items.Add(offloadGpuItem);
            contextMenu.Items.Add(wakeGpuItem);

            // 5. Auto-Offload Idle Timer Settings
            timerSubmenu = new ToolStripMenuItem("Auto-Offload Idle Timer");
            int[] durations = new int[] { 5, 15, 30, 0 };
            foreach (int d in durations)
            {
                int currentD = d;
                string label = currentD == 0 ? "Never (Keep in VRAM)" : string.Format("{0} Minutes", currentD);
                var subItem = new ToolStripMenuItem(label, null, delegate(object s, EventArgs e) { SetIdleTimeout(currentD); });
                subItem.Tag = currentD;
                timerSubmenu.DropDownItems.Add(subItem);
            }
            contextMenu.Items.Add(timerSubmenu);

            contextMenu.Items.Add(new ToolStripSeparator());

            // 6. Restart Submenu & Actions
            var restartMenu = new ToolStripMenuItem("Restart / Reload Engine");
            var restartBrainItem = new ToolStripMenuItem("Restart Central Brain (Port 3390)", null, delegate(object s, EventArgs e) { RestartCentralBrain(); });
            var restartStrataItem = new ToolStripMenuItem("Restart Strata Engine (Port 8080)", null, delegate(object s, EventArgs e) { RestartStrataEngine(); });
            var restartAllItem = new ToolStripMenuItem("Full Reload (Brain + Strata)", null, delegate(object s, EventArgs e) { RestartEverything(); });
            restartMenu.DropDownItems.Add(restartBrainItem);
            restartMenu.DropDownItems.Add(restartStrataItem);
            restartMenu.DropDownItems.Add(new ToolStripSeparator());
            restartMenu.DropDownItems.Add(restartAllItem);
            contextMenu.Items.Add(restartMenu);

            // 7. View Live Logs
            var logsItem = new ToolStripMenuItem("View Live Console & Engine Logs...", null, delegate(object s, EventArgs e) { OpenLogViewer(); });
            contextMenu.Items.Add(logsItem);

            contextMenu.Items.Add(new ToolStripSeparator());

            // 8. Start with Windows Checkbox Toggle
            autoStartItem = new ToolStripMenuItem("Start LocalGravity with Windows", null, delegate(object s, EventArgs e) { ToggleAutoStart(); });
            contextMenu.Items.Add(autoStartItem);

            contextMenu.Items.Add(new ToolStripSeparator());

            // 9. Quit
            var quitItem = new ToolStripMenuItem("Quit LocalGravity Completely", null, delegate(object s, EventArgs e) { QuitApplication(); });
            contextMenu.Items.Add(quitItem);
        }

        private void OnContextMenuOpening(object sender, System.ComponentModel.CancelEventArgs e)
        {
            gamingModeItem.Enabled = (gpuState != "offline");
            gamingModeItem.Checked = gpuLocked;

            if (gpuLocked)
            {
                gpuStateItem.Text = "● Gaming Mode Locked (0 MB VRAM • Local Wake Blocked)";
                offloadGpuItem.Enabled = false;
                offloadGpuItem.Text = "GPU Locked Off (0 MB VRAM)";
                wakeGpuItem.Enabled = true;
                wakeGpuItem.Text = "Unlock & Wake Strata Engine";
            }
            else if (gpuState == "active")
            {
                int m = secondsRemaining / 60;
                int s = secondsRemaining % 60;
                gpuStateItem.Text = idleTimeoutMinutes > 0
                    ? string.Format("● GPU Active ({0} • {1}m {2:D2}s idle left)", activeModelName, m, s)
                    : string.Format("● GPU Active ({0} • Always in VRAM)", activeModelName);
                offloadGpuItem.Enabled = true;
                offloadGpuItem.Text = "Offload GPU Now (Free 100% VRAM)";
                wakeGpuItem.Enabled = false;
                wakeGpuItem.Text = "GPU Active & Ready";
            }
            else if (gpuState == "standby")
            {
                gpuStateItem.Text = "● GPU Standby (0 MB VRAM • Wakes only on local prompt)";
                offloadGpuItem.Enabled = false;
                offloadGpuItem.Text = "GPU Already Offloaded (0 MB VRAM)";
                wakeGpuItem.Enabled = true;
                wakeGpuItem.Text = "Wake Strata GPU Engine Now";
            }
            else if (gpuState == "waking")
            {
                gpuStateItem.Text = string.Format("● Waking {0} onto GPU (Port 8080)...", activeModelName);
                offloadGpuItem.Enabled = false;
                wakeGpuItem.Enabled = false;
            }
            else
            {
                gpuStateItem.Text = "● Central Brain Offline / Connecting...";
                offloadGpuItem.Enabled = false;
                wakeGpuItem.Enabled = false;
            }

            foreach (ToolStripItem item in timerSubmenu.DropDownItems)
            {
                var menuItem = item as ToolStripMenuItem;
                if (menuItem != null && menuItem.Tag is int)
                {
                    int val = (int)menuItem.Tag;
                    menuItem.Checked = (val == idleTimeoutMinutes);
                }
            }

            autoStartItem.Checked = IsAutoStartEnabled();
        }

        private string ResolveNodeExe()
        {
            string defaultNode = @"C:\Program Files\nodejs\node.exe";
            if (File.Exists(defaultNode)) return defaultNode;
            string appDataNode = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Programs\node\node.exe");
            if (File.Exists(appDataNode)) return appDataNode;
            return "node.exe";
        }

        private void AppendLog(string text)
        {
            if (string.IsNullOrWhiteSpace(text)) return;
            string stamped = string.Format("[{0:HH:mm:ss}] {1}", DateTime.Now, text.TrimEnd());
            lock (logLock)
            {
                rollingLogs.Add(stamped);
                if (rollingLogs.Count > MaxLogLines)
                {
                    rollingLogs.RemoveAt(0);
                }

                try
                {
                    string runtimeDir = Path.Combine(repoDir, ".runtime");
                    if (!Directory.Exists(runtimeDir)) Directory.CreateDirectory(runtimeDir);
                    string logPath = Path.Combine(runtimeDir, "tray.log");
                    if (File.Exists(logPath))
                    {
                        FileInfo fi = new FileInfo(logPath);
                        if (fi.Length > MaxLogFileBytes)
                        {
                            string bakPath = logPath + ".bak";
                            if (File.Exists(bakPath)) File.Delete(bakPath);
                            File.Move(logPath, bakPath);
                        }
                    }
                    File.AppendAllText(logPath, stamped + Environment.NewLine, Encoding.UTF8);
                }
                catch { }
            }

            if (logViewer != null && !logViewer.IsDisposed)
            {
                logViewer.AppendLogLine(stamped);
            }
        }

        private bool IsExternalBrainHealthy()
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:3390/api/health");
                req.Timeout = 900;
                req.Method = "GET";
                using (var resp = (HttpWebResponse)req.GetResponse())
                {
                    return resp.StatusCode == HttpStatusCode.OK;
                }
            }
            catch
            {
                return false;
            }
        }

        private void EnsureBrainRunning()
        {
            if (IsExternalBrainHealthy())
            {
                attachedExternalBrain = true;
                AppendLog("[Supervisor] Attached to existing Central Brain running on port 3390.");
                return;
            }
            StartBrainProcess();
        }

        private void StartBrainProcess()
        {
            lock (spawnLock)
            {
                if (isIntentionalShutdown) return;
                if (brainProcess != null && !brainProcess.HasExited) return;

                try
                {
                    string launchScript = Path.Combine(repoDir, "launch.mjs");
                    if (!File.Exists(launchScript))
                    {
                        AppendLog(string.Format("[Supervisor ERROR] launch.mjs not found in {0}", repoDir));
                        return;
                    }

                    attachedExternalBrain = false;
                    AppendLog("[Supervisor] Spawning LocalGravity Central Brain...");
                    string nodeExe = ResolveNodeExe();

                    var psi = new ProcessStartInfo
                    {
                        FileName = nodeExe,
                        Arguments = string.Format("\"{0}\" --foreground --headless", launchScript),
                        WorkingDirectory = repoDir,
                        UseShellExecute = false,
                        CreateNoWindow = true,
                        RedirectStandardOutput = true,
                        RedirectStandardError = true,
                        StandardOutputEncoding = Encoding.UTF8,
                        StandardErrorEncoding = Encoding.UTF8
                    };

                    var proc = new Process { StartInfo = psi, EnableRaisingEvents = true };

                    proc.OutputDataReceived += delegate(object s, DataReceivedEventArgs e)
                    {
                        if (e.Data != null) AppendLog(e.Data);
                    };

                    proc.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e)
                    {
                        if (e.Data != null) AppendLog(e.Data);
                    };

                    proc.Exited += delegate(object s, EventArgs e)
                    {
                        int exitCode = 0;
                        try { exitCode = proc.ExitCode; } catch { }

                        AppendLog(string.Format("[Supervisor] Central Brain process exited with code {0}.", exitCode));
                        if (isIntentionalShutdown) return;

                        if (exitCode == 42)
                        {
                            consecutiveFailures = 0;
                            AppendLog("[Supervisor] Central Brain requested self-restart (code 42). Rebooting in 500ms...");
                            ShowNotification("LocalGravity", "Central Brain is reloading with updated code...");
                            Thread.Sleep(500);
                            StartBrainProcess();
                        }
                        else
                        {
                            consecutiveFailures++;
                            int delayMs = consecutiveFailures <= 1 ? 2000 : (consecutiveFailures == 2 ? 5000 : 15000);
                            AppendLog(string.Format("[Supervisor] Central Brain terminated unexpectedly (attempt #{0}). Recovering in {1}ms...", consecutiveFailures, delayMs));
                            Thread.Sleep(delayMs);
                            EnsureBrainRunning();
                        }
                    };

                    brainProcess = proc;
                    proc.Start();
                    proc.BeginOutputReadLine();
                    proc.BeginErrorReadLine();
                    AppendLog(string.Format("[Supervisor] Central Brain started (PID: {0}).", proc.Id));
                }
                catch (Exception ex)
                {
                    AppendLog(string.Format("[Supervisor ERROR] Failed to spawn Central Brain: {0}", ex.Message));
                }
            }
        }

        private void OnPollTick(object sender, EventArgs e)
        {
            if (Interlocked.CompareExchange(ref pollInFlight, 1, 0) != 0)
            {
                return;
            }

            ThreadPool.QueueUserWorkItem(delegate(object state)
            {
                try
                {
                    var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:3390/api/gpu/status");
                    req.Timeout = 1400;
                    req.Method = "GET";

                    using (var resp = req.GetResponse())
                    using (var reader = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                    {
                        string json = reader.ReadToEnd();
                        consecutiveFailures = 0;
                        ParseStatusAndUpdateUi(json);
                    }
                }
                catch
                {
                    UpdateTrayState("offline", false, "Qwen4-35B-A3B", 0, idleTimeoutMinutes);
                }
                finally
                {
                    Interlocked.Exchange(ref pollInFlight, 0);
                }
            });
        }

        private void ParseStatusAndUpdateUi(string json)
        {
            Match stateMatch = Regex.Match(json, "\"gpuState\"\\s*:\\s*\"([^\"]+)\"");
            Match lockMatch = Regex.Match(json, "\"gpuLocked\"\\s*:\\s*(true|false)");
            Match modelMatch = Regex.Match(json, "\"activeModel\"\\s*:\\s*\"([^\"]+)\"");
            Match secMatch = Regex.Match(json, "\"secondsRemaining\"\\s*:\\s*(\\d+)");
            Match timeoutMatch = Regex.Match(json, "\"idleTimeoutMinutes\"\\s*:\\s*(\\d+)");

            string state = stateMatch.Success ? stateMatch.Groups[1].Value : "standby";
            bool locked = lockMatch.Success && string.Equals(lockMatch.Groups[1].Value, "true", StringComparison.OrdinalIgnoreCase);
            if (locked && state == "standby") state = "locked";
            string model = modelMatch.Success ? modelMatch.Groups[1].Value : "Qwen4-35B-A3B";
            int sec = secMatch.Success ? int.Parse(secMatch.Groups[1].Value) : 0;
            int timeout = timeoutMatch.Success ? int.Parse(timeoutMatch.Groups[1].Value) : 15;

            UpdateTrayState(state, locked, model, sec, timeout);
        }

        private void UpdateTrayState(string state, bool locked, string model, int sec, int timeout)
        {
            if (uiContext != null)
            {
                uiContext.Post(delegate
                {
                    ApplyTrayState(state, locked, model, sec, timeout);
                }, null);
            }
            else
            {
                ApplyTrayState(state, locked, model, sec, timeout);
            }
        }

        private void ApplyTrayState(string state, bool locked, string model, int sec, int timeout)
        {
            gpuState = state;
            gpuLocked = locked;
            if (!string.IsNullOrEmpty(model)) activeModelName = model;
            secondsRemaining = sec;
            idleTimeoutMinutes = timeout;

            string tooltipText;
            string iconKey = locked ? "locked" : state;

            if (locked)
            {
                tooltipText = "LocalGravity — Gaming Mode (GPU Locked Off)";
            }
            else if (state == "active")
            {
                if (timeout > 0 && sec > 0)
                {
                    int m = sec / 60;
                    int s = sec % 60;
                    tooltipText = string.Format("LocalGravity — GPU Active ({0}m {1:D2}s left)", m, s);
                }
                else
                {
                    tooltipText = string.Format("LocalGravity — GPU Active ({0})", activeModelName);
                }
            }
            else if (state == "standby")
            {
                tooltipText = "LocalGravity — Standby (0 MB VRAM)";
            }
            else if (state == "waking")
            {
                tooltipText = string.Format("LocalGravity — Waking {0}...", activeModelName);
            }
            else
            {
                tooltipText = "LocalGravity — Brain Offline / Connecting...";
            }

            if (trayIcon != null)
            {
                try
                {
                    trayIcon.Text = tooltipText.Length > 63 ? tooltipText.Substring(0, 60) + "..." : tooltipText;

                    if (currentIconState != iconKey)
                    {
                        currentIconState = iconKey;
                        if (iconKey == "locked") trayIcon.Icon = iconLocked;
                        else if (iconKey == "active") trayIcon.Icon = iconActive;
                        else if (iconKey == "standby") trayIcon.Icon = iconStandby;
                        else if (iconKey == "waking") trayIcon.Icon = iconWaking;
                        else trayIcon.Icon = iconOffline;
                    }
                }
                catch { }
            }
        }

        private void OpenWorkspace()
        {
            try
            {
                string localExe = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "LocalGravity.exe");
                if (File.Exists(localExe))
                {
                    Process.Start(new ProcessStartInfo(localExe) { UseShellExecute = true });
                }
                else
                {
                    Process.Start(new ProcessStartInfo(localUrl) { UseShellExecute = true });
                }
            }
            catch (Exception ex)
            {
                MessageBox.Show(string.Format("Failed to open workspace: {0}", ex.Message), "LocalGravity", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        public void ToggleGamingMode()
        {
            bool nextLocked = !gpuLocked;
            AppendLog(string.Format("[Tray] Gaming Mode (GPU Lock) -> {0}", nextLocked ? "LOCKED" : "UNLOCKED"));
            gpuLocked = nextLocked;
            if (nextLocked)
            {
                ShowNotification("LocalGravity Gaming Mode", "GPU locked off (0 MB VRAM). Strata will not auto-wake while gaming.");
            }
            else
            {
                ShowNotification("LocalGravity", "Gaming Mode disabled. Strata remains in Standby until prompted.");
            }
            PostApi("http://127.0.0.1:3390/api/gpu/lock", string.Format("{{\"locked\":{0}}}", nextLocked ? "true" : "false"), 15000);
        }

        public void RestartCentralBrain()
        {
            AppendLog("[Supervisor] Restart Central Brain requested.");
            ShowNotification("LocalGravity", "Restarting Central Brain...");

            ThreadPool.QueueUserWorkItem(delegate(object s)
            {
                PostApiDirect("http://127.0.0.1:3390/api/system/restart", "{}", 5000);

                for (int i = 0; i < 15; i++)
                {
                    Thread.Sleep(100);
                    if (brainProcess == null || brainProcess.HasExited) break;
                }

                if (brainProcess != null && !brainProcess.HasExited)
                {
                    AppendLog("[Supervisor] Graceful restart timed out. Force-terminating Brain process tree...");
                    KillProcessTree(brainProcess.Id);
                }

                if (!attachedExternalBrain)
                {
                    FreePort(3390);
                    Thread.Sleep(300);
                    StartBrainProcess();
                }
                else
                {
                    Thread.Sleep(1500);
                    EnsureBrainRunning();
                }
            });
        }

        public void RestartStrataEngine()
        {
            AppendLog("[Supervisor] Restart Strata GPU Engine requested.");
            ShowNotification("LocalGravity", "Restarting Strata GPU Engine on port 8080...");

            ThreadPool.QueueUserWorkItem(delegate(object s)
            {
                PostApiDirect("http://127.0.0.1:3390/api/gpu/offload", "{}", 15000);
                Thread.Sleep(800);
                FreePort(8080);
                Thread.Sleep(400);
                PostApiDirect("http://127.0.0.1:3390/api/gpu/wake", "{}", 120000);
            });
        }

        public void RestartEverything()
        {
            AppendLog("[Supervisor] Full System Reload requested.");
            ShowNotification("LocalGravity", "Full Reload: Recycling Central Brain and Strata GPU Engine...");

            ThreadPool.QueueUserWorkItem(delegate(object s)
            {
                if (brainProcess != null && !brainProcess.HasExited)
                {
                    KillProcessTree(brainProcess.Id);
                }
                FreePort(3390);
                FreePort(8080);
                Thread.Sleep(500);
                StartBrainProcess();
            });
        }

        public void OffloadGpuManual()
        {
            AppendLog("[Tray] Manual GPU offload requested.");
            ShowNotification("LocalGravity", "Offloading GPU VRAM (Standby mode)...");
            PostApi("http://127.0.0.1:3390/api/gpu/offload", "{}", 15000);
        }

        public void WakeGpuManual()
        {
            AppendLog("[Tray] Manual GPU wake requested.");
            ShowNotification("LocalGravity", string.Format("Waking Strata GPU Engine ({0})...", activeModelName));
            PostApi("http://127.0.0.1:3390/api/gpu/wake", "{}", 120000);
        }

        public void SetIdleTimeout(int minutes)
        {
            AppendLog(string.Format("[Tray] Setting auto-offload timer to {0} minutes.", minutes));
            idleTimeoutMinutes = minutes;
            PostApi("http://127.0.0.1:3390/api/gpu/timeout", string.Format("{{\"minutes\":{0}}}", minutes), 5000);
            string notice = minutes == 0 ? "Auto-offload disabled (GPU stays warm)." : string.Format("Auto-offload set to {0} minutes.", minutes);
            ShowNotification("LocalGravity Settings", notice);
        }

        private void PostApi(string url, string jsonBody, int timeoutMs)
        {
            ThreadPool.QueueUserWorkItem(delegate(object state)
            {
                PostApiDirect(url, jsonBody, timeoutMs);
            });
        }

        private void PostApiDirect(string url, string jsonBody, int timeoutMs)
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(url);
                req.Method = "POST";
                req.ContentType = "application/json";
                req.Timeout = timeoutMs;
                req.ReadWriteTimeout = timeoutMs;
                byte[] bytes = Encoding.UTF8.GetBytes(jsonBody);
                req.ContentLength = bytes.Length;
                using (var stream = req.GetRequestStream())
                {
                    stream.Write(bytes, 0, bytes.Length);
                }
                using (var resp = req.GetResponse()) { }
            }
            catch (Exception ex)
            {
                AppendLog(string.Format("[Tray API Error] {0}: {1}", url, ex.Message));
            }
        }

        private void ShowNotification(string title, string message)
        {
            if (trayIcon != null)
            {
                try
                {
                    trayIcon.ShowBalloonTip(2000, title, message, ToolTipIcon.Info);
                }
                catch { }
            }
        }

        private void KillProcessTree(int pid)
        {
            try
            {
                var psi = new ProcessStartInfo
                {
                    FileName = "taskkill.exe",
                    Arguments = string.Format("/F /T /PID {0}", pid),
                    CreateNoWindow = true,
                    UseShellExecute = false
                };
                using (var proc = Process.Start(psi))
                {
                    if (proc != null) proc.WaitForExit(1500);
                }
            }
            catch { }
        }

        private void FreePort(int port)
        {
            if (port == 5000 || port == 5001) return;

            try
            {
                var psi = new ProcessStartInfo
                {
                    FileName = "netstat.exe",
                    Arguments = "-ano -p tcp",
                    RedirectStandardOutput = true,
                    UseShellExecute = false,
                    CreateNoWindow = true
                };
                using (var p = Process.Start(psi))
                {
                    string outText = p.StandardOutput.ReadToEnd();
                    p.WaitForExit(1000);
                    string portPattern = ":" + port + @"(?!\d)\s+.*LISTENING\s+(\d+)";
                    foreach (Match m in Regex.Matches(outText, portPattern, RegexOptions.IgnoreCase))
                    {
                        int pid;
                        if (int.TryParse(m.Groups[1].Value, out pid) && pid > 4 && pid != Process.GetCurrentProcess().Id)
                        {
                            try { KillProcessTree(pid); } catch { }
                        }
                    }
                }
            }
            catch { }
        }

        private bool IsAutoStartEnabled()
        {
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run", false))
                {
                    if (key != null)
                    {
                        return key.GetValue("LocalGravityTray") != null;
                    }
                }
            }
            catch { }
            return false;
        }

        private void ToggleAutoStart()
        {
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run", true))
                {
                    if (key != null)
                    {
                        if (IsAutoStartEnabled())
                        {
                            key.DeleteValue("LocalGravityTray", false);
                            ShowNotification("LocalGravity", "Removed from Windows startup.");
                        }
                        else
                        {
                            string exePath = Application.ExecutablePath;
                            key.SetValue("LocalGravityTray", string.Format("\"{0}\"", exePath));
                            ShowNotification("LocalGravity", "Configured to start quietly in system tray on Windows boot.");
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                MessageBox.Show(string.Format("Failed to toggle Windows auto-start: {0}", ex.Message), "LocalGravity", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
        }

        private void OpenLogViewer()
        {
            if (logViewer == null || logViewer.IsDisposed)
            {
                List<string> snapshot;
                lock (logLock)
                {
                    snapshot = new List<string>(rollingLogs);
                }
                logViewer = new LogViewerForm(snapshot, baseAppIcon, delegate { RestartCentralBrain(); });
                logViewer.FormClosed += delegate(object s, FormClosedEventArgs e) { logViewer = null; };
                logViewer.Show();
            }
            else
            {
                logViewer.BringToFront();
            }
        }

        private void DisposeIcons()
        {
            try { if (iconActive != null) iconActive.Dispose(); } catch { }
            try { if (iconStandby != null) iconStandby.Dispose(); } catch { }
            try { if (iconWaking != null) iconWaking.Dispose(); } catch { }
            try { if (iconLocked != null) iconLocked.Dispose(); } catch { }
            try { if (iconOffline != null) iconOffline.Dispose(); } catch { }
            try { if (baseAppIcon != null) baseAppIcon.Dispose(); } catch { }
        }

        private void QuitApplication()
        {
            isIntentionalShutdown = true;
            if (pollTimer != null)
            {
                pollTimer.Stop();
                pollTimer.Dispose();
            }

            if (trayIcon != null)
            {
                trayIcon.Visible = false;
                trayIcon.Dispose();
                trayIcon = null;
            }

            AppendLog("[Supervisor] Shutting down LocalGravity completely...");

            PostApiDirect("http://127.0.0.1:3390/api/system/shutdown", "{}", 2000);
            Thread.Sleep(300);

            if (brainProcess != null && !brainProcess.HasExited)
            {
                KillProcessTree(brainProcess.Id);
            }

            FreePort(3390);
            FreePort(8080);
            DisposeIcons();

            Application.Exit();
        }
    }

    public class LogViewerForm : Form
    {
        private TextBox txtLogs;
        private Button btnCopy;
        private Button btnClear;
        private Button btnRestart;

        public LogViewerForm(List<string> initialLogs, Icon icon, Action onRestart)
        {
            Text = "LocalGravity — Live Console & Engine Logs";
            Width = 880;
            Height = 560;
            BackColor = Color.FromArgb(18, 19, 22);
            ForeColor = Color.FromArgb(232, 234, 237);
            Font = new Font("Segoe UI", 9f);
            StartPosition = FormStartPosition.CenterScreen;
            if (icon != null) Icon = icon;

            var panelTop = new Panel
            {
                Dock = DockStyle.Top,
                Height = 42,
                BackColor = Color.FromArgb(24, 25, 29),
                Padding = new Padding(8, 6, 8, 6)
            };

            btnCopy = new Button
            {
                Text = "Copy All",
                Location = new Point(10, 7),
                Size = new Size(95, 27),
                FlatStyle = FlatStyle.Flat,
                ForeColor = Color.FromArgb(232, 234, 237),
                BackColor = Color.FromArgb(38, 40, 46),
                Cursor = Cursors.Hand
            };
            btnCopy.FlatAppearance.BorderColor = Color.FromArgb(50, 54, 62);
            btnCopy.Click += delegate(object s, EventArgs e)
            {
                if (!string.IsNullOrEmpty(txtLogs.Text))
                    Clipboard.SetText(txtLogs.Text);
            };

            btnClear = new Button
            {
                Text = "Clear View",
                Location = new Point(115, 7),
                Size = new Size(100, 27),
                FlatStyle = FlatStyle.Flat,
                ForeColor = Color.FromArgb(160, 165, 175),
                BackColor = Color.FromArgb(38, 40, 46),
                Cursor = Cursors.Hand
            };
            btnClear.FlatAppearance.BorderColor = Color.FromArgb(50, 54, 62);
            btnClear.Click += delegate(object s, EventArgs e) { txtLogs.Clear(); };

            btnRestart = new Button
            {
                Text = "Restart Brain",
                Location = new Point(225, 7),
                Size = new Size(110, 27),
                FlatStyle = FlatStyle.Flat,
                ForeColor = Color.FromArgb(138, 180, 248),
                BackColor = Color.FromArgb(38, 40, 46),
                Cursor = Cursors.Hand
            };
            btnRestart.FlatAppearance.BorderColor = Color.FromArgb(50, 54, 62);
            btnRestart.Click += delegate(object s, EventArgs e)
            {
                if (onRestart != null) onRestart();
            };

            panelTop.Controls.Add(btnCopy);
            panelTop.Controls.Add(btnClear);
            panelTop.Controls.Add(btnRestart);

            txtLogs = new TextBox
            {
                Dock = DockStyle.Fill,
                Multiline = true,
                ReadOnly = true,
                ScrollBars = ScrollBars.Both,
                BackColor = Color.FromArgb(12, 13, 15),
                ForeColor = Color.FromArgb(215, 220, 225),
                Font = new Font("Consolas", 9.5f),
                WordWrap = false
            };

            if (initialLogs != null && initialLogs.Count > 0)
            {
                txtLogs.Text = string.Join(Environment.NewLine, initialLogs.ToArray()) + Environment.NewLine;
                txtLogs.SelectionStart = txtLogs.Text.Length;
                txtLogs.ScrollToCaret();
            }

            Controls.Add(txtLogs);
            Controls.Add(panelTop);
        }

        public void AppendLogLine(string line)
        {
            if (InvokeRequired)
            {
                BeginInvoke(new Action<string>(AppendLogLine), line);
                return;
            }
            if (txtLogs != null && !txtLogs.IsDisposed)
            {
                txtLogs.AppendText(line + Environment.NewLine);
            }
        }
    }

    public class DarkMenuRenderer : ToolStripProfessionalRenderer
    {
        public DarkMenuRenderer() : base(new DarkColorTable()) { }

        protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e)
        {
            if (e.Item is ToolStripMenuItem)
            {
                if (!e.Item.Enabled)
                {
                    e.TextColor = Color.FromArgb(120, 125, 135);
                }
                else if (e.Item.Selected)
                {
                    e.TextColor = Color.FromArgb(255, 255, 255);
                }
                else
                {
                    e.TextColor = Color.FromArgb(232, 234, 237);
                }
            }
            base.OnRenderItemText(e);
        }
    }

    public class DarkColorTable : ProfessionalColorTable
    {
        public override Color MenuBorder { get { return Color.FromArgb(50, 54, 62); } }
        public override Color ToolStripDropDownBackground { get { return Color.FromArgb(26, 27, 31); } }
        public override Color MenuItemSelected { get { return Color.FromArgb(42, 45, 52); } }
        public override Color MenuItemBorder { get { return Color.FromArgb(68, 72, 82); } }
        public override Color SeparatorDark { get { return Color.FromArgb(40, 42, 48); } }
        public override Color SeparatorLight { get { return Color.FromArgb(40, 42, 48); } }
        public override Color MenuItemSelectedGradientBegin { get { return Color.FromArgb(42, 45, 52); } }
        public override Color MenuItemSelectedGradientEnd { get { return Color.FromArgb(42, 45, 52); } }
        public override Color MenuItemPressedGradientBegin { get { return Color.FromArgb(34, 36, 42); } }
        public override Color MenuItemPressedGradientEnd { get { return Color.FromArgb(34, 36, 42); } }
    }
}
