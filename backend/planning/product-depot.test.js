/**
 * Bitmiş ürün depo akışı (product-depot.js): iş emri bitince Merkez->Geçici, paketlenince (delta) Geçici->Merkez.
 * GERÇEK AĞ YOK (mikroStock.client sahte fonksiyonlarla beslenir, mikro-stock.test.js'teki desenin aynısı).
 *
 * Çalıştırma:  npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Planning } from './planning.js';
import { createPlanningRoutes } from './routes.js';
import { MERKEZ_DEPO_NO, GECICI_DEPO_NO, SWEEP_CUTOFF_KEY } from './product-depot.js';

const NOW = new Date(2026, 10, 3, 10).getTime();
const MAKINELER = [{ id: 'CNC-01', name: 'Torna 1' }, { id: 'CNC-02', name: 'Torna 2' }];
const ISEMRI = [
  'ÜRETİM EMRİ NO;TARİH;MAMÜL ADI;ALEN KOD;MÜŞTERİ KODU;MAKİNA NO;ADET;HAMMADDE;ALTERNATİF HM;ÜRETİM SN;HM TOPLAM;BRÜT GR;NET GR',
  '2026000001;02.01.2026;TEST SOMUN A;SR001.013;100000013;CNC;3500;HM614.YU23.00;;27;62,65;0,039;0,0078',
  '',
].join('\r\n');

/** Kasim 2026, gunu `d`, saat `h`:`m` - gunluk sweep testleri icin (uretim gunu sinirlari day(d,7) civarinda). */
const day = (d, h = 10, m = 0) => new Date(2026, 10, d, h, m).getTime();

/** @param {{writeEnabled?: boolean, depotEnabled?: boolean, call?: (endpoint, body) => any, events?: object[]}} [o] */
function kur({ writeEnabled = true, depotEnabled = true, packingTransfer = true, call = async () => ({ Data: { list: [{ guid: 'g1', evrakno_seri: 'CNCT', evrakno_sira: '7' }] } }), events = [] } = {}) {
  const calls = [];
  const client = {
    configured: () => true,
    sqlQuery: async () => [],
    call: async (endpoint, body, opts) => { calls.push({ endpoint, body, opts }); return call(endpoint, body); },
  };
  const p = new Planning({
    dbFile: ':memory:', listMachines: () => MAKINELER, liveMachine: () => null, mikroClient: client,
    // Varsayilan bos; gunluk sweep testleri `events` dizisini (referansla) PAYLASIR ve testte doldurur
    // (lifecycle.test.js'teki AYNI `st.events` deseni - ayri bir mock gerekmez).
    productionEvents: (machineId, from, to) => events.filter((e) => e.machineId === machineId && e.ts >= from && e.ts <= to).map(({ machineId: _m, ...e }) => e),
  });
  p.importCsv(Buffer.from(ISEMRI, 'utf8'));
  p.mikroStock.writeEnabled = () => writeEnabled;
  // PRODUCT_DEPOT_ENABLED varsayilan KAPALI (gercek kurulumda da oyle, bkz. product-depot.js dosya basi); testler
  // davranisi (ayri bir test disinda) ACIK varsayar, ayri kapi testi `depotEnabled:false` ile denenir.
  p.productDepot.enabled = () => depotEnabled;
  // Paketleme sevki (Gecici->Merkez) ayri, varsayilan KAPALI kapi (2026-12-23); mevcut testler sevki ACIK varsayar,
  // kapali davranis `packingTransfer:false` ile ayrica denenir.
  p.productDepot.packingTransferEnabled = () => packingTransfer;
  // material-depot.js: createWorkOrder artik OTOMATIK bir hammadde rezervasyonu dener (bu dosyanin konusu
  // DEGIL, ama AYNI sahte client/calls sayacini paylasiyor) - bu dosyanin "calls.length" varsayimlarini
  // bozmasin diye bu test harness'inde devre disi birakilir.
  p.materialDepot.reserveOnCreate = async () => null;
  return { p, calls, events };
}

/** Telemetriden bağımsız: elle, hemen BİTMİŞ bir iş emri (qty adet üretildi). */
function bitmisIsEmri(p, qty, { machine = 'CNC-01', target = 100 } = {}) {
  const w = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: target, machineId: machine }, { now: NOW });
  return p.finishWorkOrderManually(w.no, { qty, finishedAt: NOW }, { now: NOW }).no;
}

/** Telemetriye BAĞLI (`events` fixture'inden): yeni ve BAŞLATILMIŞ (üretimde) bir iş emri. */
function uretimdeIsEmri(p, { machine = 'CNC-01', target = 10000, startAt = day(3, 7, 30) } = {}) {
  const w = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: target, machineId: machine }, { now: startAt });
  return p.startWorkOrder(w.no, { startAt }, { now: startAt }).no;
}

/** Sahte bir üretim olayı (lifecycle.test.js'teki `ev()` ile AYNI şekil). */
const ev = (ts, qty = 1, o = {}) => ({ machineId: 'CNC-01', ts, program: null, qty, cycleSec: 24, gapMs: 0, suspect: false, ...o });

test('ProductDepot: gerçek varsayılan (test harness override\'ı OLMADAN) PRODUCT_DEPOT_ENABLED=1 verilmedikçe KAPALI - gerçek kurulumun kendisi de böyle', () => {
  assert.notEqual(process.env.PRODUCT_DEPOT_ENABLED, '1', 'bu test ortami yanlislikla PRODUCT_DEPOT_ENABLED=1 ile calismiyor olmali');
  const p = new Planning({ dbFile: ':memory:', listMachines: () => MAKINELER, productionEvents: () => [], liveMachine: () => null });
  try { assert.equal(p.productDepot.enabled(), false); } finally { p.close(); }
});

test('Paketleme sevki kapısı: gerçek varsayılan KAPALI (PRODUCT_DEPOT_PACKING_TRANSFER_ENABLED=1 verilmedikçe)', () => {
  assert.notEqual(process.env.PRODUCT_DEPOT_PACKING_TRANSFER_ENABLED, '1');
  const p = new Planning({ dbFile: ':memory:', listMachines: () => MAKINELER, productionEvents: () => [], liveMachine: () => null });
  try { assert.equal(p.productDepot.packingTransferEnabled(), false); } finally { p.close(); }
});

test('Paketleme sevki KAPALIYKEN: akış/Mikro yazma açık olsa bile sendPackingTransfer ve clearRemaining 409 packing-transfer-disabled verir, Mikro\'ya HİÇ gidilmez; Geçici\'ye GİRİŞ (bitiş) etkilenmez', async () => {
  const { p, calls } = kur({ packingTransfer: false });
  const no = bitmisIsEmri(p, 500);
  await p.productDepot.sendFinishTransfer(no); // Geçici'ye giriş: kapıdan bağımsız
  const girisCalls = calls.length;
  assert.equal(girisCalls, 1);
  p.packing.addRow({ stockCode: 'SR001.013', operator: 'Ali', woNo: no, boxes: 1, boxQty: 500 }, { now: NOW });
  await assert.rejects(() => p.productDepot.sendPackingTransfer(no), (e) => e.status === 409 && e.code === 'packing-transfer-disabled');
  await assert.rejects(() => p.productDepot.clearRemaining(no), (e) => e.status === 409 && e.code === 'packing-transfer-disabled');
  assert.equal(calls.length, girisCalls, 'kapalıyken Mikro\'ya ek istek gitmemeli');
  const s = p.productDepot.statusFor(no);
  assert.equal(s.packingTransferEnabled, false);
  assert.equal(s.paketleme.sent, 0);
  assert.equal(s.bitis.sent, 500);
});

test('statusFor: planlandı/üretimdeki iş emrinde bitiş aktarımı yok (pending 0), paketleme de 0', () => {
  const { p } = kur();
  const w = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 100, machineId: 'CNC-01' }, { now: NOW });
  const s = p.productDepot.statusFor(w.no);
  assert.deepEqual([s.bitis.produced, s.bitis.pending, s.paketleme.packedTotal, s.paketleme.pending], [0, 0, 0, 0]);
  assert.equal(s.stockCode, 'SR001.013');
});

test('PRODUCT_DEPOT_ENABLED kapıyı KAPATIYKEN: MIKRO_WRITE_ENABLED açık olsa bile bitiş/paketleme fonksiyonları 409 depot-flow-disabled verir, hiçbir Mikro isteği gitmez', async () => {
  const { p, calls } = kur({ depotEnabled: false });
  const no = bitmisIsEmri(p, 100);
  assert.equal(p.productDepot.statusFor(no).flowEnabled, false);

  await assert.rejects(() => p.productDepot.sendFinishTransfer(no), (e) => e.status === 409 && e.code === 'depot-flow-disabled');
  p.packing.addRow({ stockCode: 'SR001.013', operator: 'Ayşe', woNo: no, boxes: 1, boxQty: 10 }, { now: NOW });
  await assert.rejects(() => p.productDepot.sendPackingTransfer(no), (e) => e.status === 409 && e.code === 'depot-flow-disabled');
  assert.equal(calls.length, 0, 'kapi MIKRO_WRITE_ENABLED kontrolunden ONCE devreye girer, Mikroya hic gidilmez');
});

test('PRODUCT_DEPOT_ENABLED SONRADAN kapatılırsa: daha önce oluşmuş kalan fark bile "Farkı temizle" ile artık gönderilemez', async () => {
  const { p, calls } = kur({ depotEnabled: true });
  const no = bitmisIsEmri(p, 100);
  await p.productDepot.sendFinishTransfer(no);
  p.packing.addRow({ stockCode: 'SR001.013', operator: 'Ayşe', woNo: no, boxes: 1, boxQty: 90 }, { now: NOW });
  await p.productDepot.sendPackingTransfer(no);
  assert.equal(p.productDepot.statusFor(no).temizle.remaining, 10, 'kapi acikken normal sekilde kalan fark olustu');

  p.productDepot.enabled = () => false; // admin kapiyi SONRADAN kapatiyor
  await assert.rejects(() => p.productDepot.clearRemaining(no), (e) => e.status === 409 && e.code === 'depot-flow-disabled');
  assert.equal(calls.length, 2, 'kapandiktan sonra ek bir Mikro cagrisi olmamali (yalniz onceki 2 basarili cagri sayilir)');
});

test('addPackingRow: PRODUCT_DEPOT_ENABLED kapaliyken otomatik senkron denemesi de sessizce basarisiz olur (satir eklemeyi ETKİLEMEZ), hammaddenin kendi Mikro akisi (writeEnabled) bundan ETKİLENMEZ', async () => {
  const { p, calls } = kur({ depotEnabled: false });
  const no = bitmisIsEmri(p, 100);
  const row = p.addPackingRow({ stockCode: 'SR001.013', operator: 'Ayşe', woNo: no, boxes: 1, boxQty: 10 }, { now: NOW });
  assert.equal(row.boxQty, 10);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls.length, 0);
  assert.equal(p.mikroStock.writeEnabled(), true, 'hammaddenin Mikro yazma anahtari bu kapidan BAGIMSIZ, hala acik');
});

test('sendFinishTransfer: bitmemiş iş emrinde 409 bad-status', async () => {
  const { p } = kur();
  const w = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 100, machineId: 'CNC-01' }, { now: NOW });
  await assert.rejects(() => p.productDepot.sendFinishTransfer(w.no), (e) => e.status === 409 && e.code === 'bad-status');
});

test('sendFinishTransfer: yazma KAPALIYKEN 409 mikro-write-disabled, Mikroya hiçbir istek gitmez, hiçbir kayıt YAZILMAZ', async () => {
  const { p, calls } = kur({ writeEnabled: false });
  const no = bitmisIsEmri(p, 250);
  await assert.rejects(() => p.productDepot.sendFinishTransfer(no), (e) => e.status === 409 && e.code === 'mikro-write-disabled');
  assert.equal(calls.length, 0);
  assert.equal(p.productDepot.statusFor(no).bitis.history.length, 0, 'denenmedi: gecmise kaydedilmemis olmali');
});

test('sendFinishTransfer: yazma açıkken ÜRETİLEN adet Geçici(2) İÇİNDE GİRİŞ virmanıyla gönderilir (Merkez\'den transfer DEĞİL), evrak kaydedilir, olay yazılır', async () => {
  const { p, calls } = kur();
  const no = bitmisIsEmri(p, 250);
  const r = await p.productDepot.sendFinishTransfer(no);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].endpoint, 'DahiliStokHareketKaydetV2');
  assert.deepEqual(calls[0].opts, { nestInMikro: true });
  const satir = calls[0].body.evraklar[0].satirlar[0];
  assert.deepEqual(
    [satir.sth_stok_kod, satir.sth_miktar, satir.sth_cikis_depo_no, satir.sth_giris_depo_no, satir.sth_evraktip, satir.sth_tip, satir.sth_cins],
    ['SR001.013', 250, GECICI_DEPO_NO, GECICI_DEPO_NO, 6, 0, 3],
    'GIRIS virmani: cikis=giris=Gecici, evraktip=6/tip=0(giren)/cins=3 - ofisin gercek "ÜRT" kaydiyla AYNI desen (2026-11-04 duzeltmesi)',
  );
  assert.deepEqual([r.bitis.sent, r.bitis.pending], [250, 0]);
  assert.equal(r.bitis.history[0].status, 'basarili');
  assert.equal(r.bitis.history[0].evrakSeri, 'CNCT');
  const ev = p.getWorkOrder(no).events.find((e) => e.kind === 'gecici-depoya-aktarildi');
  assert.ok(ev, 'is emri gecmisine olay yazilmali');
  assert.match(ev.detail, /250 adet/);
});

test('sendFinishTransfer: zaten gönderilmiş iş emrinde ikinci kez çağrılınca 409 nothing-to-send (ikinci kez gönderilmez)', async () => {
  const { p, calls } = kur();
  const no = bitmisIsEmri(p, 100);
  await p.productDepot.sendFinishTransfer(no);
  await assert.rejects(() => p.productDepot.sendFinishTransfer(no), (e) => e.status === 409 && e.code === 'nothing-to-send');
  assert.equal(calls.length, 1, 'ikinci denemede Mikroya tekrar gidilmemeli');
});

test('sendFinishTransfer: hiç üretilmediyse (0 adet) 409 nothing-to-send', async () => {
  const { p } = kur();
  const no = bitmisIsEmri(p, 0);
  await assert.rejects(() => p.productDepot.sendFinishTransfer(no), (e) => e.status === 409 && e.code === 'nothing-to-send');
});

test('sendFinishTransfer: Mikro hata dönerse BASARISIZ kaydedilir, pending hâlâ dolu, YENİDEN DENENEBİLİR ve ikinci deneme başarıyla kapanır', async () => {
  let attempt = 0;
  const { p } = kur({ call: async () => { attempt += 1; if (attempt === 1) throw new Error('MikroAPI\'ye ulaşılamadı'); return { Data: { list: [{ evrakno_seri: 'CNCT', evrakno_sira: '9' }] } }; } });
  const no = bitmisIsEmri(p, 80);
  await assert.rejects(() => p.productDepot.sendFinishTransfer(no), /ulaşılamadı/);
  const after1 = p.productDepot.statusFor(no);
  assert.deepEqual([after1.bitis.sent, after1.bitis.pending], [0, 80]);
  assert.equal(after1.bitis.history[0].status, 'basarisiz');
  assert.match(after1.bitis.history[0].error, /ulaşılamadı/);

  const r2 = await p.productDepot.sendFinishTransfer(no);
  assert.deepEqual([r2.bitis.sent, r2.bitis.pending], [80, 0]);
  assert.equal(r2.bitis.history.length, 2, 'basarisiz deneme de tarihcede kalir');
});

// regresyon (2026-11-06, review ile bulundu): #sentTotal esitligi senkron, Mikro cagrisi asenkron - once busy kapisi
// yoktu, ayni is emri icin eszamanli iki cagri ayni (eski) sentTotal'i gorup AYNI delta'yi iki kez gonderebilirdi.
test('busy kapisi: ayni is emri icin eszamanli iki gonderim CIFT GONDERIM yapmaz - ikincisi 409 busy ile reddedilir, delta tek sefer gider', async () => {
  const { p, calls } = kur({
    call: async () => {
      await new Promise((r) => setTimeout(r, 30)); // asil hatayi ortaya cikaran gecikme: ikinci cagri da #sentTotal'i bu sirada okur
      return { Data: { list: [{ evrakno_seri: 'CNCT', evrakno_sira: '1' }] } };
    },
  });
  const no = bitmisIsEmri(p, 100);
  const [r1, r2] = await Promise.allSettled([p.productDepot.sendFinishTransfer(no), p.productDepot.sendFinishTransfer(no)]);
  const basarili = [r1, r2].filter((r) => r.status === 'fulfilled');
  const reddedilen = [r1, r2].filter((r) => r.status === 'rejected');
  assert.equal(basarili.length, 1, 'yalniz biri basarili olmali (digeri esanli oldugu icin reddedilmeli)');
  assert.equal(reddedilen.length, 1);
  assert.equal(reddedilen[0].reason.code, 'busy');
  assert.equal(calls.length, 1, 'Mikroya yalniz BIR cagri gitmeli - busy kapisi olmasaydi 2 giderdi (cift gonderim)');
  assert.equal(p.productDepot.statusFor(no).bitis.sent, 100, '200 DEGIL - dogru miktar tam bir kez gonderilmis olmali');

  // reddedilen cagri veri KAYBETMEZ: busy acilinca ayni delta'yi normal sekilde (elle yeniden deneme ile) yine gonderebilir.
  await assert.rejects(() => p.productDepot.sendFinishTransfer(no), (e) => e.status === 409 && e.code === 'nothing-to-send', 'zaten tam gonderilmis, tekrar gonderilecek bir sey yok');
});

test('sendPackingTransfer: hiç paketlenmemişken 409 nothing-to-send', async () => {
  const { p } = kur();
  const no = bitmisIsEmri(p, 100);
  await assert.rejects(() => p.productDepot.sendPackingTransfer(no), (e) => e.status === 409 && e.code === 'nothing-to-send');
});

test('sendPackingTransfer: paketlenen ADET Geçici(2)->Merkez(1) gönderilir; sonraki paketlemede yalnız DELTA gönderilir (ikinci kez tam toplam değil)', async () => {
  const { p, calls } = kur();
  const no = bitmisIsEmri(p, 500);
  await p.productDepot.sendFinishTransfer(no); // Gecici'ye 500 adet GIRIS yapilmis olmali ki paketleme oradan cekebilsin (2026-12-15 duzeltmesi)
  p.packing.addRow({ stockCode: 'SR001.013', operator: 'Ayşe', woNo: no, boxes: 2, boxQty: 100 }, { now: NOW }); // 200 adet

  const r1 = await p.productDepot.sendPackingTransfer(no);
  assert.deepEqual([r1.paketleme.sent, r1.paketleme.pending], [200, 0]);
  assert.deepEqual([calls[1].body.evraklar[0].satirlar[0].sth_miktar, calls[1].body.evraklar[0].satirlar[0].sth_cikis_depo_no, calls[1].body.evraklar[0].satirlar[0].sth_giris_depo_no], [200, GECICI_DEPO_NO, MERKEZ_DEPO_NO]);

  // Daha sonra (ör. ertesi gün) 150 adet daha paketlendi: toplam 350, DELTA = 150 gonderilmeli.
  p.packing.addRow({ stockCode: 'SR001.013', operator: 'Ayşe', woNo: no, boxes: 1, boxQty: 150 }, { now: NOW });
  const r2 = await p.productDepot.sendPackingTransfer(no);
  assert.equal(calls[2].body.evraklar[0].satirlar[0].sth_miktar, 150, 'ikinci sevk yalnizca YENI paketlenen (delta) adedi tasimali');
  assert.deepEqual([r2.paketleme.packedTotal, r2.paketleme.sent, r2.paketleme.pending], [350, 350, 0]);
});

test('sendPackingTransfer: is emri henuz BITMEDEN (uretimde), ILK uretim gununde - gunluk sweep henuz hic Geciciye girmediyse - paketleme 409 awaiting-giris verir, Mikroya HIC gidilmez; sweep Geciciyi doldurunca AYNI paketleme KENDILIGINDEN tamamlanir (2026-12-15, "paketleme gunluk sweepe bagli mi" sorusuyla bulundu)', async () => {
  const { p, calls, events } = kur();
  const no = uretimdeIsEmri(p, { startAt: day(3, 7, 30) });
  events.push(ev(day(3, 8), 500)); // gun 3: 500 adet uretildi
  p.packing.addRow({ stockCode: 'SR001.013', operator: 'Ayşe', woNo: no, boxes: 5, boxQty: 100 }, { now: day(3, 9) }); // AYNI gun paketlendi (500)

  // Henuz hic giris (ne gunluk sweep ne bitis) olmadi - Gecici'de bu is emrinden GERCEKTEN hic stok yok.
  await assert.rejects(() => p.productDepot.sendPackingTransfer(no, { now: day(3, 9) }), (e) => e.status === 409 && e.code === 'awaiting-giris');
  assert.equal(calls.length, 0, 'Mikroya gereksiz bir TRANSFER denemesi gitmemeli');
  assert.deepEqual([p.productDepot.statusFor(no, { now: day(3, 9) }).paketleme.sent, p.productDepot.statusFor(no, { now: day(3, 9) }).paketleme.pending], [0, 500]);

  // Gun 4: gunluk sweep gun 3'un 500 adedini Geciciye GIRIS yapar.
  await p.productDepot.sendDailyTransfer(no, { now: day(4, 8) });
  assert.equal(calls.length, 1);

  // AYNI paketleme cagrisi artik Gecici'de stok oldugu icin BASARIYLA tamamlanir - TAM 500 adet (kismi kalmadi).
  const r = await p.productDepot.sendPackingTransfer(no, { now: day(4, 8) });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.evraklar[0].satirlar[0].sth_miktar, 500);
  assert.deepEqual([r.paketleme.sent, r.paketleme.pending], [500, 0]);
});

test('sendPackingTransfer: Gecici\'de KISMEN stok varsa (ör. paketleme formu Gecici\'ye GIRIS yapilmis miktardan fazla gosteriyor - veri girisi hatasi/gecikmesi) yalniz GERCEKTEN Gecici\'de olan kadar gonderilir, iddia edilen tam miktar DEGIL', async () => {
  const { p, calls } = kur();
  const no = bitmisIsEmri(p, 500);
  await p.productDepot.sendFinishTransfer(no); // Gecici'ye 500 adet GIRIS
  p.packing.addRow({ stockCode: 'SR001.013', operator: 'Ayşe', woNo: no, boxes: 8, boxQty: 100 }, { now: NOW }); // paketleme formu 800 adet gosteriyor

  const r1 = await p.productDepot.sendPackingTransfer(no);
  assert.equal(calls[1].body.evraklar[0].satirlar[0].sth_miktar, 500, 'Gecici\'de GERCEKTEN olan kadari (500) gonderilir, iddia edilen 800 degil');
  assert.deepEqual([r1.paketleme.sent, r1.paketleme.pending], [500, 300], '800 - 500 = 300 hala "gonderilmeyi bekliyor" olarak kalir (Geciciye ekstra giris gelmedikce tamamlanmaz)');
});

test('clearRemaining: henuz bitmemis is emrinde 409 bad-status', async () => {
  const { p } = kur();
  const w = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 100, machineId: 'CNC-01' }, { now: NOW });
  await assert.rejects(() => p.productDepot.clearRemaining(w.no), (e) => e.status === 409 && e.code === 'bad-status');
});

test('clearRemaining: bitis Geciciye hic gonderilmediyse (henuz aktarilmadi) temizlenecek fark yok, 409 nothing-to-clear', async () => {
  const { p } = kur();
  const no = bitmisIsEmri(p, 100);
  await assert.rejects(() => p.productDepot.clearRemaining(no), (e) => e.status === 409 && e.code === 'nothing-to-clear');
});

test('clearRemaining: paketlenen Geciciye aktarilani TAM karsiliyorsa (fark yok) 409 nothing-to-clear', async () => {
  const { p } = kur();
  const no = bitmisIsEmri(p, 100);
  await p.productDepot.sendFinishTransfer(no);
  p.packing.addRow({ stockCode: 'SR001.013', operator: 'Ayşe', woNo: no, boxes: 1, boxQty: 100 }, { now: NOW });
  await p.productDepot.sendPackingTransfer(no);
  await assert.rejects(() => p.productDepot.clearRemaining(no), (e) => e.status === 409 && e.code === 'nothing-to-clear');
});

test('clearRemaining: 50.000 uretildi, 49.800 paketlendi -> 200 adet Gecici(2)\'den CIKAN virmanla temizlenir, olay yazilir, bir daha temizlenecek kalmaz', async () => {
  const { p, calls } = kur();
  const no = bitmisIsEmri(p, 50000);
  await p.productDepot.sendFinishTransfer(no); // 50.000 Merkez(1)->Gecici(2)
  p.packing.addRow({ stockCode: 'SR001.013', operator: 'Ayşe', woNo: no, boxes: 498, boxQty: 100 }, { now: NOW }); // 49.800 adet
  await p.productDepot.sendPackingTransfer(no); // 49.800 Gecici(2)->Merkez(1)

  const before = p.productDepot.statusFor(no);
  assert.deepEqual([before.temizle.remaining, before.temizle.canClear], [200, true]);

  const r = await p.productDepot.clearRemaining(no);
  assert.equal(calls.length, 3, 'bitis + paketleme + temizle: uc ayri Mikro cagrisi');
  const satir = calls[2].body.evraklar[0].satirlar[0];
  assert.deepEqual(
    [satir.sth_stok_kod, satir.sth_miktar, satir.sth_cikis_depo_no, satir.sth_giris_depo_no, satir.sth_evraktip, satir.sth_tip, satir.sth_cins],
    ['SR001.013', 200, GECICI_DEPO_NO, GECICI_DEPO_NO, 6, 1, 3],
    'virman: cikis=giris=Gecici, evraktip=6/tip=1(cikan)/cins=3 - hammaddenin dogrulanmis sarfiyat fisiyle AYNI',
  );
  assert.deepEqual([r.temizle.sent, r.temizle.remaining, r.temizle.canClear], [200, 0, false]);
  const ev = p.getWorkOrder(no).events.find((e) => e.kind === 'gecici-depo-farki-temizlendi');
  assert.ok(ev, 'is emri gecmisine olay yazilmali');
  assert.match(ev.detail, /200 adet/);

  await assert.rejects(() => p.productDepot.clearRemaining(no), (e) => e.status === 409 && e.code === 'nothing-to-clear', 'ikinci kez temizlenecek bir sey kalmamali');
});

test('clearRemaining: yazma KAPALIYKEN 409 mikro-write-disabled, hicbir kayit YAZILMAZ', async () => {
  const { p, calls } = kur();
  const no = bitmisIsEmri(p, 300);
  await p.productDepot.sendFinishTransfer(no);
  p.packing.addRow({ stockCode: 'SR001.013', operator: 'Ayşe', woNo: no, boxes: 1, boxQty: 250 }, { now: NOW });
  await p.productDepot.sendPackingTransfer(no);
  p.mikroStock.writeEnabled = () => false;

  await assert.rejects(() => p.productDepot.clearRemaining(no), (e) => e.status === 409 && e.code === 'mikro-write-disabled');
  assert.equal(calls.length, 2, 'bitis + paketleme disinda Mikroya gidilmedi');
  assert.equal(p.productDepot.statusFor(no).temizle.history.length, 0, 'denenmedi: gecmise kaydedilmemis olmali');
});

test('HTTP: GET depot-status + POST .../depot/finish-transfer, .../depot/packing-transfer ve .../depot/clear-remaining', async () => {
  const { p } = kur();
  const no = bitmisIsEmri(p, 40);
  p.packing.addRow({ stockCode: 'SR001.013', operator: 'Ayşe', woNo: no, boxes: 1, boxQty: 38 }, { now: NOW });
  const routes = createPlanningRoutes({ planning: p });
  const srv = http.createServer(async (req, res) => { if (!(await routes(req, res, new URL(req.url, 'http://x')))) res.writeHead(404).end(); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const j = async (yol, init) => { const r = await fetch(base + yol, init); return { status: r.status, json: await r.json() }; };
  try {
    const g = await j(`/api/planning/work-orders/${no}/depot-status`);
    assert.deepEqual([g.status, g.json.bitis.produced, g.json.paketleme.packedTotal], [200, 40, 38]);

    const f = await j(`/api/planning/work-orders/${no}/depot/finish-transfer`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.deepEqual([f.status, f.json.bitis.sent], [200, 40]);

    const pk = await j(`/api/planning/work-orders/${no}/depot/packing-transfer`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.deepEqual([pk.status, pk.json.paketleme.sent, pk.json.temizle.remaining], [200, 38, 2]);

    const c = await j(`/api/planning/work-orders/${no}/depot/clear-remaining`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.deepEqual([c.status, c.json.temizle.sent, c.json.temizle.remaining], [200, 2, 0]);
  } finally {
    await new Promise((r) => srv.close(r));
    p.close();
  }
});

/* ============================================================ addPackingRow/updatePackingRow: otomatik Merkez sevki (2026-11-04, kullanici karari) */

/** Arka planda (await edilmeden) atilan `sendPackingTransfer`in tamamlanmasini bekler (addPackingRow/updatePackingRow senkron doner). */
const flush = () => new Promise((r) => setTimeout(r, 0));

test('addPackingRow: satir eklendiginde ANINDA (senkron) doner - arka plandaki (yavas) Mikro cagrisini BEKLEMEZ', async () => {
  const { p } = kur({ call: () => new Promise((resolve) => setTimeout(() => resolve({ Data: { list: [] } }), 200)) });
  const no = bitmisIsEmri(p, 100);
  const started = Date.now();
  const row = p.addPackingRow({ stockCode: 'SR001.013', operator: 'Ayşe', woNo: no, boxes: 1, boxQty: 40 }, { now: NOW });
  assert.equal(row.boxQty, 40, 'satir hemen donmeli, Promise degil');
  assert.ok(Date.now() - started < 100, 'paketleme eklemek 200ms suren Mikro cagrisini beklemedi');
  await new Promise((r) => setTimeout(r, 250)); // arka plandaki cagri bitsin, sonraki testlere sarkmasin
});

test('addPackingRow: is emrine bagliysa paketlenen DELTA otomatik Gecici->Merkez gonderilir (elle "Merkeze sevk et..." gerekmez)', async () => {
  const { p, calls } = kur();
  const no = bitmisIsEmri(p, 100);
  await p.productDepot.sendFinishTransfer(no);
  p.addPackingRow({ stockCode: 'SR001.013', operator: 'Ayşe', woNo: no, boxes: 1, boxQty: 40 }, { now: NOW });
  await flush();
  const s = p.productDepot.statusFor(no);
  assert.deepEqual([s.paketleme.sent, s.paketleme.pending], [40, 0], 'elle hicbir sey tiklanmadan otomatik gonderilmis olmali');
  assert.equal(calls.length, 2, 'bitis + otomatik paketleme');
});

test('addPackingRow: is emrine BAGLI DEGILSE (woNo yok) Mikroya hic istek atilmaz', async () => {
  const { p, calls } = kur();
  p.addPackingRow({ stockCode: 'SR001.013', operator: 'Ayşe', boxes: 1, boxQty: 40 }, { now: NOW });
  await flush();
  assert.equal(calls.length, 0, 'is emri baglantisi olmayan satir hicbir Mikro cagrisi tetiklememeli');
});

test('addPackingRow: otomatik deneme BASARISIZ olursa satir eklemeyi ETKİLEMEZ, gecmise kaydedilir, elle "Merkeze sevk et..." ile yeniden denenebilir', async () => {
  let attempt = 0;
  const { p } = kur({ call: async () => { attempt += 1; if (attempt === 2) throw new Error('MikroAPI\'ye ulaşılamadı'); return { Data: { list: [{ evrakno_seri: 'CNCT', evrakno_sira: '1' }] } }; } });
  const no = bitmisIsEmri(p, 100);
  await p.productDepot.sendFinishTransfer(no); // 1. cagri: basarili (bitis)
  const row = p.addPackingRow({ stockCode: 'SR001.013', operator: 'Ayşe', woNo: no, boxes: 1, boxQty: 40 }, { now: NOW });
  assert.equal(row.boxQty, 40, 'basarisiz Mikro denemesi satir eklemeyi BOZMAZ');
  await flush();
  const s1 = p.productDepot.statusFor(no);
  assert.deepEqual([s1.paketleme.sent, s1.paketleme.pending], [0, 40]);
  assert.equal(s1.paketleme.history[0].status, 'basarisiz');

  const r2 = await p.productDepot.sendPackingTransfer(no); // elle yeniden deneme
  assert.deepEqual([r2.paketleme.sent, r2.paketleme.pending], [40, 0]);
});

test('updatePackingRow: adet artisi da otomatik DELTA olarak gonderilir', async () => {
  const { p, calls } = kur();
  const no = bitmisIsEmri(p, 100);
  await p.productDepot.sendFinishTransfer(no);
  const row = p.addPackingRow({ stockCode: 'SR001.013', operator: 'Ayşe', woNo: no, boxes: 1, boxQty: 40 }, { now: NOW });
  await flush();
  assert.equal(calls.length, 2);

  p.updatePackingRow(row.id, { boxQty: 55 }, { now: NOW }); // 40 -> 55: +15 delta
  await flush();
  const s = p.productDepot.statusFor(no);
  assert.deepEqual([s.paketleme.sent, s.paketleme.pending], [55, 0]);
  assert.equal(calls.length, 3, 'yalniz YENI delta (15) icin ek bir Mikro cagrisi yapilmali');
});

/* ============================================================ sendDailyTransfer/sweepDailyTransfers: GUNLUK OTOMATIK sweep (2026-12-15, kullanici istegi) */

test('sendDailyTransfer: uretim gunu henuz KAPANMADIYSA (ayni gun icinde) hicbir sey gondermez, null doner', async () => {
  const { p, calls, events } = kur();
  const no = uretimdeIsEmri(p, { startAt: day(3, 7, 30) });
  events.push(ev(day(3, 8), 300), ev(day(3, 14), 200)); // ayni uretim gunu icinde 500 adet
  const r = await p.productDepot.sendDailyTransfer(no, { now: day(3, 18) }); // hala gun 3, gece vardiyasi kapanmadi
  assert.equal(r, null);
  assert.equal(calls.length, 0);
  assert.equal(p.productDepot.statusFor(no, { now: day(3, 18) }).bitis.sent, 0);
});

test('sendDailyTransfer: gun 3 kapaninca gun 3 uretimi GIRIS virmaniyla gonderilir (evraktip=6/tip=0/cins=3, Gecici->Gecici)', async () => {
  const { p, calls, events } = kur();
  const no = uretimdeIsEmri(p, { startAt: day(3, 7, 30) });
  events.push(ev(day(3, 8), 300), ev(day(3, 14), 200)); // gun 3: 500 adet
  const r = await p.productDepot.sendDailyTransfer(no, { now: day(4, 8) }); // gun 4, 07:00 siniri gecti
  assert.equal(calls.length, 1);
  assert.equal(calls[0].endpoint, 'DahiliStokHareketKaydetV2');
  const satir = calls[0].body.evraklar[0].satirlar[0];
  assert.deepEqual(
    [satir.sth_stok_kod, satir.sth_miktar, satir.sth_cikis_depo_no, satir.sth_giris_depo_no, satir.sth_evraktip, satir.sth_tip, satir.sth_cins],
    ['SR001.013', 500, GECICI_DEPO_NO, GECICI_DEPO_NO, 6, 0, 3],
    'GIRIS virmani: sendFinishTransfer ile AYNI desen, yalniz kind="gunluk" olarak kaydedilir',
  );
  assert.deepEqual([r.bitis.sent, r.bitis.produced], [500, 500]);
  assert.equal(r.bitis.history[0].kind, 'gunluk');
  const ev1 = p.getWorkOrder(no).events.find((e) => e.kind === 'gecici-depoya-aktarildi');
  assert.ok(ev1, 'is emri gecmisine (bitis ile AYNI olay turu) yazilmali');
  assert.match(ev1.detail, /500 adet/);
  assert.match(ev1.detail, /günlük.*henüz bitmedi/);
});

test('sendDailyTransfer: AYNI uretim gununde ikinci kez cagrilirsa (bugun zaten gonderildi) null doner, ikinci Mikro istegi gitmez', async () => {
  const { p, calls, events } = kur();
  const no = uretimdeIsEmri(p, { startAt: day(3, 7, 30) });
  events.push(ev(day(3, 8), 500));
  await p.productDepot.sendDailyTransfer(no, { now: day(4, 8) });
  assert.equal(calls.length, 1);
  const r2 = await p.productDepot.sendDailyTransfer(no, { now: day(4, 9) }); // hala gun 4, ayni gun icinde ikinci kontrol
  assert.equal(r2, null);
  assert.equal(calls.length, 1, 'ikinci cagri Mikroya hic gitmemeli');
});

test('sendDailyTransfer: ERTESI GUN yeni uretim olursa yalniz YENI delta gonderilir (kumulatif toplam DEGIL)', async () => {
  const { p, calls, events } = kur();
  const no = uretimdeIsEmri(p, { startAt: day(3, 7, 30) });
  events.push(ev(day(3, 8), 500));
  await p.productDepot.sendDailyTransfer(no, { now: day(4, 8) }); // gun 3: 500 gonderildi
  assert.equal(calls[0].body.evraklar[0].satirlar[0].sth_miktar, 500);

  events.push(ev(day(4, 10), 300)); // gun 4: +300 uretim (gun 3'un gonderiminden SONRA)
  const r = await p.productDepot.sendDailyTransfer(no, { now: day(5, 8) }); // gun 5, gun 4 artik kapandi
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.evraklar[0].satirlar[0].sth_miktar, 300, 'yalniz YENI delta (300), kumulatif 800 DEGIL');
  assert.deepEqual([r.bitis.sent, r.bitis.produced], [800, 800]);
});

test('sendDailyTransfer: duraklatilmis (duraklatildi) is emrinde de calisir - acik duraklama suresindeki olaylar sayilmaz', async () => {
  const { p, calls, events } = kur();
  const no = uretimdeIsEmri(p, { startAt: day(3, 7, 30) });
  events.push(ev(day(3, 8), 200));
  p.pauseWorkOrder(no, {}, { now: day(3, 12) }); // 200 adet ONCESINDE duraklatildi
  events.push(ev(day(3, 13), 999)); // ACIL isin uretimi - duraklama suresinde, bu is emrine SAYILMAMALI
  const r = await p.productDepot.sendDailyTransfer(no, { now: day(4, 8) });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.evraklar[0].satirlar[0].sth_miktar, 200, 'duraklama SONRASI (acil isin) 999 adet bu is emrine SAYILMAMALI');
  assert.deepEqual([r.bitis.sent, r.bitis.produced], [200, 200]);
});

test('sendDailyTransfer: planlandi/bitti/iptal durumundaki is emirlerinde hicbir sey yapmaz (null, Mikroya gidilmez)', async () => {
  const { p, calls } = kur();
  const planlandi = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 100, machineId: 'CNC-01' }, { now: day(3) });
  assert.equal(await p.productDepot.sendDailyTransfer(planlandi.no, { now: day(4, 8) }), null);

  const bitmis = bitmisIsEmri(p, 100);
  assert.equal(await p.productDepot.sendDailyTransfer(bitmis, { now: day(4, 8) }), null);
  assert.equal(calls.length, 0);
});

test('sendDailyTransfer: Mikro hata dönerse BAŞARISIZ kaydedilir; "bugün zaten denendi" kontrolü yalnız BAŞARILI gönderimlere bakar, bu yüzden AYNI gün içinde yeniden denenebilir', async () => {
  let attempt = 0;
  const { p, calls, events } = kur({ call: async () => { attempt += 1; if (attempt === 1) throw new Error('MikroAPI\'ye ulaşılamadı'); return { Data: { list: [{ evrakno_seri: 'CNCT', evrakno_sira: '3' }] } }; } });
  const no = uretimdeIsEmri(p, { startAt: day(3, 7, 30) });
  events.push(ev(day(3, 8), 150));
  await assert.rejects(() => p.productDepot.sendDailyTransfer(no, { now: day(4, 8) }), /ulaşılamadı/);
  assert.equal(p.productDepot.statusFor(no, { now: day(4, 8) }).bitis.sent, 0);

  const r2 = await p.productDepot.sendDailyTransfer(no, { now: day(4, 9) }); // AYNI gun icinde yeniden deneme
  assert.equal(calls.length, 2);
  assert.deepEqual([r2.bitis.sent], [150]);
});

test('sendFinishTransfer: is emri bitince GUNLUK sweep ile zaten gonderilmis miktar DUSULUR, yalniz kalan (son gunun artisi) gonderilir - CIFTE GONDERIM YOK', async () => {
  const { p, calls, events } = kur();
  const no = uretimdeIsEmri(p, { target: 800, startAt: day(3, 7, 30) });
  events.push(ev(day(3, 8), 500));
  await p.productDepot.sendDailyTransfer(no, { now: day(4, 8) }); // gun 3: 500 gunluk gonderildi
  assert.equal(calls[0].body.evraklar[0].satirlar[0].sth_miktar, 500);

  events.push(ev(day(4, 10), 300)); // gun 4: +300, toplam 800 (hedef tamamlandi)
  const f = p.finishWorkOrder(no, { endAt: day(4, 11) }, { now: day(4, 11) });
  assert.equal(f.result.produced, 800, 'is emrinin dondurulmus toplami GERCEK kumulatif adet (800)');

  const r = await p.productDepot.sendFinishTransfer(no);
  assert.equal(calls.length, 2, 'gunluk (1) + bitis (2): toplam 800 ICIN YALNIZ IKI Mikro cagrisi, 800 ayrica UCUNCU kez gitmez');
  assert.equal(calls[1].body.evraklar[0].satirlar[0].sth_miktar, 300, 'bitis YALNIZ kalan deltayi (800-500=300) gondermeli, 800\'u DEGIL');
  assert.deepEqual([r.bitis.sent, r.bitis.produced], [800, 800]);
});

test('statusFor: uretimdeki is emrinde "produced" CANLI (telemetriden) hesaplanir, henuz hic gonderim olmasa bile', async () => {
  const { p, events } = kur();
  const no = uretimdeIsEmri(p, { startAt: day(3, 7, 30) });
  events.push(ev(day(3, 8), 120));
  const s = p.productDepot.statusFor(no, { now: day(3, 14) });
  assert.deepEqual([s.bitis.produced, s.bitis.sent, s.bitis.pending], [120, 0, 0], 'pending yalniz BITTI durumunda anlamli, henuz 0 kalmali');
});

test('sweepDailyTransfers: birden fazla aktif is emrini dener, PRODUCT_DEPOT_ENABLED KAPALIYKEN hicbirini denemez', async () => {
  const { p, calls, events } = kur({ depotEnabled: false });
  const no1 = uretimdeIsEmri(p, { startAt: day(3, 7, 30) });
  events.push(ev(day(3, 8), 100));
  const r = await p.productDepot.sweepDailyTransfers({ now: day(4, 8) });
  assert.deepEqual(r, { attempted: 0 }, 'kapi kapaliyken is emri listesi bile taranmamali');
  assert.equal(calls.length, 0);
  void no1;
});

test('sweepDailyTransfers: kapi ACIKKEN aktif TUM is emirlerini dener; uretimi olan gonderir, olmayan sessizce atlanir (hata firlatmaz)', async () => {
  const { p, calls, events } = kur();
  // Cutoff'u (bkz. "sweepDailyTransfers: cutoff" testleri) bu test icin ONCEDEN, uretimden once, seedliyoruz - bu
  // testin konusu cok-is-emirli dispatch, cutoff'un kendisi degil; cutoff seedlenmezse ILK sweep cagrisi (yeni
  // ozellik geregi) backfill yapmaz ve bu test yanlislikla cutoff davranisini test etmis olur.
  p.db.setSetting(SWEEP_CUTOFF_KEY, String(day(3, 0)));
  const no1 = uretimdeIsEmri(p, { machine: 'CNC-01', startAt: day(3, 7, 30) });
  const no2 = uretimdeIsEmri(p, { machine: 'CNC-02', startAt: day(3, 7, 30) }); // bu tezgahta HIC uretim olmayacak
  events.push(ev(day(3, 8), 70)); // yalniz CNC-01'de (no1'in tezgahinda)
  const r = await p.productDepot.sweepDailyTransfers({ now: day(4, 8) });
  assert.equal(r.attempted, 2, 'iki aktif is emri de denenir');
  assert.equal(calls.length, 1, 'yalniz GERCEKTEN yeni uretimi olan (no1) icin Mikroya gidilir');
  assert.deepEqual(
    [p.productDepot.statusFor(no1, { now: day(4, 8) }).bitis.sent, p.productDepot.statusFor(no2, { now: day(4, 8) }).bitis.sent],
    [70, 0],
  );
});

/* ===================================== biten is emirleri de sweep'le gider (2026-12-28: fabrikada adet sahipsiz kaliyordu) */

const miktar = (c) => c.body.evraklar[0].satirlar[0].sth_miktar;

test('sweep: gun icinde BITEN is emrinin kalani gider; Mikro kapaliyken gonderilemeyen sonraki turda gider; iki kez gitmez', async () => {
  let kapali = true;
  const { p, calls, events } = kur({
    call: async () => { if (kapali) throw new Error('fetch failed'); return { Data: { list: [{ guid: 'g', evrakno_seri: '', evrakno_sira: '1' }] } }; },
  });
  p.db.setSetting(SWEEP_CUTOFF_KEY, String(day(3, 0)));
  await p.productDepot.sweepDailyTransfers({ now: day(3, 6) }); // ozellik ilk calisti
  const no = uretimdeIsEmri(p, { startAt: day(3, 7, 30) });
  events.push(ev(day(3, 9), 400));
  p.finishWorkOrder(no, { endAt: day(3, 11) }, { now: day(3, 11) });

  await p.productDepot.sweepDailyTransfers({ now: day(3, 12) }); // Mikro kapali
  assert.equal(p.productDepot.statusFor(no).bitis.pending, 400);
  kapali = false;
  await p.productDepot.sweepDailyTransfers({ now: day(5, 12) });
  assert.equal(miktar(calls.at(-1)), 400);
  assert.equal(p.productDepot.statusFor(no).bitis.pending, 0);
  const sayi = calls.length;
  await p.productDepot.sweepDailyTransfers({ now: day(5, 13) });
  assert.equal(calls.length, sayi, 'ikinci kez gonderilmez');
});

test('sweep: ozellik calismadan ONCE biten is emri kendiliginden gonderilmez (dugmeyle gonderilir)', async () => {
  const { p, calls, events } = kur();
  p.db.setSetting(SWEEP_CUTOFF_KEY, String(day(3, 0)));
  const no = uretimdeIsEmri(p, { startAt: day(3, 7, 30) });
  events.push(ev(day(3, 9), 250));
  p.finishWorkOrder(no, { endAt: day(3, 11) }, { now: day(3, 11) });
  await p.productDepot.sweepDailyTransfers({ now: day(4, 8) });
  assert.equal(calls.length, 0);
  await p.productDepot.sendFinishTransfer(no);
  assert.equal(miktar(calls[0]), 250);
});

test('takipten ONCE acilmis is emri: dugme ve sweep yalniz takip SONRASI uretimi gonderir (eskisi disaridan girildi)', async () => {
  const { p, calls, events } = kur();
  const no = uretimdeIsEmri(p, { startAt: day(2, 7, 30) });
  events.push(ev(day(2, 9), 900)); // takipten once
  p.db.setSetting(SWEEP_CUTOFF_KEY, String(day(3, 0)));
  await p.productDepot.sweepDailyTransfers({ now: day(3, 6) });
  events.push(ev(day(3, 9), 100)); // takipten sonra
  p.finishWorkOrder(no, { endAt: day(3, 11) }, { now: day(3, 11) });

  const s = p.productDepot.statusFor(no).bitis;
  assert.deepEqual([s.produced, s.pending, s.before], [1000, 100, 900]);
  await p.productDepot.sweepDailyTransfers({ now: day(3, 12) });
  assert.equal(miktar(calls.at(-1)), 100);
  await assert.rejects(() => p.productDepot.sendFinishTransfer(no), (e) => e.code === 'nothing-to-send');
});

/* ===================================== sweepDailyTransfers: cutoff - ILK ACILISTA BACKFILL YOK (2026-12-21, kullanici istegi) */

test('sweepDailyTransfers: cutoff HIC YOKSA ilk cagri cutoff\'u o anki "now"a sabitler ve HICBIR SEY GONDERMEZ (eski uretim backfill edilmez)', async () => {
  const { p, calls, events } = kur();
  // Is emri GUNLER once (gun 1) baslamis, bolca uretim birikmis (gun 1-3) - klasik "sistem simdi ac, binlerce
  // urun girmesin" senaryosu.
  const no = uretimdeIsEmri(p, { startAt: day(1, 7, 30) });
  events.push(ev(day(1, 8), 500));
  events.push(ev(day(2, 8), 700));
  events.push(ev(day(3, 8), 300));
  const r = await p.productDepot.sweepDailyTransfers({ now: day(4, 8) }); // IIK cagri - kapi simdi acildi
  assert.equal(r.attempted, 1);
  assert.equal(calls.length, 0, 'ilk cagrida Mikroya HIC gidilmemeli - backfill yok');
  assert.equal(p.productDepot.statusFor(no, { now: day(4, 8) }).bitis.sent, 0);
  assert.equal(p.db.getSetting(SWEEP_CUTOFF_KEY), String(day(4, 8)), 'cutoff o anki "now"a sabitlenmis olmali');
});

test('sweepDailyTransfers: cutoff ayarlandiktan SONRAKI gercek uretim YINE normal sekilde gonderilir (backfill ENGELLENMEZ, yalniz CUTOFF ONCESI engellenir)', async () => {
  const { p, calls, events } = kur();
  const no = uretimdeIsEmri(p, { startAt: day(1, 7, 30) });
  events.push(ev(day(1, 8), 999)); // cutoff ONCESI - hic gonderilmemeli
  await p.productDepot.sweepDailyTransfers({ now: day(4, 8) }); // cutoff gun 4'e sabitlenir, 0 gonderilir
  assert.equal(calls.length, 0);

  events.push(ev(day(5, 8), 123)); // cutoff SONRASI gercek yeni uretim
  const r = await p.productDepot.sweepDailyTransfers({ now: day(6, 8) }); // gun 5 artik kapandi
  assert.equal(r.attempted, 1);
  assert.equal(calls.length, 1, 'cutoff sonrasi uretim normal sekilde Mikroya gider');
  assert.equal(p.productDepot.statusFor(no, { now: day(6, 8) }).bitis.sent, 123, 'cutoff ONCESI 999 adet SAYILMAZ, yalniz SONRAKI 123');
});

test('sweepDailyTransfers: cutoff\'tan SONRA acilan bir is emrinde cutoff\'un hic etkisi yok - kendi baslangicindan normal sekilde sayilir', async () => {
  const { p, calls, events } = kur();
  p.db.setSetting(SWEEP_CUTOFF_KEY, String(day(3, 0))); // cutoff ONCEDEN seedli (gun 3'ten once)
  const no = uretimdeIsEmri(p, { startAt: day(5, 7, 30) }); // is emri cutoff'tan SONRA basliyor
  events.push(ev(day(5, 8), 42));
  const r = await p.productDepot.sweepDailyTransfers({ now: day(6, 8) });
  assert.equal(r.attempted, 1);
  assert.equal(calls.length, 1);
  assert.equal(p.productDepot.statusFor(no, { now: day(6, 8) }).bitis.sent, 42);
});

test('sweepDailyTransfers: cutoff BIR KERE sabitlenir, ikinci cagri AYNI degeri okur (degistirmez)', async () => {
  const { p } = kur();
  uretimdeIsEmri(p, { startAt: day(1, 7, 30) }); // en az bir aktif is emri olmali ki sweep gercekten cutoff'u yazsin
  await p.productDepot.sweepDailyTransfers({ now: day(4, 8) });
  const ilkCutoff = p.db.getSetting(SWEEP_CUTOFF_KEY);
  assert.equal(ilkCutoff, String(day(4, 8)));
  await p.productDepot.sweepDailyTransfers({ now: day(10, 8) }); // cok daha sonra ikinci cagri
  assert.equal(p.db.getSetting(SWEEP_CUTOFF_KEY), ilkCutoff, 'cutoff bir kere yazilir, bir daha DEGISMEZ');
});

test('sendDailyTransfer: cutoffMs VERILMEZSE (dogrudan cagrilirsa, sweep disinda) eski davranis degismez - w.startedAt\'ten sayar', async () => {
  const { p, calls, events } = kur();
  const no = uretimdeIsEmri(p, { startAt: day(3, 7, 30) });
  events.push(ev(day(3, 8), 500));
  const r = await p.productDepot.sendDailyTransfer(no, { now: day(4, 8) }); // cutoffMs HIC verilmedi
  assert.equal(calls.length, 1, 'cutoffMs verilmeyince w.startedAt\'ten itibaren normal gonderim yapilir');
  assert.deepEqual([r.bitis.sent], [500]);
});

/* ================================== sendDailyTransfer: UST SINIR da `now` DEGIL, GUNUN 07:00 SINIRI (2026-12-21, kullanici istegi: "hep 24 saatlik urun yazilmasini istiyoruz") */

test('sendDailyTransfer: sweep GEC calisirsa (saat 08:00, sistem 07:00-08:00 arasi cokmustu varsayimiyla) o aradaki 1 saatlik, HENUZ KAPANMAMIS bugunun uretimi DAHIL EDILMEZ - yalniz TAM kapanmis onceki gun gonderilir', async () => {
  const { p, calls, events } = kur();
  const no = uretimdeIsEmri(p, { startAt: day(1, 7, 30) });
  events.push(ev(day(3, 8, 30), 500)); // gun 3'un ICINDE (07:00-19:00 arasi), TAM KAPANMIS - sayilmali
  events.push(ev(day(4, 7, 30), 999)); // gun 4'un 07:00 SINIRINDAN SONRA (bugunun, HENUZ ACIK gunun ICINDE) - SAYILMAMALI

  const r = await p.productDepot.sendDailyTransfer(no, { now: day(4, 8) }); // sweep saat 08:00'de calisiyor (07:00'de cokmus varsayimi)
  assert.equal(calls.length, 1);
  assert.deepEqual([r.bitis.sent], [500], 'yalniz gun 3\'un (TAM KAPANMIS) 500 adedi gitti, gun 4\'un henuz acik 999\'u DAHIL EDILMEDI');

  // ERTESI GUN (gun 5) sweep calisinca, gun 4'un o zaman disinda birakilan 999 adedi simdi dogru sekilde gelir.
  const r2 = await p.productDepot.sendDailyTransfer(no, { now: day(5, 8) });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.evraklar[0].satirlar[0].sth_miktar, 999, 'ikinci gonderim YALNIZ gun 4\'un YENI deltasini (999) tasir, kumulatif 1499\'u DEGIL');
  assert.deepEqual([r2.bitis.sent], [1499], 'statusFor.bitis.sent KUMULATIF toplamdir (500+999), delta degil');
});

test('sendDailyTransfer: sweep TAM saat 07:00\'de (gecikmesiz) calisirsa da AYNI 24 saatlik kapanmis gunu gonderir (ust sinir davranisi gecikmeden bagimsiz)', async () => {
  const { p, calls, events } = kur();
  const no = uretimdeIsEmri(p, { startAt: day(1, 7, 30) });
  events.push(ev(day(3, 8, 30), 500));
  const r = await p.productDepot.sendDailyTransfer(no, { now: day(4, 7) }); // TAM 07:00'de, hic gecikme yok
  assert.equal(calls.length, 1);
  assert.deepEqual([r.bitis.sent], [500]);
});
