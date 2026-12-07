/**
 * Ikinci gecis (tak-cikar, second-pass.js): bitmis bir is emrinde ayni tezgahta ayni parcalarin ikinci kez
 * islenmesini izler, `result.produced`'a DOKUNMAZ. TUM telemetri sentetiktir (sahte productionEvents/liveMachine),
 * `lifecycle.test.js` ile AYNI kur()/ev() deseni kullanilir.
 *
 * Calistirma:  npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Planning } from './planning.js';
import { createPlanningRoutes } from './routes.js';

const day = (h, m = 0, s = 0, d = 12) => new Date(2026, 9, d, h, m, s).getTime();
const NOW = day(10);
const MAKINELER = [{ id: 'CNC-01', name: 'Torna 1' }, { id: 'CNC-02', name: 'Torna 2' }];

function kur() {
  const st = { events: [], live: new Map() };
  const p = new Planning({
    dbFile: ':memory:',
    listMachines: () => MAKINELER,
    productionEvents: (machineId, from, to) => st.events.filter((e) => e.machineId === machineId && e.ts >= from && e.ts <= to).map(({ machineId: _m, ...e }) => e),
    liveMachine: (id) => st.live.get(id) ?? null,
  });
  return { p, st };
}
const ev = (machineId, ts, qty = 1, o = {}) => ({ machineId, ts, program: null, qty, cycleSec: 24, gapMs: 0, suspect: false, ...o });

function bitmisIsEmri(p, o = {}) {
  p.createProduct({ stockCode: 'SR001.013', name: 'TEST SOMUN', customerCode: '100000013' });
  const w = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 5000, machineId: 'CNC-01', ...o }, { now: NOW });
  p.startWorkOrder(w.no, {}, { now: NOW });
  p.finishWorkOrder(w.no, {}, { now: day(12) });
  return w.no;
}

test('start: yalnız BİTMİŞ iş emrinde açılır; planlandı/üretimde durumunda reddedilir', () => {
  const { p } = kur();
  p.createProduct({ stockCode: 'SR001.013', name: 'TEST SOMUN', customerCode: '100000013' });
  const w = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 100, machineId: 'CNC-01' }, { now: NOW });
  assert.throws(() => p.secondPass.start(w.no, {}), (e) => e.code === 'bad-status');
  p.startWorkOrder(w.no, {}, { now: NOW });
  assert.throws(() => p.secondPass.start(w.no, {}), (e) => e.code === 'bad-status');
  p.close();
});

test('start: canlı sayım, tamamla — tezgahta sayılan adet countedQty olarak dondurulur; result.produced DEĞİŞMEZ', () => {
  const { p, st } = kur();
  const woNo = bitmisIsEmri(p);
  const before = p.getWorkOrder(woNo).result.produced;
  assert.equal(before, 0, 'sentetik testte hiç parça sayılmadı, asıl adet 0');

  const r = p.secondPass.start(woNo, { note: 'ters taraf' }, { by: 'usta', now: day(13) });
  assert.equal(r.status, 'acik');
  assert.equal(r.countedQty, 0);

  st.events.push(ev('CNC-01', day(13, 5), 3000));
  st.events.push(ev('CNC-01', day(13, 10), 2000));
  const canli = p.secondPass.get(r.id, { now: day(13, 15) });
  assert.equal(canli.countedQty, 5000, 'canlı sayım açıkken tezgahtan toplanır');

  const done = p.secondPass.finish(r.id, {}, { by: 'usta', now: day(13, 15) });
  assert.equal(done.status, 'tamamlandi');
  assert.equal(done.countedQty, 5000);
  assert.equal(p.getWorkOrder(woNo).result.produced, before, 'orijinal iş emrinin dondurulmuş adedi İKİNCİ GEÇİŞTEN HİÇ ETKİLENMEZ');
  assert.deepEqual(done.warnings, [], 'asıl adet 0 olduğu için oran karşılaştırması yapılmaz (sıfıra bölme yok)');
});

test('finish: ikinci geçişten sayılan adet asıl üretilenden %2+ farklıysa UYARIR, engellemez', () => {
  const { p, st } = kur();
  // Bu kez gerçek (asıl) üretimi de sayalım: baslamadan once degil, basladiktan sonra olay ekleyelim.
  const w = (() => {
    p.createProduct({ stockCode: 'SR002.013', name: 'TEST B', customerCode: '100000014' });
    return p.createWorkOrder({ stockCode: 'SR002.013', targetQty: 5000, machineId: 'CNC-01' }, { now: NOW });
  })();
  p.startWorkOrder(w.no, {}, { now: NOW });
  st.events.push(ev('CNC-01', day(11), 5000));
  p.finishWorkOrder(w.no, {}, { now: day(12) });
  assert.equal(p.getWorkOrder(w.no).result.produced, 5000);

  const r = p.secondPass.start(w.no, {}, { now: day(13) });
  st.events.push(ev('CNC-01', day(13, 5), 4700)); // %6 eksik
  const done = p.secondPass.finish(r.id, {}, { now: day(13, 10) });
  assert.equal(done.countedQty, 4700);
  assert.equal(done.mismatch, true, 'kalici "mismatch" alani (tek seferlik toast degil) finish() yanitinda da var');
  assert.equal(done.asilUretilen, 5000);
  assert.match(done.warnings.join('|'), /asıl üretilen adetten \(5000\) farklı/);

  // KALICI: sonraki bir get()/listForOrder() cagrisinda da (sayfa yeniden acilsa/yenilense bile) ayni bilgi durur -
  // tek seferlik bir alert() DEGIL, panelde surekli gorunur olmasi gereken bir isaret.
  const g = p.secondPass.get(r.id);
  assert.deepEqual([g.mismatch, g.asilUretilen, g.countedQty], [true, 5000, 4700]);
  const list = p.secondPass.listForOrder(w.no);
  assert.deepEqual([list[0].mismatch, list[0].asilUretilen], [true, 5000]);
  p.close();
});

test('finish: %2 esigin ALTINDAKİ fark mismatch SAYILMAZ (yanlış pozitif olmasın)', () => {
  const { p, st } = kur();
  p.createProduct({ stockCode: 'SR006.013', name: 'TEST F', customerCode: '100000018' });
  const w = p.createWorkOrder({ stockCode: 'SR006.013', targetQty: 5000, machineId: 'CNC-01' }, { now: NOW });
  p.startWorkOrder(w.no, {}, { now: NOW });
  st.events.push(ev('CNC-01', day(11), 5000));
  p.finishWorkOrder(w.no, {}, { now: day(12) });

  const r = p.secondPass.start(w.no, {}, { now: day(13) });
  st.events.push(ev('CNC-01', day(13, 5), 4990)); // %0,2 eksik - onemsiz
  const done = p.secondPass.finish(r.id, {}, { now: day(13, 10) });
  assert.equal(done.mismatch, false);
  assert.deepEqual(done.warnings, []);
  p.close();
});

test('finish: "Adedi düzelt" sonradan asıl adedi değiştirirse, mismatch TAZE hesaplanır (kayıtta hiçbir şey saklanmaz)', () => {
  const { p, st } = kur();
  p.createProduct({ stockCode: 'SR007.013', name: 'TEST G', customerCode: '100000019' });
  const w = p.createWorkOrder({ stockCode: 'SR007.013', targetQty: 5000, machineId: 'CNC-01' }, { now: NOW });
  p.startWorkOrder(w.no, {}, { now: NOW });
  st.events.push(ev('CNC-01', day(11), 5000));
  p.finishWorkOrder(w.no, {}, { now: day(12) });
  const r = p.secondPass.start(w.no, {}, { now: day(13) });
  st.events.push(ev('CNC-01', day(13, 5), 4700));
  const done = p.secondPass.finish(r.id, {}, { now: day(13, 10) });
  assert.equal(done.mismatch, true);

  p.correctFinishedQty(w.no, { qty: 4700 }, { now: day(14) }); // admin asil adedi duzeltti, artik ikinci gecisle TUTUYOR
  const g = p.secondPass.get(r.id);
  assert.deepEqual([g.mismatch, g.asilUretilen], [false, 4700], 'duzeltmeden sonra kayit yeniden okununca mismatch kendiliginden duzelir');
  p.close();
});

test('açık (henüz tamamlanmamış) bir kayıt için mismatch hiç hesaplanmaz — sayım erken, karşılaştırma erken olurdu', () => {
  const { p } = kur();
  const woNo = bitmisIsEmri(p);
  const r = p.secondPass.start(woNo, {}, { now: day(13) });
  const g = p.secondPass.get(r.id, { now: day(13, 1) });
  assert.deepEqual([g.mismatch, g.asilUretilen], [false, null]);
  p.close();
});

test('start: aynı iş emrinde zaten AÇIK bir kayıt varsa reddedilir (409 already-open)', () => {
  const { p } = kur();
  const woNo = bitmisIsEmri(p);
  p.secondPass.start(woNo, {}, { now: day(13) });
  assert.throws(() => p.secondPass.start(woNo, {}, { now: day(13, 1) }), (e) => e.code === 'already-open');
  p.close();
});

test('start: o tezgahta ŞU AN üretimde başka bir iş emri varsa reddedilir (409 machine-busy)', () => {
  const { p } = kur();
  const woNo = bitmisIsEmri(p); // CNC-01'de bitti
  p.createProduct({ stockCode: 'SR003.013', name: 'TEST C', customerCode: '100000015' });
  const yeniWo = p.createWorkOrder({ stockCode: 'SR003.013', targetQty: 10, machineId: 'CNC-01' }, { now: day(13) });
  p.startWorkOrder(yeniWo.no, {}, { now: day(13) }); // AYNI tezgah simdi mesgul
  assert.throws(() => p.secondPass.start(woNo, {}, { now: day(13, 1) }), (e) => e.code === 'machine-busy');
  p.close();
});

test('startWorkOrder: o tezgahta AÇIK bir ikinci geçiş varken yeni iş emri BAŞLATILAMAZ (409 machine-busy) — simetrik çakışma koruması', () => {
  const { p } = kur();
  const woNo = bitmisIsEmri(p);
  p.secondPass.start(woNo, {}, { now: day(13) });
  p.createProduct({ stockCode: 'SR004.013', name: 'TEST D', customerCode: '100000016' });
  const yeniWo = p.createWorkOrder({ stockCode: 'SR004.013', targetQty: 10, machineId: 'CNC-01' }, { now: day(13) });
  assert.throws(() => p.startWorkOrder(yeniWo.no, {}, { now: day(13, 1) }), (e) => e.code === 'machine-busy' && /ikinci geçişi açık/.test(e.message));
  p.close();
});

test('finish: zaten tamamlanmış/iptal edilmiş bir kaydı yeniden tamamlamaya/iptal etmeye çalışmak 409 verir', () => {
  const { p } = kur();
  const woNo = bitmisIsEmri(p);
  const r = p.secondPass.start(woNo, {}, { now: day(13) });
  p.secondPass.finish(r.id, {}, { now: day(13, 5) });
  assert.throws(() => p.secondPass.finish(r.id, {}, { now: day(13, 6) }), (e) => e.code === 'bad-status');
  assert.throws(() => p.secondPass.cancel(r.id, { reason: 'yanlış açıldı' }, { now: day(13, 6) }), (e) => e.code === 'bad-status');
  p.close();
});

test('cancel: neden zorunlu; iptal sonrası tezgah serbest kalır (yeni iş emri başlatılabilir)', () => {
  const { p } = kur();
  const woNo = bitmisIsEmri(p);
  const r = p.secondPass.start(woNo, {}, { now: day(13) });
  assert.throws(() => p.secondPass.cancel(r.id, {}, { now: day(13, 1) }), /İptal nedeni/);
  const c = p.secondPass.cancel(r.id, { reason: 'yanlış açıldı' }, { by: 'usta', now: day(13, 1) });
  assert.equal(c.status, 'iptal');
  p.createProduct({ stockCode: 'SR005.013', name: 'TEST E', customerCode: '100000017' });
  const yeniWo = p.createWorkOrder({ stockCode: 'SR005.013', targetQty: 10, machineId: 'CNC-01' }, { now: day(13, 2) });
  assert.doesNotThrow(() => p.startWorkOrder(yeniWo.no, {}, { now: day(13, 2) }));
  p.close();
});

test('getWorkOrder: secondPasses listede görünür, en yeni üstte', () => {
  const { p } = kur();
  const woNo = bitmisIsEmri(p);
  const r1 = p.secondPass.start(woNo, { note: 'ilk deneme' }, { now: day(13) });
  p.secondPass.cancel(r1.id, { reason: 'yanlış açıldı' }, { now: day(13, 1) });
  const r2 = p.secondPass.start(woNo, { note: 'ikinci deneme' }, { now: day(13, 2) });
  const w = p.getWorkOrder(woNo);
  assert.equal(w.secondPasses.length, 2);
  assert.deepEqual(w.secondPasses.map((x) => x.id), [r2.id, r1.id], 'en yeni üstte');
  assert.deepEqual(w.secondPasses.map((x) => x.status), ['acik', 'iptal']);
  p.close();
});

test('HTTP: başlat/canlı sayım/tamamla/iptal uçtan uca', async () => {
  const { p, st } = kur();
  const woNo = bitmisIsEmri(p);
  const routes = createPlanningRoutes({ planning: p });
  const srv = http.createServer(async (req, res) => { if (!(await routes(req, res, new URL(req.url, 'http://x')))) res.writeHead(404).end(); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const j = async (yol, init) => { const r = await fetch(base + yol, init); return { status: r.status, json: await r.json() }; };
  const post = (yol, body = {}) => j(yol, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const start = await post(`/api/planning/work-orders/${woNo}/second-pass`, { note: 'ters taraf' });
    assert.equal(start.status, 201);
    const id = start.json.id;

    st.events.push(ev('CNC-01', Date.now(), 1234)); // HTTP yolu sentetik `now` almaz, gerçek saat kullanılır
    const g = await j(`/api/planning/second-pass/${id}`);
    assert.equal(g.json.countedQty, 1234);

    const bitir = await post(`/api/planning/second-pass/${id}/finish`);
    assert.equal(bitir.status, 200);
    assert.equal(bitir.json.status, 'tamamlandi');
    assert.equal(bitir.json.countedQty, 1234);

    const yineBaslat = await post(`/api/planning/work-orders/${woNo}/second-pass`, {});
    assert.equal(yineBaslat.status, 201, 'öncekini tamamlayınca yeni bir ikinci geçiş tekrar açılabilir');
    const iptal = await post(`/api/planning/second-pass/${yineBaslat.json.id}/cancel`, { reason: 'test' });
    assert.equal(iptal.json.status, 'iptal');
  } finally {
    await new Promise((r) => srv.close(r));
    p.close();
  }
});

/* ------------------------------------------------- Tezgah başı kartı (shopOverview) ile entegrasyon */

test('shopOverview: bitmiş iş emrinin "finished" bloğunda açık ikinci geçiş GÖRÜNÜR (Tezgah başı kartı için)', () => {
  const { p } = kur();
  const woNo = bitmisIsEmri(p);
  assert.equal(p.shopOverview({ now: day(12, 30) }).machines.find((m) => m.id === 'CNC-01').finished.secondPass, null, 'henuz acilmadi');

  const r = p.secondPass.start(woNo, { note: 'ters taraf' }, { now: day(13) });
  const o = p.shopOverview({ now: day(13, 5) });
  const c = o.machines.find((m) => m.id === 'CNC-01');
  assert.equal(c.finished.no, woNo);
  assert.equal(c.finished.secondPass.id, r.id);
  assert.equal(c.finished.secondPass.status, 'acik');
  assert.equal(c.finished.secondPass.note, 'ters taraf');
});

test('shopOverview: tamamlanmış/eşleşmeyen bir ikinci geçiş de "finished" bloğunda görünür (mismatch bilgisiyle)', () => {
  const { p, st } = kur();
  p.createProduct({ stockCode: 'SR008.013', name: 'TEST H', customerCode: '100000020' });
  const w = p.createWorkOrder({ stockCode: 'SR008.013', targetQty: 5000, machineId: 'CNC-01' }, { now: NOW });
  p.startWorkOrder(w.no, {}, { now: NOW });
  st.events.push(ev('CNC-01', day(11), 5000));
  p.finishWorkOrder(w.no, {}, { now: day(12) });
  const r = p.secondPass.start(w.no, {}, { now: day(13) });
  st.events.push(ev('CNC-01', day(13, 5), 4700));
  p.secondPass.finish(r.id, {}, { now: day(13, 10) });

  const c = p.shopOverview({ now: day(13, 20) }).machines.find((m) => m.id === 'CNC-01');
  assert.equal(c.finished.secondPass.status, 'tamamlandi');
  assert.equal(c.finished.secondPass.mismatch, true, 'kart duzeyinde de kalici uyari isareti gorunur olmali');
  assert.equal(c.finished.secondPass.asilUretilen, 5000);
});

test('shopOverview: ikinci geçiş AÇIKKEN, tetikleyen iş emri 24 saati geçse bile "finished" bloğundan DÜŞMEZ (tezgah bloke kalır, kartta görünmeye devam eder)', () => {
  const { p } = kur();
  const woNo = bitmisIsEmri(p); // day(12)'de bitti
  p.secondPass.start(woNo, {}, { now: day(13) });
  // 25 saat sonra: normalde "finishedRecent" (24 saatlik pencere) bu is emrini artik GOSTERMEZDI, ama ACIK
  // ikinci gecis tezgahi hala BLOKE ediyor - kartta kaybolmamali.
  const simdi = day(12) + 25 * 3_600_000;
  const c = p.shopOverview({ now: simdi }).machines.find((m) => m.id === 'CNC-01');
  assert.ok(c.finished, '24 saati gecse de ikinci gecis acikken "finished" blogu KAYBOLMAZ');
  assert.equal(c.finished.no, woNo);
  assert.equal(c.finished.secondPass.status, 'acik');
});
