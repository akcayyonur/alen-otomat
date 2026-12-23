// FOCAS2 (FANUC) okuma katmani - SyntecReader.cs ile AYNI ilke: durum/alan eslemesi
// YALNIZCA burada tanimli, probe ve agent ikisi de bu dosyayi derler.
//
// Syntec'ten mimari olarak FARKLI: SyntecRemoteCNC calisma aninda Assembly.LoadFrom
// ile yuklenip YANSIMAYLA cagriliyordu (iki ayri paket - 11TB/22TB - arasinda model
// secimi gerektigi icin). FOCAS'ta boyle bir secim YOK: FANUC'un kendi resmi C#
// sarmalayicisi (vendor/fwlib.cs, "l99.driver.fanuc" namespace'i, "Focas" sinifi;
// Copyright (C) 2002-2011 by FANUC CORPORATION) DERLEME ANINDA projeye dahil edilip
// DOGRUDAN (tipli) cagriliyor - yansimaya ihtiyac yok.
//
// vendor/fwlib.cs resmi olmayan bir kaynaktan alindi (ladder99/fanuc-driver GitHub
// deposu) ve BILINCLI OLARAK git'e girmiyor (bkz. .gitignore, CLAUDE.md "KULLANICI
// KARARI" 2026-12-11): yalniz GELISTIRME icin kullaniliyor, gercek makine test
// edilip resmi bir SDK kopyasi (TAKISAWA/FANUC bayisi) temin edilene kadar HICBIR
// Setup.exe'ye girmeyecek. Bu dosya o yuzden vendor/fwlib.cs OLMADAN derlenemez -
// bu BEKLENEN bir davranistir (bkz. build.bat), Syntec DLL'lerinin de depoda
// olmamasiyla AYNI kural.
//
// UYARI - HICBIRI GERCEK DONANIMDA DENENMEDI (2026-12-11). Asagidaki fonksiyon
// imzalari fwlib.cs'ten DOGRULANDI (CLAUDE.md "fwlib.cs incelendi" bolumu); ham
// deger sozlesmeleri (DurumEsle'deki run/aut/emergency/alarm kodlari, cnc_rdtimer'in
// "type" parametresi, parca sayaci icin makro degiskeni #3901/#3902) inventcom.net
// adli RESMI OLMAYAN bir uculcu taraf dokumantasyon sitesinden alindi (CLAUDE.md
// "inventcom.net incelendi" bolumu, 2026-12-11) - bu site FANUC'un kendisi degil,
// yalniz struct alan sirasi (0i/16/18/21/30i ailesi icin) bizim fwlib.cs'teki
// ODBST yerlesimimizle BIREBIR ORTUSUYOR, bu da guven veriyor. Yine de bu PROJEDE
// hic test edilmedi. NIDEC TAKISAWA ST-366 gercek makinesi gelip baglanana kadar
// bu metodlarin HICBIRI calistirilamaz.
//
// Hedef: .NET Framework 4.0 / C# 4.0 (csc.exe v4.0.30319) - Syntec ajaniyla AYNI
// tek-platform karari (/platform:x86, FWLIB32.dll native 32-bit).

using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

// Kisa takma ad: vendor/fwlib.cs'teki fonksiyon/struct'lar hep "NativeFocas.xxx" ile
// cagrilir. Kendi namespace'imize duz "Focas" ADINI VERMIYORUZ ki bu takma adla
// karismasin (asagidaki namespace'e bakin).
using NativeFocas = l99.driver.fanuc.Focas;

namespace FocasAgent.Telemetri
{
    /// "O anki cevrimde gecen sure" - FOCAS'ta parca basina cevrim sayaci YOK (cnc_rdtimer type=3 programin
    /// baslatilmasindan beri artar, parcada sifirlanmaz), bu yuzden parca sayaci artislarindan sayilir.
    /// Anlami Syntec'in CycleTime'i ile AYNI: backend artistan onceki en yuksek degeri parcanin suresi sayar.
    ///  - Yalniz tezgah CALISIRKEN birikir (durus/bekleme dahil degil).
    ///  - Artisin goruldugu ornekte cevrimin TAMAMI verilir, sonra sifirdan baslar.
    ///  - Cevrimin basi bilinmiyorsa (ilk ornek, uzun kopukluk, sayac sicramasi/sifirlanmasi/okunamamasi)
    ///    sonraki artisa kadar null: tahmin yazilmaz.
    public class CevrimSayaci
    {
        /// backend/production.js'teki veri boslugu esigi (10 sn) ile AYNI olmali.
        const double KopuklukSn = 10;

        double? _sonSn;
        double? _sonSayac;
        double _gecen;
        bool _basiBiliniyor;

        public double? Isle(double simdiSn, bool calisiyor, double? sayac)
        {
            if (sayac == null)
            {
                _sonSayac = null;
                _basiBiliniyor = false;
                return null;
            }

            // Kopukluktan sonraki ilk ornekte sayac artmis olabilir: taban yeniden alinir.
            bool kopuk = _sonSn == null || _sonSayac == null || simdiSn - _sonSn.Value > KopuklukSn;
            double artis = kopuk ? 0 : sayac.Value - _sonSayac.Value;
            if (kopuk) _basiBiliniyor = false;
            else if (_basiBiliniyor && calisiyor) _gecen += simdiSn - _sonSn.Value;

            double? sonuc = null;
            if (artis == 1)
            {
                if (_basiBiliniyor) sonuc = _gecen;
                _basiBiliniyor = true;
                _gecen = 0;
            }
            else if (artis != 0) _basiBiliniyor = false;
            else if (_basiBiliniyor) sonuc = _gecen;

            _sonSn = simdiSn;
            _sonSayac = sayac;
            return sonuc;
        }
    }

    /// Tek bir kontrolcuye (NIDEC TAKISAWA ST-366 / FANUC Oi-TF Plus) bagli okuyucu.
    public class FocasReader
    {
        static readonly System.Diagnostics.Stopwatch Saat = System.Diagnostics.Stopwatch.StartNew();

        /// Ajan yeniden baglaninca yeni okuyucuya AKTARILIR (kisa kopuklukta cevrim sayimi surer).
        public CevrimSayaci Cevrim = new CevrimSayaci();

        public readonly string Host;
        public readonly ushort Port;
        public readonly string MakineId;

        ushort _handle;
        bool _bagli;

        /// Hangi fonksiyon kac kez basarili oldu - yetenek raporu icin (SyntecReader ile ayni).
        public readonly Dictionary<string, int> Basarili = new Dictionary<string, int>();
        public readonly Dictionary<string, string> SonHata = new Dictionary<string, string>();

        /// Durum eslemesinde taninmayan ham deger kombinasyonlari. Sessizce IDLE'a
        /// esleme yapilir ama deger burada birikir ve raporlanir (Syntec'teki
        /// BilinmeyenDurum ile AYNI ilke - bkz. DurumEsle).
        public readonly HashSet<string> BilinmeyenDurum = new HashSet<string>();

        /// FOCAS2'nin resmi varsayilan portu (bkz. config/drivers.json "focas" kaydi).
        public const ushort VarsayilanPort = 8193;

        public FocasReader(string host, string makineId) : this(host, VarsayilanPort, makineId)
        {
        }

        public FocasReader(string host, ushort port, string makineId)
        {
            Host = host;
            Port = port;
            MakineId = makineId;
        }

        // ------------------------------------------------------------- baglanti

        /// Ethernet uzerinden baglanir (cnc_allclibhndl3). Hata mesaji doner (null = basarili).
        ///
        /// Syntec'in Baglan()'indan FARKLI: burada DLL "yuklenmez" (derleme aninda zaten
        /// baglanmis), yalnizca bir oturum (handle) acilir. `ip` parametresi fwlib.cs'te
        /// [MarshalAs(UnmanagedType.AsAny)] Object olarak tanimli - duz bir host metni
        /// (ornegin "192.168.1.60") geciyoruz.
        public string Baglan(int timeoutSaniye)
        {
            ushort handle;
            short rc;
            try
            {
                rc = NativeFocas.cnc_allclibhndl3(Host, Port, timeoutSaniye, out handle);
            }
            catch (Exception ex)
            {
                return "cnc_allclibhndl3 cagrilamadi: " + Kok(ex).Message +
                       " (vendor/fwlib.cs'in yanindaki Fwlib32.dll + fwlibe1.dll bu klasorde mi?)";
            }

            if (rc != NativeFocas.EW_OK)
            {
                SonHata["cnc_allclibhndl3"] = "rc=" + rc + " (" + HataAdi(rc) + ")";
                return "cnc_allclibhndl3 basarisiz: rc=" + rc + " (" + HataAdi(rc) + ")";
            }

            _handle = handle;
            _bagli = true;
            return null;
        }

        public bool BaglantiVar()
        {
            return _bagli;
        }

        /// Oturumu kapatir (cnc_freelibhndl). Hata sessiz yutulur - Syntec'teki Kapat() ile ayni.
        public void Kapat()
        {
            if (!_bagli) return;
            try { NativeFocas.cnc_freelibhndl(_handle); }
            catch { }
            _bagli = false;
        }

        // --------------------------------------------------------------- kimlik

        /// Kimlik bilgileri (cnc_sysinfo) - Syntec'in SeriesNo/NcSurum/EksenSayisi'ne karsilik.
        public Dictionary<string, object> Kimlik()
        {
            var d = new Dictionary<string, object>();
            var sys = new NativeFocas.ODBSYS();
            short rc = Cagir("cnc_sysinfo", delegate { return NativeFocas.cnc_sysinfo(_handle, sys); });
            if (rc == NativeFocas.EW_OK)
            {
                d["MaxAxis"] = sys.max_axis;
                d["CncType"] = CharsToString(sys.cnc_type);
                d["MtType"] = CharsToString(sys.mt_type);
                d["Series"] = CharsToString(sys.series);
                d["Version"] = CharsToString(sys.version);
                d["Axes"] = CharsToString(sys.axes);
            }
            return d;
        }

        // --------------------------------------------------------------- okuma

        /// Tum okuma fonksiyonlarini cagirip ham alanlari bir sozluge doldurur
        /// (SyntecReader.Oku() ile ayni desen).
        public Dictionary<string, object> Oku()
        {
            var d = new Dictionary<string, object>();

            var st = new NativeFocas.ODBST();
            if (Cagir("cnc_statinfo", delegate { return NativeFocas.cnc_statinfo(_handle, st); })
                == NativeFocas.EW_OK)
            {
                d["Run"] = st.run;
                d["Aut"] = st.aut;
                d["Motion"] = st.motion;
                d["Mstb"] = st.mstb;
                d["Emergency"] = st.emergency;
                d["Alarm"] = st.alarm;
                d["Edit"] = st.edit;
                d["TmMode"] = st.tmmode;
            }

            var sp = new NativeFocas.ODBSPEED();
            if (Cagir("cnc_rdspeed", delegate
            {
                return NativeFocas.cnc_rdspeed(_handle, NativeFocas.ALL_AXES, sp);
            }) == NativeFocas.EW_OK)
            {
                d["ActFeed"] = OlcekliDeger(sp.actf.data, sp.actf.dec);
                d["ActSpindle"] = OlcekliDeger(sp.acts.data, sp.acts.dec);
            }

            var pn = new NativeFocas.ODBPRO();
            if (Cagir("cnc_rdprgnum", delegate { return NativeFocas.cnc_rdprgnum(_handle, pn); })
                == NativeFocas.EW_OK)
            {
                d["CurProgNo"] = pn.data;
                d["MainProgNo"] = pn.mdata;
            }

            var ep = new NativeFocas.ODBEXEPRG();
            if (Cagir("cnc_exeprgname", delegate { return NativeFocas.cnc_exeprgname(_handle, ep); })
                == NativeFocas.EW_OK)
            {
                d["ExecProgName"] = CharsToString(ep.name);
                d["ExecProgONum"] = ep.o_num;
            }

            var sq = new NativeFocas.ODBSEQ();
            if (Cagir("cnc_rdseqnum", delegate { return NativeFocas.cnc_rdseqnum(_handle, sq); })
                == NativeFocas.EW_OK)
            {
                d["SeqNo"] = sq.data;
            }

            // Parca sayaci - DEDIKE bir FOCAS fonksiyonu YOK (801 fonksiyon tarandi,
            // bkz. CLAUDE.md "fwlib.cs incelendi"). cnc_rdcount/cnc_wrcountr takim
            // omru sayaci, parca sayaciyla ilgisi yok. Tek aday: makro degiskeni
            // #3901/#3902 (Syntec'in GerekenParca/ToplamParca'siyla karsilastirilabilir
            // cift) - parametre 6700-6711'de "Macro B" secenegi acik DEGILSE rc
            // EW_NOOPT(6) doner, bu BEKLENEN bir basarisizliktir; agende "desteklenmiyor"
            // sayilmali (Syntec'teki READ_nc_current_block -> -18 ile AYNI risk sinifi).
            var m1 = new NativeFocas.ODBM();
            if (Cagir("cnc_rdmacro#3901", delegate
            {
                return NativeFocas.cnc_rdmacro(_handle, 3901, 3901, m1);
            }) == NativeFocas.EW_OK)
            {
                d["Macro3901"] = OlcekliDeger(m1.mcr_val, m1.dec_val);
            }

            var m2 = new NativeFocas.ODBM();
            if (Cagir("cnc_rdmacro#3902", delegate
            {
                return NativeFocas.cnc_rdmacro(_handle, 3902, 3902, m2);
            }) == NativeFocas.EW_OK)
            {
                d["Macro3902"] = OlcekliDeger(m2.mcr_val, m2.dec_val);
            }

            // Sureler (cnc_rdtimer) - inventcom.net'e gore "type" parametresi:
            // 0=Power on time, 1=Operating time, 2=Cutting time, 3=Cycle time,
            // 4=Free purpose. AYNI (resmi olmayan) kaynagin "Available CNC" tablosu
            // bu fonksiyonu 0i/16/18/21/30i ailesinde "X" (kullanilamaz), yalniz
            // 15i'de "O" (kullanilabilir) isaretliyor - yani 0i-TF Plus'ta basarisiz
            // (EW_FUNC gibi bir rc) donmesi BEKLENEBILIR. Yine de zararsizca denenir:
            // basarisiz olursa Cagir EW_OK disi doner, alan hic doldurulmaz, asagidaki
            // TelemetriJson o zaman null yazar (0 degil) - gercek tezgahta hangisinin
            // calistigi boyle netlesecek.
            var tPowerOn = new NativeFocas.IODBTIME();
            if (Cagir("cnc_rdtimer#0-poweron", delegate
            {
                return NativeFocas.cnc_rdtimer(_handle, 0, tPowerOn);
            }) == NativeFocas.EW_OK)
            {
                d["PowerOnSec"] = SureSaniye(tPowerOn);
            }

            var tOperating = new NativeFocas.IODBTIME();
            if (Cagir("cnc_rdtimer#1-operating", delegate
            {
                return NativeFocas.cnc_rdtimer(_handle, 1, tOperating);
            }) == NativeFocas.EW_OK)
            {
                d["OperatingSec"] = SureSaniye(tOperating);
            }

            var tCutting = new NativeFocas.IODBTIME();
            if (Cagir("cnc_rdtimer#2-cutting", delegate
            {
                return NativeFocas.cnc_rdtimer(_handle, 2, tCutting);
            }) == NativeFocas.EW_OK)
            {
                d["CuttingSec"] = SureSaniye(tCutting);
            }

            var tCycle = new NativeFocas.IODBTIME();
            if (Cagir("cnc_rdtimer#3-cycle", delegate
            {
                return NativeFocas.cnc_rdtimer(_handle, 3, tCycle);
            }) == NativeFocas.EW_OK)
            {
                d["CycleSec"] = SureSaniye(tCycle);
            }

            return d;
        }

        /// Cagriyi calistirir; donus kodu EW_OK ise basarili sayilir (SyntecReader.Cagir
        /// ile ayni ilke, yalniz yansima yerine tipli delege - FOCAS'ta DLL secimi yok).
        public short Cagir(string ad, Func<short> cagri)
        {
            try
            {
                short rc = cagri();
                if (rc == NativeFocas.EW_OK)
                {
                    int n;
                    Basarili[ad] = Basarili.TryGetValue(ad, out n) ? n + 1 : 1;
                }
                else
                {
                    SonHata[ad] = "rc=" + rc + " (" + HataAdi(rc) + ")";
                }
                return rc;
            }
            catch (Exception ex)
            {
                SonHata[ad] = Kok(ex).Message;
                return -1;
            }
        }

        // ---------------------------------------------------------------- esleme

        /// Ham FOCAS durum alanlarini normalize duruma cevirir.
        ///
        /// DURUM (2026-12-22, CNC-09 gercek tezgah, ~12 dk uretim kaydi): run 0/1/2/3, aut 0/1/3,
        /// emergency 0/2, alarm 0/1 DEGERLERI GORULDU ve asagidaki tabloyla tutarli (bkz. CLAUDE.md
        /// "CNC-09 ILK GERCEK FOCAS BAGLANTISI"); run=4, alarm 2..8, emergency=1 HENUZ GORULMEDI.
        /// Asagidaki aciklama ESKI (masa basi) notu: fwlib.cs'te `run`/
        /// `aut`/`emergency`/`alarm` alanlarinin SAYISAL KODLARI yazili degildi (struct
        /// alanlari tanimli, anlamlari degil); inventcom.net (resmi olmayan ucuncu
        /// taraf dokumantasyonu, bkz. CLAUDE.md "inventcom.net incelendi" 2026-12-11)
        /// Seri 16/18/21/16i/18i/21i/0i/30i/31i/32i (bizim 0i-TF Plus'in ailesi) icin
        /// soyle veriyor:
        ///   run:        0=reset(****) 1=STOP 2=HOLD 3=STaRT 4=MSTR(geri cekme/JOG)
        ///   aut:        0=MDI 1=MEMory 3=EDIT 4=HaNDle 5=JOG 9=REFerence 10=ReMoTe
        ///   emergency:  0=yok 1=EMergency 2=ReSET 3=WAIT(yalniz FS35i)
        ///   alarm:      0=yok/diger 1=ALarM 2=pil zayif 3=fan 4=PS 5=FSSB 6=yalitim
        ///               7=enkoder 8=PMC alarmi (hepsi suan tek "ALARM" durumuna dusuyor)
        /// Bu site FANUC'un kendisi degil - ama struct alan sirasi (hdck/tmmode/aut/
        /// run/motion/mstb/emergency/alarm/edit) bizim fwlib.cs'teki ODBST yerlesimimizle
        /// BIREBIR ortustugu icin dogru aile/surum secildigine dair guven veriyor.
        /// Syntec'teki "taninmayan ham deger sessizce eslenmez" ilkesiyle AYNI:
        /// bilinmeyen run kodu BilinmeyenDurum'a yazilir, agende ham deger
        /// controller.rawRun olarak her mesajda tasinmali - esleme GERCEK TEZGAHTA
        /// dogrulanabilsin diye.
        public string DurumEsle(Dictionary<string, object> d)
        {
            short emergency = ToShort(Al(d, "Emergency"));
            short alarm = ToShort(Al(d, "Alarm"));
            short run = ToShort(Al(d, "Run"));

            // GERCEK TEZGAHTA (CNC-09, 2026-12-22) gozlendi: emergency=2 (ReSET), operator
            // reset'e her bastiginda ~1 sn'lik darbe olarak gelir - ALARM DEGIL. Yalniz
            // emergency=1 (gercek acil stop) ve alarm=1 (ALM) / alarm=8 (PMC alarmi) ALARM'dir;
            // alarm 2..7 (pil/fan/PS/FSSB/yalitim/enkoder) UYARIDIR, tezgahi durdurmaz ve
            // kalici olabilir - ALARM sayilirsa tezgah sonsuza dek "alarmda" gorunurdu.
            if (emergency == 1 || alarm == 1 || alarm == 8) return "ALARM";
            if (run == 3 || run == 4) return "RUNNING";
            if (run == 0 || run == 1 || run == 2) return "IDLE";

            BilinmeyenDurum.Add("run=" + run);
            return "IDLE";
        }

        /// `aut` (cnc_statinfo) -> mod metni. CNC-09'da gozlendi: uretimde 1 (MEM), operator
        /// duzenlerken 3 (EDIT), MDI'da 0; diger degerler inventcom.net'ten (dogrulanmadi).
        /// Tanimsiz kod null doner (uydurulmaz).
        static string ModEsle(short aut)
        {
            switch (aut)
            {
                case 0: return "\"MDI\"";
                case 1: return "\"AUTO\"";
                case 3: return "\"EDIT\"";
                case 4: return "\"HANDLE\"";
                case 5: return "\"JOG\"";
                case 9: return "\"HOME\"";
                case 10: return "\"REMOTE\"";
                default: return "null";
            }
        }

        /// Backend'in bekledigi normalize telemetri mesaji (shared/schema.js).
        /// Syntec'in TelemetriJson'u ile AYNI alan adlarini kullanir - ust katmanlar
        /// markayi bilmez (bkz. CLAUDE.md SS2 "mimari sinir kurali").
        public string TelemetriJson(Dictionary<string, object> d)
        {
            var j = new StringBuilder();
            j.Append("{\"machineId\":").Append(Js(MakineId));
            j.Append(",\"ts\":").Append(Js(DateTime.UtcNow.ToString("o")));
            j.Append(",\"source\":\"focas\"");
            string durum = DurumEsle(d);
            j.Append(",\"status\":").Append(Js(durum));

            j.Append(",\"spindleRpm\":").Append(Sayi(Al(d, "ActSpindle")));
            j.Append(",\"feedRate\":").Append(Sayi(Al(d, "ActFeed")));
            // FOCAS'ta override yuzdesi icin ayri bir okuma fonksiyonu bu taramada
            // BULUNAMADI (cnc_rdspeed yalniz ANLIK hiz verir) - gercek tezgahta
            // arastirilmali, simdilik hep null.
            j.Append(",\"spindleOverridePct\":null");
            j.Append(",\"feedOverridePct\":null");

            // Parca sayaci - DOGRULANMAMIS makro degiskeni denemesi (bkz. Oku()).
            j.Append(",\"partCount\":").Append(Sayi(Al(d, "Macro3901")));
            j.Append(",\"partTarget\":").Append(Sayi(Al(d, "Macro3902")));
            j.Append(",\"partTotal\":null");

            // cnc_rdtimer denemesi (bkz. Oku()) - inventcom.net'e gore type=3 cycle,
            // type=2 cutting, type=0 power-on, type=1 "Operating time" (workTimeSec'e
            // en yakin karsilik olarak secildi, Syntec'teki WorkTime ile birebir ayni
            // kavram oldugu DOGRULANMADI). Aynı kaynagin "Available CNC" tablosu bu
            // fonksiyonu 0i ailesinde "kullanilamaz" isaretliyor - yani bu dort alanin
            // GERCEK tezgahta hep null kalmasi beklenen bir sonuc olabilir; o zaman
            // bile kod zarar vermez (Cagir EW_OK disi donunce alan hic dolmaz).
            // cycleTimeSec cnc_rdtimer type=3'ten ALINMAZ (GERCEK TEZGAH, CNC-09, 2026-12-22): o deger parca
            // basina degil, programin BASLATILMASINDAN beri calisan sure (790->791'de 809,568 sn'de kaldi).
            // Parca basina sure, parca sayaci artislarindan sayilir (CevrimSayaci, 2026-12-23).
            object sayac = Al(d, "Macro3901");
            double? gecen = Cevrim.Isle(Saat.Elapsed.TotalSeconds, durum == "RUNNING",
                sayac == null ? (double?)null : Convert.ToDouble(sayac, CultureInfo.InvariantCulture));
            j.Append(",\"cycleTimeSec\":").Append(gecen == null ? "null" : Sayi(Math.Round(gecen.Value, 1)));
            j.Append(",\"cuttingTimeSec\":").Append(Sayi(Al(d, "CuttingSec")));
            j.Append(",\"powerOnTimeSec\":").Append(Sayi(Al(d, "PowerOnSec")));
            j.Append(",\"workTimeSec\":").Append(Sayi(Al(d, "OperatingSec")));
            j.Append(",\"blockNo\":").Append(Sayi(Al(d, "SeqNo")));

            j.Append(",\"program\":").Append(MetinYaNull(Al(d, "ExecProgName")));
            // CNC-09'da programlar ADLA tutuluyor (SR010-011) ve cnc_rdprgnum her zaman 0 donuyor:
            // "0" bir ana program degil, "O numarasi yok" demektir. mainProgram olarak "0" yollanirsa
            // backend (programOf: mainProgram ?? program) gercek program adini (ExecProgName) hic
            // gormez - bu yuzden 0/bos O numarasi null olarak gonderilir.
            object mainNo = Al(d, "MainProgNo");
            string mainText = mainNo == null ? null : Convert.ToString(mainNo);
            bool mainYok = mainText == null || mainText.Trim() == "" || mainText.Trim() == "0";
            j.Append(",\"mainProgram\":").Append(mainYok ? "null" : Js(mainText));
            j.Append(",\"mode\":").Append(ModEsle(ToShort(Al(d, "Aut"))));
            j.Append(",\"block\":null"); // cnc_rdseqnum yalniz NUMARA verir, satir METNI degil

            j.Append(",\"alarms\":[]");
            j.Append(",\"downtimeReason\":null");

            // Normalize edilmeyen ham degerler - esleme ofisten dogrulanabilsin diye
            // (Syntec'teki controller.rawStatus ile AYNI ilke).
            j.Append(",\"controller\":{");
            j.Append("\"rawRun\":").Append(Js(Convert.ToString(Al(d, "Run"))));
            j.Append(",\"rawAut\":").Append(Js(Convert.ToString(Al(d, "Aut"))));
            j.Append(",\"rawEmergency\":").Append(Js(Convert.ToString(Al(d, "Emergency"))));
            j.Append(",\"rawAlarm\":").Append(Js(Convert.ToString(Al(d, "Alarm"))));
            j.Append(",\"cncType\":").Append(Js(Convert.ToString(Al(d, "CncType"))));
            j.Append("}");

            j.Append("}");
            return j.ToString();
        }

        // ------------------------------------------------------------- yardimcilar

        public static object Al(Dictionary<string, object> d, string k)
        {
            object v;
            return d.TryGetValue(k, out v) ? v : null;
        }

        static short ToShort(object v)
        {
            if (v == null) return 0;
            try { return Convert.ToInt16(v, CultureInfo.InvariantCulture); }
            catch { return 0; }
        }

        /// ODBM/SPEEDELM'deki ham tam sayi + ondalik basamak cifitini gercek
        /// degere cevirir (ornegin mcr_val=1234, dec_val=2 -> 12.34).
        static double? OlcekliDeger(int ham, short ondalikBasamak)
        {
            if (ondalikBasamak <= 0) return ham;
            try { return ham / Math.Pow(10, ondalikBasamak); }
            catch { return ham; }
        }

        /// IODBTIME (dakika + dakika-ici milisaniye kalani) ciftini toplam saniyeye cevirir.
        static double SureSaniye(NativeFocas.IODBTIME t)
        {
            return t.minute * 60.0 + t.msec / 1000.0;
        }

        /// FOCAS'in sabit-genislikte char[] alanlarini (NUL/bosluk dolgulu) metne cevirir.
        static string CharsToString(char[] chars)
        {
            if (chars == null) return null;
            string s = new string(chars);
            int nul = s.IndexOf('\0');
            if (nul >= 0) s = s.Substring(0, nul);
            return s.Trim();
        }

        /// Hata kodunu NativeFocas.focas_ret enum'undaki adiyla gosterir (bazi kodlar
        /// birden fazla ada sahip - ornegin 1=EW_FUNC=EW_NOPMC; Enum.GetName
        /// bunlardan birini doner, tanisal amacli yeterli).
        static string HataAdi(short rc)
        {
            try
            {
                string ad = Enum.GetName(typeof(NativeFocas.focas_ret), rc);
                return ad ?? "bilinmeyen kod";
            }
            catch { return "bilinmeyen kod"; }
        }

        public static Exception Kok(Exception ex)
        {
            while (ex.InnerException != null) ex = ex.InnerException;
            return ex;
        }

        /// JSON metin degeri (kacislarla) - SyntecReader.Js ile birebir ayni.
        public static string Js(object v)
        {
            if (v == null) return "null";
            string s = Convert.ToString(v);
            var sb = new StringBuilder("\"");
            foreach (char c in s)
            {
                if (c == '"') sb.Append("\\\"");
                else if (c == '\\') sb.Append("\\\\");
                else if (c == '\n') sb.Append("\\n");
                else if (c == '\r') sb.Append("\\r");
                else if (c == '\t') sb.Append("\\t");
                else if (c < 32) sb.Append("\\u").Append(((int)c).ToString("x4"));
                else sb.Append(c);
            }
            return sb.Append("\"").ToString();
        }

        /// Sayisal JSON degeri; okunamadiysa null (0 ile karistirilmamali).
        public static string Sayi(object v)
        {
            if (v == null) return "null";
            try
            {
                double d = Convert.ToDouble(v, CultureInfo.InvariantCulture);
                if (double.IsNaN(d) || double.IsInfinity(d)) return "null";
                return d.ToString("0.####", CultureInfo.InvariantCulture);
            }
            catch { return "null"; }
        }

        static string MetinYaNull(object v)
        {
            if (v == null) return "null";
            string s = Convert.ToString(v);
            return s.Length == 0 ? "null" : Js(s);
        }
    }
}
