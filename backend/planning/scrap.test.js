/**
 * Hurda analizi (scrap.js + planning.js#scrapReport/scrapCsv): üretimde Hurda Girişi'ne (karantina) çekilen hurda
 * ile paketlemede fark edilen hurda BİRLEŞTİRİLİR, ÜRÜN bazında toplanır, yalnız BİTMİŞ iş emirleri, yalnız TOPLAM
 * üretilen adedi eşiği (varsayılan 2000) aşan ürünler listelenir (kullanıcı kararları, 2026-12-09).
 * TÜM veriler sentetiktir (elle bitirilen iş emirleri — telemetri gerekmez).
 *
 * Yetki ('hurdaanalizi' ekranı yalnız okuma) backend/auth/policy.test.js'te sınanır; burada yalnız iş mantığı
 * ve HTTP uçlarının kendisi.
 *
 * Çalıştırma:  npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Planning } from './planning.js';
import { createPlanningRoutes } from './routes.js';
import { scrapRatePct, groupScrapByProduct, classifyDetectedAt, groupScrapQuantities } from './scrap.js';

const day = (h, m = 0, s = 0, d = 12) => new Date(2026, 9, d, h, m, s).getTime();
const NOW = day(12, 0, 0, 26); // en gec kullanilan finishedAt'ten (16 Ekim) sonra - "bitis tarihi gelecekte olamaz" denetimini gecsin
const MAKINELER = [{ id: 'CNC-01', name: 'Torna 1' }, { id: 'CNC-03', name: 'Torna 3' }];

const ISEMRI = [
  'ÜRETİM EMRİ NO;TARİH;MAMÜL ADI;ALEN KOD;MÜŞTERİ KODU;MAKİNA NO;ADET;HAMMADDE;ALTERNATİF HM;ÜRETİM SN;HM TOPLAM;BRÜT GR;NET GR',
  '2026000001;02.01.2026;TEST SOMUN A;SR001.013;100000013;CNC;3500;HM614.YU23.00;;27;62,65;0,039;0,0078',
  '2026000002;05.01.2026;TEST NİPEL;Nİ002.001;600000000001;CNC;500;HM617.YU18.00;;45;53;0,1065;0,036',
  '',
].join('\r\n');

function kur() {
  const p = new Planning({ dbFile: ':memory:', listMachines: () => MAKINELER });
  p.importCsv(Buffer.from(ISEMRI, 'utf8'));
  return p;
}

/** Hiç başlatılmamış bir iş emrini doğrudan ELLE bitirir (adet + bitiş tarihi kontrol altında, telemetri gerekmez). */
function bitmisIsEmri(p, { stockCode = 'SR001.013', machineId = 'CNC-01', qty, finishedAt }) {
  const w = p.createWorkOrder({ stockCode, targetQty: qty, machineId }, { now: NOW });
  return p.finishWorkOrderManually(w.no, { qty, finishedAt }, { now: NOW });
}

/* ====================================================================================== saf fonksiyonlar */

test('scrapRatePct: uretilen 0/bilinmiyorsa null (0 DEGIL); aksi halde yuzde', () => {
  assert.equal(scrapRatePct(3000, 300), 10, 'kullanicinin kendi ornegi: 300/3000 = %10');
  assert.equal(scrapRatePct(0, 50), null);
  assert.equal(scrapRatePct(1000, 0), 0, 'hic hurda yoksa 0 (null degil, uretilen biliniyor)');
});

test('groupScrapByProduct: ayni urunun satirlari TOPLANIR, farkli urun ayri kalir, hurda oranina gore azalan siralanir', () => {
  const rows = [
    { codeKey: 'A', stockCode: 'SR001.013', productName: 'A ürünü', produced: 3000, packingScrap: 100, quarantineScrap: 200 },
    { codeKey: 'A', stockCode: 'SR001.013', productName: 'A ürünü', produced: 500, packingScrap: 0, quarantineScrap: 0 },
    { codeKey: 'B', stockCode: 'Nİ002.001', productName: 'B ürünü', produced: 1000, packingScrap: 500, quarantineScrap: 0 },
  ];
  const g = groupScrapByProduct(rows);
  assert.equal(g.length, 2, 'iki farkli urun, 3 satir degil');
  const a = g.find((x) => x.codeKey === 'A');
  assert.deepEqual([a.orders, a.produced, a.packingScrap, a.quarantineScrap, a.totalScrap], [2, 3500, 100, 200, 300]);
  assert.equal(a.scrapRate, Math.round((300 / 3500) * 10000) / 100);
  const b = g.find((x) => x.codeKey === 'B');
  assert.deepEqual([b.orders, b.produced, b.totalScrap, b.scrapRate], [1, 1000, 500, 50]);
  assert.ok(g[0].scrapRate >= g[1].scrapRate, 'buyukten kucuge hurda oranina gore sirali (B %50, A %8,57)');
});

test('classifyDetectedAt: ÜRETİM/MÜŞTERİ ailesine giren bilinen yazimlar (typo dahil) dogru siniflanir, tanimayan/bos deger null doner', () => {
  assert.equal(classifyDetectedAt('ÜRETİM'), 'uretim');
  assert.equal(classifyDetectedAt('üretim'), 'uretim', 'buyuk/kucuk harf duyarsiz');
  assert.equal(classifyDetectedAt(' Üretim '), 'uretim', 'bastaki/sondaki bosluk');
  assert.equal(classifyDetectedAt('ÜRETTİM'), 'uretim', 'gercek veride gorulen yazim hatasi (fazladan T)');
  assert.equal(classifyDetectedAt('ÜRTİM'), 'uretim', 'gercek veride gorulen yazim hatasi (eksik E)');
  assert.equal(classifyDetectedAt('MÜŞTERİ'), 'musteri');
  assert.equal(classifyDetectedAt('müşteri'), 'musteri');
  assert.equal(classifyDetectedAt('PAKETLEME'), null, 'bilinen ucuncu bir deger ama bu ikili siniflamaya girmez, tahmin edilmez');
  assert.equal(classifyDetectedAt(''), null);
  assert.equal(classifyDetectedAt(null), null);
  assert.equal(classifyDetectedAt(undefined), null);
  assert.equal(classifyDetectedAt('rastgele bir metin'), null);
});

test('groupScrapQuantities: paketleme + uretim/musteri TEK satirda birlesir, hicbir sutunu dolu olmayan urun elenir, totalScrap\'e gore siralanir', () => {
  const rows = groupScrapQuantities({
    packingRows: [
      { codeKey: 'A', stockCode: 'SR001.013', productName: 'A ürünü', scrapQty: 100 },
      { codeKey: 'A', stockCode: 'SR001.013', productName: 'A ürünü', scrapQty: 50 }, // ayni urunun ikinci satiri TOPLANIR
      { codeKey: 'B', stockCode: 'Nİ002.001', productName: 'B ürünü', scrapQty: 10 },
    ],
    quarantineRows: [
      { codeKey: 'A', stockCode: 'SR001.013', productLabel: 'A ürünü', uretim: { batchQty: 500, scrapQty: 20 }, musteri: { batchQty: 0, scrapQty: 0 } },
      { codeKey: 'C', stockCode: null, productLabel: 'SR003.013', uretim: { batchQty: 0, scrapQty: 0 }, musteri: { batchQty: 300, scrapQty: 5 } }, // paketlemede hic yok, yalniz karantinada
      { codeKey: 'D', stockCode: 'SR004.013', productLabel: 'D ürünü', uretim: { batchQty: 0, scrapQty: 0 }, musteri: { batchQty: 0, scrapQty: 0 } }, // HICBIR sutun dolu degil -> elenir
    ],
  });
  assert.equal(groupScrapQuantities({ packingRows: [], quarantineRows: [] }).length, 0, 'hic veri yoksa bos dizi');

  const codes = rows.map((r) => r.codeKey);
  assert.ok(!codes.includes('D'), 'hicbir sutunu dolu olmayan urun (D) elenir');
  assert.equal(rows.length, 3, 'A, B, C - D elendi');

  const a = rows.find((r) => r.codeKey === 'A');
  assert.deepEqual([a.stockCode, a.productName, a.paketlemeScrap, a.uretimBatchQty, a.uretimScrapQty, a.musteriBatchQty, a.musteriScrapQty],
    ['SR001.013', 'A ürünü', 150, 500, 20, 0, 0], 'paketleme IKI satir TOPLANDI (100+50=150)');
  assert.equal(a.totalScrap, 150 + 20 + 0, 'totalScrap = paketleme + uretim hurda + musteri hurda (parti miktarlari toplama girmez)');

  const c = rows.find((r) => r.codeKey === 'C');
  assert.deepEqual([c.stockCode, c.productName, c.paketlemeScrap, c.musteriBatchQty, c.musteriScrapQty], [null, 'SR003.013', 0, 300, 5], 'yalniz karantinada olan urun de gorunur, ad quarantineRows\'tan geldi');

  assert.ok(rows[0].totalScrap >= rows[1].totalScrap && rows[1].totalScrap >= rows[2].totalScrap, 'buyukten kucuge totalScrap\'e gore sirali');
});

/* ====================================================================================== Quarantine#scrapForWorkOrder */

test('scrapForWorkOrder: kaydin KENDI scrapQty alani varsa o, yoksa tashih toplamina duser; IKISI TOPLANMAZ', () => {
  const p = kur();
  // WO1: kaydin kendi alani (50) VE 2 tashih (10+15=25) var -> kendi alani KAZANIR, 75 degil 50
  const e1 = p.quarantine.create({ woNo: 'WO1', productLabel: 'x', issue: 'kusur', enteredBy: 'kalite', scrapQty: 50 }, { now: NOW });
  p.quarantine.addCorrection(e1.id, { operator: 'op', description: 'tashih 1', qty: 20, scrapQty: 10 }, { now: NOW });
  p.quarantine.addCorrection(e1.id, { operator: 'op', description: 'tashih 2', qty: 30, scrapQty: 15 }, { now: NOW });
  assert.equal(p.quarantine.scrapForWorkOrder('WO1'), 50);

  // WO2: kaydin kendi alani BOS, yalniz tashih toplamina (10+15=25) duser
  const e2 = p.quarantine.create({ woNo: 'WO2', productLabel: 'y', issue: 'kusur', enteredBy: 'kalite' }, { now: NOW });
  p.quarantine.addCorrection(e2.id, { operator: 'op', description: 'tashih', qty: 20, scrapQty: 10 }, { now: NOW });
  p.quarantine.addCorrection(e2.id, { operator: 'op', description: 'tashih 2', qty: 30, scrapQty: 15 }, { now: NOW });
  assert.equal(p.quarantine.scrapForWorkOrder('WO2'), 25);

  // WO3: hic kaydi yok -> 0
  assert.equal(p.quarantine.scrapForWorkOrder('WO3'), 0);

  // WO4: ayni is emrine birden fazla kayit - her biri kendi kuralinca hesaplanip TOPLANIR (5 + 3 = 8)
  p.quarantine.create({ woNo: 'WO4', productLabel: 'z1', issue: 'kusur', enteredBy: 'kalite', scrapQty: 5 }, { now: NOW });
  const e4b = p.quarantine.create({ woNo: 'WO4', productLabel: 'z2', issue: 'kusur', enteredBy: 'kalite' }, { now: NOW });
  p.quarantine.addCorrection(e4b.id, { operator: 'op', description: 'tashih', qty: 10, scrapQty: 3 }, { now: NOW });
  assert.equal(p.quarantine.scrapForWorkOrder('WO4'), 8);
  p.close();
});

test('quantitiesByProduct: "uygunsuzluk tespit yeri"ne gore Uretim/Musteri ayrilir, IS EMRINE BAGLI OLMAYAN kayitlar da sayilir, taninmayan deger hicbir gruba girmez', () => {
  const p = kur();
  // Uretim: IS EMRINE BAGLI DEGIL (woNo verilmedi) - kullanicinin paylastigi gercek ekran goruntuleriyle ayni senaryo
  p.quarantine.create({ productLabel: 'x', stockCode: 'SR053.011', issue: 'çapak', detectedAt: 'ÜRETİM', enteredBy: 'kalite', batchQty: 5772, scrapQty: 0 }, { now: NOW });
  // AYNI urune IKINCI bir kayit (toplanmali): ÜRETTİM (yazim hatasi), kendi scrapQty'si var
  p.quarantine.create({ productLabel: 'x', stockCode: 'SR053.011', issue: 'çap hatası', detectedAt: 'ÜRETTİM', enteredBy: 'kalite', batchQty: 100, scrapQty: 9 }, { now: NOW });
  // Musteri: ayri bir urun, kendi scrapQty BOS - tashih toplamina duser (5)
  const m1 = p.quarantine.create({ productLabel: 'y', stockCode: 'SR089.002', issue: 'tolerans dışı', detectedAt: 'MÜŞTERİ', enteredBy: 'kalite', batchQty: 9 }, { now: NOW });
  p.quarantine.addCorrection(m1.id, { operator: 'op', description: 'ayıklama', qty: 9, scrapQty: 5 }, { now: NOW });
  // Taninmayan deger (PAKETLEME): HICBIR gruba girmemeli
  p.quarantine.create({ productLabel: 'z', stockCode: 'SR999.011', issue: 'x', detectedAt: 'PAKETLEME', enteredBy: 'kalite', batchQty: 1, scrapQty: 1 }, { now: NOW });
  // Bos detectedAt: HICBIR gruba girmemeli
  p.quarantine.create({ productLabel: 'w', stockCode: 'SR888.011', issue: 'x', enteredBy: 'kalite', batchQty: 1, scrapQty: 1 }, { now: NOW });

  const g = p.quarantine.quantitiesByProduct();
  const codes = g.map((x) => x.codeKey);
  assert.ok(!codes.some((c) => c.includes('SR999') || c.includes('SR888')), 'taninmayan/bos deger hicbir satir uretmez');
  assert.equal(g.length, 2, 'yalniz SR053.011 ve SR089.002');

  const sr053 = g.find((x) => x.stockCode === 'SR053.011');
  assert.deepEqual([sr053.uretim.batchQty, sr053.uretim.scrapQty, sr053.musteri.batchQty, sr053.musteri.scrapQty], [5772 + 100, 0 + 9, 0, 0], 'iki kayit TOPLANDI, "uretim" grubunda');

  const sr089 = g.find((x) => x.stockCode === 'SR089.002');
  assert.deepEqual([sr089.musteri.batchQty, sr089.musteri.scrapQty, sr089.uretim.batchQty, sr089.uretim.scrapQty], [9, 5, 0, 0], 'kendi scrapQty bos oldugu icin tashih toplamina (5) dustu, "musteri" grubunda');
  p.close();
});

test('quantitiesByProduct: fromMs/toMs verilince (Hurda analizi "Miktarlar" sekmesi tarih araligi, 2026-12-17) yalniz GIRIS tarihi (entered_on) araliktaki kayitlar sayilir', () => {
  const p = kur();
  p.quarantine.create({ productLabel: 'x', stockCode: 'SR053.011', issue: 'çapak', detectedAt: 'ÜRETİM', enteredBy: 'kalite', enteredOn: '2026-10-05', batchQty: 10, scrapQty: 1 }, { now: NOW });
  p.quarantine.create({ productLabel: 'x', stockCode: 'SR053.011', issue: 'çap hatası', detectedAt: 'ÜRETİM', enteredBy: 'kalite', enteredOn: '2026-10-15', batchQty: 20, scrapQty: 2 }, { now: NOW });
  p.quarantine.create({ productLabel: 'x', stockCode: 'SR053.011', issue: 'çap hatası', detectedAt: 'ÜRETİM', enteredBy: 'kalite', enteredOn: '2026-10-25', batchQty: 40, scrapQty: 4 }, { now: NOW });
  const fromMs = new Date(2026, 9, 10).getTime();
  const toMs = new Date(2026, 9, 20).getTime(); // yari acik: 20 Ekim'in KENDISI DISARIDA (#dayRange'in uretigi ust sinir ile AYNI sozlesme)
  const g = p.quarantine.quantitiesByProduct({ fromMs, toMs });
  assert.equal(g.length, 1);
  assert.deepEqual([g[0].uretim.batchQty, g[0].uretim.scrapQty], [20, 2], 'yalniz 15 Ekim girisi araliktaki; 5 ve 25 Ekim DISARIDA');
  p.close();
});

/* ====================================================================================== Planning#scrapReport (uctan uca) */

test('scrapReport: urun bazinda toplanir, yalniz bitmis is emirleri, eski/yeni fark edilen hurda BIRLESIR, esik ustundeki urunler listelenir', () => {
  const p = kur();
  // Kullanicinin kendi ornegi: SR001.013'un BIR is emri 3000 adet, 100 paketleme + 200 uretim(karantina) hurdasi = 300 toplam, %10.
  const a1 = bitmisIsEmri(p, { stockCode: 'SR001.013', machineId: 'CNC-01', qty: 3000, finishedAt: day(10, 0, 0, 15) });
  p.packing.addRow({ stockCode: 'SR001.013', operator: 'usta', woNo: a1.no, scrapQty: 100 }, { now: day(9, 0, 0, 15) });
  p.quarantine.create({ woNo: a1.no, productLabel: 'SR001.013', issue: 'çap hatası', enteredBy: 'kalite', scrapQty: 200 }, { now: day(8, 0, 0, 15) });

  // AYNI urunun IKINCI is emri (500 adet, hic hurda yok) - "urun bazinda toplanir": birlesik 3500 adet, hurda hala 300 (%8,57)
  bitmisIsEmri(p, { stockCode: 'SR001.013', machineId: 'CNC-01', qty: 500, finishedAt: day(11, 0, 0, 16) });

  // Esigin (2000) ALTINDA kalan urun: hurdasi olsa bile LISTELENMEMELI
  const b1 = bitmisIsEmri(p, { stockCode: 'Nİ002.001', machineId: 'CNC-03', qty: 1000, finishedAt: day(9, 0, 0, 15) });
  p.packing.addRow({ stockCode: 'Nİ002.001', operator: 'usta', woNo: b1.no, scrapQty: 500 }, { now: day(9, 30, 0, 15) });

  // Aralik DISINDA biten is emri: toplama hic KARISMAMALI
  bitmisIsEmri(p, { stockCode: 'SR001.013', machineId: 'CNC-01', qty: 9000, finishedAt: day(10, 0, 0, 1) });

  const r = p.scrapReport({ from: '2026-10-12', to: '2026-10-20', now: NOW });
  assert.equal(r.minProduced, 2000, 'varsayilan esik');
  assert.equal(r.products.length, 1, 'yalniz SR001.013 esigi (2000) asiyor; Nİ002.001 (1000) listelenmez');
  const sr = r.products[0];
  assert.deepEqual([sr.stockCode, sr.orders, sr.produced, sr.packingScrap, sr.quarantineScrap, sr.totalScrap, sr.scrapRate],
    ['SR001.013', 2, 3500, 100, 200, 300, Math.round((300 / 3500) * 10000) / 100]);
  assert.deepEqual(r.orders, [], 'stockCodes verilmedigi surece drill-down bos');

  // Esik dusurulunce Nİ002.001 de gorunur
  const r2 = p.scrapReport({ from: '2026-10-12', to: '2026-10-20', minProduced: 400, now: NOW });
  assert.equal(r2.products.length, 2);
  const ni = r2.products.find((x) => x.stockCode === 'Nİ002.001');
  assert.deepEqual([ni.produced, ni.totalScrap, ni.scrapRate], [1000, 500, 50]);

  // stockCodes verilince o urunun TEK TEK is emirleri (drill-down) doner, tarihe gore sirali
  const r3 = p.scrapReport({ from: '2026-10-12', to: '2026-10-20', stockCodes: ['SR001.013'], now: NOW });
  assert.equal(r3.orders.length, 2);
  assert.deepEqual(r3.orders.map((x) => x.produced), [3000, 500], 'bitis tarihine gore sirali (15 Ekim, 16 Ekim)');
  assert.deepEqual([r3.orders[0].packingScrap, r3.orders[0].quarantineScrap, r3.orders[0].totalScrap], [100, 200, 300]);
  assert.equal(r3.orders[1].totalScrap, 0);

  // stockCodes "products" alanini da daraltir (2026-12-11, kullanici bulgusu: ekrandaki onay kutulari CSV
  // indirmede HICBIR ISE YARAMIYORDU - "urun bazli" CSV her zaman TUM urunleri iceriyordu). Esik (minProduced)
  // dusurulunce iki urun de listede olurdu; stockCodes ile yalniz SR001.013 secilince Nİ002.001 disarida kalir.
  const r6 = p.scrapReport({ from: '2026-10-12', to: '2026-10-20', minProduced: 400, stockCodes: ['SR001.013'], now: NOW });
  assert.deepEqual(r6.products.map((x) => x.stockCode), ['SR001.013'], 'secili urun disinda baska urun products\'ta gorunmez');
  // hic secim yoksa esik ustundeki TUM urunler (degismedi, geriye donuk uyumlu)
  const r7 = p.scrapReport({ from: '2026-10-12', to: '2026-10-20', minProduced: 400, now: NOW });
  assert.equal(r7.products.length, 2, 'secim yoksa esik ustundeki urunlerin hepsi doner');

  // Tezgah suzgeci: CNC-03'te biten is emri yok (Nİ002.001 CNC-03'te ama esik altinda zaten disarida); CNC-01 ile sinirlaninca SR001.013 degismez
  const r4 = p.scrapReport({ from: '2026-10-12', to: '2026-10-20', machine: 'CNC-01', now: NOW });
  assert.equal(r4.products.length, 1);
  assert.equal(r4.products[0].stockCode, 'SR001.013');
  const r5 = p.scrapReport({ from: '2026-10-12', to: '2026-10-20', machine: 'CNC-03', minProduced: 0, now: NOW });
  assert.deepEqual(r5.products.map((x) => x.stockCode), ['Nİ002.001'], 'yalniz CNC-03 tezgahinda biten is emirleri');

  assert.throws(() => p.scrapReport({ minProduced: 'abc' }), /eşiği/);
  assert.throws(() => p.scrapReport({ minProduced: -1 }), /eşiği/);
  p.close();
});

test('scrapCsv: urun ve is-emri gorunumu, Excel uyumlu (BOM, sep=;, ondalik virgul)', () => {
  const p = kur();
  const a1 = bitmisIsEmri(p, { stockCode: 'SR001.013', machineId: 'CNC-01', qty: 3000, finishedAt: day(10, 0, 0, 15) });
  p.packing.addRow({ stockCode: 'SR001.013', operator: 'usta', woNo: a1.no, scrapQty: 100 }, { now: day(9, 0, 0, 15) });
  p.quarantine.create({ woNo: a1.no, productLabel: 'SR001.013', issue: 'çap hatası', enteredBy: 'kalite', scrapQty: 200 }, { now: day(8, 0, 0, 15) });

  const u = p.scrapCsv({ from: '2026-10-12', to: '2026-10-20', now: NOW }, 'urun');
  assert.equal(u.filename, 'hurda-analizi-urun-2026-10-12_2026-10-20.csv');
  const ulines = u.text.split('\r\n');
  assert.equal(ulines[0], '﻿sep=;');
  assert.match(ulines[1], /^Stok kodu;Ürün;İş emri sayısı;Üretilen;Paketleme hurda;Üretim \(karantina\) hurda;Toplam hurda;Hurda oranı \(%\)/);
  assert.match(ulines.find((l) => l.startsWith('SR001.013')), /^SR001\.013;TEST SOMUN A;1;3000;100;200;300;10/);

  const o = p.scrapCsv({ from: '2026-10-12', to: '2026-10-20', stockCodes: ['SR001.013'], now: NOW }, 'is-emri');
  assert.equal(o.filename, 'hurda-analizi-is-emri-2026-10-12_2026-10-20.csv');
  const olines = o.text.split('\r\n');
  assert.match(olines[1], /^İş emri;Stok kodu;Ürün;Tezgah;Bitiş;Üretilen;Paketleme hurda;Üretim \(karantina\) hurda;Toplam hurda;Hurda oranı \(%\)/);
  assert.match(olines.find((l) => l.includes('SR001.013')), /CNC-01.*3000;100;200;300;10/);
  p.close();
});

/* ====================================================================================== HTTP */

test('HTTP: scrap-report ve scrap-report.csv', async () => {
  const p = kur();
  const a1 = bitmisIsEmri(p, { stockCode: 'SR001.013', machineId: 'CNC-01', qty: 3000, finishedAt: day(10, 0, 0, 15) });
  p.packing.addRow({ stockCode: 'SR001.013', operator: 'usta', woNo: a1.no, scrapQty: 100 }, { now: day(9, 0, 0, 15) });
  p.quarantine.create({ woNo: a1.no, productLabel: 'SR001.013', issue: 'çap hatası', enteredBy: 'kalite', scrapQty: 200 }, { now: day(8, 0, 0, 15) });
  const routes = createPlanningRoutes({ planning: p });
  const srv = http.createServer(async (req, res) => { if (!(await routes(req, res, new URL(req.url, 'http://x')))) res.writeHead(404).end(); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const r = await fetch(`${base}/api/planning/scrap-report?${new URLSearchParams({ from: '2026-10-12', to: '2026-10-20' })}`);
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.products.length, 1);
    assert.equal(j.products[0].stockCode, 'SR001.013');

    // CSV UTF-16LE + BOM olarak gonderilir (2026-12-11, bkz. routes.js#sendCsvUtf16: Excel'in CSV'yi cift tiklayip
    // acarken UTF-8 BOM'u guvenilir tanimamasi yuzunden bulunan gercek bir mojibake'in duzeltmesi). `.text()`
    // Fetch spesifikasyonu geregi HER ZAMAN UTF-8 cozer, bu yuzden ham baytlar elle UTF-16LE'ye cevrilir.
    const rCsv = await fetch(`${base}/api/planning/scrap-report.csv?${new URLSearchParams({ from: '2026-10-12', to: '2026-10-20', view: 'urun' })}`);
    assert.equal(rCsv.status, 200);
    assert.equal(rCsv.headers.get('content-type'), 'text/csv; charset=utf-16le');
    const csvText = Buffer.from(await rCsv.arrayBuffer()).toString('utf16le');
    assert.match(csvText, /SR001\.013/);
    assert.match(csvText, /^﻿sep=;/, 'UTF-16LE BOM + sep=; (Excel bunu guvenilir taniyor)');

    const rBad = await fetch(`${base}/api/planning/scrap-report?${new URLSearchParams({ minProduced: 'nope' })}`);
    assert.equal(rBad.status, 400);
  } finally {
    await new Promise((r) => srv.close(r));
    p.close();
  }
});

/* ====================================================================================== Planning#scrapQuantitiesReport (uctan uca, "Miktarlar") */

test('scrapQuantitiesReport: uc kaynak (paketleme/uretim/musteri) urun bazinda birlesir - IS EMRINE BAGLI OLMAYAN karantina kayitlari da sayilir, TARIH ARALIGINA gore suzulur', () => {
  const p = kur();
  // Paketleme: IS EMRINE BAGLI DEGIL, uc ayri satir (toplanmali), hepsi "bu ayin basindan bugune" (NOW=26 Ekim) icinde
  p.packing.addRow({ stockCode: 'SR001.013', operator: 'usta', scrapQty: 100 }, { now: day(9, 0, 0, 5) });
  p.packing.addRow({ stockCode: 'SR001.013', operator: 'usta', scrapQty: 50 }, { now: day(9, 0, 0, 25) });
  // ARALIK DISINDAKI bir satir (Eylul): varsayilan "bu ay" filtresiyle GORUNMEMELI
  p.packing.addRow({ stockCode: 'SR001.013', operator: 'usta', scrapQty: 999 }, { now: new Date(2026, 8, 20, 9).getTime() });
  // Karantina: IS EMRINE BAGLI DEGIL - ayni urune bir "uretim" bir "musteri" kaydi
  p.quarantine.create({ productLabel: 'SR001.013', stockCode: 'SR001.013', issue: 'çap hatası', detectedAt: 'ÜRETİM', enteredBy: 'kalite', batchQty: 3000, scrapQty: 200 }, { now: NOW });
  p.quarantine.create({ productLabel: 'SR001.013', stockCode: 'SR001.013', issue: 'tolerans dışı', detectedAt: 'müşteri', enteredBy: 'kalite', batchQty: 10, scrapQty: 2 }, { now: NOW });
  // Baska bir urun: yalniz karantinada (paketlemede hic yok)
  p.quarantine.create({ productLabel: 'Nİ002.001', stockCode: 'Nİ002.001', issue: 'kusur', detectedAt: 'ÜRTİM', enteredBy: 'kalite', batchQty: 40, scrapQty: 4 }, { now: NOW });
  // ARALIK DISINDAKI bir karantina kaydi (Eylul girisi): GORUNMEMELI
  p.quarantine.create({ productLabel: 'SR001.013', stockCode: 'SR001.013', issue: 'x', detectedAt: 'ÜRETİM', enteredBy: 'kalite', batchQty: 7777, scrapQty: 77 }, { now: new Date(2026, 8, 20, 9).getTime() });
  // Hic hurdasi olmayan bir iptal edilmis paketleme satiri - gormemeli (hem iptal hem zaten 0)
  const r = p.packing.addRow({ stockCode: 'SR001.013', operator: 'usta', boxes: 1, boxQty: 10 }, { now: day(9, 0, 0, 30) });
  p.packing.voidRow(r.id, { reason: 'yanlis' }, { now: day(9, 30, 0, 30) });

  const rep = p.scrapQuantitiesReport({ now: NOW });
  assert.deepEqual([rep.from, rep.to], ['2026-10-01', '2026-10-26'], 'varsayilan: bu ayin basindan bugune (#dayRange ile AYNI)');
  assert.equal(rep.products.length, 2, 'SR001.013 ve Nİ002.001; iptal edilmis/hurdasiz satir VE aralik disindaki satirlar hicbir sey eklemedi');

  const sr = rep.products.find((x) => x.stockCode === 'SR001.013');
  assert.deepEqual([sr.productName, sr.paketlemeScrap, sr.uretimBatchQty, sr.uretimScrapQty, sr.musteriBatchQty, sr.musteriScrapQty, sr.totalScrap],
    ['TEST SOMUN A', 150, 3000, 200, 10, 2, 150 + 200 + 2], 'paketleme IKI satir TOPLANDI (100+50), is emrine BAGLI OLMAMASINA RAGMEN sayildi; aralik disindaki 999/7777-77 DISARIDA');

  const ni = rep.products.find((x) => x.stockCode === 'Nİ002.001');
  assert.deepEqual([ni.paketlemeScrap, ni.uretimBatchQty, ni.uretimScrapQty, ni.musteriBatchQty, ni.musteriScrapQty], [0, 40, 4, 0, 0], 'yalniz karantinada olan urun de gorunur, "ÜRTİM" yazim hatasi "uretim"e siniflandi');

  // Araligi daraltinca (yalniz Ekim 20-26) Eylul'deki satirlar zaten disaridaydi, ama Ekim 5'teki paketleme satiri da disari cikar
  const rep2 = p.scrapQuantitiesReport({ from: '2026-10-20', to: '2026-10-26', now: NOW });
  const sr2 = rep2.products.find((x) => x.stockCode === 'SR001.013');
  assert.equal(sr2.paketlemeScrap, 50, 'yalniz 25 Ekim satiri (50) araliktaki; 5 Ekim (100) disarida kaldi');
  p.close();
});

test('scrapQuantitiesCsv: Excel uyumlu (BOM, sep=;), dosya adi secili tarih araligini tasir', () => {
  const p = kur();
  p.packing.addRow({ stockCode: 'SR001.013', operator: 'usta', scrapQty: 100 }, { now: day(9, 0, 0, 5) });
  p.quarantine.create({ productLabel: 'SR001.013', stockCode: 'SR001.013', issue: 'çap hatası', detectedAt: 'ÜRETİM', enteredBy: 'kalite', batchQty: 3000, scrapQty: 200 }, { now: NOW });
  const c = p.scrapQuantitiesCsv({ from: '2026-10-01', to: '2026-10-26' });
  assert.equal(c.filename, 'hurda-analizi-miktarlar-2026-10-01_2026-10-26.csv');
  const lines = c.text.split('\r\n');
  assert.equal(lines[0], '﻿sep=;');
  assert.match(lines[1], /^Stok kodu;Ürün;Paketleme hurda;Üretim parti miktarı;Üretim hurda miktarı;Müşteri parti miktarı;Müşteri hurda miktarı;Toplam hurda/);
  assert.match(lines.find((l) => l.startsWith('SR001.013')), /^SR001\.013;TEST SOMUN A;100;3000;200;0;0;300/);
  p.close();
});

test('HTTP: scrap-quantities ve scrap-quantities.csv (tarih araligiyla)', async () => {
  const p = kur();
  p.packing.addRow({ stockCode: 'SR001.013', operator: 'usta', scrapQty: 100 }, { now: day(9, 0, 0, 5) });
  p.quarantine.create({ productLabel: 'SR001.013', stockCode: 'SR001.013', issue: 'çap hatası', detectedAt: 'ÜRETİM', enteredBy: 'kalite', batchQty: 3000, scrapQty: 200 }, { now: NOW });
  // Araligin DISINDA kalan bir satir - donen sonuca GIRMEMELI (now gercek saate baglanamadigi icin HTTP'den
  // "varsayilan aralik" test edilemez, bu yuzden burada from/to acikca verilir).
  p.packing.addRow({ stockCode: 'SR001.013', operator: 'usta', scrapQty: 999 }, { now: new Date(2026, 8, 20, 9).getTime() });
  const routes = createPlanningRoutes({ planning: p });
  const srv = http.createServer(async (req, res) => { if (!(await routes(req, res, new URL(req.url, 'http://x')))) res.writeHead(404).end(); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const qs = new URLSearchParams({ from: '2026-10-01', to: '2026-10-31' });
    const r = await fetch(`${base}/api/planning/scrap-quantities?${qs}`);
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.deepEqual([j.from, j.to], ['2026-10-01', '2026-10-31']);
    assert.equal(j.products.length, 1);
    assert.deepEqual([j.products[0].stockCode, j.products[0].paketlemeScrap, j.products[0].uretimScrapQty], ['SR001.013', 100, 200], 'Eylul\'deki 999 araligin disinda kaldi');

    const rCsv = await fetch(`${base}/api/planning/scrap-quantities.csv?${qs}`);
    assert.equal(rCsv.status, 200);
    assert.equal(rCsv.headers.get('content-type'), 'text/csv; charset=utf-16le');
    const csvText = Buffer.from(await rCsv.arrayBuffer()).toString('utf16le');
    assert.match(csvText, /SR001\.013/);
    assert.match(csvText, /^﻿sep=;/);
    assert.match(rCsv.headers.get('content-disposition'), /2026-10-01_2026-10-31/);

    const rBad = await fetch(`${base}/api/planning/scrap-quantities?${new URLSearchParams({ from: '2026-10-31', to: '2026-10-01' })}`);
    assert.equal(rBad.status, 400, 'baslangic bitisten sonra olamaz');
  } finally {
    await new Promise((r) => srv.close(r));
    p.close();
  }
});
