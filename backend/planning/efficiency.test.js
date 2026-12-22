/**
 * Verimlilik ve durus raporlari (planlama E asamasi): ayrilan sure (is emri x vardiya), kazanilan sure / ayrilan sure, kullanilabilirlik (A),
 * performans (P), sure agirlikli toplamlar, atanmamis sure, urun onerisi, durus nedeni dakikalari ve nedeni belirsiz kalanlar, CSV, HTTP.
 * TUM veriler ve telemetri (olaylar, durum araliklari) sentetiktir.
 *
 * Calistirma:  npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Planning } from './planning.js';
import { createPlanningRoutes } from './routes.js';
import { splitByShift, orderSegments, summarize, matrixRows, productRows, productDayRows, applyExtraProcessCorrection, ABSURD_EFFICIENCY, EXTRA_PROCESS_DIVISOR } from './efficiency.js';
import { excludePauses } from './progress.js';

const day = (h, m = 0, s = 0, d = 12) => new Date(2026, 9, d, h, m, s).getTime();
const NOW = day(8, 0, 0, 13);
const H = 3_600_000;
const MAKINELER = [{ id: 'CNC-01', name: 'Torna 1' }, { id: 'CNC-03', name: 'Torna 3' }];
const KODLAR = {
  groups: [{ id: 'degisim', label: 'Değişim ve ayar' }, { id: 'bekleme', label: 'Bekleme ve yok' }],
  codes: [
    { code: 'D1', name: 'Ürün değişikliği', group: 'degisim', kind: 'D' }, { code: 'D4', name: 'Çubuk değişimi', group: 'degisim', kind: 'D' },
    { code: 'D5', name: 'Ayarcı bekleme', group: 'bekleme', kind: 'D' }, { code: 'Z1', name: 'Devir düşüklüğü', group: 'bekleme', kind: 'Z' },
  ],
};
const ISEMRI = [
  'ÜRETİM EMRİ NO;TARİH;MAMÜL ADI;ALEN KOD;MÜŞTERİ KODU;MAKİNA NO;ADET;HAMMADDE;ALTERNATİF HM;ÜRETİM SN;HM TOPLAM;BRÜT GR;NET GR',
  '2026000001;02.01.2026;TEST SOMUN A;SR001.013;100000013;CNC;3500;HM614.YU23.00;;27;62,65;0,039;0,0078',
  '2026000002;05.01.2026;TEST NİPEL;Nİ002.001;600000000001;CNC;500;HM617.YU18.00;;45;53;0,1065;0,036',
  '',
].join('\r\n');

/** CNC-01: 07-14 calisir, 14-15 bosta, 15-21 calisir. */
const SPANS = [['RUNNING', day(6), day(14)], ['IDLE', day(14), day(15)], ['RUNNING', day(15), day(21)], ['IDLE', day(23, 30), day(0, 30, 0, 13)]]
  .map(([state, startedAt, endedAt]) => ({ machineId: 'CNC-01', state, startedAt, endedAt }));

function kur(spans = SPANS) {
  const st = { events: [], spans: [...spans] };
  const p = new Planning({
    dbFile: ':memory:',
    listMachines: () => MAKINELER,
    productionEvents: (machineId, from, to) => st.events.filter((e) => e.machineId === machineId && e.ts >= from && e.ts <= to).map(({ machineId: _m, ...e }) => e),
    spans: (id, from, to) => st.spans.filter((s) => s.machineId === id && s.startedAt < to && s.endedAt > from)
      .map((s) => ({ state: s.state, startedAt: Math.max(s.startedAt, from), endedAt: Math.min(s.endedAt, to), reason: null })),
    downtimeConfig: KODLAR,
  });
  p.importCsv(Buffer.from(ISEMRI, 'utf8'));
  return { p, st };
}
const ev = (ts, qty, o = {}) => ({ machineId: 'CNC-01', ts, program: 'X', qty, partTotal: null, cycleSec: 24, gapMs: 0, suspect: false, ...o });
const wo = (o = {}) => ({ no: '2026000001', machineId: 'CNC-01', status: 'bitti', stockCode: 'SR001.013', productName: 'TEST', plannedSec: 30, grossKg: 0.04, netKg: 0.01, ...o });

/* ------------------------------------------------------------ saf islevler */

test('vardiya bolme: 19:00 gunduz/gece siniri; gece vardiyasi onceki gunun uretim gunudur', () => {
  assert.deepEqual(splitByShift(day(18), day(20)).map((p) => [p.date, p.shiftId, (p.to - p.from) / H]), [['2026-10-12', 'gunduz', 1], ['2026-10-12', 'gece', 1]]);
  assert.deepEqual(splitByShift(day(2, 0, 0, 13), day(9, 0, 0, 13)).map((p) => [p.date, p.shiftId, (p.to - p.from) / H]), [['2026-10-12', 'gece', 5], ['2026-10-13', 'gunduz', 2]]);
  assert.deepEqual(splitByShift(day(9), day(9)), []);
});

test('is emri x vardiya: ayrilan sure, adet (vardiya siniri yari acik), verimlilik, kullanilabilirlik (A), performans (P)', () => {
  const spans = [{ state: 'RUNNING', startedAt: day(8), endedAt: day(8, 50) }, { state: 'IDLE', startedAt: day(8, 50), endedAt: day(9) }];
  const events = [ev(day(8, 30), 99, { cycleSec: 24 }), ev(day(9), 1, { cycleSec: 24 }), ev(day(8, 40), 500, { suspect: true })];
  const segs = orderSegments({ wo: wo(), from: day(8), to: day(9), events, spans });
  assert.equal(segs.length, 1);
  const s = segs[0];
  assert.deepEqual([s.allottedSec, s.qty, s.earnedSec, s.runningSec, s.observedSec, s.cycleN], [3600, 100, 3000, 3000, 3600, 2], 'penceronin bitisi dahil, supheli sicrama sayilmaz');
  const sum = summarize(segs);
  assert.deepEqual([sum.efficiency, sum.availability, sum.performance, sum.coverage], [0.8333, 0.8333, 1.25, 1], '100 x 30 sn / 3600 sn; 50/60 dk; planlanan 30 / olculen 24');

  // is emri baslangicinda ayni anda biten parca onceki isin: eventAfter dislar
  const bas = orderSegments({ wo: wo(), from: day(8), to: day(9), events: [ev(day(8), 1), ev(day(8, 1), 2)], spans: [], eventAfter: day(8) });
  assert.equal(bas[0].qty, 2);
  // 19:00'daki parca geceye gider
  const sinir = orderSegments({ wo: wo(), from: day(18, 30), to: day(19, 30), events: [ev(day(18, 59), 1), ev(day(19), 10)], spans: [] });
  assert.deepEqual(sinir.map((x) => [x.shiftId, x.qty, x.allottedSec]), [['gunduz', 1, 1800], ['gece', 10, 1800]]);
  assert.equal(summarize(sinir).availability, null, 'durum verisi yoksa kullanilabilirlik bilinmez (0 degil)');
});

test('"Urun degisikligi" (D1) kodlu neden allottedSec/excludedSec\'i etkiler, kullanilabilirligi (A) etkilemez; baska kod etkilemez', () => {
  const spans = [{ state: 'IDLE', startedAt: day(8), endedAt: day(8, 20) }, { state: 'RUNNING', startedAt: day(8, 20), endedAt: day(9) }];
  const events = [ev(day(8, 30), 100, { cycleSec: 24 })];
  const segs = orderSegments({ wo: wo(), from: day(8), to: day(9), events, spans, reasons: [{ from: day(8), to: day(8, 20), code: 'D1' }] });
  const s = segs[0];
  // vardiya parcasi 1 sa (3600 sn); D1 20 dk (1200 sn) disarida -> allotted 2400 sn; gozlenen/calisan sure DEGISMEZ
  assert.deepEqual([s.allottedSec, s.excludedSec, s.observedSec, s.runningSec], [2400, 1200, 3600, 2400]);
  const sum = summarize(segs);
  assert.equal(sum.efficiency, 1.25, '100 x 30 sn = 3000 sn kazanilan / 2400 sn (D1 disarida) ayrilan');
  assert.equal(sum.availability, 0.6667, 'A etkilenmedi: 40 dk calisti / 60 dk gozlendi (D1 gozlenenden cikarilmadi)');

  const reasonsiz = orderSegments({ wo: wo(), from: day(8), to: day(9), events, spans });
  assert.deepEqual([reasonsiz[0].allottedSec, reasonsiz[0].excludedSec], [3600, 0], 'reasons verilmezse disarida tutulan sure yok');

  const digerKod = orderSegments({ wo: wo(), from: day(8), to: day(9), events, spans, reasons: [{ from: day(8), to: day(8, 20), code: 'D4' }] });
  assert.deepEqual([digerKod[0].allottedSec, digerKod[0].excludedSec], [3600, 0], 'D1 disindaki kodlar verimlilikten disarida tutulmaz');
});

test('duraklatma (ara verme): orderSegments\'in `pauses\' parametresi de allottedSec/excludedSec\'i duser; D1 ile cakissa bile IKI KEZ dusulmez', () => {
  const spans = [{ state: 'RUNNING', startedAt: day(8), endedAt: day(9) }];
  const events = [ev(day(8, 10), 50), ev(day(8, 45), 10)];
  // acik duraklama (to:null): "now"a kadar sayilir
  const acik = orderSegments({ wo: wo(), from: day(8), to: day(9), events, spans, pauses: [{ from: day(8, 20), to: null }], now: day(8, 50) });
  assert.deepEqual([acik[0].allottedSec, acik[0].excludedSec], [3600 - 30 * 60, 30 * 60], 'day(8,20)den day(8,50)ye (now) kadar 30 dk disarida');

  // kapali duraklama + AYNI araligi kapsayan bir D1 - birlesince TEK kez dusulur (60 dk, 2x60 degil)
  const cakisan = orderSegments({
    wo: wo(), from: day(8), to: day(9), events, spans,
    pauses: [{ from: day(8, 20), to: day(8, 40) }], reasons: [{ from: day(8, 10), to: day(8, 30), code: 'D1' }],
  });
  assert.deepEqual([cakisan[0].allottedSec, cakisan[0].excludedSec], [3600 - 30 * 60, 30 * 60], 'birlesim 8:10-8:40 (30 dk), cakisan kisim IKI KEZ dusulmez');

  const yok = orderSegments({ wo: wo(), from: day(8), to: day(9), events, spans });
  assert.deepEqual([yok[0].allottedSec, yok[0].excludedSec], [3600, 0], 'pauses verilmezse disarida tutulan sure yok');
});

test('excludePauses: duraklama araligindaki olaylar cikar, sinir olayinin gapMs\'i buyur, acik duraklama "now"a kadar sayilir', () => {
  const es = [ev(1000, 1), ev(2000, 2), ev(5000, 3, { gapMs: 100 }), ev(6000, 4)];
  assert.deepEqual(excludePauses(es, [], 9999), es, 'duraklama yoksa dokunulmaz');
  const r = excludePauses(es, [{ from: 2500, to: 5500 }], 9999);
  assert.deepEqual(r.map((e) => e.qty), [1, 2, 4], '2500-5500 araligindaki olay (ts:5000, qty:3) cikti');
  assert.equal(r[2].gapMs, 3000, 'sinirdaki olayin (ts:6000) gapMs\'i duraklama suresiyle (3000 ms) buyudu (eskisi 0 kucuk kaldigi icin)');

  const acik = excludePauses(es, [{ from: 2500, to: null }], 5500);
  assert.deepEqual(acik.map((e) => e.qty), [1, 2, 4], 'acik duraklama "now"a (5500) kadar olaylari cikarir (ts:5000 cikti, ts:6000 - now\'dan sonra - etkilenmez)');
});

test('toplamlar SURE AGIRLIKLI: 10 sa %96 + 2 sa %50 -> %88,3; planlanan cevrimi olmayan verimlilige katilmaz ama sayilir', () => {
  const seg = (allottedSec, eff, o = {}) => ({ woNo: 'W', allottedSec, qty: 100, approxQty: 0, plannedSec: 30, earnedSec: allottedSec * eff, runningSec: allottedSec, observedSec: allottedSec, cycleN: 0, cycleSum: 0, grossKg: null, netKg: null, ...o });
  const t = summarize([seg(36000, 0.96), seg(7200, 0.5)]);
  assert.equal(t.efficiency, 0.8833);
  const eksik = summarize([seg(36000, 0.96), seg(7200, 0, { plannedSec: null, earnedSec: null })]);
  assert.deepEqual([eksik.efficiency, eksik.noPlanned, eksik.qty, eksik.allottedSec], [0.96, 1, 200, 43200], 'planlanan sure yok: oran disinda, adet ve sure toplanir');
  assert.equal(summarize([]).efficiency, null);
});

test('matris: atanmamis sure (vardiya - ayrilan); urun satiri: planlanan / olculen / gerceklesen cevrim ve %105 ustu icin oneri', () => {
  const segs = orderSegments({ wo: wo(), from: day(7), to: day(13), events: [ev(day(10), 600, { cycleSec: 20 })], spans: [] });
  const m = matrixRows(segs, { rangeFrom: day(0), rangeTo: day(0, 0, 0, 13) });
  assert.deepEqual([m[0].date, m[0].shiftId, m[0].allottedSec, m[0].shiftSec, m[0].unassignedSec], ['2026-10-12', 'gunduz', 21600, 43200, 21600]);

  const urun = productRows(segs)[0];
  assert.deepEqual([urun.stockCode, urun.plannedSec, urun.measuredCycleSec, urun.realizedSec, urun.efficiency], ['SR001.013', 30, 20, 36, 0.8333]);
  assert.equal(urun.suggestion, null, 'verimlilik %105 altinda: oneri yok');
  const hizli = orderSegments({ wo: wo(), from: day(7), to: day(13), events: [ev(day(10), 800, { cycleSec: 20 })], spans: [] });
  assert.deepEqual(productRows(hizli)[0].suggestion, { kind: 'planlanan-sure-fazla', plannedSec: 20 }, '800 x 30 / 21600 = %111: planlanan sure fazla temkinli olabilir');
  const az = orderSegments({ wo: wo(), from: day(7), to: day(7, 30), events: [ev(day(7, 10), 100, { cycleSec: 5 })], spans: [] });
  assert.equal(productRows(az)[0].suggestion, null, 'az sure/adetten oneri cikmaz');
});

test('urun x gun (cevrim karsilastirma): planlanan/olculen cevrim gun gun kirilir; farkli urun/gun ayri satir, tarihe ve stok koduna gore siralanir', () => {
  const s1 = orderSegments({ wo: wo(), from: day(7), to: day(13), events: [ev(day(10), 600, { cycleSec: 20 })], spans: [] });
  const s2 = orderSegments({
    wo: wo({ no: '2026000002', stockCode: 'NI002.001', productName: 'TEST2' }),
    from: day(7, 0, 0, 13), to: day(13, 0, 0, 13), events: [ev(day(10, 0, 0, 13), 300, { cycleSec: 40, machineId: 'CNC-01' })], spans: [],
  });
  const rows = productDayRows([...s1, ...s2]);
  assert.equal(rows.length, 2, 'iki ayri (tarih, stok kodu) cifti');
  assert.deepEqual(rows.map((r) => `${r.date}|${r.stockCode}`), ['2026-10-12|SR001.013', '2026-10-13|NI002.001'], 'tarih artan sirada');
  const r1 = rows.find((r) => r.stockCode === 'SR001.013');
  assert.deepEqual([r1.qty, r1.plannedSec, r1.measuredCycleSec, r1.productName], [600, 30, 20, 'TEST']);
  const r2 = rows.find((r) => r.stockCode === 'NI002.001');
  assert.deepEqual([r2.qty, r2.plannedSec, r2.measuredCycleSec, r2.productName], [300, 30, 40, 'TEST2']);

  const sameDay = orderSegments({
    wo: wo({ no: '2026000002', stockCode: 'NI002.001', productName: 'TEST2' }),
    from: day(7), to: day(13), events: [ev(day(11), 50, { cycleSec: 12 })], spans: [],
  });
  const both = productDayRows([...s1, ...sameDay]);
  assert.deepEqual(both.map((r) => r.stockCode), ['NI002.001', 'SR001.013'], 'ayni tarihte stok koduna gore alfabetik');
});

/** `applyExtraProcessCorrection` icin ham segment (orderSegments ciktisinin alt kumesi, dogrudan kurulur). */
const rawSeg = (stockCode, plannedSec, qty, allottedSec, o = {}) => ({
  stockCode, plannedSec, earnedSec: plannedSec == null ? null : qty * plannedSec, allottedSec, qty,
  cycleN: 0, cycleSum: 0, approxQty: 0, date: '2026-01-01', shiftId: 'gunduz', machineId: 'CNC-01', woNo: 'W1', productName: 'X',
  runningSec: allottedSec, observedSec: allottedSec, grossKg: null, netKg: null, excludedSec: 0, ...o,
});

test('ek islem duzeltmesi: isaretli + verimlilik %150 USTU ise planlanan sure YARIYA iner, SEGMENT YERINDE degisir', () => {
  const segs = [rawSeg('SR1', 150, 100, 6000)]; // 100*150/6000 = %250
  const corrected = applyExtraProcessCorrection(segs, new Set(['SR1']));
  assert.deepEqual([...corrected], ['SR1']);
  assert.deepEqual([segs[0].plannedSec, segs[0].earnedSec], [75, 7500], 'planlanan/2, kazanilan yeniden hesaplandi');
  assert.equal(summarize(segs).efficiency, 1.25, '7500/6000: duzeltme sonrasi makul');
});

test('ek islem duzeltmesi: isaretli AMA verimlilik %150 ve ALTINDA ise DOKUNULMAZ (sinirda dahil)', () => {
  const sinirda = [rawSeg('SR1', 150, 100, 10000)]; // efficiency tam 1.5 -> esik "ustu" degil, duzeltme YOK
  assert.deepEqual([...applyExtraProcessCorrection(sinirda, new Set(['SR1']))], []);
  assert.equal(sinirda[0].plannedSec, 150, 'sinirdaki deger degismedi');

  const makul = [rawSeg('SR1', 150, 100, 12000)]; // %125
  assert.deepEqual([...applyExtraProcessCorrection(makul, new Set(['SR1']))], []);
  assert.equal(makul[0].plannedSec, 150);
});

test('ek islem duzeltmesi: ISARETLI OLMAYAN urun, verimlilik ne kadar absurd olursa olsun DOKUNULMAZ', () => {
  const segs = [rawSeg('SR1', 150, 100, 1000)]; // %1500 - asiri absurd ama bu kod hic isaretli degil
  assert.deepEqual([...applyExtraProcessCorrection(segs, new Set(['BASKA-KOD']))], []);
  assert.equal(segs[0].plannedSec, 150);
  assert.deepEqual([...applyExtraProcessCorrection(segs, new Set())], [], 'bos kume');
  assert.deepEqual([...applyExtraProcessCorrection(segs, null)], [], 'kume verilmezse patlamaz, hicbir sey degismez');
  assert.equal(segs[0].plannedSec, 150);
});

test('ek islem duzeltmesi: BIRDEN COK segment TOPLAM verimliliGe gore tek karar verir, ikisi de duzelir', () => {
  // SR1: segment A tek basina makul (%100), segment B tek basina asiri (%400); toplam: (100*30+400*30)/(3000+300)=15000/3300=%454 -> duzelir, HER IKI segment de
  const a = rawSeg('SR1', 30, 100, 3000); // %100
  const b = rawSeg('SR1', 30, 400, 300); // %4000
  const segs = [a, b];
  const corrected = applyExtraProcessCorrection(segs, new Set(['SR1']));
  assert.deepEqual([...corrected], ['SR1']);
  assert.deepEqual([a.plannedSec, b.plannedSec], [15, 15], 'TOPLAM esigi astigi icin HER IKI segment de yariya indi');
  assert.deepEqual([a.earnedSec, b.earnedSec], [1500, 6000]);
});

test('ek islem duzeltmesi: planlanan suresi OLMAYAN (null) segmentler hesaba KATILMAZ ve degistirilmez', () => {
  const bilinen = rawSeg('SR1', 150, 100, 6000); // tek basina %250, duzelecek
  const bilinmeyen = rawSeg('SR1', null, 50, 1000, { earnedSec: null });
  const segs = [bilinen, bilinmeyen];
  applyExtraProcessCorrection(segs, new Set(['SR1']));
  assert.equal(bilinen.plannedSec, 75, 'bilinen segment duzeldi');
  assert.deepEqual([bilinmeyen.plannedSec, bilinmeyen.earnedSec], [null, null], 'planlanan suresi olmayan segmente dokunulmadi');
});

test('ek islem duzeltmesi: PERFORMANS (P) metrigini de duzeltir, cunku plannedSec ikisinde de PAYLASILIR', () => {
  // cevrim sayaci: olculen cevrim 50 sn (cycleSum/cycleN); planlanan 150 sn -> duzeltmeden once P = 150/50 = 3 (de absurd)
  const segs = [rawSeg('SR1', 150, 100, 6000, { cycleN: 10, cycleSum: 500 })];
  const once = summarize(segs);
  assert.equal(once.performance, 3, 'duzeltmeden once performans da sisik');
  applyExtraProcessCorrection(segs, new Set(['SR1']));
  const sonra = summarize(segs);
  assert.equal(sonra.performance, 1.5, 'planlanan 150->75, 75/50=1.5: performans da tutarli sekilde duzeldi');
});

/* -------------------------------------------------------------- planlama */

/** A: SR001.013 07-15 (8 sa, 1000 adet). B: Nİ002.001 15-21 (vardiya sinirini asar; 100 + 60 adet). */
function uretim(p, st) {
  st.events.push(ev(day(10), 1000, { cycleSec: 24 }), ev(day(16), 100, { cycleSec: 40 }), ev(day(20), 60, { cycleSec: 40 }));
  const a = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 2000, machineId: 'CNC-01' }, { now: NOW });
  p.startWorkOrder(a.no, { startAt: day(7) }, { now: NOW });
  p.finishWorkOrder(a.no, { endAt: day(15) }, { now: NOW });
  const b = p.createWorkOrder({ stockCode: 'Nİ002.001', targetQty: 200, machineId: 'CNC-01' }, { now: NOW });
  p.startWorkOrder(b.no, { startAt: day(15) }, { now: NOW });
  p.finishWorkOrder(b.no, { endAt: day(21) }, { now: NOW });
  return { a, b };
}

test('verimlilik raporu: is emri x vardiya, tezgah x vardiya matrisi, gun, tezgah, urun; tum tezgahlar listelenir', () => {
  const { p, st } = kur();
  uretim(p, st);
  const r = p.efficiencyReport({ from: '2026-10-12', to: '2026-10-12', now: NOW });
  assert.deepEqual([r.from, r.to, r.machine], ['2026-10-12', '2026-10-12', null]);
  assert.equal(r.segments.length, 3, 'A (gunduz) + B (gunduz + gece)');
  assert.equal(r.totals.qty, 1160);
  assert.equal(r.totals.days, 1);
  assert.equal(r.totals.avgDailyQty, 1160);
  assert.equal(r.totals.allottedSec, 28800 + 14400 + 7200);

  const gunduz = r.matrix.find((x) => x.shiftId === 'gunduz');
  assert.deepEqual([gunduz.machineId, gunduz.qty, gunduz.allottedSec, gunduz.efficiency, gunduz.unassignedSec], ['CNC-01', 1100, 43200, 0.7292, 0], '(27000 + 4500) / 43200: sure agirlikli');
  assert.equal(gunduz.availability, 0.9167, '(7 + 4) saat calisti / 12 saat olculen');
  const gece = r.matrix.find((x) => x.shiftId === 'gece');
  assert.deepEqual([gece.allottedSec, gece.efficiency, gece.unassignedSec], [7200, 0.375, 10800], 'aralik gece yarisinda biter: 19-24 = 5 sa vardiya, 2 sa atanmis');

  assert.deepEqual(r.machines.map((m) => [m.machineId, m.qty, m.allottedSec]), [['CNC-01', 1160, 50400], ['CNC-03', 0, 0]], 'is emri olmayan tezgah da listede');
  assert.equal(r.machines[1].efficiency, null, 'hic atanmamis tezgahin verimliligi bilinmez (0 degil)');
  assert.deepEqual(r.days.map((d) => [d.date, d.qty, d.shifts.gunduz.qty, d.shifts.gece.qty]), [['2026-10-12', 1160, 1100, 60]]);
  assert.deepEqual(r.products.map((x) => [x.stockCode, x.qty, x.plannedSec, x.measuredCycleSec]), [['SR001.013', 1000, 27, 24], ['Nİ002.001', 160, 45, 40]]);
  assert.equal(r.totals.grossKg, Math.round((1000 * 0.039 + 160 * 0.1065) * 1000) / 1000);
  assert.equal(p.efficiencyReport({ from: '2026-10-12', to: '2026-10-12', machine: 'CNC-03', now: NOW }).totals.qty, 0);
  assert.throws(() => p.efficiencyReport({ machine: 'CNC-99', now: NOW }), /Bilinmeyen tezgah/);
});

test('verimlilik raporu: stockCode verilince urun bazli ekran icin totals/matrix/days/machines/segments/atRisk O URUNE filtrelenir, "products" HER ZAMAN tum urunler', () => {
  const { p, st } = kur();
  uretim(p, st);
  const all = p.efficiencyReport({ from: '2026-10-12', to: '2026-10-12', now: NOW });
  const r = p.efficiencyReport({ from: '2026-10-12', to: '2026-10-12', stockCode: 'SR001.013', now: NOW });
  assert.deepEqual([r.stockCode, r.productName], ['SR001.013', 'TEST SOMUN A']);
  assert.equal(r.totals.qty, 1000, 'yalniz SR001.013 (Nİ002.001in 160 adedi disarida)');
  assert.equal(r.segments.length, 1, '3 segmentten yalniz SR001.013e ait olan (A, gunduz)');
  assert.ok(r.segments.every((x) => x.stockCode === 'SR001.013'));
  assert.deepEqual(r.products, all.products, '"products" FILTRELENMEMIS - urun secici icin HER ZAMAN tum urunler');
  assert.ok(r.matrix.length < all.matrix.length, 'matris de filtrelenmis segmentlerden kurulur - Nİ002.001in GECE satiri artik yok');
  assert.ok(r.matrix.every((x) => x.products.includes('SR001.013') && x.products.length === 1), 'kalan her matris satirinda yalniz bu urun gorunur');
  assert.equal(r.days.length, 1);
  assert.equal(r.days[0].qty, 1000, 'gun bazinda da yalniz bu urun');
  assert.equal(r.machines.find((m) => m.machineId === 'CNC-01').qty, 1000);

  const bos = p.efficiencyReport({ from: '2026-10-12', to: '2026-10-12', stockCode: 'HICOLMAYANKOD', now: NOW });
  assert.deepEqual([bos.totals.qty, bos.segments.length, bos.stockCode], [0, 0, 'HICOLMAYANKOD'], 'eslesen segment yoksa bos (hatali degil, ilgili urun henuz uretilmemis demek');
  assert.deepEqual(bos.products, all.products, 'bos sonucta da urun secici icin tam liste gelir');
});

test('verimlilik CSV: stockCode query parametresi efficiencyCsv\'ye de gecer (gunluk gorunum tek urune daralir)', () => {
  const { p, st } = kur();
  uretim(p, st);
  const { text } = p.efficiencyCsv({ from: '2026-10-12', to: '2026-10-12', stockCode: 'SR001.013' }, 'gunluk');
  assert.ok(text.includes('SR001.013'));
  assert.ok(!text.includes('Nİ002.001'), 'diger urunun satiri CSVde yok');
});

test('cevrim karsilastirma raporu: stockCodes bos ise TUM urunler (gun-bazli secim icin kaynak) ama gun kirilimi hesaplanmaz; stockCodes verilince ikisi de o urunlere daralir', () => {
  const { p, st } = kur();
  uretim(p, st);
  const all = p.cycleCompareReport({ from: '2026-10-12', to: '2026-10-12', now: NOW });
  assert.deepEqual(all.stockCodes, []);
  assert.equal(all.products.length, 2, 'SR001.013 + Nİ002.001');
  assert.deepEqual(all.days, [], 'urun secilmeden gun kirilimi BOSUNA hesaplanmaz');

  const r = p.cycleCompareReport({ from: '2026-10-12', to: '2026-10-12', stockCodes: ['SR001.013'], now: NOW });
  assert.deepEqual(r.stockCodes, ['SR001.013']);
  assert.deepEqual(r.products.map((x) => x.stockCode), ['SR001.013']);
  assert.ok(r.days.length > 0 && r.days.every((d) => d.stockCode === 'SR001.013'));

  const iki = p.cycleCompareReport({ from: '2026-10-12', to: '2026-10-12', stockCodes: ['SR001.013', ' Nİ002.001 ', ''], now: NOW });
  assert.deepEqual(new Set(iki.stockCodes), new Set(['SR001.013', 'Nİ002.001']), 'bosluklar kirpilir, bos deger atilir');
  assert.equal(iki.products.length, 2);

  const bos = p.cycleCompareReport({ from: '2026-10-12', to: '2026-10-12', stockCodes: ['HICOLMAYANKOD'], now: NOW });
  assert.deepEqual([bos.products, bos.days], [[], []], 'eslesen urun yoksa bos (hatali degil)');
});

test('cevrim karsilastirma CSV: urun ve gun gorunumu, Excel uyumlu (BOM, sep=;, ondalik virgul), fark (sn) ve fark (%) dogru isaretli', () => {
  const { p, st } = kur();
  uretim(p, st);
  const u = p.cycleCompareCsv({ from: '2026-10-12', to: '2026-10-12' }, 'urun');
  assert.equal(u.filename, 'cevrim-karsilastirma-urun-2026-10-12_2026-10-12.csv');
  const ulines = u.text.split('\r\n');
  assert.equal(ulines[0], '﻿sep=;');
  assert.match(ulines[1], /^Stok kodu;Ürün;Adet;Planlanan çevrim \(sn\);Ölçülen çevrim \(sn\);Fark \(sn\);Fark \(%\)/);
  assert.match(ulines.find((l) => l.startsWith('SR001.013')), /^SR001\.013;TEST SOMUN A;1000;27;24;-3;-11,1/, 'olculen (24) planlanandan (27) kisa: fark negatif');

  const g = p.cycleCompareCsv({ from: '2026-10-12', to: '2026-10-12', stockCodes: ['SR001.013'] }, 'gun');
  assert.equal(g.filename, 'cevrim-karsilastirma-gun-2026-10-12_2026-10-12.csv');
  assert.match(g.text.split('\r\n')[1], /^Tarih;Stok kodu;Ürün;Adet;Planlanan çevrim \(sn\);Ölçülen çevrim \(sn\);Fark \(sn\);Fark \(%\)/);
  assert.match(g.text, /2026-10-12;SR001\.013;TEST SOMUN A;1000;27;24;-3;-11,1/);
});

test('verimlilik raporu: "Urun degisikligi" (D1) durusu allottedSec\'ten cikarilir ve uyari verilir; baska kod etkilemez', () => {
  const { p, st } = kur();
  uretim(p, st);
  const once = p.efficiencyReport({ from: '2026-10-12', to: '2026-10-12', now: NOW });
  assert.equal(once.totals.excludedSec, 0);
  p.addDowntimeReason({ machineId: 'CNC-01', from: day(14), to: day(14, 30), code: 'D1' }, { now: NOW });
  const r = p.efficiencyReport({ from: '2026-10-12', to: '2026-10-12', now: NOW });
  assert.equal(r.totals.allottedSec, once.totals.allottedSec - 1800, 'D1 suresi (30 dk) ayrilan sureden cikarildi');
  assert.equal(r.totals.excludedSec, 1800);
  assert.match(r.warnings.join('|'), /Ürün değişikliği/);

  p.addDowntimeReason({ machineId: 'CNC-01', from: day(14, 30), to: day(14, 40), code: 'D4' }, { now: NOW });
  const r2 = p.efficiencyReport({ from: '2026-10-12', to: '2026-10-12', now: NOW });
  assert.equal(r2.totals.excludedSec, 1800, 'D4 verimlilikten disarida tutmaya katilmaz');
});

test('verimlilik raporu: suren iş emri simdiye kadar, uretimdeyken iptal edilen dahil, planlanan cevrimi olmayan uyarilir, aralik disi is emri girmez', () => {
  const { p, st } = kur();
  const w = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 100, machineId: 'CNC-01' }, { now: NOW });
  p.startWorkOrder(w.no, { startAt: day(6, 0, 0, 13) }, { now: NOW });
  st.events.push(ev(day(7, 0, 0, 13), 40));
  const r = p.efficiencyReport({ from: '2026-10-13', to: '2026-10-13', now: NOW });
  assert.deepEqual([r.totals.qty, r.totals.allottedSec], [40, 7200], 'simdi (08:00) - baslangic (06:00)');
  assert.equal(p.efficiencyReport({ from: '2026-10-11', to: '2026-10-11', now: NOW }).totals.qty, 0, 'baska gunun raporunda yok');

  const iptal = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 10, machineId: 'CNC-03' }, { now: NOW });
  p.startWorkOrder(iptal.no, { startAt: day(5, 0, 0, 13) }, { now: NOW });
  st.events.push(ev(day(5, 30, 0, 13), 7, { machineId: 'CNC-03' }));
  p.cancelWorkOrder(iptal.no, { reason: 'musteri vazgecti', now: day(6, 0, 0, 13) });
  assert.equal(p.efficiencyReport({ from: '2026-10-13', to: '2026-10-13', now: NOW }).totals.qty, 47, 'iptal edilene kadar uretilen adet gercek');

  const plansiz = p.createWorkOrder({ stockCode: 'Nİ002.001', targetQty: 10, machineId: 'CNC-03', plannedSec: 30 }, { now: NOW });
  p.db.updateWorkOrder(plansiz.no, { planned_sec: null }, { now: NOW });
  p.startWorkOrder(plansiz.no, { startAt: day(6, 30, 0, 13) }, { now: NOW });
  st.events.push(ev(day(7, 30, 0, 13), 5, { machineId: 'CNC-03' }));
  const r2 = p.efficiencyReport({ from: '2026-10-13', to: '2026-10-13', now: NOW });
  assert.match(r2.warnings.join('|'), /planlanan çevrim yok/);
  assert.equal(r2.totals.noPlanned, 2, 'segment sayisi: pencere gece ve gunduz vardiyasina bolunur');
});

test('duraklatma (ara verme): verimlilik raporunda duraklatilan is emri ile o arada tezgahi kullanan is emrinin adedi/suresi CIFT SAYILMAZ', () => {
  const { p, st } = kur();
  const t0 = day(8, 0, 0, 13);
  const a = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 30000, machineId: 'CNC-01' }, { now: t0 });
  p.startWorkOrder(a.no, { startAt: t0 }, { now: t0 });
  st.events.push(ev(day(8, 15, 0, 13), 50));

  const t1 = day(8, 30, 0, 13);
  p.pauseWorkOrder(a.no, { note: 'acil siparis' }, { now: t1 });
  const b = p.createWorkOrder({ stockCode: 'Nİ002.001', targetQty: 300, machineId: 'CNC-01' }, { now: t1 });
  p.startWorkOrder(b.no, { startAt: t1 }, { now: t1 });
  st.events.push(ev(day(8, 45, 0, 13), 10)); // ACIL isin uretimi - A'nin duraklama araliginda

  const t2 = day(9, 0, 0, 13);
  p.finishWorkOrder(b.no, { endAt: t2 }, { now: t2 });
  p.resumeWorkOrder(a.no, {}, { now: t2 });
  st.events.push(ev(day(9, 15, 0, 13), 20)); // A devam edince kendi uretimi

  const NOW2 = day(9, 30, 0, 13);
  const r = p.efficiencyReport({ from: '2026-10-13', to: '2026-10-13', now: NOW2 });
  assert.equal(r.totals.qty, 80, 'toplam gercek uretim: 50 (A) + 10 (acil B) + 20 (A) = 80, cift sayilmadi');

  const segA = r.segments.filter((x) => x.woNo === a.no);
  const segB = r.segments.filter((x) => x.woNo === b.no);
  assert.equal(segA.length, 1);
  assert.equal(segB.length, 1);
  assert.deepEqual([segA[0].qty, segB[0].qty], [70, 10], 'acil isin 10 adedi A\'ya SAYILMADI (excludePauses events\'ten de cikarir)');
  // A'nin penceresi t0->NOW2 (90 dk); B'nin calistigi 30 dk (t1->t2) A'dan DUSER -> allotted 60 dk; B'ninki 30 dk;
  // toplam 90 dk = t0->NOW2'nin tamami: ne bosluk var ne cift sayim.
  assert.deepEqual([segA[0].allottedSec, segB[0].allottedSec], [60 * 60, 30 * 60]);
  assert.equal(segA[0].allottedSec + segB[0].allottedSec, (NOW2 - t0) / 1000);
});

test('entegrasyon: kart basarken "Ek işlem var mı? Var" işaretlenince ÜRÜN KARTINA KALICI yazılır; sonraki verimlilik raporu TÜM segmentlerini düzeltir', () => {
  const { p, st } = kur();
  const w = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 1000, machineId: 'CNC-01', plannedSec: 150 }, { now: NOW });
  p.startWorkOrder(w.no, { startAt: day(7, 0, 0, 13) }, { now: NOW });
  st.events.push(ev(day(7, 30, 0, 13), 100, { cycleSec: 65 })); // 100 x 150 sn / 3600 sn (07-08) = %417: absurd
  assert.equal(p.getProduct('SR001.013').hasExtraProcess, false, 'baslangicta isaretli degil');

  const onceki = p.efficiencyReport({ from: '2026-10-13', to: '2026-10-13', now: NOW });
  assert.ok(onceki.totals.efficiency > ABSURD_EFFICIENCY, 'duzeltmeden once gercek disi yuksek (kontrol icin)');
  assert.deepEqual([onceki.products[0].extraProcessCorrected, onceki.warnings.some((w2) => /ek işlemli üründe/.test(w2))], [false, false]);

  p.issueCard(w.no, { person: 'Ayşe', hasExtraProcess: true }, { now: day(7, 45, 0, 13) });
  assert.equal(p.getProduct('SR001.013').hasExtraProcess, true, 'urun kartina KALICI yazildi (box_qty ogrenmesiyle AYNI desen)');

  const r = p.efficiencyReport({ from: '2026-10-13', to: '2026-10-13', now: NOW });
  const urun = r.products.find((x) => x.stockCode === 'SR001.013');
  assert.equal(urun.extraProcessCorrected, true);
  assert.equal(urun.plannedSec, 75, 'planlanan sure 150 -> 75');
  assert.ok(r.totals.efficiency < onceki.totals.efficiency, 'verimlilik duzeltmeyle dustu (hala yuksek olabilir, yalnizca daha az absurd)');
  assert.match(r.warnings.join('|'), /1 ek işlemli üründe verimlilik absürt yüksek çıktığı için planlanan süre\/2/);

  // "hayir" (ya da hic gonderilmemesi) ONCEDEN YAZILMIS isareti SILMEZ (pozitif sinyal, sticky)
  p.issueCard(w.no, { person: 'Ayşe' }, { now: day(7, 50, 0, 13) });
  assert.equal(p.getProduct('SR001.013').hasExtraProcess, true, '"hayir" onceki isareti silmez');
});

/* ---------------------------------------------------------------- duruslar */

test('durus raporu: neden dakikalari (kod x gun x tezgah), nedeni belirsiz kalan, kapsama; gece vardiyasi onceki uretim gunune yazilir', () => {
  const { p } = kur();
  p.addDowntimeReason({ machineId: 'CNC-01', from: day(14), to: day(14, 40), code: 'D4', person: 'Ayşe' }, { now: NOW });
  const r = p.downtimeReport({ from: '2026-10-12', to: '2026-10-13', now: NOW });
  assert.deepEqual(r.codes.map((c) => [c.code, c.name, c.minutes]), [['D4', 'Çubuk değişimi', 40]]);
  const c1 = r.machines.find((m) => m.machineId === 'CNC-01');
  assert.deepEqual([c1.stopMin, c1.reasonMin, c1.unknownMin, c1.coverage], [120, 40, 80, 0.333], 'olculen: 60 + 60 dk; neden atanan 40; belirsiz 80');
  assert.deepEqual(r.totals, { stopMin: 120, reasonMin: 40, unknownMin: 80, coverage: 0.333 });
  // 23:30-00:30 duruşu: gece vardiyasi 12'sinde baslar -> iki parca da 2026-10-12 gunune yazilir
  assert.deepEqual(r.unknown.map((x) => [x.date, x.machineId, x.minutes]), [['2026-10-12', 'CNC-01', 80]], '14:00 duruşunun 20 dk kalanı + gece duruşu 60 dk');

  p.addDowntimeReason({ machineId: 'CNC-01', from: day(23, 30), to: day(0, 30, 0, 13), code: 'D1' }, { now: NOW });
  const r2 = p.downtimeReport({ from: '2026-10-12', to: '2026-10-13', now: NOW });
  assert.deepEqual(r2.rows.map((x) => [x.date, x.code, x.minutes]), [['2026-10-12', 'D1', 60], ['2026-10-12', 'D4', 40]]);
  assert.deepEqual(r2.totals, { stopMin: 120, reasonMin: 100, unknownMin: 20, coverage: 0.833 });

  assert.equal(p.downtimeReport({ from: '2026-10-12', to: '2026-10-12', machine: 'CNC-03', now: NOW }).totals.stopMin, 0);
  assert.deepEqual(p.downtimeReport({ from: '2026-10-12', to: '2026-10-12', machine: 'CNC-03', now: NOW }).machines.map((m) => m.coverage), [null], 'duruş yoksa kapsama bilinmez');
});

test('CSV: Excel uyumlu (BOM, sep=;, ondalik virgul); gunluk, matris, urun, tezgah, durus, kod x gun', () => {
  const { p, st } = kur();
  uretim(p, st);
  p.addDowntimeReason({ machineId: 'CNC-01', from: day(14), to: day(14, 40), code: 'D4' }, { now: NOW });
  const q = { from: '2026-10-12', to: '2026-10-12', now: NOW };

  const g = p.efficiencyCsv(q, 'gunluk');
  assert.equal(g.filename, 'uretim-karti-gunluk-2026-10-12_2026-10-12.csv');
  const lines = g.text.split('\r\n');
  assert.equal(lines[0], '﻿sep=;');
  assert.match(lines[1], /^Tarih;Vardiya;Tezgah;İş emri;Stok kodu;Ürün;Ayrılan süre \(sn\);Planlanan çevrim \(sn\);Hedef adet;Adet;Verimlilik \(%\)/);
  assert.match(lines.find((l) => l.includes('SR001.013')), /;28800;27;1067;1000;93,8;/, 'hedef 28800/27 = 1067, verimlilik %93,8 (ondalik virgul)');

  assert.match(p.efficiencyCsv(q, 'matris').text, /Tarih;Vardiya;Tezgah;Ürünler;Ayrılan süre \(sa\);Atanmamış süre \(sa\);Adet;Verimlilik \(%\)/);
  assert.match(p.efficiencyCsv(q, 'urun').text, /Stok kodu;Ürün;Ayrılan süre \(sa\);Adet;Planlanan çevrim \(sn\);Ölçülen çevrim \(sn\)/);
  assert.match(p.efficiencyCsv(q, 'tezgah').text, /CNC-03;0;0;;;;0;0;0/, 'atanmamis tezgah: bos oranlar, 0 kg');

  const d = p.efficiencyCsv({ ...q, to: '2026-10-13' }, 'durus');
  assert.equal(d.filename, 'durus-2026-10-12_2026-10-13.csv');
  assert.match(d.text, /2026-10-12;CNC-01;D4;Çubuk değişimi;degisim;D;40/);
  assert.match(d.text, /2026-10-12;CNC-01;—;Nedeni belirsiz \(ölçülmüş duruş\);;;80/);
  const kg = p.efficiencyCsv({ ...q, to: '2026-10-13' }, 'durus-kod-gun');
  assert.match(kg.text, /Kod;Duruş nedeni;2026-10-12;Toplam/);
  assert.match(kg.text, /D4;Çubuk değişimi;40;40/);
});

test('HTTP: verimlilik ve durus raporu (json ve csv), gecersiz tarih 400, bilinmeyen gorunum varsayilana duser', async () => {
  const { p, st } = kur();
  uretim(p, st);
  const routes = createPlanningRoutes({ planning: p });
  const srv = http.createServer(async (req, res) => {
    if (!(await routes(req, res, new URL(req.url, 'http://x')))) res.writeHead(404).end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const j = async (yol) => {
    const r = await fetch(base + yol);
    return { status: r.status, json: await r.json().catch(() => null), headers: r.headers };
  };
  try {
    const gecmis = '?from=2020-01-01&to=2020-01-02';
    const e = await j(`/api/planning/efficiency${gecmis}`);
    assert.equal(e.status, 200);
    assert.deepEqual([e.json.totals.qty, e.json.machines.length], [0, 2], 'gercek saatle calisir: eski aralikta bos');

    const u = await j('/api/planning/efficiency?from=2026-10-12&to=2026-10-12&stockCode=SR001.013');
    assert.deepEqual([u.json.stockCode, u.json.totals.qty], ['SR001.013', 1000], 'stockCode query parametresi rotadan gecer');
    assert.equal((await j('/api/planning/efficiency?from=abc')).status, 400);
    assert.equal((await j('/api/planning/efficiency?machine=CNC-99')).status, 400);
    assert.equal((await j(`/api/planning/downtime-report${gecmis}`)).json.totals.stopMin, 0);

    const csv = await fetch(`${base}/api/planning/efficiency.csv${gecmis}&view=bozuk`);
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('content-type'), /text\/csv/);
    assert.match(csv.headers.get('content-disposition'), /uretim-karti-gunluk-2020-01-01_2020-01-02\.csv/, 'bilinmeyen gorunum gunluk olur');
    const d = await fetch(`${base}/api/planning/downtime-report.csv${gecmis}&view=durus-kod-gun`);
    assert.match(d.headers.get('content-disposition'), /durus-kod-gun-2020-01-01_2020-01-02\.csv/);

    const cc = await j('/api/planning/cycle-compare?from=2026-10-12&to=2026-10-12&stockCodes=SR001.013,Nİ002.001');
    assert.deepEqual(new Set(cc.json.stockCodes), new Set(['SR001.013', 'Nİ002.001']), 'virgulle ayrilmis liste rotadan gecer');
    assert.equal(cc.json.products.length, 2);
    assert.equal((await j('/api/planning/cycle-compare?from=abc')).status, 400, 'ayni #dayRange dogrulamasi gecerli');
    const ccCsv = await fetch(`${base}/api/planning/cycle-compare.csv${gecmis}&view=gun`);
    assert.equal(ccCsv.status, 200);
    // UTF-16LE + BOM (2026-12-11, bkz. routes.js#sendCsvUtf16): Excel'in CSV'yi cift tiklayip acarken UTF-8 BOM'u
    // guvenilir tanimamasi yuzunden bulunan gercek bir mojibake'in duzeltmesi. `.text()` HER ZAMAN UTF-8 cozer
    // (Fetch spesifikasyonu), bu yuzden ham baytlar elle UTF-16LE'ye cevrilir.
    assert.equal(ccCsv.headers.get('content-type'), 'text/csv; charset=utf-16le');
    assert.match(ccCsv.headers.get('content-disposition'), /cevrim-karsilastirma-gun-2020-01-01_2020-01-02\.csv/);
    assert.match(Buffer.from(await ccCsv.arrayBuffer()).toString('utf16le'), /^﻿sep=;/, 'UTF-16LE BOM + sep=;');
  } finally {
    await new Promise((r) => srv.close(r));
    p.close();
  }
});
