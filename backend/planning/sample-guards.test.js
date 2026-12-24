/**
 * NUMUNE İŞ EMRİ korumaları: `work_orders.sample_id` dolu iş emri atölyede normal yürür ama Mikro'ya ASLA hiçbir şey
 * yazmaz (product-depot.js, quarantine-depot.js, material-depot.js) ve çizelgeleme kuyruğuna girmez (schedule.js).
 * GERÇEK AĞ YOK: sahte Mikro istemcisi çağrıları sayar; yazma ve depo kapıları bilerek AÇIK, böylece eksik bir
 * koruma çağrı sayısında yakalanır.
 *
 * Çalıştırma:  npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Planning } from './planning.js';
import { SWEEP_CUTOFF_KEY } from './product-depot.js';

const day = (d, h = 10, m = 0) => new Date(2026, 10, d, h, m).getTime();
const NOW = day(9);
const MAKINELER = [{ id: 'CNC-01', name: 'Torna 1' }, { id: 'CNC-02', name: 'Torna 2' }];
const ISEMRI = [
  'ÜRETİM EMRİ NO;TARİH;MAMÜL ADI;ALEN KOD;MÜŞTERİ KODU;MAKİNA NO;ADET;HAMMADDE;ALTERNATİF HM;ÜRETİM SN;HM TOPLAM;BRÜT GR;NET GR',
  '2026000001;02.01.2026;TEST SOMUN A;SR001.013;100000013;CNC;3500;HM614.YU23.00;;27;62,65;0,039;0,0078',
  '',
].join('\r\n');

const flush = () => new Promise((r) => setTimeout(r, 0));

function kur({ events = [] } = {}) {
  const calls = [];
  const client = {
    configured: () => true,
    sqlQuery: async () => [],
    call: async (endpoint, body) => { calls.push({ endpoint, body }); return { Data: { list: [{ evrakno_seri: 'CNCT', evrakno_sira: '7' }] } }; },
  };
  const p = new Planning({
    dbFile: ':memory:', listMachines: () => MAKINELER, liveMachine: () => null, mikroClient: client,
    productionEvents: (machineId, from, to) => events.filter((e) => e.machineId === machineId && e.ts >= from && e.ts <= to),
  });
  p.importCsv(Buffer.from(ISEMRI, 'utf8'));
  p.mikroStock.writeEnabled = () => true;
  p.productDepot.enabled = () => true;
  p.productDepot.packingTransferEnabled = () => true;
  p.quarantineDepot.enabled = () => true;
  return { p, calls };
}

/** İşaretlenen satır gerçek sıra sayımından çıkar; sıradaki iş emri aynı numarayı almasın diye taban yükseltilir. */
function numuneYap(p, no) {
  const { year, seq } = p.db.getWorkOrder(no);
  p.db.db.prepare('UPDATE work_orders SET sample_id = 1, sample_code = ? WHERE no = ?').run('000001', no);
  p.db.raiseSeqFloor(year, seq);
}

/** createWorkOrder numune işaretinden ÖNCE çalıştığı için açılıştaki hammadde ayırma kancası kurulum sırasında kapatılır. */
function isEmriAc(p, { numune = true, machine = 'CNC-01', target = 100, now = NOW } = {}) {
  const hook = p.materialDepot.reserveOnCreate;
  p.materialDepot.reserveOnCreate = async () => null;
  const w = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: target, machineId: machine }, { now });
  p.materialDepot.reserveOnCreate = hook;
  if (numune) numuneYap(p, w.no);
  return w.no;
}

const depoSatiri = (p, table) => Number(p.db.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
const depoOlaylari = (p, no) => p.db.db.prepare('SELECT * FROM work_order_events WHERE wo_no = ?').all(no)
  .filter((e) => /gecici-|merkez-depoya|hammadde-rezerve|karantina-(girisi|ok-aktarildi|hurda-aktarildi)/.test(JSON.stringify(e)));
const red = { code: 'sample-order', status: 409 };

test('numune: biten iş emrinde bitiş/paketleme/temizleme 409 sample-order; istek, kayıt ve olay yok; statusFor bekleyen göstermez', async () => {
  const { p, calls } = kur();
  try {
    const no = isEmriAc(p);
    p.finishWorkOrderManually(no, { qty: 50, finishedAt: NOW }, { now: NOW });
    p.packing.forWorkOrder = () => ({ pieces: 30, scrap: 0, boxes: 1, rows: 1 });

    await assert.rejects(p.productDepot.sendFinishTransfer(no, { now: NOW }), red);
    await assert.rejects(p.productDepot.sendPackingTransfer(no, { now: NOW }), red);
    await assert.rejects(p.productDepot.clearRemaining(no, { now: NOW }), red);
    // Paketleme sevki kapisi kapaliyken de sebep "numune" olarak soylenir.
    p.productDepot.packingTransferEnabled = () => false;
    await assert.rejects(p.productDepot.sendPackingTransfer(no, { now: NOW }), red);

    const s = p.productDepot.statusFor(no, { now: NOW });
    assert.equal(s.sample, true);
    assert.deepEqual([s.bitis.pending, s.paketleme.pending, s.temizle.remaining, s.temizle.canClear], [0, 0, 0, false]);
    assert.equal(calls.length, 0);
    assert.equal(depoSatiri(p, 'product_depot_transfers'), 0);
    assert.deepEqual(depoOlaylari(p, no), []);
  } finally { p.close(); }
});

test('numune: günlük sweep hiç göndermez, normal iş emri aynı turda gönderilir', async () => {
  const events = ['CNC-01', 'CNC-02'].map((machineId) => ({ machineId, ts: day(3, 9), program: null, qty: 40, cycleSec: 24, gapMs: 0, suspect: false }));
  const { p, calls } = kur({ events });
  try {
    const numune = isEmriAc(p, { now: day(3, 7, 30) });
    const normal = isEmriAc(p, { numune: false, machine: 'CNC-02', now: day(3, 7, 30) });
    p.startWorkOrder(numune, { startAt: day(3, 7, 30) }, { now: day(3, 7, 30) });
    p.startWorkOrder(normal, { startAt: day(3, 7, 30) }, { now: day(3, 7, 30) });
    p.db.setSetting(SWEEP_CUTOFF_KEY, String(day(2)));

    assert.equal(await p.productDepot.sendDailyTransfer(numune, { now: day(4, 8) }), null);
    const r = await p.productDepot.sweepDailyTransfers({ now: day(4, 8) });
    assert.equal(r.attempted, 1);
    assert.equal(calls.length, 1);
    assert.equal(p.productDepot.statusFor(normal, { now: day(4, 8) }).sample, false);
    assert.equal(p.productDepot.statusFor(normal, { now: day(4, 8) }).bitis.sent, 40);
    assert.equal(p.productDepot.statusFor(numune, { now: day(4, 8) }).bitis.sent, 0);
  } finally { p.close(); }
});

test('numune: hammadde ayırma ve iptalde geri alma hiçbir şey yapmaz, retry 409', async () => {
  const { p, calls } = kur();
  try {
    const no = isEmriAc(p);
    assert.equal(await p.materialDepot.reserveOnCreate(p.db.getWorkOrder(no), { now: NOW }), null);
    await assert.rejects(p.materialDepot.retry(no, { now: NOW }), red);
    // Rezerv'de (bir sekilde) duran kg olsa bile numune icin geri alma gonderilmez.
    p.db.db.prepare(`INSERT INTO material_depot_transfers (wo_no, kind, stock_code, kg, from_depot, to_depot, status, at)
      VALUES (?, 'ayir', 'HM614.YU23.00', 3.9, 1, 4, 'basarili', ?)`).run(no, NOW);
    assert.equal(await p.materialDepot.releaseOnCancel(no, { now: NOW }), null);
    p.cancelWorkOrder(no, { reason: 'numune vazgeçildi' }, { now: NOW });
    await flush();
    assert.equal(p.materialDepot.statusFor(no).sample, true);
    assert.equal(calls.length, 0);
    assert.equal(depoSatiri(p, 'material_depot_transfers'), 1, 'yalniz elle eklenen satir');
    assert.deepEqual(depoOlaylari(p, no), []);
  } finally { p.close(); }
});

test('numune: bağlı karantina kaydı Mikro\'ya yazmaz; yeniden deneme ve iş emri bitişi de yazmaz; bekleyen miktar 0', async () => {
  const { p, calls } = kur();
  try {
    const no = isEmriAc(p);
    p.startWorkOrder(no, {}, { now: NOW });
    const q = p.quarantine.create({ woNo: no, productLabel: 'SR001.013', issue: 'Çap dışı', enteredBy: 'Ayşe', batchQty: 20 }, { now: NOW });
    p.quarantine.addCorrection(q.id, { operator: 'Ali', description: 'tashih', qty: 15, okQty: 10, scrapQty: 5 }, { now: NOW });
    await flush();

    assert.equal(await p.quarantineDepot.sendGiris(q.id, { now: NOW }), null);
    assert.equal(await p.quarantineDepot.sendOk(q.id, 10, { now: NOW }), null);
    assert.equal(await p.quarantineDepot.sendHurda(q.id, 5, { now: NOW }), null);
    await p.quarantineDepot.retryHurda(q.id, { now: NOW });
    await p.quarantineDepot.flushPendingOk(no, { now: NOW });
    p.finishWorkOrder(no, { qty: 50 }, { now: NOW });
    await flush();

    assert.equal(p.quarantineDepot.pendingQtyForWorkOrder(no), 0);
    assert.equal(p.quarantineDepot.pendingOkForWorkOrder(no), 0);
    assert.equal(p.quarantineDepot.pendingHurdaForEntry(q.id), 0);
    const s = p.quarantineDepot.statusFor(q.id);
    assert.equal(s.sample, true);
    assert.deepEqual([s.giris.pending, s.hurda.pending, s.stillInQuarantine], [0, 0, 0]);
    assert.equal(calls.length, 0);
    assert.equal(depoSatiri(p, 'quarantine_depot_transfers'), 0);
    assert.deepEqual(depoOlaylari(p, no), []);
  } finally { p.close(); }
});

test('numune: planlanan iş emri çözücüye verilmez ve uygulanamaz; çalışan numune tezgahı meşgul tutar', () => {
  const { p } = kur();
  try {
    const calisan = isEmriAc(p, { machine: 'CNC-01' });
    p.startWorkOrder(calisan, {}, { now: NOW });
    const bekleyenNumune = isEmriAc(p, { machine: 'CNC-02' });
    const bekleyenNormal = isEmriAc(p, { numune: false, machine: 'CNC-02' });

    const { problem } = p.schedule.buildProblem({ now: NOW });
    assert.deepEqual(problem.jobs.map((j) => j.no), [bekleyenNormal]);
    assert.ok(problem.machines.find((m) => m.id === 'CNC-01').busyUntilSec > 0);

    const r = p.schedule.apply([{ no: bekleyenNumune, machineId: 'CNC-01' }, { no: bekleyenNormal, machineId: 'CNC-01' }], { now: NOW });
    assert.deepEqual(r.applied, [bekleyenNormal]);
    assert.deepEqual(r.skipped.map((x) => [x.no, x.code]), [[bekleyenNumune, 'sample-order']]);
    assert.equal(p.db.getWorkOrder(bekleyenNumune).machineId, 'CNC-02');
  } finally { p.close(); }
});
