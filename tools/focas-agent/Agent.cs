// FOCAS Edge Agent - surekli calisan veri toplayici (tools/syntec-agent/Agent.cs ile
// AYNI ilke ve buyuk olcude ayni iskelet; FOCAS'a ozgu farklar asagida).
//
// Probe'dan (tools/focas-probe) farki: probe tek seferlik saha teshis araci (60 sn
// oku, CSV/JSONL yaz, cik). Bu ise uretim servisi - acik kalir, tum FOCAS tezgahlarini
// surekli okur, kopan baglantiyi yeniden kurar ve backend kapaliyken veriyi tamponlar.
//
// Mimari siniri: DLL'ler ve FANUC'a ozgu her sey BURADA kalir. Backend'e yalnizca HTTP
// uzerinden duz JSON gider (shared/schema.js); backend hangi marka panel oldugunu bilmez.
//
//   [Tezgah] --FOCAS2/Ethernet--> [bu ajan + Fwlib32.dll/fwlibe1.dll] --HTTP JSON--> [backend]
//
// Syntec'in Agent.cs'inden FARKLAR (bilincli sadelestirmeler, CLAUDE.md'de kayitli):
//   - Model/DLL secimi YOK: FOCAS surucusunun 11TB/22TB gibi iki ayri istemci paketi
//     yok, Fwlib32.dll + fwlibe1.dll derleme aninda statik baglaniyor (bkz.
//     FocasReader.cs basindaki yorum). `--dll`/`--model`/NativeKontrol'un FOCAS
//     karsiligi yok; DLL'ler bu exe'nin bulundugu klasorde (ya da PATH'te) olmali.
//   - Bekci.cs (gozetmen/supervisor, --supervise) 2026-12-22'de EKLENDI: Syntec'teki Bekci.cs'in
//     FOCAS'a uyarlanmis kopyasi (driver=focas listesi, --port gecirme, model yok). Eskiden "henuz
//     yok" notu vardi (once gercek donanimda denemek gerekir diye); ajan gercek CNC-09'da calisinca
//     ayni gun eklendi. FOCAS'ta BU olaylar henuz YASANMADI - bekci ONLEYICI (elektrik kesintisi,
//     sistem cokmesi, donan surec). Gorev Zamanlayici kaydi kurulum.ps1'de ("CNC Telemetri - Edge
//     Agent (FOCAS)"), paketleme build-installer.ps1'de (2026-12-22).
//   - Eszamanli oturum siniri FOCAS'ta BILINMIYOR (Syntec'in "sunucu basina en fazla 4
//     oturum" kisidi FOCAS icin dogrulanmadi, bkz. CLAUDE.md SS3). MaksTakili sabiti
//     yine de var - TAKILAN cagrilarin terk edilen is parcaciklarinin sinirsiz
//     birikmesini onlemek icin, bilinen bir FOCAS kisitindan degil genel bir
//     temkinden.
//   - Baglan() da (Oku() gibi) bir is parcacigi + zaman asimiyla cagrilir: fwlib.cs'teki
//     cnc_allclibhndl3 kendi "timeoutSaniye" parametresini alsa da, bu parametrenin
//     GERCEKTEN saygi gorup gormedigi dogrulanmadi - Syntec'te "native cagri hic
//     donmeyebilir" dersi (bkz. SyntecReader/Agent.cs) FOCAS icin de gecerli sayildi.
//
// HICBIRI GERCEK DONANIMDA CALISTIRILMADI (bkz. CLAUDE.md "FocasReader.cs iskeleti
// yazildi", 2026-12-11) - bu dosya, makine Ethernet'e baglanip gercek bir IP alinca
// ilk kez denenecek. Ilk deneme once tools/focas-probe ile (salt okuma, daha basit),
// SONRA bu ajanla yapilmali.
//
// Hedef: .NET Framework 4.0 / C# 4.0 (csc.exe v4.0.30319), /platform:x86 ZORUNLU
// (Fwlib32.dll native 32-bit).

using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using FocasAgent.Telemetri;

// Surum bilgisi: dosyanin ozelliklerinde yayinci/urun/aciklama gorunsun (Syntec
// ajaniyla AYNI desen, Defender'in supheli bulabilecegi "imzasiz, bilgisiz exe"
// gorunumunu azaltmak icin - bkz. CLAUDE.md "Defender uyarisi").
[assembly: AssemblyTitle("CNC Telemetri FOCAS Edge Agent")]
[assembly: AssemblyDescription("FANUC FOCAS2 kontrolcusunden uretim verisi okuyup CNC Telemetri backend'ine gonderir")]
[assembly: AssemblyCompany("alen-otomat")]
[assembly: AssemblyProduct("CNC Telemetri")]
[assembly: AssemblyVersion("0.1.0.0")]
[assembly: AssemblyFileVersion("0.1.0.0")]

/// Console.Out'u hem konsola hem dosyaya yazar (--log).
/// Syntec ajanindaki DosyaYazici ile BIREBIR ayni (ayri derlenen iki program
/// oldugu icin paylasilmiyor, kopyalaniyor - FocasReader/SyntecReader'in kendi
/// dosyalarinda ayri durmasiyla AYNI gerekce).
class DosyaYazici : TextWriter
{
    const long Sinir = 5 * 1024 * 1024;

    readonly TextWriter _konsol;
    readonly string _yol;
    readonly object _kilit = new object();
    long _boyut;

    public DosyaYazici(TextWriter konsol, string yol)
    {
        _konsol = konsol;
        _yol = Path.GetFullPath(yol);
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(_yol));
            if (File.Exists(_yol)) _boyut = new FileInfo(_yol).Length;
        }
        catch { /* yazamazsak konsola yazmaya devam ederiz */ }
    }

    public override Encoding Encoding { get { return Encoding.UTF8; } }

    public override void Write(char value) { Yaz(value.ToString()); }
    public override void Write(string value) { Yaz(value); }
    public override void Write(char[] buffer, int index, int count) { Yaz(new string(buffer, index, count)); }
    public override void WriteLine(string value)
    {
        Yaz(DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss ") + value + Environment.NewLine);
    }

    void Yaz(string metin)
    {
        if (string.IsNullOrEmpty(metin)) return;
        try { _konsol.Write(metin); } catch { }
        lock (_kilit)
        {
            try
            {
                if (_boyut > Sinir) Dondur();
                File.AppendAllText(_yol, metin, Encoding.UTF8);
                _boyut += metin.Length;
            }
            catch { /* disk dolu / kilitli: veri akisini durdurma */ }
        }
    }

    void Dondur()
    {
        try
        {
            string eski = _yol + ".1";
            if (File.Exists(eski)) File.Delete(eski);
            File.Move(_yol, eski);
        }
        catch { }
        _boyut = 0;
    }
}

static class Agent
{
    static string IngestUrl;
    static int AralikMs;
    static int YenidenDenemeMs;
    static int OzetSn = 60;

    /// Backend'e gonderilmeyi bekleyen mesajlar.
    static readonly List<string> Tampon = new List<string>();
    static readonly object TamponKilit = new object();
    const int TamponSiniri = 20000;

    static volatile bool Calisiyor = true;
    static long ToplamOkunan, ToplamGonderilen, ToplamDusen;

    /// Bir FOCAS oturumunun (cnc_allclibhndl3 ile alinan handle) TUM cagrilarini AYNI, kalici is
    /// parcaciginda calistirir. GERCEK TEZGAHTA (CNC-09, 2026-12-22) bulundu: handle, onu ACAN
    /// is parcacigina bagli - eski tasarimdaki "her cagri icin yeni is parcacigi" (ZamanAsimliCagir)
    /// Baglan()'i bir iste, Oku()'yu baska bir iste calistirdigi icin okumalar HIC veri donmuyor
    /// ("yanit yok, yeniden baglanilacak" dongusu) ve tezgaha saniyede bir bagli/kopuk yapiyordu;
    /// ayni makinede tek is parcacikli focas-probe sorunsuz okuyordu.
    /// Zaman asimi korumasi KORUNDU: Calistir(ms, ...) belirtilen surede bitmezse false doner;
    /// cagiran bu isciyi TERK eder (takilan native cagri geri donunce is parcacigi kendiliginden biter)
    /// ve yeni bir oturum + yeni bir isci ile yeniden baglanir.
    class FocasIsci
    {
        readonly Queue<Action> kuyruk = new Queue<Action>();
        readonly object kilit = new object();
        bool dur;

        public FocasIsci(string ad)
        {
            Thread th = new Thread(Dongu);
            th.IsBackground = true;
            th.Name = ad;
            th.Start();
        }

        void Dongu()
        {
            while (true)
            {
                Action is_;
                lock (kilit)
                {
                    while (kuyruk.Count == 0 && !dur) Monitor.Wait(kilit);
                    if (kuyruk.Count == 0) return; // dur istendi, bekleyen is yok
                    is_ = kuyruk.Dequeue();
                }
                is_();
            }
        }

        /// ms icinde BITERSE true; bitmezse false (is parcacigi takilmis olabilir). Eylem hata
        /// firlatirsa (sure icinde) o hata cagirana yeniden firlatilir.
        public bool Calistir(int ms, Action eylem)
        {
            Exception hata = null;
            ManualResetEvent bitti = new ManualResetEvent(false);
            Action sarmal = delegate()
            {
                try { eylem(); }
                catch (Exception ex) { hata = ex; }
                finally { bitti.Set(); }
            };
            lock (kilit)
            {
                if (dur) return false;
                kuyruk.Enqueue(sarmal);
                Monitor.Pulse(kilit);
            }
            bool tamam = bitti.WaitOne(ms);
            if (tamam && hata != null) throw hata;
            return tamam;
        }

        /// Is parcacigini sonlandirir (bekleyen isler bitince). Takili bir cagri varsa onu beklemez.
        public void Durdur()
        {
            lock (kilit)
            {
                dur = true;
                Monitor.PulseAll(kilit);
            }
        }
    }

    class Tezgah
    {
        public string Id;
        public string Host;
        public ushort Port;
        public FocasReader Okuyucu;
        /// Okuyucunun TUM FOCAS cagrilarini calistiran kalici is parcacigi (bkz. FocasIsci).
        public FocasIsci Isci;
        public bool Bagli;
        public DateTime SonBasari;
        public string SonHata;
        public long Okunan;
        /// Tezgah yapilandirmadan cikarildi - kendi dongusu kapansin.
        public volatile bool Dur;
        /// Kac cagri (baglanma ya da okuma) cevap vermeden takildi. Syntec'teki
        /// AYNI ilke: tek basarili cagriyla sifirlanmaz, 5 dk saglikli gecince sifirlanir.
        public int TakiliSayisi;
        public DateTime SonTakilma;
        /// Art arda kac kez yeniden baglanildi (geri cekilme icin); basarili baglantida sifirlanir.
        public int YenidenSayisi;
    }

    /// Yeniden baglanma bekleme suresi: her basarisizlikta ikiye katlanir (10 -> 20 -> 40 -> 60 sn).
    static int GeriCekilmeMs(int deneme)
    {
        int tavan = Math.Max(60000, YenidenDenemeMs);
        int ms = YenidenDenemeMs;
        for (int i = 1; i < deneme && ms < tavan; i++) ms *= 2;
        return Math.Min(ms, tavan);
    }

    /// Bir FOCAS cagrisi (baglanma ya da okuma) bu sureden uzun surerse TAKILDI sayilir.
    /// Syntec'teki ayni risk: cagri native koda iner ve cevap hic gelmezse sonsuza dek
    /// bekleyebilir. FOCAS'ta bu HENUZ GOZLENMEDI (hic denenmedi) ama ayni mimari risk
    /// (yonetilmeyen native DLL cagrisi) oldugu icin ayni koruma onceden uygulandi.
    static int OkumaZamanAsimiMs = 15000;
    static int BaglanmaZamanAsimiSn = 10;

    /// Takilan cagrinin is parcacigi oldurulemez, terk edilir. Bir tezgahta bu kadar
    /// takilma olursa yenisini acmayiz - sizinti birikmesin. FOCAS icin "sunucu basina
    /// en fazla kac oturum" BILINMIYOR (Syntec'teki gibi 4 degil) - bu sayi dogrulanmis
    /// bir FOCAS kisitindan degil, genel bir temkinden geliyor.
    const int MaksTakili = 3;

    static readonly List<Tezgah> Tezgahlar = new List<Tezgah>();
    static readonly object TezgahKilit = new object();
    /// Tezgah listesi backend'den geliyorsa adresi; yerel dosyadan/--host ile geliyorsa null.
    static string ListeUrl;
    static volatile bool ListeSonBasarili;

    static int Main(string[] argv)
    {
        Dictionary<string, string> arg = Args(argv);

        if (arg.ContainsKey("help") || arg.ContainsKey("h"))
        {
            Yardim();
            return 0;
        }

        // --supervise: bu surec ajan DEGIL, ajanin bekcisi (Bekci.cs, Syntec'ten uyarlandi). Asil ajani ayni exe'yi
        // --supervise'siz, torna basina AYRI surec olarak calistirir; cikarsa/donarsa/ilerlemezse yeniden baslatir.
        // --log'u kendisi yonetir (ortak gunluk + <log>.bekci.log), bu yuzden asagidaki gunluk kurulumundan ONCE.
        if (arg.ContainsKey("supervise")) return Bekci.Calistir(argv, arg);

        string logYolu = Get(arg, "log", null);
        if (logYolu != null) Console.SetOut(new DosyaYazici(Console.Out, logYolu));

        AppDomain.CurrentDomain.UnhandledException += delegate(object s, UnhandledExceptionEventArgs e)
        {
            Console.WriteLine("[focas-ajan] KRITIK HATA: " + e.ExceptionObject);
        };

        IngestUrl = Get(arg, "ingest", "http://127.0.0.1:3000/api/ingest");
        AralikMs = int.Parse(Get(arg, "interval", "1000"));
        YenidenDenemeMs = int.Parse(Get(arg, "retry", "10000"));
        OkumaZamanAsimiMs = int.Parse(Get(arg, "read-timeout", "15000"));
        BaglanmaZamanAsimiSn = int.Parse(Get(arg, "connect-timeout", "10"));
        OzetSn = Math.Max(2, int.Parse(Get(arg, "summary-sec", "60")));

        int sure = int.Parse(Get(arg, "duration", "0"));
        if (sure > 0)
        {
            Thread sayac = new Thread(delegate()
            {
                Thread.Sleep(sure * 1000);
                Console.WriteLine("[focas-ajan] --duration doldu, kapaniyor");
                Calisiyor = false;
            });
            sayac.IsBackground = true;
            sayac.Start();
        }
        string makineDosyasi = Get(arg, "machines", "machines.txt");

        Console.WriteLine("=== FOCAS Edge Agent ===");
        Console.WriteLine("ingest    : " + IngestUrl);
        Console.WriteLine("aralik    : " + AralikMs + " ms");
        Console.WriteLine();
        Console.WriteLine("NOT: gercek CNC-09'da (FANUC Oi-TF Plus) 2026-12-22'de dogrulandi; uzun sureli");
        Console.WriteLine("kararlilik ve elektrik kesintisi sonrasi davranis icin bkz. CLAUDE.md.");
        Console.WriteLine();

        Console.CancelKeyPress += delegate(object s, ConsoleCancelEventArgs e)
        {
            e.Cancel = true;
            Console.WriteLine();
            Console.WriteLine("[focas-ajan] kapaniyor, tampon bosaltiliyor...");
            Calisiyor = false;
        };

        if (!MakineleriYukle(makineDosyasi, arg))
        {
            return 1;
        }

        Tezgah[] ilk;
        lock (TezgahKilit) ilk = Tezgahlar.ToArray();
        foreach (Tezgah t in ilk) IsParcacigiBaslat(t);

        var gonderici = new Thread(GondericiDongusu);
        gonderici.IsBackground = true;
        gonderici.Name = "gonderici";
        gonderici.Start();

        DurumDongusu();

        // Kapanirken once tum FOCAS oturumlarini duzgun kapat.
        KapatHepsi();
        Gonder();
        Console.WriteLine("[focas-ajan] okunan " + ToplamOkunan + ", gonderilen " + ToplamGonderilen +
                          ", dusen " + ToplamDusen);
        SertCikis(0);
        return 0;
    }

    [System.Runtime.InteropServices.DllImport("kernel32.dll")]
    static extern bool TerminateProcess(IntPtr surec, uint cikisKodu);
    [System.Runtime.InteropServices.DllImport("kernel32.dll")]
    static extern IntPtr GetCurrentProcess();

    /// Sureci HEMEN sonlandirir. Syntec'teki AYNI gerekce: native kutuphanenin normal
    /// cikista (finalizer / native temizlik) kilitlenme ihtimali - FOCAS'ta hic
    /// gozlenmedi ama ayni risk sinifi oldugu icin ayni onlem alindi.
    static void SertCikis(int kod)
    {
        try { Console.Out.Flush(); } catch { }
        TerminateProcess(GetCurrentProcess(), (uint)kod);
    }

    /// Tezgahin oturumunu, ONU ACAN is parcaciginda (FocasIsci) ve ZAMAN ASIMIYLA kapatir -
    /// Syntec'teki KapatArkaPlanda ile AYNI gerekce (Kapat() de takilabilir, dongu onunla
    /// kilitlenmesin). Isci takilmissa (Kapat sira bekler) sure dolunca birakilir.
    static void KapatIsciyle(Tezgah t, int ms)
    {
        FocasReader r = t.Okuyucu;
        FocasIsci i = t.Isci;
        if (r == null || i == null) return;
        bool tamam = false;
        try { tamam = i.Calistir(ms, delegate() { r.Kapat(); }); }
        catch { tamam = true; }
        if (!tamam)
            Console.WriteLine("[focas-ajan] eski oturum " + (ms / 1000) + " sn icinde kapanmadi, birakildi");
        i.Durdur();
    }

    static void KapatHepsi()
    {
        Tezgah[] hepsi;
        lock (TezgahKilit) hepsi = Tezgahlar.ToArray();
        List<Thread> isler = new List<Thread>();
        foreach (Tezgah t in hepsi)
        {
            if (t.Dur) continue;
            Tezgah tt = t;
            Thread k = new Thread(delegate() { try { KapatIsciyle(tt, 3000); } catch { } });
            k.IsBackground = true;
            k.Start();
            isler.Add(k);
        }
        DateTime son = DateTime.Now.AddSeconds(4);
        foreach (Thread k in isler)
        {
            int kalan = (int)(son - DateTime.Now).TotalMilliseconds;
            if (kalan <= 0 || !k.Join(kalan)) break;
        }
    }

    /// Tezgah listesi, Syntec ajaniyla AYNI oncelik sirasi:
    ///   1. --host         tek tezgah (teshis/ilk deneme icin)
    ///   2. machines.txt   yerel dosya
    ///   3. backend        VARSAYILAN - ayarlar ekraninin yazdigi liste (driver=focas)
    static bool MakineleriYukle(string dosya, Dictionary<string, string> arg)
    {
        string tekHost = Get(arg, "host", null);
        if (tekHost != null)
        {
            ushort port = (ushort)int.Parse(Get(arg, "port", FocasReader.VarsayilanPort.ToString()));
            Ekle(Get(arg, "machine-id", "CNC-09"), tekHost, port);
        }
        else if (File.Exists(dosya))
        {
            foreach (string ham in File.ReadAllLines(dosya))
            {
                string satir = ham.Trim();
                if (satir.Length == 0 || satir.StartsWith("#")) continue;
                string[] p = satir.Split(new[] { '=', ',', ';' }, 2);
                if (p.Length != 2)
                {
                    Console.WriteLine("[focas-ajan] satir atlandi (CNC-09=192.168.1.60 bekleniyor): " + satir);
                    continue;
                }
                Ekle(p[0].Trim(), p[1].Trim(), FocasReader.VarsayilanPort);
            }
        }
        else
        {
            ListeUrl = ListeAdresi(IngestUrl);
            Console.WriteLine("[focas-ajan] tezgah listesi backend'den aliniyor:");
            Console.WriteLine("       " + ListeUrl);

            List<string[]> liste = ListeyiCek();
            ListeSonBasarili = liste != null;
            if (liste == null)
            {
                Console.WriteLine("[focas-ajan] backend henuz hazir degil, bekleniyor. Hazir olunca");
                Console.WriteLine("       tezgahlar kendiliginden baslayacak.");
            }
            else if (liste.Count == 0)
            {
                Console.WriteLine("[focas-ajan] backend'de IP'si tanimli FOCAS tezgahi yok. Dashboard >");
                Console.WriteLine("       Ayarlar ekranindan IP girince ajan kendiliginden alir.");
            }
            else
            {
                foreach (string[] p in liste)
                {
                    ushort port = FocasReader.VarsayilanPort;
                    if (p.Length > 2 && p[2] != null) { try { port = ushort.Parse(p[2]); } catch { } }
                    Ekle(p[0], p[1], port);
                }
            }
        }

        if (Tezgahlar.Count == 0 && ListeUrl == null)
        {
            Console.WriteLine("[focas-ajan] gecerli tezgah bulunamadi.");
            return false;
        }

        if (Tezgahlar.Count > 0)
        {
            Console.WriteLine("[focas-ajan] " + Tezgahlar.Count + " tezgah:");
            foreach (Tezgah t in Tezgahlar) Console.WriteLine("        " + t.Id.PadRight(10) + t.Host + ":" + t.Port);
        }
        Console.WriteLine();
        return true;
    }

    /// http://pc:3000/api/ingest  ->  http://pc:3000/api/agent/machines?driver=focas
    /// `model` HIC verilmiyor: FOCAS surucusunun Syntec'teki gibi 11TB/22TB ayrimi yok,
    /// backend tarafinda model=null = suzulmez (bkz. shared/inventory.js agentMachines).
    static string ListeAdresi(string ingest)
    {
        int i = ingest.IndexOf("/api/", StringComparison.OrdinalIgnoreCase);
        string kok = i > 0 ? ingest.Substring(0, i) : ingest.TrimEnd('/');
        return kok + "/api/agent/machines?driver=focas";
    }

    /// @returns id/ip/port uclemeleri; backend'e ulasilamazsa null.
    static List<string[]> ListeyiCek()
    {
        string govde;
        try
        {
            var req = (HttpWebRequest)WebRequest.Create(ListeUrl);
            req.Timeout = 10000;
            using (var yanit = (HttpWebResponse)req.GetResponse())
            using (var okuyucu = new StreamReader(yanit.GetResponseStream(), Encoding.UTF8))
                govde = okuyucu.ReadToEnd();
        }
        catch { return null; }

        var liste = new List<string[]>();
        foreach (Match blok in Regex.Matches(govde, @"\{[^{}]*\}"))
        {
            string id = Alan(blok.Value, "id");
            string ip = Alan(blok.Value, "ip");
            if (id != null && ip != null) liste.Add(new[] { id, ip, SayisalAlan(blok.Value, "port") });
        }
        return liste;
    }

    static string Alan(string json, string ad)
    {
        Match m = Regex.Match(json, "\"" + ad + "\"\\s*:\\s*\"([^\"]*)\"");
        return m.Success && m.Groups[1].Value.Length > 0 ? m.Groups[1].Value : null;
    }

    /// `"port":5566` gibi tirnaksiz sayisal alanlar icin (Alan metni-tirnakli alan icin).
    static string SayisalAlan(string json, string ad)
    {
        Match m = Regex.Match(json, "\"" + ad + "\"\\s*:\\s*(\\d+)");
        return m.Success ? m.Groups[1].Value : null;
    }

    static Tezgah Ekle(string id, string host, ushort port)
    {
        var t = new Tezgah();
        t.Id = id;
        t.Host = host;
        t.Port = port;
        t.Okuyucu = new FocasReader(host, port, id);
        lock (TezgahKilit) Tezgahlar.Add(t);
        return t;
    }

    /// Yapilandirma degistiginde ajani yeniden baslatmaya gerek kalmasin diye listeyi
    /// periyodik karsilastirir - Syntec ajaniyla AYNI mekanizma.
    static void ListeyiEsitle()
    {
        if (ListeUrl == null) return;
        List<string[]> liste = ListeyiCek();
        if (liste == null)
        {
            if (ListeSonBasarili) Console.WriteLine("[focas-ajan] backend'e ulasilamiyor, bekleniyor");
            ListeSonBasarili = false;
            return;
        }
        if (!ListeSonBasarili) Console.WriteLine("[focas-ajan] backend'e ulasildi");
        ListeSonBasarili = true;

        var gelen = new Dictionary<string, string>();
        foreach (string[] p in liste) gelen[p[0]] = p[1];

        lock (TezgahKilit)
        {
            foreach (Tezgah t in Tezgahlar)
            {
                if (t.Dur) continue;
                string ip;
                if (!gelen.TryGetValue(t.Id, out ip))
                {
                    t.Dur = true;
                    Console.WriteLine("[focas-ajan] " + t.Id + " yapilandirmadan cikarildi, okuma durduruluyor");
                }
                else if (ip != t.Host)
                {
                    t.Dur = true;
                    Console.WriteLine("[focas-ajan] " + t.Id + " IP degisti: " + t.Host + " -> " + ip);
                }
                else gelen.Remove(t.Id);
            }
        }

        foreach (var kv in gelen)
        {
            Console.WriteLine("[focas-ajan] yeni tezgah: " + kv.Key + " (" + kv.Value + ")");
            IsParcacigiBaslat(Ekle(kv.Key, kv.Value, FocasReader.VarsayilanPort));
        }
    }

    static void IsParcacigiBaslat(Tezgah t)
    {
        Tezgah yerel = t;
        var th = new Thread(delegate() { TezgahDongusu(yerel); });
        th.IsBackground = true;
        th.Name = "oku-" + t.Id;
        th.Start();
    }

    /// Tek tezgahin okuma dongusu - kendi is parcaciginda.
    static void TezgahDongusu(Tezgah t)
    {
        bool kimlikYazildi = false;

        while (Calisiyor && !t.Dur)
        {
            if (!t.Bagli)
            {
                KapatIsciyle(t, 3000);
                CevrimSayaci cevrim = t.Okuyucu.Cevrim;
                t.Okuyucu = new FocasReader(t.Host, t.Port, t.Id);
                t.Okuyucu.Cevrim = cevrim;
                t.Isci = new FocasIsci("focas-" + t.Id);
                FocasReader okuyucu = t.Okuyucu;
                FocasIsci isci = t.Isci;
                string baglanmaHatasi = null;
                bool cevapVerdi;
                try
                {
                    cevapVerdi = isci.Calistir(BaglanmaZamanAsimiSn * 1000 + 2000, delegate()
                    {
                        baglanmaHatasi = okuyucu.Baglan(BaglanmaZamanAsimiSn);
                    });
                }
                catch (Exception ex)
                {
                    cevapVerdi = true; // is parcacigi bitti, ama hata firladi
                    baglanmaHatasi = FocasReader.Kok(ex).Message;
                }

                if (!cevapVerdi)
                {
                    // Baglan() kendi zaman asimina ragmen donmedi: takildi say.
                    t.TakiliSayisi++;
                    t.SonTakilma = DateTime.Now;
                    string takildi = "baglanma " + BaglanmaZamanAsimiSn + " sn'den uzun surdu (FOCAS cagrisi takildi)";
                    t.SonHata = takildi;
                    Console.WriteLine("[" + t.Id + "] " + takildi + " [" + t.TakiliSayisi + "/" + MaksTakili + "]");
                    if (t.TakiliSayisi >= MaksTakili)
                    {
                        t.SonHata = takildi + "; PARK EDILDI, duzelince ajan gorevini yeniden baslatin";
                        Console.WriteLine("[" + t.Id + "] " + MaksTakili + " kez ust uste takildi: yeni baglanti denemiyoruz.");
                        while (Calisiyor && !t.Dur) Bekle(1000);
                        return;
                    }
                    t.YenidenSayisi++;
                    Bekle(GeriCekilmeMs(t.YenidenSayisi));
                    continue;
                }

                if (baglanmaHatasi != null)
                {
                    if (baglanmaHatasi != t.SonHata)
                    {
                        t.SonHata = baglanmaHatasi;
                        Console.WriteLine("[" + t.Id + "] baglanamadi: " + baglanmaHatasi);
                    }
                    t.YenidenSayisi++;
                    Bekle(GeriCekilmeMs(t.YenidenSayisi));
                    continue;
                }

                t.Bagli = true;
                t.YenidenSayisi = 0;
                t.TakiliSayisi = 0;
                t.SonHata = null;
                Console.WriteLine("[" + t.Id + "] baglandi (" + t.Host + ":" + t.Port + ")");
                if (!kimlikYazildi)
                {
                    kimlikYazildi = true;
                    Dictionary<string, object> kimlik = null;
                    try { isci.Calistir(5000, delegate() { kimlik = okuyucu.Kimlik(); }); }
                    catch { }
                    if (kimlik != null)
                        foreach (var kv in kimlik)
                            Console.WriteLine("[" + t.Id + "]   " + kv.Key + ": " + kv.Value);
                }
            }

            Dictionary<string, object> d = null;
            Exception okumaHatasi = null;
            FocasReader aktifOkuyucu = t.Okuyucu;
            FocasIsci aktifIsci = t.Isci;
            bool okumaBitti;
            try
            {
                okumaBitti = aktifIsci.Calistir(OkumaZamanAsimiMs, delegate()
                {
                    d = aktifOkuyucu.Oku();
                });
            }
            catch (Exception ex)
            {
                okumaBitti = true;
                okumaHatasi = ex;
            }

            if (!okumaBitti)
            {
                t.Bagli = false;
                t.TakiliSayisi++;
                t.SonTakilma = DateTime.Now;
                string takildi = "okuma " + (OkumaZamanAsimiMs / 1000) + " sn'dir yanit vermiyor (FOCAS cagrisi takildi)";
                t.SonHata = takildi;
                Console.WriteLine("[" + t.Id + "] " + takildi + " [" + t.TakiliSayisi + "/" + MaksTakili + "]");

                if (t.TakiliSayisi >= MaksTakili)
                {
                    t.SonHata = takildi + "; PARK EDILDI, duzelince ajan gorevini yeniden baslatin";
                    Console.WriteLine("[" + t.Id + "] " + MaksTakili + " kez ust uste takildi: yeni okuma acilmiyor.");
                    while (Calisiyor && !t.Dur) Bekle(1000);
                    return;
                }

                KapatIsciyle(t, 3000);
                Bekle(GeriCekilmeMs(t.TakiliSayisi));
                continue;
            }

            if (okumaHatasi != null)
            {
                t.Bagli = false;
                Console.WriteLine("[" + t.Id + "] okuma hatasi: " + FocasReader.Kok(okumaHatasi).Message);
            }
            else if (d == null || d.Count == 0)
            {
                // Hicbir fonksiyon donmedi (hepsi basarisiz) - baglanti kopmus say.
                t.Bagli = false;
                Console.WriteLine("[" + t.Id + "] yanit yok, yeniden baglanilacak");
            }
            else
            {
                if (t.TakiliSayisi > 0 && (DateTime.Now - t.SonTakilma).TotalMinutes >= 5)
                    t.TakiliSayisi = 0;
                t.SonHata = null;
                Kuyrukla(t.Okuyucu.TelemetriJson(d));
                t.Okunan++;
                t.SonBasari = DateTime.Now;
                Interlocked.Increment(ref ToplamOkunan);
            }

            Bekle(AralikMs);
        }

        if (t.Dur)
        {
            KapatIsciyle(t, 3000);
            Console.WriteLine("[" + t.Id + "] okuma durduruldu");
        }
    }

    static void Kuyrukla(string json)
    {
        lock (TamponKilit)
        {
            Tampon.Add(json);
            if (Tampon.Count > TamponSiniri)
            {
                int fazla = Tampon.Count - TamponSiniri;
                Tampon.RemoveRange(0, fazla);
                Interlocked.Add(ref ToplamDusen, fazla);
            }
        }
    }

    static void GondericiDongusu()
    {
        bool online = true;
        while (Calisiyor)
        {
            bool ok = Gonder();
            if (ok != online)
            {
                online = ok;
                Console.WriteLine(ok ? "[focas-ajan] backend'e baglandi" : "[focas-ajan] backend yanit vermiyor, tamponlaniyor");
            }
            Bekle(1000);
        }
    }

    /// Tamponu tek istekte gonderir. Basarisizsa mesajlar tamponda kalir.
    static bool Gonder()
    {
        string[] batch;
        lock (TamponKilit)
        {
            if (Tampon.Count == 0) return true;
            batch = Tampon.ToArray();
            Tampon.Clear();
        }

        var sb = new StringBuilder("[");
        for (int i = 0; i < batch.Length; i++)
        {
            if (i > 0) sb.Append(",");
            sb.Append(batch[i]);
        }
        sb.Append("]");

        try
        {
            var req = (HttpWebRequest)WebRequest.Create(IngestUrl);
            req.Method = "POST";
            req.ContentType = "application/json";
            req.Timeout = 15000;
            byte[] govde = Encoding.UTF8.GetBytes(sb.ToString());
            req.ContentLength = govde.Length;
            using (Stream s = req.GetRequestStream()) s.Write(govde, 0, govde.Length);
            using (var yanit = (HttpWebResponse)req.GetResponse())
            {
                if ((int)yanit.StatusCode >= 300)
                    throw new Exception("HTTP " + (int)yanit.StatusCode);
            }
            Interlocked.Add(ref ToplamGonderilen, batch.Length);
            return true;
        }
        catch
        {
            lock (TamponKilit)
            {
                Tampon.InsertRange(0, batch);
                if (Tampon.Count > TamponSiniri)
                {
                    int fazla = Tampon.Count - TamponSiniri;
                    Tampon.RemoveRange(0, fazla);
                    Interlocked.Add(ref ToplamDusen, fazla);
                }
            }
            return false;
        }
    }

    static int EsitlemeAraligiSn()
    {
        int sayi;
        lock (TezgahKilit) sayi = Tezgahlar.Count;
        return (ListeUrl != null && (!ListeSonBasarili || sayi == 0)) ? 5 : 60;
    }

    static void DurumDongusu()
    {
        DateTime sonrakiOzet = DateTime.Now.AddSeconds(OzetSn);
        DateTime sonrakiEsitleme = DateTime.Now.AddSeconds(EsitlemeAraligiSn());
        while (Calisiyor)
        {
            Bekle(500);

            if (DateTime.Now >= sonrakiEsitleme)
            {
                sonrakiEsitleme = DateTime.Now.AddSeconds(EsitlemeAraligiSn());
                try { ListeyiEsitle(); }
                catch (Exception ex) { Console.WriteLine("[focas-ajan] liste esitlenemedi: " + ex.Message); }
            }

            if (DateTime.Now < sonrakiOzet) continue;
            sonrakiOzet = DateTime.Now.AddSeconds(OzetSn);

            int bekleyen;
            lock (TamponKilit) bekleyen = Tampon.Count;

            var sb = new StringBuilder();
            sb.Append("[focas-ajan] ").Append(DateTime.Now.ToString("HH:mm:ss"));
            sb.Append("  okunan=").Append(ToplamOkunan);
            sb.Append(" gonderilen=").Append(ToplamGonderilen);
            sb.Append(" bekleyen=").Append(bekleyen);
            if (ToplamDusen > 0) sb.Append(" DUSEN=").Append(ToplamDusen);
            Console.WriteLine(sb.ToString());

            Tezgah[] anlik;
            lock (TezgahKilit) anlik = Tezgahlar.ToArray();
            foreach (Tezgah t in anlik)
            {
                if (t.Dur) continue;
                if (!t.Bagli)
                    Console.WriteLine("        " + t.Id + " KOPUK" +
                                      (t.SonHata == null ? "" : " (" + t.SonHata + ")"));
                if (t.Okuyucu.BilinmeyenDurum.Count > 0)
                {
                    Console.WriteLine("        " + t.Id + " TANINMAYAN DURUM: " +
                                      string.Join(", ", new List<string>(t.Okuyucu.BilinmeyenDurum).ToArray()));
                    t.Okuyucu.BilinmeyenDurum.Clear();
                }
            }
        }
    }

    /// Kapanma istegine duyarli bekleme - Ctrl+C sonrasi uzun beklemesin.
    static void Bekle(int ms)
    {
        int adim = 200;
        while (ms > 0 && Calisiyor)
        {
            int bu = ms < adim ? ms : adim;
            Thread.Sleep(bu);
            ms -= bu;
        }
    }

    static void Yardim()
    {
        Console.WriteLine("FOCAS Edge Agent - FANUC kontrolculeri surekli okur, backend'e JSON gonderir.");
        Console.WriteLine();
        Console.WriteLine("  (varsayilan)         tezgah listesini BACKEND'den alir (driver=focas) -");
        Console.WriteLine("                       ayarlar ekraninda IP'si tanimli FOCAS tezgahlari.");
        Console.WriteLine("                       Liste dakikada bir tazelenir. Backend henuz hazir");
        Console.WriteLine("                       degilse CIKMAZ, hazir olana kadar bekler.");
        Console.WriteLine("  --machines <dosya>   backend yerine yerel dosya; her satir: CNC-09=192.168.1.60");
        Console.WriteLine("  --host <ip>          tek tezgah icin (listeyi gecersiz kilar) - ILK DENEME icin");
        Console.WriteLine("  --machine-id <id>    --host ile birlikte (varsayilan CNC-09)");
        Console.WriteLine("  --port <port>        --host ile birlikte (varsayilan 8193)");
        Console.WriteLine("  --ingest <url>       backend adresi (varsayilan http://127.0.0.1:3000/api/ingest)");
        Console.WriteLine("  --log <dosya>        ciktiyi dosyaya da yazar (5 MB'ta doner)");
        Console.WriteLine("  --interval <ms>      okuma araligi (varsayilan 1000)");
        Console.WriteLine("  --retry <ms>         yeniden baglanma araligi (varsayilan 10000)");
        Console.WriteLine("  --connect-timeout <sn>  baglanma zaman asimi (varsayilan 10)");
        Console.WriteLine("  --read-timeout <ms>  bir okuma bu sureden uzun surerse takildi sayilir (varsayilan 15000)");
        Console.WriteLine("  --duration <sn>      test icin: N saniye sonra duzgun kapanir");
        Console.WriteLine("  --supervise          BEKCI kipi (--log gerekli): her tezgah icin AYRI ajan sureci acar, cikarsa/donarsa/");
        Console.WriteLine("                       ilerlemezse yalniz o sureci yeniden baslatir (--stale-sec 240, --idle-sec 300, --list-sec 60)");
        Console.WriteLine("  --summary-sec <sn>   ozet satirinin (okunan=...) araligi (varsayilan 60)");
        Console.WriteLine();
        Console.WriteLine("Bu program Fwlib32.dll + fwlibe1.dll'in bulundugu klasorden calistirilmalidir");
        Console.WriteLine("(derleme aninda statik baglaniyorlar, Syntec'teki gibi calisma aninda secilmiyor).");
        Console.WriteLine("Yeni bir makinede once tools/focas-probe ile tek seferlik, salt okunur test yapin.");
    }

    static Dictionary<string, string> Args(string[] argv)
    {
        var d = new Dictionary<string, string>();
        for (int i = 0; i < argv.Length; i++)
        {
            if (!argv[i].StartsWith("--")) continue;
            string k = argv[i].Substring(2);
            string v = (i + 1 < argv.Length && !argv[i + 1].StartsWith("--")) ? argv[++i] : "1";
            d[k] = v;
        }
        return d;
    }

    static string Get(Dictionary<string, string> d, string k, string varsayilan)
    {
        string v;
        return d.TryGetValue(k, out v) ? v : varsayilan;
    }
}
