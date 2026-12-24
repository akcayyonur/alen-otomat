/**
 * Numune iş emri (Tezgah başı "Numune formu başlat…"): numune formundan gerçek, numune işaretli bir iş emri açılıp
 * üretime alınır. Sentetik veri, :memory: veritabanı, GERÇEK AĞ YOK (Mikro istemcisi sahte ve her çağrıyı sayar).
 *
 * Çalıştırma:  npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Planning } from './planning.js';
import { createPlanningRoutes } from './routes.js';
import { createGate } from '../auth/http.js';
import { pdf } from './test/doc-fixture.js';

const NOW = new Date(2026, 11, 24, 10).getTime();
const at = (h, m = 0) => new Date(2026, 11, 24, h, m).getTime();
const MAKINELER = [{ id: 'CNC-01', name: 'Torna 1' }, { id: 'CNC-02', name: 'Torna 2' }];
const ISEMRI = [
  'ÜRETİM EMRİ NO;TARİH;MAMÜL ADI;ALEN KOD;MÜŞTERİ KODU;MAKİNA NO;ADET;HAMMADDE;ALTERNATİF HM;ÜRETİM SN;HM TOPLAM;BRÜT GR;NET GR',
  '2026000001;02.01.2026;TEST SOMUN A;SR001.013;100000013;CNC;3500;HM614.YU23.00;;27;62,65;0,039;0,0078',
  '',
].join('\r\n');

function kur() {
  const st = { events: [], live: new Map(), calls: [] };
  const client = {
    configured: () => true,
    sqlQuery: async (sql) => { st.calls.push({ sql }); return []; },
    call: async (endpoint) => { st.calls.push({ endpoint }); return { Data: { list: [{ evrakno_seri: 'CNCT', evrakno_sira: '1' }] } }; },
  };
  const p = new Planning({
    dbFile: ':memory:',
    listMachines: () => MAKINELER,
    productionEvents: (machineId, from, to) => st.events.filter((e) => e.machineId === machineId && e.ts >= from && e.ts <= to).map(({ machineId: _m, ...e }) => e),
    liveMachine: (id) => st.live.get(id) ?? null,
    mikroClient: client,
  });
  p.importCsv(Buffer.from(ISEMRI, 'utf8'));
  p.mikroStock.writeEnabled = () => true; // yazma ACIK: numune yine de Mikro'ya hic gitmemeli
  return { p, st };
}

const ev = (ts, qty = 1, o = {}) => ({ machineId: 'CNC-02', ts, program: 'P1', qty, partTotal: null, cycleSec: 30, gapMs: 0, suspect: false, ...o });
const numune = (p, o = {}) => p.samples.create({ customer: 'Berg Metal', ...o }, { now: NOW });
const basla = (p, id, o = {}, now = NOW) => p.startSampleWorkOrder(id, { machineId: 'CNC-02', targetQty: 5, ...o }, { by: 'fabrika', now });
const say = (p, table) => Number(p.db.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
const flush = () => new Promise((r) => setTimeout(r, 0));

test('başlatma: numune işaretli iş emri 900001 sırasından açılır, normal iş emri numarası etkilenmez', () => {
  const { p } = kur();
  const onceki = p.nextWorkOrderNo(NOW);
  const s1 = numune(p);
  const s2 = numune(p, { customer: 'Siamp' });

  const w = basla(p, s1.id, { person: 'Ayşe', startAt: at(9) });
  assert.equal(w.no, '2026900001');
  assert.deepEqual(
    [w.status, w.sampleId, w.sampleCode, w.stockCode, w.productName, w.customer, w.targetQty, w.machineId, w.startedAt],
    ['uretimde', s1.id, s1.code, `NUMUNE-${s1.code}`, 'Numune · Berg Metal', 'Berg Metal', 5, 'CNC-02', at(9)],
  );
  assert.equal(w.note, `Numune formu ${s1.code} · Berg Metal`);
  assert.ok(Array.isArray(w.warnings) && w.warnings.length > 0, 'start ile aynı biçim: uyarılar döner');
  assert.deepEqual(w.events.map((e) => e.kind), ['olusturuldu', 'baslatildi']);
  assert.equal(p.samples.get(s1.id).machineId, 'CNC-02');
  assert.equal(basla(p, s2.id, { machineId: 'CNC-01' }).no, '2026900002');

  assert.deepEqual(p.nextWorkOrderNo(NOW), onceki, 'sıradaki gerçek numara değişmez');
  const normal = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 10 }, { now: NOW });
  assert.equal(normal.no, onceki.no);
  assert.ok(normal.no < '2026900000');
  assert.equal(normal.sampleId, null);
  p.close();
});

test('başlatma: değerler önce numune formundan, sonra ürün kartından; tutarsız brüt ağırlık başlatmayı engellemez', () => {
  const { p } = kur();
  const s = numune(p, { stockCode: 'sr001.013', sampleNetG: 9, productionSec: 40, gkkReportNo: 'GK26.001' });
  const w = basla(p, s.id);
  assert.deepEqual(
    [w.stockCode, w.productName, w.customerCode, w.material, w.netKg, w.grossKg, w.plannedSec, w.gkkReportNo],
    ['sr001.013', 'TEST SOMUN A', '100000013', 'HM614.YU23.00', 0.009, 0.039, 40, 'GK26.001'],
  );
  const agir = numune(p, { stockCode: 'SR001.013', sampleNetG: 50 }); // 50 g net > 39 g brut
  const w2 = basla(p, agir.id, { machineId: 'CNC-01' });
  assert.deepEqual([w2.status, w2.netKg, w2.grossKg, w2.plannedSec], ['uretimde', 0.05, null, 27]);
  p.close();
});

test('numune: geri alma ikinci açık iş emri oluşturmaz; tezgah/adet düzeltmesi forma yansır; yerel hammadde ayrılmaz', () => {
  const { p } = kur();
  const s = numune(p, { stockCode: 'SR001.013' });
  const w = basla(p, s.id, { machineId: 'CNC-01' });
  assert.equal(say(p, 'material_reservations'), 0);

  p.reassignMachine(w.no, { machineId: 'CNC-02' }, { now: at(11) });
  assert.equal(p.samples.get(s.id).machineId, 'CNC-02');

  p.finishWorkOrder(w.no, { qty: 4 }, { now: at(12) });
  assert.equal(p.samples.get(s.id).producedQty, 4);
  p.correctFinishedQty(w.no, { qty: 6 }, { now: at(13) });
  assert.equal(p.samples.get(s.id).producedQty, 6);

  const second = basla(p, s.id, { machineId: 'CNC-01', startAt: at(13) }, at(13));
  assert.notEqual(second.no, w.no);
  assert.throws(() => p.reopenWorkOrder(w.no, { now: at(14) }), (e) => e.status === 409 && e.code === 'sample-in-production');
  p.close();
});

test('numune hurdası "Miktarlar" raporuna girmez', () => {
  const { p } = kur();
  const s = numune(p, { stockCode: 'SR001.013' });
  const w = basla(p, s.id);
  p.packing.addRow({ day: '2026-12-24', shift: 'gunduz', stockCode: 'SR001.013', woNo: w.no, boxes: 1, boxQty: 10, scrapQty: 7, operator: 'Ali' }, { now: NOW });
  p.quarantine.create({ productLabel: 'SR001.013', stockCode: 'SR001.013', issue: 'deneme', enteredBy: 'Ali', woNo: w.no, detectedAt: 'ÜRETİM', scrapQty: 5 }, { now: NOW });
  assert.deepEqual(p.scrapQuantitiesReport({ from: '2026-12-01', to: '2026-12-31', now: NOW }).products, []);
  p.close();
});

test('üretimdeki numune hammadde ihtiyacına katılmaz', () => {
  const { p } = kur();
  basla(p, numune(p, { stockCode: 'SR001.013' }).id);
  assert.deepEqual(p.materialNeed({ now: NOW }).rows, []);
  p.close();
});

test('başlatma reddi: durum, tezgah, adet, süren iş emri', () => {
  const { p } = kur();
  const s = numune(p);
  assert.throws(() => basla(p, 999), (e) => e.status === 404);
  assert.throws(() => basla(p, s.id, { machineId: '' }), (e) => e.status === 400 && e.code === 'no-machine');
  assert.throws(() => basla(p, s.id, { machineId: 'CNC-99' }), /Bilinmeyen tezgah/);
  for (const targetQty of [undefined, null, 0, 2.5, 'abc']) assert.throws(() => basla(p, s.id, { targetQty }), /Hedef adet/);
  assert.equal(say(p, 'work_orders'), 0);

  const w = basla(p, s.id);
  assert.throws(() => basla(p, s.id, { machineId: 'CNC-01' }), (e) => e.status === 409 && e.code === 'sample-in-production');
  p.pauseWorkOrder(w.no, {}, { now: NOW + 1000 });
  assert.throws(() => basla(p, s.id, { machineId: 'CNC-01' }, NOW + 2000), (e) => e.status === 409 && /Devam ettir/.test(e.message));

  const red = numune(p);
  p.samples.decide(red.id, { status: 'reddedildi' }, { now: NOW });
  assert.throws(() => basla(p, red.id), (e) => e.status === 409 && /reddedilmiş/.test(e.message));
  p.close();
});

test('başlatılamazsa geride hiçbir şey kalmaz (iş emri, olay, çizim bağlantısı, tezgah ataması)', () => {
  const { p } = kur();
  const dolu = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 10, machineId: 'CNC-02' }, { now: NOW });
  p.startWorkOrder(dolu.no, {}, { now: NOW });
  const s = numune(p);
  p.samples.addDrawing(s.id, { name: 'resim.pdf', data: pdf('NUMUNE') });
  const sayim = () => ['work_orders', 'work_order_events', 'wo_drawings', 'material_reservations'].map((t) => say(p, t));
  const once = sayim();

  assert.throws(() => basla(p, s.id), (e) => e.status === 409 && e.code === 'machine-busy');
  assert.throws(() => basla(p, s.id, { machineId: 'CNC-01', startAt: NOW + 3_600_000 }), /gelecekte/);
  p.finishWorkOrder(dolu.no, {}, { now: NOW });
  const sonra = sayim();
  assert.throws(() => basla(p, s.id, { startAt: NOW - 3_600_000 }), (e) => e.status === 409 && e.code === 'overlap');
  assert.deepEqual(sayim(), sonra);
  assert.deepEqual([once[0], once[2], sonra[0], sonra[2]], [1, 0, 1, 0]);
  assert.equal(p.samples.get(s.id).machineId, null);
  assert.equal(basla(p, s.id).no, '2026900001', 'başarısız deneme numara da harcamaz');
  p.close();
});

test('teknik resimler: ürünün resmi devralınır, numunenin resimleri eklenir, aynı içerik iki kez bağlanmaz', () => {
  const { p } = kur();
  p.addProductDrawing('SR001.013', { name: 'urun.pdf', data: pdf('ORTAK') }, { now: NOW });
  const s = numune(p, { stockCode: 'SR001.013' });
  p.samples.addDrawing(s.id, { name: 'ayni.pdf', data: pdf('ORTAK') });
  p.samples.addDrawing(s.id, { name: 'ek.pdf', data: pdf('EK') });
  const w = basla(p, s.id);
  assert.deepEqual(w.drawings.map((d) => d.name), ['urun.pdf', 'ek.pdf']);
  assert.equal(say(p, 'drawing_files'), 2, 'dosya kopyalanmaz');
  p.close();
});

test('planlandıda kalmış numune iş emri yeniden kullanılır', () => {
  const { p } = kur();
  const s = numune(p);
  const w = basla(p, s.id);
  p.finishWorkOrder(w.no, {}, { now: NOW });
  p.db.updateWorkOrder(w.no, { status: 'planlandi', started_at: null, finished_at: null, result_json: null });
  const again = basla(p, s.id, { targetQty: 8, machineId: 'CNC-01' }, NOW + 1000);
  assert.deepEqual([again.no, again.targetQty, again.machineId, again.status], [w.no, 8, 'CNC-01', 'uretimde']);
  assert.equal(say(p, 'work_orders'), 1);
  p.close();
});

test('Mikro: başlatma, bitirme ve iptal hiçbir Mikro çağrısı yapmaz', async () => {
  const { p, st } = kur();
  const s = numune(p, { stockCode: 'SR001.013' });
  const w = basla(p, s.id);
  await flush();
  p.finishWorkOrder(w.no, {}, { now: NOW });
  const w2 = basla(p, numune(p, { stockCode: 'SR001.013' }).id, {}, NOW + 1000);
  p.cancelWorkOrder(w2.no, { reason: 'deneme iptali', now: NOW + 2000 });
  await flush();
  assert.deepEqual(st.calls, []);
  p.close();
});

test('bitirme: numunenin üretim miktarı ve tarihi yalnız boşsa doldurulur', () => {
  const { p, st } = kur();
  const bos = numune(p);
  st.events.push(ev(at(9, 30), 4));
  p.finishWorkOrder(basla(p, bos.id, { startAt: at(9) }).no, {}, { now: NOW });
  assert.deepEqual([p.samples.get(bos.id).producedQty, p.samples.get(bos.id).producedOn], [4, at(0)]);

  const dolu = numune(p, { producedQty: 2, producedOn: '2026-12-01' });
  p.finishWorkOrder(basla(p, dolu.id, {}, NOW + 1000).no, { qty: 7 }, { now: NOW + 2000 });
  assert.deepEqual([p.samples.get(dolu.id).producedQty, p.samples.get(dolu.id).producedOn], [2, new Date(2026, 11, 1).getTime()]);

  const sayimsiz = numune(p);
  p.finishWorkOrder(basla(p, sayimsiz.id, {}, NOW + 3000).no, {}, { now: NOW + 4000 });
  assert.equal(p.samples.get(sayimsiz.id).producedQty, null, 'hiç sayılmadıysa 0 yazılmaz');

  const elle = numune(p);
  const w = basla(p, elle.id, {}, NOW + 5000);
  p.db.updateWorkOrder(w.no, { status: 'planlandi', started_at: null });
  p.finishWorkOrderManually(w.no, { qty: 3 }, { now: NOW + 6000 });
  assert.deepEqual([p.samples.get(elle.id).producedQty, p.samples.get(elle.id).producedOn], [3, at(0)]);
  p.close();
});

test('shopSamples: yalnız karar bekleyen ve süren işi olmayan; atanan önce, sonra en yeni; Türkçe arama', () => {
  const { p } = kur();
  const a = numune(p, { customer: 'İleri Vana', machineId: 'CNC-02', sampleQty: '1.200 adet' });
  const b = numune(p, { customer: 'Berg Metal', stockCode: 'SR001.013', sampleQty: 'üç', producedQty: 6 });
  const c = numune(p, { customer: 'Siamp', sampleQty: 'yaklaşık' });
  const karar = numune(p, { customer: 'Karar Verilmiş' });
  p.samples.decide(karar.id, { status: 'onaylandi' }, { now: NOW });
  const suren = numune(p, { customer: 'Süren' });
  const w = basla(p, suren.id);

  const liste = p.shopSamples({ machine: 'CNC-02' }).items;
  assert.deepEqual(liste.map((x) => x.id), [a.id, c.id, b.id]);
  assert.deepEqual(liste.map((x) => x.suggestedQty), [1200, null, 6]);
  assert.deepEqual(
    [liste[2].code, liste[2].customer, liste[2].stockCode, liste[2].productName, liste[2].sampleQty, liste[2].machineId, liste[2].woNo, liste[2].woStatus],
    [b.code, 'Berg Metal', 'SR001.013', 'TEST SOMUN A', 'üç', null, null, null],
  );
  assert.deepEqual(p.shopSamples({ q: 'ILERI' }).items.map((x) => x.id), [a.id]);
  assert.deepEqual(p.shopSamples({ q: 'sr001' }).items.map((x) => x.id), [b.id]);

  p.finishWorkOrder(w.no, {}, { now: NOW });
  const bitmis = p.shopSamples({ q: 'Süren' }).items[0];
  assert.deepEqual([bitmis.woNo, bitmis.woStatus], [w.no, 'bitti']);
  p.close();
});

test('tezgah başı: planlanmış numune sırada görünmez; active/paused/finished numune bilgisini taşır; samples=0 süzer', () => {
  const { p } = kur();
  p.mapProgram('140100187', 'SR001.013');
  const s = numune(p, { stockCode: 'SR001.013' });
  const tezgah = (now) => p.shopOverview({ now }).machines.find((m) => m.id === 'CNC-02');
  const bilgi = (x) => [x.sampleId, x.sampleCode, x.customer];
  const beklenen = [s.id, s.code, 'Berg Metal'];

  const w = basla(p, s.id);
  assert.deepEqual(bilgi(tezgah(NOW).active), beklenen);
  p.pauseWorkOrder(w.no, {}, { now: NOW + 1000 });
  assert.deepEqual(bilgi(tezgah(NOW + 1000).paused), beklenen);
  p.resumeWorkOrder(w.no, {}, { now: NOW + 2000 });
  p.finishWorkOrder(w.no, {}, { now: NOW + 3000 });
  assert.deepEqual(bilgi(tezgah(NOW + 3000).finished), beklenen);

  p.db.updateWorkOrder(w.no, { status: 'planlandi', started_at: null, finished_at: null, result_json: null });
  p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 10, machineId: 'CNC-02' }, { now: NOW });
  p.liveMachine = () => ({ connected: true, state: 'RUNNING', program: '140100187' });
  const t = tezgah(NOW + 4000);
  assert.equal(t.planned.length, 1);
  assert.equal(t.program.waiting.length, 1);
  assert.ok(t.planned.concat(t.program.waiting).every((x) => x.no !== w.no));
  assert.equal(p.listWorkOrders({}).total, 2);
  assert.equal(p.listWorkOrders({ samples: '0' }).total, 1);
  assert.equal(p.listWorkOrders({ samples: '0', q: s.code }).total, 0);
  p.close();
});

test('raporlar: numune iş emri verimlilik, çevrim, hurda ve sarfiyat fişi listelerine girmez', async () => {
  const { p, st } = kur();
  const s = numune(p, { stockCode: 'SR001.013' });
  st.events.push(ev(at(9, 30), 4));
  const w = basla(p, s.id, { startAt: at(9) });
  const gun = { from: '2026-12-24', to: '2026-12-24' };
  p.updateWorkOrder(w.no, { dueDate: '2026-12-01' }, { now: NOW });
  const canli = p.efficiencyReport({ ...gun, now: NOW });
  assert.deepEqual([canli.segments, canli.atRisk], [[], []]);

  p.finishWorkOrder(w.no, {}, { now: NOW });
  assert.equal(p.cycleCompareReport({ ...gun, now: NOW }).products.length, 0);
  assert.equal(p.scrapReport({ ...gun, minProduced: 0, now: NOW }).products.length, 0);
  assert.equal(p.materialConsumption({ ...gun, now: NOW }).rows.some((x) => x.no === w.no), false);
  assert.equal(p.materialCatchUp({ cutoffMs: at(8), now: NOW }).rows.some((x) => x.no === w.no), false);
  // elle API cagrisiyla da fis kesilemez
  await assert.rejects(p.markFis({ orders: [w.no], sendVirman: false }, { now: NOW }), (e) => e.code === 'sample-order');
  p.close();
});

test('ilk onay ve ürün tanıtım kartı ürün kartı olmayan numune iş emrinde de çalışır', () => {
  const { p } = kur();
  const w = basla(p, numune(p).id);
  const onay = p.quality.createApproval({ woNo: w.no }, { now: NOW });
  assert.equal(onay.stockCode, w.stockCode);
  assert.equal(p.issueCard(w.no, {}, { now: NOW }).woNo, w.no);
  p.close();
});

test('numune silme: süren (üretimde / duraklatılmış) iş emri varken 409', () => {
  const { p } = kur();
  const s = numune(p);
  const w = basla(p, s.id);
  const red = (e) => e.status === 409 && e.code === 'sample-in-production';
  assert.throws(() => p.samples.delete(s.id), red);
  p.pauseWorkOrder(w.no, {}, { now: NOW + 1000 });
  assert.throws(() => p.samples.delete(s.id), red);
  p.resumeWorkOrder(w.no, {}, { now: NOW + 2000 });
  p.finishWorkOrder(w.no, {}, { now: NOW + 3000 });
  assert.deepEqual(p.samples.delete(s.id), { ok: true });
  p.close();
});

test('HTTP: operatör rolü listeler ve başlatır; tezgah başı yetkisi olmayan rol 403, yalnız okuma başlatamaz', async () => {
  const { p } = kur();
  const s = numune(p);
  const rol = (grants) => ({ user: { username: 'u', isAdmin: false, grants } });
  const oturumlar = {
    operator: rol({ tezgahbasi: 'write', paketleme: 'write' }),
    izleyici: rol({ tezgahbasi: 'read' }),
    numuneci: rol({ numune: 'write' }),
  };
  const gate = createGate({ auth: { authenticate: (t) => oturumlar[t] ?? null } });
  const routes = createPlanningRoutes({ planning: p });
  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (!(await gate(req, res, url))) return;
    if (!(await routes(req, res, url))) res.writeHead(404).end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const iste = async (kim, yol, govde) => {
    const r = await fetch(`${base}${yol}`, {
      method: govde ? 'POST' : 'GET', headers: { cookie: `cnc_sid=${kim}`, 'content-type': 'application/json' }, body: govde ? JSON.stringify(govde) : undefined,
    });
    return { status: r.status, json: await r.json() };
  };
  const baslat = `/api/planning/shop/samples/${s.id}/start`;
  const govde = { machineId: 'CNC-02', targetQty: 3 };
  try {
    assert.equal((await iste('numuneci', '/api/planning/shop/samples?machine=CNC-02')).status, 403);
    assert.equal((await iste('numuneci', baslat, govde)).status, 403);
    assert.equal((await iste('izleyici', baslat, govde)).status, 403);
    assert.equal((await iste('yok', '/api/planning/shop/samples')).status, 401);

    const liste = await iste('operator', '/api/planning/shop/samples?machine=CNC-02&q=berg');
    assert.deepEqual([liste.status, liste.json.items.map((x) => x.id)], [200, [s.id]]);
    const r = await iste('operator', baslat, govde);
    assert.deepEqual([r.status, r.json.no, r.json.sampleCode, Array.isArray(r.json.warnings)], [200, '2026900001', s.code, true]);
    const tekrar = await iste('operator', baslat, govde);
    assert.deepEqual([tekrar.status, tekrar.json.code], [409, 'sample-in-production']);
  } finally {
    await new Promise((r) => srv.close(r));
    p.close();
  }
});
