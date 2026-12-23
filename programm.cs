// Bauen: C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /target:winexe /win32icon:symbol.ico /out:GameVoiceRecorder.exe programm.cs
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Text;
using System.Windows.Forms;

static class Programm
{
    static string Pfad(EnvironmentVariableTarget ziel) { return Environment.GetEnvironmentVariable("Path", ziel); }

    static void Main()
    {
        var start = new ProcessStartInfo("node", "server.mjs --fenster")
        {
            WorkingDirectory = AppDomain.CurrentDomain.BaseDirectory,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardError = true,
            StandardErrorEncoding = Encoding.UTF8,
        };
        // Frisch gelesen, damit ein gerade installiertes FFmpeg ohne neue Windows-Anmeldung gefunden wird.
        start.EnvironmentVariables["Path"] = Pfad(EnvironmentVariableTarget.Machine) + ";" + Pfad(EnvironmentVariableTarget.User);
        try
        {
            using (var server = Process.Start(start))
            {
                var fehler = server.StandardError.ReadToEnd();
                server.WaitForExit();
                if (server.ExitCode != 0) Melden("Das Programm wurde unerwartet beendet. Lass offene Fenster offen und starte es neu.\n\n" + fehler);
            }
        }
        catch (Win32Exception) { Melden("Node.js fehlt. Du bekommst es kostenlos auf nodejs.org."); }
    }

    static void Melden(string text) { MessageBox.Show(text, "Game Voice Recorder", MessageBoxButtons.OK, MessageBoxIcon.Error); }
}
