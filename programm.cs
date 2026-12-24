// Bauen: C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /codepage:65001 /target:winexe /platform:x64 /win32icon:symbol.ico /r:Microsoft.Web.WebView2.Core.dll /r:Microsoft.Web.WebView2.WinForms.dll /out:GameVoiceRecorder.exe programm.cs anwendungston.cs
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

class Programm : Form
{
    const string Adresse = "http://localhost:4173/";
    static readonly string Ordner = AppDomain.CurrentDomain.BaseDirectory;

    readonly WebView2 seite = new WebView2 { Dock = DockStyle.Fill };
    Process server;
    StringBuilder fehler;
    bool fragt;
    volatile bool darfZu, nimmtAuf, stopp;

    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr kontext);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr fenster);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr fenster, int wie);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr fenster);

    [STAThread]
    static void Main()
    {
        bool erster;
        using (var einmalig = new Mutex(true, "GameVoiceRecorder", out erster))
        {
            if (!erster) { NachVorn(); return; }
            SetProcessDpiAwarenessContext((IntPtr)(-4));
            Application.EnableVisualStyles();
            var fenster = new Programm();
            Application.Run(fenster);
            einmalig.ReleaseMutex();
            einmalig.Dispose();
            // Der Server beendet sich selbst, sobald das Fenster weg und alles gespeichert ist.
            if (fenster.server != null) fenster.server.WaitForExit();
        }
    }

    static void NachVorn()
    {
        var anderer = Process.GetProcessesByName("GameVoiceRecorder").FirstOrDefault(p => p.MainWindowHandle != IntPtr.Zero);
        if (anderer == null) return;
        if (IsIconic(anderer.MainWindowHandle)) ShowWindow(anderer.MainWindowHandle, 9);
        SetForegroundWindow(anderer.MainWindowHandle);
    }

    Programm()
    {
        Text = "Game Voice Recorder";
        Icon = new Icon(Path.Combine(Ordner, "symbol.ico"));
        BackColor = Color.White;
        StartPosition = FormStartPosition.CenterScreen;
        using (var g = CreateGraphics())
        {
            var platz = Screen.PrimaryScreen.WorkingArea;
            Size = new Size(Math.Min(platz.Width, (int)(1400 * g.DpiX / 96)), Math.Min(platz.Height, (int)(900 * g.DpiX / 96)));
        }
        Controls.Add(seite);
        Load += Starten;
        FormClosing += Schliessen;
    }

    async void Starten(object sender, EventArgs e)
    {
        try
        {
            var daten = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "GameVoiceRecorder");
            await seite.EnsureCoreWebView2Async(await CoreWebView2Environment.CreateAsync(null, daten));
        }
        catch (Exception f) { Melden("Das Fenster lässt sich nicht öffnen. Installiere die „WebView2 Runtime“ von Microsoft.\n\n" + f.Message); darfZu = true; Close(); return; }

        var kern = seite.CoreWebView2;
        kern.Settings.AreDefaultContextMenusEnabled = false;
        kern.Settings.AreBrowserAcceleratorKeysEnabled = false;
        kern.Settings.IsStatusBarEnabled = false;
        // Es ist ein Aufnahmeprogramm. Ob es ans Mikrofon darf, regeln die Windows-Einstellungen.
        kern.PermissionRequested += (s, a) =>
        {
            if (a.PermissionKind == CoreWebView2PermissionKind.Microphone && a.Uri.StartsWith(Adresse)) a.State = CoreWebView2PermissionState.Allow;
        };
        // BeginInvoke, weil ein Dialog mitten im Ereignis das Fenster einfrieren würde.
        kern.WebMessageReceived += (s, a) =>
        {
            var text = a.TryGetWebMessageAsString();
            if (!a.Source.StartsWith(Adresse)) return;
            if (text.StartsWith("ordner:")) BeginInvoke((Action)(() => OrdnerWaehlen(text.Substring(7))));
            if (text == "apps") Senden("apps:" + string.Join("\n", Anwendungen()));
            if (text.StartsWith("aufnehmen:")) AnwendungAufnehmen(text.Substring(10));
            if (text == "stopp") stopp = true;
        };
        ServerStarten();
    }

    void OrdnerWaehlen(string bisher)
    {
        using (var wahl = new FolderBrowserDialog { Description = "Wohin sollen die fertigen Aufnahmen? Am besten in den Assets-Ordner deines Unity-Projekts.", SelectedPath = bisher })
            if (wahl.ShowDialog(this) == DialogResult.OK) Senden("ordner:" + wahl.SelectedPath);
    }

    void Senden(string text) { seite.CoreWebView2.PostWebMessageAsString(text); }

    static string[] Anwendungen()
    {
        var ich = Process.GetCurrentProcess().ProcessName;
        return Process.GetProcesses().Where(p => p.MainWindowTitle != "" && p.ProcessName != ich)
            .Select(p => p.ProcessName).Distinct().OrderBy(n => n).ToArray();
    }

    void AnwendungAufnehmen(string name)
    {
        if (nimmtAuf) return;
        nimmtAuf = true;
        stopp = false;
        // Nach dem Schließen gibt es das Fenster nicht mehr, dann darf nichts mehr gesendet werden.
        Action<string> senden = text => { if (!darfZu) BeginInvoke((Action)(() => { if (!darfZu) Senden(text); })); };
        new Thread(() =>
        {
            var grund = "";
            try
            {
                // Discord und Browser bestehen aus vielen Prozessen. Der mit Fenster, sonst der älteste, ist der oberste.
                var app = Process.GetProcessesByName(name).OrderBy(p => p.MainWindowHandle == IntPtr.Zero).ThenBy(p => p.StartTime).FirstOrDefault();
                if (app == null) grund = name + " läuft nicht. Öffne es und versuch es nochmal.";
                else Anwendungston.Aufnehmen(app.Id, () => stopp || darfZu, () => senden("laeuft"), ton => senden("ton:" + Convert.ToBase64String(ton)));
            }
            catch (Exception f) { grund = "Der Ton von " + name + " lässt sich nicht aufnehmen. " + f.Message; }
            nimmtAuf = false;
            senden("ende:" + grund);
        }) { IsBackground = true }.Start();
    }

    void ServerStarten()
    {
        var start = new ProcessStartInfo("node", "server.mjs --fenster")
        {
            WorkingDirectory = Ordner,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardErrorEncoding = Encoding.UTF8,
        };
        // Frisch gelesen, damit ein gerade installiertes FFmpeg ohne neue Windows-Anmeldung gefunden wird.
        start.EnvironmentVariables["Path"] = Environment.GetEnvironmentVariable("Path", EnvironmentVariableTarget.Machine) + ";"
            + Environment.GetEnvironmentVariable("Path", EnvironmentVariableTarget.User);
        fehler = new StringBuilder();
        server = new Process { StartInfo = start, EnableRaisingEvents = true, SynchronizingObject = this };
        // Die erste Zeile kommt, sobald der Server erreichbar ist. Nach einem Neustart bleibt die Seite mit ihrer Aufnahme stehen.
        server.OutputDataReceived += (s, a) => { if (a.Data != null && !seite.Source.AbsoluteUri.StartsWith(Adresse)) seite.CoreWebView2.Navigate(Adresse); };
        server.ErrorDataReceived += (s, a) => fehler.AppendLine(a.Data);
        server.Exited += (s, a) =>
        {
            if (server.ExitCode == 0 || darfZu) return;
            Melden("Das Programm hatte einen Fehler und startet im Hintergrund neu. Eine ungespeicherte Aufnahme ist noch da, klick danach auf „Nochmal speichern“.\n\n" + fehler);
            ServerStarten();
        };
        try { server.Start(); }
        catch (Win32Exception) { server = null; Melden("Node.js fehlt. Du bekommst es kostenlos auf nodejs.org."); darfZu = true; Close(); return; }
        server.BeginOutputReadLine();
        server.BeginErrorReadLine();
    }

    async void Schliessen(object sender, FormClosingEventArgs e)
    {
        if (darfZu || seite.CoreWebView2 == null || e.CloseReason == CloseReason.WindowsShutDown) return;
        e.Cancel = true;
        if (fragt) return;
        fragt = true;
        try
        {
            // Die Seite hält ihr beforeunload an, solange eine Aufnahme läuft oder noch nicht gespeichert ist.
            var offen = await seite.CoreWebView2.ExecuteScriptAsync("!dispatchEvent(new Event('beforeunload', { cancelable: true }))");
            if (offen == "true" && MessageBox.Show(this, "Die letzte Aufnahme ist noch nicht gespeichert und geht verloren. Trotzdem schließen?", Text,
                MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
        }
        finally { fragt = false; }
        darfZu = true;
        Close();
    }

    static void Melden(string text) { MessageBox.Show(text, "Game Voice Recorder", MessageBoxButtons.OK, MessageBoxIcon.Error); }
}
