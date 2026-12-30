/**
 * Duraklatilan is emrini BASKA tezgahta devam ettirme: eski tezgahin adedi korunur, yenisiyle toplanir. Adedi okuyan yerler
 * (ilerleme, bitirme, iptal, depo akisi, sayim yakalama, verimlilik, kartlar, tezgah mesguliyeti). Veriler sentetik.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Planning } from './planning.js';
import { createPlanningRoutes } from './routes.js';
import { activeFrom, activeIntervals, machineStints } from './progress.js';

const day = (h, m = 0, d = 12) => new Date(2026, 9, d, h, m).getTime();
const NOW = day(12);
const MAKINELER = [{ id: 'CNC-01', name: 'Torna 1' }, { id: 'CNC-03', name: 'Torna 3' }, { id: 'CNC-05', name: 'Torna 5' }];
const ISEMRI = [
  'ÜRETİM EMRİ NO;TARİH;MAMÜL ADI;ALEN KOD;MÜŞTERİ KODU;MAKİNA NO;ADET;HAMMADDE;ALTERNATİF HM;ÜRETİM SN;HM TOPLAM;BRÜT GR;NET GR',
  '2026000001;02.01.2026;TEST SOMUN A;SR001.013;100000013;CNC;3500;HM614.YU23.00;;27;62,65;0,039;0,0078',
  '2026000002;05.01.2026;TEST NİPEL;Nİ002.001;600000000001;CNC;500;HM617.YU18.00;;45;53;0,1065;0,036',
  '',
].join('\r\n');

function kur({ call } = {}) {
  const st = { events: [], live: new Map(), spans: [], calls: [] };
  const p = new Planning({
    dbFile: ':memory:',
    listMachines: () => MAKINELER,
    productionEvents: (machineId, from, to) => st.events.filter((e) => e.machineId === machineId && e.ts >= from && e.ts <= to).map(({ machineId: _m, ...e }) => e),
    liveMachine: (id) => st.live.get(id) ?? null,
    spans: (id, from, to) => st.spans.filter((s) => s.machineId === id && s.startedAt < to && s.endedAt > from)
      .map((s) => ({ state: s.state, startedAt: Math.max(s.startedAt, from), endedAt: Math.min(s.endedAt, to), reason: null })),
    mikroClient: {
      configured: () => true,
      sqlQuery: async () => [],
      call: async (endpoint, body) => {
        st.calls.push({ endpoint, body });
        return call ? call(endpoint, body) : { Data: { list: [{ guid: 'g', evrakno_seri: 'CNCT', evrakno_sira: '1' }] } };
      },
    },
  });
  p.importCsv(Buffer.from(ISEMRI, 'utf8'));
  p.mikroStock.writeEnabled = () => true;
  p.productDepot.enabled = () => true;
  return { p, st };
}
const ev = (machineId, ts, qty) => ({ machineId, ts, program: null, qty, partTotal: null, cycleSec: 24, gapMs: 0, suspect: false });
const ac = (p, machineId, o = {}) => p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 2000, machineId, ...o }, { now: day(7) }).no;
const baslat = (p, no, at) => p.startWorkOrder(no, { startAt: at }, { now: at });

/**
 * A = CNC-01'de 07:00'de baslar (419), 08:00 duraklatilir; A'da acil is (50 + 70), B = CNC-03'te once baska is (25) ve bos
 * sayim (30); 09:00'da B'de devam (100 + 20).
 */
function hikaye(o = {}) {
  const k = kur(o);
  const { p, st } = k;
  const no = ac(p, 'CNC-01');
  const onceki = ac(p, 'CNC-03', { stockCode: 'Nİ002.001' });
  baslat(p, onceki, day(7));
  p.finishWorkOrder(onceki, {}, { now: day(7, 50) });
  baslat(p, no, day(7));
  st.events.push(ev('CNC-03', day(7, 30), 25), ev('CNC-01', day(7, 30), 400), ev('CNC-01', day(7, 59), 19));
  p.pauseWorkOrder(no, { note: 'acil sipariş' }, { now: day(8) });
  const acil = ac(p, 'CNC-01', { stockCode: 'Nİ002.001' });
  baslat(p, acil, day(8, 5));
  st.events.push(ev('CNC-01', day(8, 30), 50), ev('CNC-03', day(8, 40), 30), ev('CNC-01', day(9, 30), 70), ev('CNC-03', day(9, 30), 100), ev('CNC-03', day(10), 20));
  return { ...k, no, acil, onceki };
}
const tasi = (p, no, machineId = 'CNC-03', at = day(9)) => p.resumeWorkOrder(no, { machineId }, { by: 'fabrika', now: at });
const adet = (p, no, now = day(11)) => p.getWorkOrder(no, { now }).progress.produced;

test('saf: tezgah donemleri ve calisma araliklari', () => {
  const duz = { machineId: 'CNC-01', startedAt: 10, finishedAt: 10, pauses: [] };
  assert.deepEqual(activeIntervals(duz), [{ machineId: 'CNC-01', from: 10, to: 10 }], 'sifir uzunluklu (elle bitirilmis) tek aralik');
  assert.deepEqual(machineStints({ machineId: 'CNC-01', startedAt: null, pauses: [] }), []);
  const w = {
    machineId: 'CNC-01', startedAt: 0, finishedAt: null,
    pauses: [{ from: 10, to: 20 }, { from: 30, to: 40, movedFrom: 'CNC-01', movedTo: 'CNC-03' }, { from: 50, to: 60 }, { from: 70, to: 80, movedFrom: 'CNC-03', movedTo: 'CNC-01' }, { from: 90, to: null }],
  };
  assert.deepEqual(machineStints(w).map((s) => [s.machineId, s.from, s.to]), [['CNC-01', 0, 30], ['CNC-03', 40, 70], ['CNC-01', 80, null]]);
  assert.deepEqual(activeIntervals(w).map((s) => [s.machineId, s.from, s.to]), [['CNC-01', 0, 10], ['CNC-01', 20, 30], ['CNC-03', 40, 50], ['CNC-03', 60, 70], ['CNC-01', 80, 90]]);
  assert.equal(activeFrom(w), 80);
  assert.deepEqual(activeIntervals({ ...w, finishedAt: 45 }).map((s) => [s.from, s.to]), [[0, 10], [20, 30], [40, 45]], 'bitisten sonrasi atilir');
});

test('baska tezgahta devam: eski adet korunur, yeni tezgahta yalniz devamdan sonrasi sayilir', () => {
  const { p, st, no, acil } = hikaye();
  st.live.set('CNC-03', { connected: true, state: 'RUNNING', program: null, partTotal: 900 });
  const r = tasi(p, no);
  assert.equal(r.machineId, 'CNC-03');
  assert.equal(r.startTotal, 900);
  assert.equal(r.startedAt, day(7), 'baslangic degismez');
  assert.ok(r.warnings.some((w) => /CNC-01'de kartı basılmamış 419 adet/.test(w)));
  assert.match(r.events.find((e) => e.kind === 'devam-ettirildi').detail, /^CNC-01 → CNC-03 \(CNC-01'deki 419 adet korundu\)/);
  const g = p.getWorkOrder(no, { now: day(11) });
  assert.equal(g.progress.produced, 539);
  assert.deepEqual(g.progress.byMachine, [{ machineId: 'CNC-01', qty: 419 }, { machineId: 'CNC-03', qty: 120 }]);
  assert.equal(adet(p, acil), 120, 'acil isin adedi kendinde kalir');
  assert.equal(p.producedQtyBetween(p.db.getWorkOrder(no), day(7), day(11), day(11)), 539);
  assert.equal(p.producedQtyBetween(p.db.getWorkOrder(no), day(9), day(11), day(11)), 120);
});

test('ayni tezgahta devam eskisi gibi: byMachine yok, kayit ve sayac degismez', () => {
  const { p, no, acil } = hikaye();
  p.finishWorkOrder(acil, {}, { now: day(8, 50) });
  const r = p.resumeWorkOrder(no, {}, { now: day(9) });
  assert.equal(r.machineId, 'CNC-01');
  assert.equal(r.pauses[0].movedTo, undefined);
  assert.equal(r.progress.byMachine, undefined);
  assert.equal(adet(p, no), 489, '419 + A\'da devamdan sonra sayilan 70');
});

test('iki kez tasima (A -> B -> A), sonra olagan duraklama; bitirme dondurur, geri alma ve iptal', () => {
  const { p, st, no, acil } = hikaye();
  tasi(p, no);
  p.finishWorkOrder(acil, {}, { now: day(10, 5) });
  p.pauseWorkOrder(no, {}, { now: day(10, 10) });
  st.events.push(ev('CNC-03', day(10, 20), 7), ev('CNC-01', day(10, 25), 9));
  tasi(p, no, 'CNC-01', day(10, 30));
  st.events.push(ev('CNC-01', day(10, 40), 11), ev('CNC-03', day(10, 45), 13));
  p.pauseWorkOrder(no, {}, { now: day(10, 50) });
  st.events.push(ev('CNC-01', day(10, 55), 5));
  p.resumeWorkOrder(no, {}, { now: day(11) });
  st.events.push(ev('CNC-01', day(11, 10), 3));
  assert.equal(adet(p, no, day(11, 30)), 419 + 120 + 11 + 3);
  assert.throws(() => p.finishWorkOrder(no, { endAt: day(10, 20) }, { now: day(11, 30) }), /bundan önce olamaz/);

  const b = p.finishWorkOrder(no, {}, { now: day(11, 30) });
  assert.equal(b.progress.produced, 553);
  assert.deepEqual(b.progress.byMachine, [{ machineId: 'CNC-01', qty: 433 }, { machineId: 'CNC-03', qty: 120 }]);
  const geri = p.reopenWorkOrder(no, { now: day(11, 35) });
  assert.equal(geri.status, 'uretimde');
  assert.equal(geri.progress.produced, 553, 'kendi duraklamasinda calisan is geri almayi engellemez');
  const iptal = p.cancelWorkOrder(no, { reason: 'deneme', now: day(11, 40) });
  assert.equal(iptal.progress.produced, 553);
});

test('tezgah mesguliyeti: dolu hedef 409, geriye alinan baslangic eski donemle cakisamaz, duraklayan tezgah serbest', () => {
  const { p, no, acil } = hikaye();
  assert.throws(() => tasi(p, no, 'CNC-01'), (e) => e.code === 'machine-busy' && e.status === 409);
  const dolu = ac(p, 'CNC-05');
  baslat(p, dolu, day(8, 55));
  assert.throws(() => tasi(p, no, 'CNC-05'), (e) => e.code === 'machine-busy');
  tasi(p, no);
  p.pauseWorkOrder(no, {}, { now: day(10, 10) });
  const yeni = ac(p, 'CNC-03');
  assert.throws(() => p.startWorkOrder(yeni, { startAt: day(9, 30) }, { now: day(10, 20) }), (e) => e.code === 'overlap', 'B donemiyle cakisir');
  baslat(p, yeni, day(10, 15));
  p.finishWorkOrder(acil, {}, { now: day(10, 30) });
  const a2 = ac(p, 'CNC-01');
  assert.throws(() => p.startWorkOrder(a2, { startAt: day(7, 30) }, { now: day(11) }), (e) => e.code === 'overlap', 'A donemiyle cakisir');
  assert.deepEqual(p.db.machineWindows('CNC-03', yeni).filter((x) => x.no === no), [{ no, status: 'bitti', startedAt: day(9), finishedAt: day(10, 10) }]);
});

test('depo akisi: gunluk gonderim ve bitis yalniz farki gonderir', async () => {
  const { p, st, no } = hikaye();
  const gonderilen = () => st.calls.map((c) => c.body.evraklar[0].satirlar[0].sth_miktar);
  p.db.setSetting('productDepot.sweepCutoffMs', String(day(6)));
  await p.productDepot.sendDailyTransfer(no, { now: day(8, 0, 13) });
  assert.deepEqual(gonderilen(), [419], 'duraklatilmisken eski tezgahin adedi');
  p.resumeWorkOrder(no, { machineId: 'CNC-03', resumeAt: day(9) }, { now: day(8, 30, 13) });
  await p.productDepot.sendDailyTransfer(no, { now: day(8, 0, 14) });
  assert.deepEqual(gonderilen(), [419, 120]);
  p.finishWorkOrder(no, {}, { now: day(9, 0, 14) });
  await p.productDepot.sendFinishTransfer(no, { now: day(9, 0, 14) }).catch((e) => assert.equal(e.code, 'nothing-to-send'));
  assert.deepEqual(gonderilen(), [419, 120], 'ikinci kez gonderilmez, eksi gonderilmez');
  assert.equal(p.productDepot.statusFor(no).bitis.sent, 539);
});

test('sayim sonrasi yakalama: tasinan iste yalniz kendi donemleri, duraklamalar haric', () => {
  const { p, no } = hikaye();
  tasi(p, no);
  p.finishWorkOrder(no, {}, { now: day(11) });
  const satir = (cutoffMs) => p.materialCatchUp({ cutoffMs, now: day(11, 30) }).rows.find((r) => r.no === no).sinceCutoffQty;
  assert.equal(satir(day(6)), 539);
  assert.equal(satir(day(7, 45)), 139);
});

test('verimlilik: her tezgahin satiri, tezgah suzgeci, cift sayim yok', () => {
  const { p, st, no, acil, onceki } = hikaye();
  st.spans = ['CNC-01', 'CNC-03'].map((machineId) => ({ machineId, state: 'RUNNING', startedAt: day(6), endedAt: day(11) }));
  tasi(p, no);
  p.finishWorkOrder(acil, {}, { now: day(11) });
  p.finishWorkOrder(no, {}, { now: day(11) });
  const rapor = (machine = '') => p.efficiencyReport({ from: '2026-10-12', to: '2026-10-12', machine, now: NOW });
  const tum = rapor();
  assert.deepEqual(tum.machines.map((m) => [m.machineId, m.qty]), [['CNC-01', 539], ['CNC-03', 145], ['CNC-05', 0]]);
  assert.equal(tum.totals.qty, 419 + 120 + 120 + 25);
  const bir = rapor('CNC-01');
  const uc = rapor('CNC-03');
  assert.equal(bir.totals.qty, 539);
  assert.equal(uc.totals.qty, 145);
  // CNC-03: onceki is 50 dk + tasinan is 2 saat; CNC-01: tasinan is 1 saat + acil is 2 sa 55 dk
  assert.equal(uc.totals.allottedSec, 170 * 60);
  assert.equal(bir.totals.allottedSec, 235 * 60);
  assert.equal(tum.totals.orders, new Set([no, acil, onceki]).size);
});

test('kartlar: duraklatilmis iste eski tezgah icin kart; tasimadan sonraki kart yalniz yeni tezgahi sayar', () => {
  const { p, st, no } = hikaye();
  const k1 = p.issueCard(no, {}, { now: day(8, 55) });
  assert.deepEqual([k1.machineId, k1.countedQty, k1.closedAt], ['CNC-01', 419, day(8)]);
  assert.equal(p.getWorkOrder(no, { now: day(8, 56) }).progress.uncarded, 0);
  st.live.set('CNC-03', { connected: true, state: 'RUNNING', program: null, partTotal: 900 });
  const r = tasi(p, no);
  assert.ok(!r.warnings.some((w) => /basılmamış/.test(w)));
  st.live.set('CNC-03', { connected: true, state: 'RUNNING', program: null, partTotal: 1020 });
  const k2 = p.issueCard(no, {}, { now: day(10, 30) });
  assert.deepEqual([k2.machineId, k2.countedQty, k2.openedAt, k2.startTotal, k2.endTotal], ['CNC-03', 120, day(9), 900, 1020]);
  assert.equal(p.getWorkOrder(no, { now: day(10, 31) }).crates.totals.unassigned, 0);
});

test('kartlar: kartsiz kalan eski tezgah adedi hicbir karta girmez; duraklamadaki parca sayilmaz', () => {
  const { p, no } = hikaye();
  tasi(p, no);
  const k = p.issueCard(no, {}, { now: day(10, 30) });
  assert.equal(k.countedQty, 120);
  assert.equal(p.getWorkOrder(no, { now: day(10, 31) }).crates.totals.unassigned, 419);

  const ayni = hikaye();
  ayni.p.finishWorkOrder(ayni.acil, {}, { now: day(8, 50) });
  ayni.p.resumeWorkOrder(ayni.no, {}, { now: day(9) });
  assert.equal(ayni.p.issueCard(ayni.no, {}, { now: day(10) }).countedQty, 489, 'duraklamadaki 50 adet karta girmez');
});

test('tasimadan sonra tezgahi duzelt: onceki donem korunur, yalniz son donem yenilenir', () => {
  const { p, st, no } = hikaye();
  tasi(p, no);
  const r = p.reassignMachine(no, { machineId: 'CNC-05' }, { now: day(10, 15) });
  assert.ok(r.warnings.some((w) => /120 adet/.test(w)));
  assert.equal(r.startedAt, day(7));
  assert.deepEqual(machineStints(r).map((s) => [s.machineId, s.from]), [['CNC-01', day(7)], ['CNC-05', day(10, 15)]]);
  st.events.push(ev('CNC-05', day(10, 30), 8));
  assert.equal(adet(p, no), 427);
});

test('tasimayi geri duzeltme (eski tezgaha): olagan duraklamaya doner', () => {
  const { p, no, acil } = hikaye();
  tasi(p, no);
  p.finishWorkOrder(acil, {}, { now: day(10) });
  const r = p.reassignMachine(no, { machineId: 'CNC-01' }, { now: day(10, 15) });
  assert.equal(r.pauses[0].movedTo, undefined);
  assert.equal(r.startedAt, day(7));
  assert.equal(adet(p, no), 419);
});

test('HTTP: operator baska tezgahta devam ettirir', async () => {
  const k = kur();
  const no = ac(k.p, 'CNC-01');
  const simdi = Date.now();
  k.p.startWorkOrder(no, { startAt: simdi - 3_600_000 }, { now: simdi });
  k.p.pauseWorkOrder(no, {}, { now: simdi - 1000 });
  const routes = createPlanningRoutes({ planning: k.p });
  const srv = http.createServer(async (req, res) => {
    req.user = { username: 'fabrika', isAdmin: false };
    if (!(await routes(req, res, new URL(req.url, 'http://x')))) res.writeHead(404).end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/planning/work-orders/${no}/resume`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ machineId: 'CNC-03' }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.machineId, 'CNC-03');
    assert.equal(body.pauses[0].movedFrom, 'CNC-01');
  } finally {
    srv.close();
    k.p.close();
  }
});
