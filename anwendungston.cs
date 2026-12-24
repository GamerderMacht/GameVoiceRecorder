using System;
using System.Runtime.InteropServices;
using System.Threading;

// Nimmt über die Windows-Schnittstelle WASAPI nur den Ton eines Programms und seiner Unterprozesse auf.
static class Anwendungston
{
    const int Rate = 48000;

    public static void Aufnehmen(int prozess, Func<bool> fertig, Action laeuft, Action<byte[]> ton)
    {
        var client = Oeffnen(prozess);
        try
        {
            // 32-Bit-Kommazahlen, mono
            var format = new Format { Art = 3, Kanaele = 1, Rate = Rate, BytesProSekunde = Rate * 4, Block = 4, Bits = 32 };
            // Mithören (0x20000), bei jedem Paket wecken (0x40000) und in unser Format umrechnen (0x88000000)
            client.Initialize(0, 0x88060000, 10000000, 0, ref format, IntPtr.Zero);
            var kennung = typeof(IAudioCaptureClient).GUID;
            object dienst;
            client.GetService(ref kennung, out dienst);
            var leser = (IAudioCaptureClient)dienst;
            using (var paket = new AutoResetEvent(false))
            {
                client.SetEventHandle(paket.SafeWaitHandle.DangerousGetHandle());
                client.Start();
                laeuft();
                // Windows puffert nur wenige Pakete. Wer sie zu spät abholt, hat Knackser in der Aufnahme.
                Thread.CurrentThread.Priority = ThreadPriority.Highest;
                while (!fertig())
                {
                    paket.WaitOne(100);
                    Lesen(leser, ton);
                }
                client.Stop();
            }
        }
        finally { Marshal.ReleaseComObject(client); }
    }

    static void Lesen(IAudioCaptureClient leser, Action<byte[]> ton)
    {
        int frames;
        for (leser.GetNextPacketSize(out frames); frames > 0; leser.GetNextPacketSize(out frames))
        {
            IntPtr daten;
            int merkmale;
            long stelle, zeit;
            leser.GetBuffer(out daten, out frames, out merkmale, out stelle, out zeit);
            var bytes = new byte[frames * 4];
            if ((merkmale & 2) == 0) Marshal.Copy(daten, bytes, 0, bytes.Length); // 2 heißt Stille
            leser.ReleaseBuffer(frames);
            ton(bytes);
        }
    }

    static IAudioClient Oeffnen(int prozess)
    {
        var auftrag = Marshal.AllocHGlobal(12);
        try
        {
            Marshal.WriteInt32(auftrag, 0, 1); // Ton eines Prozesses
            Marshal.WriteInt32(auftrag, 4, prozess);
            Marshal.WriteInt32(auftrag, 8, 0); // samt Unterprozessen
            var wert = new Blob { Art = 65, Groesse = 12, Daten = auftrag };
            var kennung = typeof(IAudioClient).GUID;
            using (var warten = new Warten())
            {
                IAktivierung aktivierung;
                ActivateAudioInterfaceAsync("VAD\\Process_Loopback", ref kennung, ref wert, warten, out aktivierung);
                if (!warten.Da.WaitOne(5000)) throw new TimeoutException("Windows antwortet nicht.");
                int ergebnis;
                object client;
                aktivierung.GetActivateResult(out ergebnis, out client);
                Marshal.ThrowExceptionForHR(ergebnis);
                return (IAudioClient)client;
            }
        }
        finally { Marshal.FreeHGlobal(auftrag); }
    }

    class Warten : IAktivierungFertig, IAgileObject, IDisposable
    {
        public readonly ManualResetEvent Da = new ManualResetEvent(false);
        public void ActivateCompleted(IAktivierung aktivierung) { Da.Set(); }
        public void Dispose() { Da.Dispose(); }
    }

    [DllImport("Mmdevapi.dll", PreserveSig = false)]
    static extern void ActivateAudioInterfaceAsync([MarshalAs(UnmanagedType.LPWStr)] string geraet, ref Guid kennung, ref Blob wert, IAktivierungFertig fertig, out IAktivierung aktivierung);

    // PROPVARIANT mit einem Blob
    [StructLayout(LayoutKind.Sequential)]
    struct Blob { public ushort Art, Frei1, Frei2, Frei3; public int Groesse; public IntPtr Daten; }

    // WAVEFORMATEX
    [StructLayout(LayoutKind.Sequential, Pack = 2)]
    struct Format { public ushort Art, Kanaele; public int Rate, BytesProSekunde; public ushort Block, Bits, Zusatz; }

    [ComImport, Guid("94EA2B94-E9CC-49E0-C0FF-EE64CA8F5B90"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAgileObject { }

    [ComImport, Guid("41D949AB-9862-444A-80F6-C261334DA5EB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAktivierungFertig { void ActivateCompleted(IAktivierung aktivierung); }

    [ComImport, Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAktivierung { void GetActivateResult(out int ergebnis, [MarshalAs(UnmanagedType.IUnknown)] out object client); }

    // Die Reihenfolge der Methoden gibt Windows vor.
    [ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioClient
    {
        void Initialize(int modus, uint merkmale, long puffer, long takt, ref Format format, IntPtr sitzung);
        void GetBufferSize(out int frames);
        void GetStreamLatency(out long dauer);
        void GetCurrentPadding(out int frames);
        void IsFormatSupported(int modus, ref Format format, out IntPtr naechstes);
        void GetMixFormat(out IntPtr format);
        void GetDevicePeriod(out long standard, out long kleinste);
        void Start();
        void Stop();
        void Reset();
        void SetEventHandle(IntPtr ereignis);
        void GetService(ref Guid kennung, [MarshalAs(UnmanagedType.IUnknown)] out object dienst);
    }

    [ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioCaptureClient
    {
        void GetBuffer(out IntPtr daten, out int frames, out int merkmale, out long stelle, out long zeit);
        void ReleaseBuffer(int frames);
        void GetNextPacketSize(out int frames);
    }
}
