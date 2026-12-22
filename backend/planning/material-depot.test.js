/**
 * Hammadde rezervasyonu (material-depot.js): iş emri AÇILINCA Merkez->Rezerv Hammadde (dep_no=4), hiç üretime
 * başlamadan iptal edilince TERS transferle geri alınır. GERÇEK AĞ YOK (mikroStock.client sahte fonksiyonlarla
 * beslenir, product-depot.test.js'teki desenin aynısı).
 *
 * Çalıştırma:  npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Planning } from './planning.js';
import { createPlanningRoutes } from './routes.js';
import { MERKEZ_DEPO_NO } from './product-depot.js';
import { REZERV_DEPO_NO } from './material-depot.js';

const NOW = new Date(2026, 11, 14, 10).getTime();
const MAKINELER = [{ id: 'CNC-01', name: 'Torna 1' }];
const ISEMRI = [
  'ÜRETİM EMRİ NO;TARİH;MAMÜL ADI;ALEN KOD;MÜŞTERİ KODU;MAKİNA NO;ADET;HAMMADDE;ALTERNATİF HM;ÜRETİM SN;HM TOPLAM;BRÜT GR;NET GR',
  '2026000001;02.01.2026;TEST SOMUN A;SR001.013;100000013;CNC;3500;HM614.YU23.00;;27;62,65;0,039;0,0078',
  '',
].join('\r\n');

/** flush: arka planda (await edilmeden) atılan Mikro çağrısının tamamlanmasını bekler (createWorkOrder/cancelWorkOrder senkron döner). */
const flush = () => new Promise((r) => setTimeout(r, 0));

/** @param {{writeEnabled?: boolean, call?: (endpoint, body) => any}} [o] */
function kur({ writeEnabled = true, call = async () => ({ Data: { list: [{ guid: 'g1', evrakno_seri: 'CNCT', evrakno_sira: '7' }] } }) } = {}) {
  const calls = [];
  const client = {
    configured: () => true,
    sqlQuery: async () => [],
    call: async (endpoint, body, opts) => { calls.push({ endpoint, body, opts }); return call(endpoint, body); },
  };
  const p = new Planning({ dbFile: ':memory:', listMachines: () => MAKINELER, productionEvents: () => [], liveMachine: () => null, mikroClient: client });
  p.importCsv(Buffer.from(ISEMRI, 'utf8'));
  p.mikroStock.writeEnabled = () => writeEnabled;
  return { p, calls };
}

test('createWorkOrder: iş emri açılınca hedef adet × brüt gramaj Merkez(1)->Rezerv(4) transferiyle OTOMATİK denenir, iş emri açılmasını beklemez (senkron döner)', async () => {
  const { p, calls } = kur({ call: () => new Promise((resolve) => setTimeout(() => resolve({ Data: { list: [{ evrakno_seri: 'CNCT', evrakno_sira: '1' }] } }), 150)) });
  const started = Date.now();
  const w = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 100, machineId: 'CNC-01' }, { now: NOW });
  assert.ok(w.no, 'is emri hemen donmeli, yavas Mikro cagrisini beklememeli');
  assert.ok(Date.now() - started < 100, '150ms suren Mikro cagrisi is emri acilmasini bekletmedi');
  await new Promise((r) => setTimeout(r, 200)); // arka plandaki cagri bitsin, sonraki testlere sarkmasin
  assert.equal(calls.length, 1);
});

test('createWorkOrder: doğru gövde ile Merkez->Rezerv transferi gönderilir, evrak/olay kaydedilir, netKg dolar', async () => {
  const { p, calls } = kur();
  const w = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 100, machineId: 'CNC-01' }, { now: NOW });
  await flush();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].endpoint, 'DahiliStokHareketKaydetV2');
  assert.deepEqual(calls[0].opts, { nestInMikro: true });
  const satir = calls[0].body.evraklar[0].satirlar[0];
  assert.deepEqual(
    [satir.sth_stok_kod, satir.sth_miktar, satir.sth_cikis_depo_no, satir.sth_giris_depo_no, satir.sth_evraktip, satir.sth_tip, satir.sth_cins],
    ['HM614.YU23.00', 3.9, MERKEZ_DEPO_NO, REZERV_DEPO_NO, 2, 2, 6],
    'kg = hedef adet (100) x brut gramaj (0,039) = 3,9; transfer fisi: evraktip=2/tip=2/cins=6 (resmi dogrulanmis, product-depot.js ile AYNI)',
  );
  const fresh = p.getWorkOrder(w.no);
  assert.equal(fresh.materialDepot.netKg, 3.9);
  assert.equal(fresh.materialDepot.history[0].status, 'basarili');
  assert.equal(fresh.materialDepot.lastFailed, null);
  const ev = fresh.events.find((e) => e.kind === 'hammadde-rezerve-ayrildi');
  assert.ok(ev, 'is emri gecmisine olay yazilmali');
  assert.match(ev.detail, /3\.9 kg/);
});

test('createWorkOrder: hammadde kodu ya da brüt ağırlık eksikse hiçbir Mikro isteği atılmaz, kayıt da açılmaz', async () => {
  const { p, calls } = kur();
  // hammaddesiz/agirliksiz bir urun karti (urun kartinda bu alanlar zorunlu degil).
  p.createProduct({ stockCode: 'SR002.013', name: 'TEST SOMUN B' }, { by: 'test' });
  const w = p.createWorkOrder({ stockCode: 'SR002.013', targetQty: 50, machineId: 'CNC-01' }, { now: NOW });
  await flush();
  assert.equal(calls.length, 0, 'hammadde/brut agirlik yoksa hic denenmez');
  assert.deepEqual([p.getWorkOrder(w.no).materialDepot.netKg, p.getWorkOrder(w.no).materialDepot.history.length], [0, 0]);
});

test('createWorkOrder: Mikro yazma KAPALIYKEN hiçbir istek atılmaz, hiçbir kayıt YAZILMAZ (sessizce yutulur, iş emri etkilenmez)', async () => {
  const { p, calls } = kur({ writeEnabled: false });
  const w = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 100, machineId: 'CNC-01' }, { now: NOW });
  await flush();
  assert.equal(calls.length, 0);
  const fresh = p.getWorkOrder(w.no);
  assert.deepEqual([fresh.materialDepot.netKg, fresh.materialDepot.history.length, fresh.materialDepot.lastFailed], [0, 0, null]);
});

test('createWorkOrder: Mikro reddederse (ör. "Stok eksiye düşeceğinden, işlem kabul edilmedi.") BAŞARISIZ kaydedilir, iş emri yine de açılmış olur', async () => {
  const { p } = kur({ call: async () => { throw new Error('Stok eksiye düşeceğinden, işlem kabul edilmedi.'); } });
  const w = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 100, machineId: 'CNC-01' }, { now: NOW });
  await flush();
  assert.ok(w.no, 'is emri hala acilmis olmali');
  const fresh = p.getWorkOrder(w.no);
  assert.equal(fresh.materialDepot.netKg, 0);
  assert.equal(fresh.materialDepot.history[0].status, 'basarisiz');
  assert.match(fresh.materialDepot.lastFailed.error, /eksiye düşeceğinden/);
});

test('retry: başarısız denemeden sonra elle yeniden denenebilir, ikinci deneme başarıyla kapanır', async () => {
  let attempt = 0;
  const { p } = kur({ call: async () => { attempt += 1; if (attempt === 1) throw new Error('Stok eksiye düşeceğinden, işlem kabul edilmedi.'); return { Data: { list: [{ evrakno_seri: 'CNCT', evrakno_sira: '9' }] } }; } });
  const w = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 100, machineId: 'CNC-01' }, { now: NOW });
  await flush();
  assert.equal(p.getWorkOrder(w.no).materialDepot.netKg, 0);

  const r2 = await p.materialDepot.retry(w.no);
  assert.equal(r2.netKg, 3.9);
  assert.equal(r2.history.length, 2, 'basarisiz deneme de tarihcede kalir');
});

test('retry: zaten tam gönderilmişse 409 nothing-to-send', async () => {
  const { p } = kur();
  const w = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 100, machineId: 'CNC-01' }, { now: NOW });
  await flush();
  await assert.rejects(() => p.materialDepot.retry(w.no), (e) => e.status === 409 && e.code === 'nothing-to-send');
});

test('retry: olmayan iş emrinde 404', async () => {
  const { p } = kur();
  await assert.rejects(() => p.materialDepot.retry('9999999999'), (e) => e.status === 404);
});

test('retry: bitmiş/iptal edilmiş iş emrinde 409 bad-status (artık geçerli değil)', async () => {
  const { p } = kur();
  const w = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 100, machineId: 'CNC-01' }, { now: NOW });
  await flush();
  p.finishWorkOrderManually(w.no, { qty: 10, finishedAt: NOW }, { now: NOW });
  await assert.rejects(() => p.materialDepot.retry(w.no), (e) => e.status === 409 && e.code === 'bad-status');
});

test('cancelWorkOrder: hiç üretime başlamadan ("planlandı") iptal edilirse, başarıyla ayrılmış kg Rezerv(4)->Merkez(1) TERS transferle GERİ ALINIR', async () => {
  const { p, calls } = kur();
  const w = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 100, machineId: 'CNC-01' }, { now: NOW });
  await flush();
  assert.equal(calls.length, 1);

  p.cancelWorkOrder(w.no, { reason: 'test iptali' }, { now: NOW });
  await flush();
  assert.equal(calls.length, 2, 'iptal geri-alma transferi icin ikinci bir Mikro cagrisi gitmeli');
  const satir = calls[1].body.evraklar[0].satirlar[0];
  assert.deepEqual(
    [satir.sth_miktar, satir.sth_cikis_depo_no, satir.sth_giris_depo_no],
    [3.9, REZERV_DEPO_NO, MERKEZ_DEPO_NO],
    'geri alma: cikis=Rezerv, giris=Merkez, AYNI miktar',
  );
  const fresh = p.getWorkOrder(w.no);
  assert.equal(fresh.materialDepot.netKg, 0, 'geri alindiktan sonra Rezervde net 0 kalmali');
  const ev = fresh.events.find((e) => e.kind === 'hammadde-rezerve-serbest-birakildi');
  assert.ok(ev, 'is emri gecmisine olay yazilmali');
});

test('cancelWorkOrder: hiç rezervasyon başarılı olmadıysa ("planlandı" ama Mikro hiç kabul etmedi) iptalde ek bir Mikro çağrısı gitmez', async () => {
  const { p, calls } = kur({ writeEnabled: false });
  const w = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 100, machineId: 'CNC-01' }, { now: NOW });
  await flush();
  assert.equal(calls.length, 0);

  p.cancelWorkOrder(w.no, { reason: 'test iptali' }, { now: NOW });
  await flush();
  assert.equal(calls.length, 0, 'gonderilmemis bir seyi geri almaya calismamali');
});

test('cancelWorkOrder: ÜRETİMDEYKEN iptal edilirse rezervasyon GERİ ALINMAZ (kısmi tüketim belirsiz, elle düzeltilir)', async () => {
  const { p, calls } = kur();
  const w = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 100, machineId: 'CNC-01' }, { now: NOW });
  await flush();
  assert.equal(calls.length, 1);
  p.startWorkOrder(w.no, { machineId: 'CNC-01' }, { now: NOW });

  p.cancelWorkOrder(w.no, { reason: 'uretimde iptal' }, { now: NOW + 1000 });
  await flush();
  assert.equal(calls.length, 1, 'uretimdeyken iptalde Mikroya ek bir cagri gitmemeli');
  assert.equal(p.getWorkOrder(w.no).materialDepot.netKg, 3.9, 'Rezervdeki kg DOKUNULMADAN kalmali');
});

test('HTTP: POST .../material-depot/retry', async () => {
  const { p } = kur({ writeEnabled: false });
  const w = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 100, machineId: 'CNC-01' }, { now: NOW });
  await flush();
  p.mikroStock.writeEnabled = () => true;
  const routes = createPlanningRoutes({ planning: p });
  const srv = http.createServer(async (req, res) => { if (!(await routes(req, res, new URL(req.url, 'http://x')))) res.writeHead(404).end(); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const r = await fetch(`${base}/api/planning/work-orders/${w.no}/material-depot/retry`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const json = await r.json();
    assert.deepEqual([r.status, json.netKg], [200, 3.9]);
  } finally {
    await new Promise((r) => srv.close(r));
    p.close();
  }
});
