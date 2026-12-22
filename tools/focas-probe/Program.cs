// FOCAS2 (FANUC) yakalama araci - syntec-probe'un FOCAS karsiligi.
//
// Kontrolcuye baglanir, FocasReader.Oku()'yu periyodik cagirir ve hangi
// fonksiyonlarin gercekten calistigini raporlar. Ciktisi hem JSONL kaydi hem
// de Excel icin CSV - "hangi alan geldi / hangi alan gelmedi" ozeti NIDEC
// TAKISAWA ST-366'ya ilk baglanildiginda config/machines.json'daki kaydi ve
// shared/schema.js esleme kesinlestirmesini bununla netlestirecegiz.
//
// SyntecReader/syntec-probe'tan FARKLI: syntec-probe kendi Cagir/DurumEsle
// kopyasini tasir (DLL calisma aninda yuklenip yansimayla cagrildigi icin).
// Burada boyle bir ihtiyac YOK - FocasReader.cs zaten derleme anina tipli
// cagiriyor, bu yuzden bu Program.cs DOGRUDAN FocasReader sinifini kullanir;
// durum eslemesi/alan haritasi TEK yerde (FocasReader.cs), ayrisma riski yok.
//
// DURUM - 2026-12-22: gercek NIDEC TAKISAWA ST-366 (FANUC Oi-TF Plus, CNC-09) uzerinde calistirildi
// ve dogrulandi (baglanti, kimlik, durum, program adi, parca sayaci, sure sayaclari). Salt okunur;
// yeni bir makinede ILK deneme icin de bu arac kullanilmalidir (once probe, sonra ajan).

using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using FocasAgent.Telemetri;

static class Probe
{
    static FocasReader Reader;
    static string IngestUrl;
    static int IngestGonderilen, IngestHata;

    static int Main(string[] argv)
    {
        int kod = 1;
        try { kod = Calistir(argv); }
        catch (Exception ex) { Console.WriteLine("[probe] HATA: " + ex); }
        OturumuKapatVeCik(kod);
        return kod;
    }

    [System.Runtime.InteropServices.DllImport("kernel32.dll")]
    static extern bool TerminateProcess(IntPtr surec, uint cikisKodu);
    [System.Runtime.InteropServices.DllImport("kernel32.dll")]
    static extern IntPtr GetCurrentProcess();

    /// Oturumu DUZGUN kapatir (zaman asimli: cnc_freelibhndl takilabilir - Syntec'te
    /// Close() boyle davraniyordu, FOCAS'ta denenmedi ama AYNI savunma uygulaniyor),
    /// sonra sureci HEMEN sonlandirir (syntec-probe'un OturumuKapatVeCik'iyle ayni desen).
    static void OturumuKapatVeCik(int kod)
    {
        FocasReader reader = Reader;
        if (reader != null && reader.BaglantiVar())
        {
            Thread k = new Thread(delegate() { try { reader.Kapat(); } catch { } });
            k.IsBackground = true;
            k.Start();
            k.Join(3000);
        }
        try { Console.Out.Flush(); } catch { }
        TerminateProcess(GetCurrentProcess(), (uint)kod);
    }

    static int Calistir(string[] argv)
    {
        var arg = Args(argv);
        string host = Get(arg, "host", "127.0.0.1");
        ushort port = ushort.Parse(Get(arg, "port", FocasReader.VarsayilanPort.ToString()));
        int saniye = int.Parse(Get(arg, "seconds", "60"));
        int aralik = int.Parse(Get(arg, "interval", "1000"));
        int baglantiZamanAsimi = int.Parse(Get(arg, "timeout", "5"));
        string makineId = Get(arg, "machine-id", "CNC-09");
        string cikti = Get(arg, "out", "focas-" + host.Replace('.', '_') + "-" +
                           DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".jsonl");
        IngestUrl = Get(arg, "ingest", null);

        Console.WriteLine("[probe] hedef      : " + host + ":" + port);
        Console.WriteLine("[probe] sure       : " + saniye + " sn, " + aralik + " ms aralikla");
        Console.WriteLine("[probe] kayit      : " + cikti);
        if (IngestUrl != null)
            Console.WriteLine("[probe] ingest     : " + IngestUrl + "  (makine " + makineId + ")");
        Console.WriteLine();

        Reader = new FocasReader(host, port, makineId);
        string hata = Reader.Baglan(baglantiZamanAsimi);
        Console.WriteLine("[probe] baglanti   : " + (Reader.BaglantiVar() ? "VAR" : "YOK" +
            (hata != null ? " - " + hata : "")));
        if (!Reader.BaglantiVar())
        {
            Console.WriteLine();
            Console.WriteLine("Kontrol listesi:");
            Console.WriteLine("  - Kontrolcude FOCAS/Ethernet secenegi acik mi (CD38A gomulu port mu, CD38R ek kart mi)");
            Console.WriteLine("  - PC guvenlik duvarinda TCP " + port + " giden/gelen acik mi");
            Console.WriteLine("  - IP ve port dogru mu");
            Console.WriteLine("  - Fwlib32.dll + fwlibe1.dll bu klasorde mi (DLL'ler yuklenemiyorsa farkli hata verir)");
            return 1;
        }

        Console.WriteLine();
        Kimlik();

        Console.WriteLine();
        Console.WriteLine("[probe] veri toplaniyor...");
        string csvDosya = Path.ChangeExtension(cikti, ".csv");
        Console.WriteLine("[probe] excel      : " + csvDosya);
        Console.WriteLine();

        using (var yazici = new StreamWriter(cikti, false, new UTF8Encoding(false)))
        // Excel'in Turkce yerel ayarinda dogru acilmasi icin BOM + "sep=;" satiri
        // (syntec-probe ile ayni desen).
        using (var csv = new StreamWriter(csvDosya, false, new UTF8Encoding(true)))
        {
            csv.WriteLine("sep=;");
            csv.WriteLine(string.Join(";", CsvBaslik));

            var bitis = saniye <= 0 ? DateTime.MaxValue : DateTime.Now.AddSeconds(saniye);
            int ornek = 0;
            while (DateTime.Now < bitis)
            {
                var d = Reader.Oku();
                yazici.WriteLine(Ornekle(d));
                yazici.Flush();
                csv.WriteLine(CsvSatir(d));
                csv.Flush();
                ornek++;

                if (IngestUrl != null) Gonder(Reader.TelemetriJson(d));

                Console.Write("\r[probe] " + ornek + " ornek" +
                    (IngestUrl != null ? "  gonderilen " + IngestGonderilen + ", hata " + IngestHata : "") + "   ");
                Thread.Sleep(aralik);
            }
            Console.WriteLine();
            Console.WriteLine();
            Ozet(ornek);
        }

        Console.WriteLine();
        Console.WriteLine("Ham kayit : " + Path.GetFullPath(cikti));
        Console.WriteLine("Excel     : " + Path.GetFullPath(csvDosya));
        return 0;
    }

    /// Kontrolcu kimligi - bir kez okunur, degismez (cnc_sysinfo).
    static void Kimlik()
    {
        Console.WriteLine("=== KONTROLCU ===");
        var kimlik = Reader.Kimlik();
        if (kimlik.Count == 0)
        {
            Console.WriteLine("  cnc_sysinfo basarisiz - bkz. ozet.");
            return;
        }
        Console.WriteLine("  CncType               : " + kimlik["CncType"]);
        Console.WriteLine("  MtType (M=freze/T=torna, dogrulanmadi) : " + kimlik["MtType"]);
        Console.WriteLine("  Series                : " + kimlik["Series"]);
        Console.WriteLine("  Version               : " + kimlik["Version"]);
        Console.WriteLine("  Azami eksen (max_axis): " + kimlik["MaxAxis"]);
        Console.WriteLine("  Eksen adlari          : " + kimlik["Axes"]);
    }

    /// Tek bir ornegin JSONL satiri - FocasReader.Oku()'nun ham sozlugunden.
    static string Ornekle(Dictionary<string, object> d)
    {
        var j = new StringBuilder();
        j.Append("{\"ts\":\"").Append(DateTime.Now.ToString("o")).Append("\"");
        foreach (var anahtar in new[] {
            "Run", "Aut", "Motion", "Mstb", "Emergency", "Alarm", "Edit", "TmMode",
            "ActFeed", "ActSpindle", "CurProgNo", "MainProgNo", "ExecProgName", "ExecProgONum",
            "SeqNo", "Macro3901", "Macro3902",
            "PowerOnSec", "OperatingSec", "CuttingSec", "CycleSec" })
        {
            j.Append(",\"").Append(anahtar).Append("\":").Append(FocasReader.Js(FocasReader.Al(d, anahtar)));
        }
        j.Append("}");
        return j.ToString();
    }

    static void Ozet(int toplam)
    {
        Console.WriteLine("=== SONUC (" + toplam + " ornek) ===");
        string[] hepsi = {
            "cnc_sysinfo", "cnc_statinfo", "cnc_rdspeed", "cnc_rdprgnum", "cnc_exeprgname",
            "cnc_rdseqnum", "cnc_rdmacro#3901", "cnc_rdmacro#3902",
            "cnc_rdtimer#0-poweron", "cnc_rdtimer#1-operating", "cnc_rdtimer#2-cutting",
            "cnc_rdtimer#3-cycle"
        };
        foreach (var f in hepsi)
        {
            int ok = Reader.Basarili.ContainsKey(f) ? Reader.Basarili[f] : 0;
            string durum = ok == toplam && toplam > 0 ? "CALISTI" : ok > 0 ? "KISMEN (" + ok + "/" + toplam + ")" : "CALISMADI";
            string ek = ok < toplam && Reader.SonHata.ContainsKey(f) ? "  - " + Reader.SonHata[f] : "";
            Console.WriteLine("  " + f.PadRight(24) + durum + ek);
        }

        if (Reader.BilinmeyenDurum.Count > 0)
        {
            Console.WriteLine();
            Console.WriteLine("  DIKKAT - taninmayan run kodu (IDLE olarak gonderildi):");
            foreach (var x in Reader.BilinmeyenDurum) Console.WriteLine("    " + x);
            Console.WriteLine("  Bunlari bildir - DurumEsle (FocasReader.cs) buna gore duzeltilecek.");
        }

        if (Reader.Basarili.ContainsKey("cnc_rdmacro#3901") || Reader.Basarili.ContainsKey("cnc_rdmacro#3902"))
        {
            Console.WriteLine();
            Console.WriteLine("  NOT: makro degiskeni #3901/#3902 OKUNDU - ama bu ham bir deger, parca");
            Console.WriteLine("  sayaci oldugu DOGRULANMADI. Tezgahta elle bir parca uretip sayacin");
            Console.WriteLine("  bu degerle birlikte artip artmadigina bakin.");
        }

        bool rdtimerHicCalismadi =
            !Reader.Basarili.ContainsKey("cnc_rdtimer#0-poweron") &&
            !Reader.Basarili.ContainsKey("cnc_rdtimer#1-operating") &&
            !Reader.Basarili.ContainsKey("cnc_rdtimer#2-cutting") &&
            !Reader.Basarili.ContainsKey("cnc_rdtimer#3-cycle");
        if (rdtimerHicCalismadi)
        {
            Console.WriteLine();
            Console.WriteLine("  NOT: cnc_rdtimer hicbiri calismadi - (resmi olmayan) inventcom.net kaynagina");
            Console.WriteLine("  gore bu fonksiyon 0i ailesinde zaten desteklenmiyor olabilir; BU BEKLENEN bir");
            Console.WriteLine("  sonuc olabilir, mutlaka hata sayilmaz. powerOnTimeSec/cuttingTimeSec/");
            Console.WriteLine("  cycleTimeSec/workTimeSec alanlari bu durumda hep null kalacak.");
        }

        if (IngestUrl != null)
        {
            Console.WriteLine();
            Console.WriteLine("  ingest: " + IngestGonderilen + " gonderildi, " + IngestHata + " hata");
        }
    }

    static void Gonder(string govde)
    {
        try
        {
            var req = (System.Net.HttpWebRequest)System.Net.WebRequest.Create(IngestUrl);
            req.Method = "POST";
            req.ContentType = "application/json; charset=utf-8";
            req.Timeout = 5000;
            req.Proxy = null;
            var bayt = Encoding.UTF8.GetBytes(govde);
            req.ContentLength = bayt.Length;
            using (var st = req.GetRequestStream()) st.Write(bayt, 0, bayt.Length);
            using (var res = (System.Net.HttpWebResponse)req.GetResponse())
            {
                if ((int)res.StatusCode >= 200 && (int)res.StatusCode < 300) IngestGonderilen++;
                else IngestHata++;
            }
        }
        catch { IngestHata++; }
    }

    static readonly string[] CsvBaslik = {
        "zaman", "durum", "Run", "Aut", "Emergency", "Alarm", "Edit",
        "ActSpindle", "ActFeed", "CurProgNo", "MainProgNo", "ExecProgName", "SeqNo",
        "Macro3901", "Macro3902", "PowerOnSec", "OperatingSec", "CuttingSec", "CycleSec"
    };

    static string CsvSatir(Dictionary<string, object> d)
    {
        var h = new List<string>();
        h.Add(DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss"));
        h.Add(Reader.DurumEsle(d));
        foreach (var k in new[] {
            "Run", "Aut", "Emergency", "Alarm", "Edit",
            "ActSpindle", "ActFeed", "CurProgNo", "MainProgNo", "ExecProgName", "SeqNo",
            "Macro3901", "Macro3902", "PowerOnSec", "OperatingSec", "CuttingSec", "CycleSec" })
            h.Add(Csv(FocasReader.Al(d, k)));
        return string.Join(";", h.ToArray());
    }

    /// Turkce Excel: ondalik ayraci virgul, alan ayraci noktali virgul (syntec-probe ile ayni).
    static string Csv(object v)
    {
        if (v == null) return "";
        string s;
        if (v is double) s = ((double)v).ToString("0.####", CultureInfo.InvariantCulture).Replace('.', ',');
        else s = Convert.ToString(v, CultureInfo.InvariantCulture);

        if (s.IndexOf(';') >= 0 || s.IndexOf('"') >= 0 || s.IndexOf('\n') >= 0)
            s = "\"" + s.Replace("\"", "\"\"") + "\"";
        return s;
    }

    static Dictionary<string, string> Args(string[] argv)
    {
        var d = new Dictionary<string, string>();
        for (int i = 0; i < argv.Length; i++)
            if (argv[i].StartsWith("--") && i + 1 < argv.Length && !argv[i + 1].StartsWith("--"))
                d[argv[i].Substring(2)] = argv[++i];
        return d;
    }

    static string Get(Dictionary<string, string> d, string k, string v)
    {
        return d.ContainsKey(k) ? d[k] : v;
    }
}
