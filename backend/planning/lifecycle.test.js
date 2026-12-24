/**
 * Is emri yasam dongusu ve telemetri baglantisi (planlama C asamasi): planlandi -> uretimde -> bitti (+ iptal), gerceklesen adet
 * (baslat-bitir penceresi, vardiya kirilimi, program capraz denetimi), donmus sonuc, cakisma denetimi, eski veritabani gecisi, HTTP.
 * TUM veriler ve telemetri olaylari sentetiktir (sahte productionEvents / liveMachine).
 *
 * Calistirma:  npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Planning } from './planning.js';
import { createPlanningRoutes } from './routes.js';
import { computeProgress } from './progress.js';
import { programKey } from './program-map.js';

const day = (h, m = 0, s = 0, d = 12) => new Date(2026, 9, d, h, m, s).getTime();
const NOW = day(10);
const MAKINELER = [{ id: 'CNC-01', name: 'Torna 1' }, { id: 'CNC-03', name: 'Torna 3' }];

const ISEMRI = [
  'ÜRETİM EMRİ NO;TARİH;MAMÜL ADI;ALEN KOD;MÜŞTERİ KODU;MAKİNA NO;ADET;HAMMADDE;ALTERNATİF HM;ÜRETİM SN;HM TOPLAM;BRÜT GR;NET GR',
  '2026000001;02.01.2026;TEST SOMUN A;SR001.013;100000013;CNC;3500;HM614.YU23.00;;27;62,65;0,039;0,0078',
  '2026000002;05.01.2026;TEST NİPEL;Nİ002.001;600000000001;CNC;500;HM617.YU18.00;;45;53;0,1065;0,036',
  '',
].join('\r\n');

/** @returns {{p: Planning, st: {events: object[], live: Map<string, object>}}} */
function kur() {
  const st = { events: [], live: new Map() };
  const p = new Planning({
    dbFile: ':memory:',
    listMachines: () => MAKINELER,
    productionEvents: (machineId, from, to) => st.events.filter((e) => e.machineId === machineId && e.ts >= from && e.ts <= to).map(({ machineId: _m, ...e }) => e),
    liveMachine: (id) => st.live.get(id) ?? null,
  });
  p.importCsv(Buffer.from(ISEMRI, 'utf8'));
  p.mapProgram('140100187', 'SR001.013');
  p.mapProgram('O555', 'Nİ002.001');
  return { p, st };
}
const ev = (ts, qty = 1, o = {}) => ({ machineId: 'CNC-01', ts, program: '140100187', qty, partTotal: null, cycleSec: 24, gapMs: 0, suspect: false, ...o });
const yeni = (p, o = {}) => p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 20, machineId: 'CNC-01', ...o }, { now: NOW });
const canli = (state = 'RUNNING', o = {}) => ({ connected: true, state, program: '140100187', partTotal: 5000, ...o });

/* ------------------------------------------------- gerceklesen uretim (saf islev) */

test('ilerleme: adet, vardiya kirilimi, olculen sure, program capraz denetimi, supheli ve kopukluk, tahmin', () => {
  const programMap = new Map([
    [programKey('140100187'), { codeKey: 'SR001.013', stockCode: 'SR001.013' }],
    [programKey('O555'), { codeKey: 'NI002.001', stockCode: 'Nİ002.001' }],
  ]);
  const events = [
    ev(day(18, 56), 1, { cycleSec: 24 }), ev(day(18, 57), 1, { cycleSec: 24 }), ev(day(18, 58), 1, { cycleSec: 26 }), ev(day(18, 59), 1, { cycleSec: 22 }),
    ev(day(19, 0), 1, { cycleSec: 24 }), ev(day(19, 1), 1, { cycleSec: 24, program: 'O555' }), ev(day(19, 2), 1, { cycleSec: null, program: 'X999' }),
    ev(day(19, 3), 2, { cycleSec: null, gapMs: 90_000 }), ev(day(19, 4), 500, { suspect: true }),
  ];
  const now = day(19, 5);
  const r = computeProgress({
    wo: { codeKey: 'SR001.013', targetQty: 20, plannedSec: 27, dueDate: null }, events, programMap, hasMapping: true,
    from: day(18, 50), to: now, open: true, now, live: { connected: true, state: 'RUNNING', program: '140100187' },
  });
  assert.equal(r.produced, 9, 'supheli sayac sicramasi (500) sayilmaz');
  assert.equal(r.approxQty, 2);
  assert.deepEqual([r.suspectEvents, r.suspectQty], [1, 500]);
  assert.deepEqual(r.shifts.map((s) => [s.shiftId, s.qty]), [['gunduz', 4], ['gece', 5]], '19:00 geceye gecer');
  assert.equal(r.remaining, 11);
  assert.equal(r.pct, 45);
  assert.deepEqual(r.cycle, { plannedSec: 27, measuredAvgSec: 24, measuredN: 6, intervalSec: 60 }, 'kopukluktan sonra sayilan olay parcalar arasi sureye girmez');
  assert.deepEqual(r.programs.map((p) => [p.program, p.qty, p.status]), [['140100187', 7, 'esli'], ['O555', 1, 'baska-urun'], ['X999', 1, 'esli-degil']]);
  assert.equal(r.programs[1].stockCode, 'Nİ002.001');
  const metin = r.warnings.map((w) => w.text).join('|');
  assert.match(metin, /başka ürüne eşli programdan/);
  assert.match(metin, /eşlenmemiş programdan/);
  assert.match(metin, /sayaç sıçraması/);
  assert.match(metin, /veri kopukluğundan sonra/);
  assert.deepEqual(r.eta, { ms: now + 11 * 60_000, basis: 'aralik', lateRisk: false });
  assert.equal(r.overdue, false, 'termin yok: ne riskli ne gecti');
  assert.equal(r.live.programStatus, 'esli');

  // termin COKTAN gecmisse "gecti" (daha agir, kirmizi) - artik ayrica "riskli" (turuncu) sayilmaz, ikisi birbirini dislar
  const gec = computeProgress({
    wo: { codeKey: 'SR001.013', targetQty: 20, plannedSec: 27, dueDate: day(0, 0, 0, 11) }, events, programMap, hasMapping: true, from: day(18, 50), to: now, open: true, now,
  });
  assert.equal(gec.overdue, true);
  assert.equal(gec.eta.lateRisk, false, '"gecti" iken ayrica riskli isaretlenmez');
  const hizsiz = computeProgress({ wo: { codeKey: 'SR001.013', targetQty: 20, plannedSec: 27, dueDate: null }, events: [], programMap, hasMapping: true, from: now, to: now, open: true, now });
  assert.deepEqual(hizsiz.eta, { ms: now + 20 * 27_000, basis: 'plan', lateRisk: false });
  assert.equal(hizsiz.produced, 0);
});

test('tahmini bitis: "riskli" (turuncu, termin henuz gecmedi ama mevcut hizla +1 gun asilacak) ile "gecti" (kirmizi, termin tarihinin kendisi coktan gecmis) birbirini dislar', () => {
  const DAY = 24 * 3600_000;
  const now = day(10);
  const programMap = new Map();
  // cok parca kaldi, cevrim uzun: mevcut hizla eta gunler sonra. Termin YARIN (henuz gecmedi) ama eta termin+1 gunu asiyor -> riskli.
  const wo = { codeKey: 'SR001.013', targetQty: 1000, plannedSec: 3600, dueDate: now + DAY };
  const r = computeProgress({ wo, events: [], programMap, hasMapping: true, from: now, to: now, open: true, now });
  assert.equal(r.remaining, 1000);
  assert.ok(r.eta.ms > wo.dueDate + DAY, 'mevcut hizla cok gec bitecek');
  assert.equal(r.overdue, false, 'termin henuz gecmedi (yarin)');
  assert.equal(r.eta.lateRisk, true, 'mevcut hizla termin + 1 gunu asacak');

  // termin DUN gecti -> artik "gecti" (eta hala cok uzak olsa da riskli AYRICA isaretlenmez, daha agir durum oncelikli)
  const gectiWo = { ...wo, dueDate: now - DAY };
  const r2 = computeProgress({ wo: gectiWo, events: [], programMap, hasMapping: true, from: now, to: now, open: true, now });
  assert.equal(r2.overdue, true);
  assert.equal(r2.eta.lateRisk, false);

  // hiz/plan verisi hic yoksa eta hesaplanamaz, ama termin coktan gectiyse "gecti" ETA'DAN BAGIMSIZ tespit edilir
  const hizsizWo = { codeKey: 'SR001.013', targetQty: 1000, plannedSec: null, dueDate: now - DAY };
  const r3 = computeProgress({ wo: hizsizWo, events: [], programMap, hasMapping: true, from: now, to: now, open: true, now });
  assert.equal(r3.eta, null, 'hiz/plan verisi yok: eta hesaplanamaz');
  assert.equal(r3.overdue, true, 'ETA olmasa da termin gectiyse gecti');
});

test('numune: ilk N adedin olculen ortalamasi; tamamlaninca ve fark varsa urun karti onerisi, kendiliginden yazilmaz', () => {
  const wo = { codeKey: 'SR001.013', targetQty: 20, sampleQty: 3, plannedSec: 27, dueDate: null };
  const now = day(12);
  const events = [30, 30, 28, 26, 24, 24].map((c, i) => ev(day(10, i), 1, { cycleSec: c }));
  const calis = (sampleQty, evs = events) => computeProgress({ wo: { ...wo, sampleQty }, events: evs, programMap: new Map(), hasMapping: false, from: day(9), to: now, open: false, now }).sample;
  assert.deepEqual(calis(3), { qty: 3, doneQty: 3, complete: true, measuredAvgSec: 29.33, measuredN: 3, plannedSec: 27, suggestSec: 29.3 });
  const surerken = calis(10);
  assert.deepEqual([surerken.complete, surerken.doneQty, surerken.suggestSec], [false, 6, null], 'numune bitmeden oneri yok');
  assert.equal(calis(2, [ev(day(10, 0), 1, { cycleSec: 27.2 }), ev(day(10, 1), 1, { cycleSec: 26.9 })]).suggestSec, null, 'planlananla %2 icinde ise oneri yok');
  assert.equal(computeProgress({ wo: { ...wo, sampleQty: null }, events, programMap: new Map(), hasMapping: false, from: day(9), to: now, open: false, now }).sample, null, 'numune adedi girilmemisse numune asamasi yok');
});

test('ilerleme: programi hic eslenmemis urunde adet yine sayilir, bilgi notu cikar; canli veri yoksa uyari', () => {
  const now = day(12);
  const r = computeProgress({
    wo: { codeKey: 'SR001.013', targetQty: 5, plannedSec: 27, dueDate: null }, events: [ev(day(11), 3)], programMap: new Map(), hasMapping: false,
    from: day(10), to: now, open: true, now, live: { connected: false, state: 'NO_DATA', program: null },
  });
  assert.equal(r.produced, 3);
  assert.equal(r.programs[0].status, 'esli-degil');
  assert.ok(r.warnings.some((w) => w.level === 'info' && /eşlemesi yok/.test(w.text)));
  assert.ok(r.warnings.some((w) => w.level === 'warn' && /veri gelmiyor/.test(w.text)));
  assert.ok(!r.warnings.some((w) => /eşlenmemiş programdan/.test(w.text)), 'eslemesi hic olmayan urunde "eslenmemis" uyarisi cikmaz');
});

/* ----------------------------------------------------------------- baslat */

test('baslat: uretimde olur, sayim penceresi baslangictan baslar; geriye alinmis baslangicta sayac yazilmaz', () => {
  const { p, st } = kur();
  st.live.set('CNC-01', canli());
  const w = yeni(p);
  assert.equal(w.status, 'planlandi');
  assert.equal(w.progress, undefined, 'baslamamis is emrinin ilerlemesi yok');

  st.events.push(ev(day(6, 59)), ev(day(7, 10)), ev(day(7, 12)), ev(day(9, 59, 30)), ev(day(10, 0, 30)));
  const b = p.startWorkOrder(w.no, { startAt: day(7), person: 'Ayşe', fields: { usedMaterial: 'HM614.YU23.00', gkkReportNo: '26-1' } }, { by: 'ortak', now: NOW });
  assert.equal(b.status, 'uretimde');
  assert.equal(b.startedAt, day(7));
  assert.equal(b.startedBy, 'ortak');
  assert.equal(b.startedPerson, 'Ayşe');
  assert.equal(b.startTotal, null, '3 saat geriye alinmis baslangicta o anki sayac bilinmez');
  assert.equal(b.usedMaterial, 'HM614.YU23.00');
  assert.equal(b.gkkReportNo, '26-1');
  assert.equal(b.progress.produced, 3, 'baslangictan ONCEKI (06:59) ve simdiden SONRAKI (10:00:30) olay sayilmaz');
  assert.deepEqual(b.events.map((e) => e.kind), ['olusturuldu', 'baslatildi', 'guncellendi', 'hammadde-ayrildi']);
  assert.match(b.events[1].detail, /CNC-01 · Ayşe · başlangıç/);
  assert.deepEqual(b.warnings, [], 'tezgah bagli, program eslesiyor: uyari yok');

  const c = p.startWorkOrder(yeni(p, { machineId: 'CNC-03' }).no, {}, { by: 'ortak', now: NOW });
  assert.equal(c.startedAt, NOW, 'zaman verilmezse simdi');
  assert.match(c.warnings.join('|'), /CNC-03 için telemetri verisi yok/);

  st.live.set('CNC-01', canli('RUNNING', { partTotal: 7777 }));
  p.finishWorkOrder(b.no, {}, { now: NOW });
  const d = p.startWorkOrder(yeni(p).no, {}, { now: NOW });
  assert.equal(d.startTotal, 7777, 'simdi baslatinca tezgahin o anki omur boyu sayaci kaydedilir');
});

test('baslat: ayni tezgahta ikinci uretimde is emri ve onceki is emriyle zaman cakismasi reddedilir', () => {
  const { p } = kur();
  const a = yeni(p);
  p.startWorkOrder(a.no, { startAt: day(7) }, { now: NOW });
  const b = yeni(p);
  assert.throws(() => p.startWorkOrder(b.no, {}, { now: NOW }), (e) => e.status === 409 && e.code === 'machine-busy' && e.message.includes(a.no));

  p.finishWorkOrder(a.no, { endAt: day(9) }, { now: NOW });
  assert.throws(() => p.startWorkOrder(b.no, { startAt: day(8, 30) }, { now: NOW }), (e) => e.status === 409 && e.code === 'overlap', 'bitis saatinden once baslayamaz');
  assert.equal(p.startWorkOrder(b.no, { startAt: day(9) }, { now: NOW }).status, 'uretimde', 'bitisle ayni dakika serbest');

  // baska tezgah ve tezgah degistirerek baslatma
  const c = yeni(p);
  const cc = p.startWorkOrder(c.no, { machineId: 'CNC-03' }, { now: NOW });
  assert.equal(cc.machineId, 'CNC-03', 'operator "bu tezgahta baslatiyorum" der: tezgah degisir');
  assert.match(cc.events.find((e) => e.kind === 'baslatildi').detail, /tezgah CNC-01 → CNC-03/);
});

test('baslat: durum, zaman ve alan dogrulamalari', () => {
  const { p } = kur();
  const w = yeni(p);
  assert.throws(() => p.startWorkOrder(w.no, { startAt: NOW + 10 * 60_000 }, { now: NOW }), /gelecekte/);
  assert.throws(() => p.startWorkOrder(w.no, { startAt: NOW - 73 * 3_600_000 }, { now: NOW }), /72 saat/);
  assert.throws(() => p.startWorkOrder(w.no, { startAt: 'dun aksam' }, { now: NOW }), /geçerli bir tarih/);
  assert.throws(() => p.startWorkOrder(w.no, { machineId: 'CNC-99' }, { now: NOW }), /Bilinmeyen tezgah/);
  assert.throws(() => p.startWorkOrder(w.no, { person: 'x'.repeat(61) }, { now: NOW }), /en fazla 60/);
  assert.throws(() => p.startWorkOrder(w.no, { fields: { sampleQty: 999 } }, { now: NOW }), /Numune adedi hedef adetten/);
  assert.equal(p.getWorkOrder(w.no).status, 'planlandi', 'hatali istek durumu degistirmez');

  // yerel tarih-saat metni (tarayicidaki datetime-local) kabul edilir
  const ok = p.startWorkOrder(w.no, { startAt: '2026-10-12T08:15' }, { now: NOW });
  assert.equal(ok.startedAt, day(8, 15));
  assert.throws(() => p.startWorkOrder(w.no, {}, { now: NOW }), (e) => e.code === 'bad-status' && /zaten üretimde/.test(e.message));
  assert.throws(() => p.startWorkOrder('2026999999', {}, { now: NOW }), (e) => e.status === 404);

  const iptal = yeni(p, { machineId: 'CNC-03' });
  p.cancelWorkOrder(iptal.no, { reason: 'deneme' });
  assert.throws(() => p.startWorkOrder(iptal.no, {}, { now: NOW }), /İptal edilmiş/);
});

/* ------------------------------------------------------------------ bitir */

test('bitir: sonuc DONDURULUR (sonradan gelen olay degistirmez), hedef sapmasi uyarilir, kisi ve sayac kaydedilir', () => {
  const { p, st } = kur();
  st.live.set('CNC-01', canli());
  const w = yeni(p, { targetQty: 5 });
  assert.throws(() => p.finishWorkOrder(w.no, {}, { now: NOW }), (e) => e.code === 'bad-status' && /başlatılmadı/.test(e.message));
  p.startWorkOrder(w.no, { startAt: day(7) }, { now: NOW });
  st.events.push(ev(day(7, 30)), ev(day(8, 0)), ev(day(8, 30), 2));

  assert.throws(() => p.finishWorkOrder(w.no, { endAt: day(6) }, { now: NOW }), /başlangıçtan/);
  const f = p.finishWorkOrder(w.no, { person: 'Veli' }, { by: 'ortak', now: NOW });
  assert.equal(f.status, 'bitti');
  assert.equal(f.finishedAt, NOW);
  assert.equal(f.finishedBy, 'ortak');
  assert.equal(f.finishedPerson, 'Veli');
  assert.equal(f.finishTotal, 5000);
  assert.equal(f.progress.frozen, true);
  assert.equal(f.progress.produced, 4);
  assert.equal(f.progress.remaining, 1);
  assert.deepEqual(f.warnings, ['Hedefin altında bitirildi: 4 / 5 adet.']);
  assert.match(f.events.find((e) => e.kind === 'bitirildi').detail, /4 adet · hedef 5 · Veli · sayaç 5000/);
  assert.equal(f.events.at(-1).kind, 'hammadde-tuketildi', 'paketleme yok: teorik tuketim belirlenir');

  st.events.push(ev(day(9, 0), 10)); // pencere icinde ama is emri kapandi: sonuc degismez
  assert.equal(p.getWorkOrder(w.no).progress.produced, 4);
  // hedef sonradan duzenlenirse kalan/yuzde yeni hedefe gore, adet ayni
  p.updateWorkOrder(w.no, { targetQty: 8 }, { now: NOW });
  const g = p.getWorkOrder(w.no).progress;
  assert.deepEqual([g.produced, g.remaining, g.pct], [4, 4, 50]);
  assert.throws(() => p.finishWorkOrder(w.no, {}, { now: NOW }), /zaten bitmiş/);

  const sifir = yeni(p, { machineId: 'CNC-03', targetQty: 3 });
  p.startWorkOrder(sifir.no, { startAt: day(9) }, { now: NOW });
  assert.match(p.finishWorkOrder(sifir.no, {}, { now: NOW }).warnings.join('|'), /Hiç parça sayılmadı/);

  const fazla = yeni(p, { targetQty: 3 });
  st.events.push(ev(day(10, 40), 5));
  p.startWorkOrder(fazla.no, { startAt: day(10, 30) }, { now: day(11) });
  assert.ok(p.finishWorkOrder(fazla.no, {}, { now: day(11) }).warnings.includes('Hedefin üzerinde: 5 / 3 adet (2 fazla).'));
});

test('geri al: yanlislikla bitirilen uretime doner; sonraki is emri varsa reddedilir', () => {
  const { p, st } = kur();
  st.events.push(ev(day(7, 30)), ev(day(8, 0)));
  const a = yeni(p);
  p.startWorkOrder(a.no, { startAt: day(7) }, { now: NOW });
  p.finishWorkOrder(a.no, { endAt: day(8, 30) }, { now: NOW });
  assert.throws(() => p.reopenWorkOrder(yeni(p, { machineId: 'CNC-03' }).no), /Yalnız biten/);

  const r = p.reopenWorkOrder(a.no, { by: 'ortak', now: NOW });
  assert.equal(r.status, 'uretimde');
  assert.equal(r.finishedAt, null);
  assert.equal(r.result, null);
  assert.equal(r.progress.frozen, false);
  assert.equal(r.progress.to, NOW, 'pencere yeniden simdiye kadar acik');
  assert.equal(r.events.find((e) => e.kind === 'yeniden-acildi') != null, true);
  assert.equal(r.events.at(-1).kind, 'hammadde-tekrar-ayrildi', 'tuketim geri alinir, yeniden ayrildi sayilir');
  assert.equal(r.reservation.status, 'ayrildi');

  p.finishWorkOrder(a.no, { endAt: day(8, 30) }, { now: NOW });
  const b = yeni(p);
  p.startWorkOrder(b.no, { startAt: day(9) }, { now: NOW });
  assert.throws(() => p.reopenWorkOrder(a.no), (e) => e.code === 'machine-busy');
  p.finishWorkOrder(b.no, { endAt: day(9, 30) }, { now: NOW });
  assert.throws(() => p.reopenWorkOrder(a.no), (e) => e.code === 'overlap', 'sonrasinda baska is emri calismis');
});

test('tezgah duzelt: UretIMDE is emrini DOGRU tezgaha tasir; eski sayim kaybolur (uyari), acik kasa kapanir, cakisan/mesgul tezgah reddedilir', () => {
  const { p, st } = kur();
  st.events.push(ev(day(7, 30)), ev(day(8, 0))); // CNC-01'de 2 adet sayildi
  const a = yeni(p);
  p.startWorkOrder(a.no, { startAt: day(7) }, { now: day(8, 5) });
  assert.throws(() => p.reassignMachine(a.no, { machineId: 'CNC-01' }, { now: day(8, 5) }), /zaten iş emrinin tezgahı/);

  const kasa = p.openCrate(a.no, { person: 'Ayşe' }, { now: day(8, 5) });
  st.live.set('CNC-03', canli('RUNNING', { partTotal: 777 }));
  const r = p.reassignMachine(a.no, { machineId: 'CNC-03' }, { by: 'ortak', now: day(8, 5) });
  assert.equal(r.machineId, 'CNC-03');
  assert.equal(r.status, 'uretimde');
  assert.equal(r.startedAt, day(8, 5), 'sayim simdiden yeniden basladi');
  assert.ok(r.warnings.some((w) => /KAYBOLUR/.test(w)), 'eski tezgahtaki sayimin kaybolacagi uyarilir');
  assert.ok(r.warnings.some((w) => /otomatik kapatıldı/.test(w)), 'acik kasa otomatik kapanir');
  assert.equal(p.getCrate(kasa.id, { now: day(8, 5) }).state, 'kapali');
  assert.equal(r.events.find((e) => e.kind === 'tezgah-duzeltildi')?.detail, 'CNC-01 → CNC-03 (yanlış tezgaha bağlıydı; sayım CNC-03\'te şimdiden yeniden başladı)');

  // planlandi durumundaki is emrinde reddedilir ("Duzenle" kullanilmali, zaten normal guncellemeden degisir)
  const b = yeni(p, { machineId: 'CNC-03' });
  assert.throws(() => p.reassignMachine(b.no, { machineId: 'CNC-01' }), /henüz başlatılmadı/);

  // yeni tezgah mesgulse (baska is emri uretimde) reddedilir
  const c = yeni(p, { machineId: 'CNC-01' });
  p.startWorkOrder(c.no, { startAt: day(9) }, { now: day(9, 5) });
  assert.throws(() => p.reassignMachine(a.no, { machineId: 'CNC-01' }, { now: day(9, 5) }), (e) => e.code === 'machine-busy');

  // bitmis/iptal is emrinde reddedilir
  p.finishWorkOrder(c.no, {}, { now: day(9, 10) });
  assert.throws(() => p.reassignMachine(c.no, { machineId: 'CNC-03' }), /önce "Üretime geri al"/);
});

/* -------------------------------------------------- duraklat / devam ettir (ara verme, 2026-12-07) */

test('duraklat: yalniz UretIMDE\'den; tezgah SERBEST kalir (machineWindows\'tan duser), acik kasa otomatik kapanir', () => {
  const { p, st } = kur();
  const a = yeni(p);
  assert.throws(() => p.pauseWorkOrder(a.no, {}, { now: NOW }), /henüz başlatılmadı/);

  p.startWorkOrder(a.no, { startAt: day(7) }, { now: day(7, 30) });
  st.events.push(ev(day(7, 15), 5));
  const kasa = p.openCrate(a.no, { person: 'Ayşe' }, { now: day(8) });

  const r = p.pauseWorkOrder(a.no, { note: 'acil siparis' }, { by: 'ortak', now: day(8) });
  assert.equal(r.status, 'duraklatildi');
  assert.deepEqual([r.progress.produced, r.progress.paused, r.progress.open, r.progress.eta, r.progress.live], [5, true, false, null, null]);
  assert.ok(r.warnings.some((w) => /otomatik kapatıldı/.test(w)), 'acik kasa otomatik kapandi');
  assert.equal(p.getCrate(kasa.id, { now: day(8) }).state, 'kapali');
  assert.match(r.events.find((e) => e.kind === 'duraklatildi')?.detail, /5 adet şu ana kadar · acil siparis/);

  // tezgah serbest: AYNI tezgahta baska bir is emri baslatilabilir (eskiden 'machine-busy' verirdi)
  const b = yeni(p);
  assert.equal(p.startWorkOrder(b.no, {}, { now: day(8, 5) }).machineId, 'CNC-01');

  assert.throws(() => p.pauseWorkOrder(a.no, {}, { now: day(8, 10) }), /zaten duraklatılmış/);
  assert.throws(() => p.pauseWorkOrder('2026999999', {}, { now: day(8, 10) }), (e) => e.status === 404);
});

test('devam ettir: AYNI tezgahta, mesgulse/cakisiyorsa reddedilir; adet duraklama haric dogru birikir (canli ve bitirince)', () => {
  const { p, st } = kur();
  const a = yeni(p, { targetQty: 100 });
  p.startWorkOrder(a.no, { startAt: day(7) }, { now: day(7, 30) });
  st.events.push(ev(day(7, 15), 50));
  p.pauseWorkOrder(a.no, {}, { now: day(8) });

  assert.throws(() => p.resumeWorkOrder('2026999999', {}, { now: day(8) }), (e) => e.status === 404);
  assert.throws(() => p.resumeWorkOrder(a.no, { resumeAt: day(7, 30) }, { now: day(9) }), /duraklatma anından sonra/);

  // o ara AYNI tezgahta baska bir is emri uretimde: devam ettirilemez
  const b = yeni(p);
  p.startWorkOrder(b.no, {}, { now: day(8, 5) });
  st.events.push(ev(day(8, 10), 7)); // acil isin uretimi - A'nin duraklama araliginda
  assert.throws(() => p.resumeWorkOrder(a.no, {}, { now: day(8, 20) }), (e) => e.code === 'machine-busy' && e.message.includes(b.no));

  p.finishWorkOrder(b.no, { endAt: day(8, 30) }, { now: day(8, 30) });
  assert.throws(() => p.resumeWorkOrder(a.no, { resumeAt: day(8, 15) }, { now: day(8, 30) }), (e) => e.code === 'overlap', 'B\'nin bitisinden once devam edemez');

  const r = p.resumeWorkOrder(a.no, { resumeAt: day(8, 30), person: 'Mehmet' }, { by: 'ortak', now: day(8, 30) });
  assert.equal(r.status, 'uretimde');
  assert.equal(r.machineId, 'CNC-01', 'tezgah DEGISMEZ (farkli tezgaha tasima bu ozellikte yok)');
  assert.equal(r.startedAt, day(7), 'baslangic DEGISMEZ');
  assert.match(r.events.find((e) => e.kind === 'devam-ettirildi')?.detail, /Mehmet/);

  st.events.push(ev(day(8, 45), 20)); // A devam edince kendi uretimi
  assert.equal(p.getWorkOrder(a.no, { now: day(9) }).progress.produced, 70, '50 (oncesi) + 20 (sonrasi); B\'nin urettigi 7 adet SAYILMADI');
  assert.equal(p.finishWorkOrder(a.no, { endAt: day(9) }, { now: day(9) }).progress.produced, 70, 'bitirince de AYNI toplam dondurulur');
});

test('iptal: duraklatilmis is emri de iptal edilebilir, o ana kadarki (duraklama haric) adet dondurulur', () => {
  const { p, st } = kur();
  const a = yeni(p);
  p.startWorkOrder(a.no, { startAt: day(7) }, { now: day(7, 30) });
  st.events.push(ev(day(7, 15), 3));
  p.pauseWorkOrder(a.no, {}, { now: day(8) });

  const b = yeni(p);
  p.startWorkOrder(b.no, {}, { now: day(8, 5) });
  st.events.push(ev(day(8, 10), 9)); // B'nin uretimi - A'nin duraklama araliginda, A'ya sayilmamali

  const c = p.cancelWorkOrder(a.no, { reason: 'musteri vazgecti', now: day(8, 15) });
  assert.equal(c.status, 'iptal');
  assert.equal(c.progress.frozen, true);
  assert.equal(c.progress.produced, 3, 'B\'nin urettigi 9 adet A\'ya sayilmadi');
});

test('shopOverview: duraklatilan is emri "paused" alaninda gorunur, tezgah "active" degil', () => {
  const { p, st } = kur();
  const a = yeni(p, { targetQty: 100 });
  p.startWorkOrder(a.no, { startAt: day(7) }, { now: day(7, 30) });
  st.events.push(ev(day(7, 15), 25));
  p.pauseWorkOrder(a.no, { note: 'acil' }, { now: day(8) });

  const m = p.shopOverview({ now: day(8, 5) }).machines.find((x) => x.id === 'CNC-01');
  assert.equal(m.active, null, 'tezgah artik serbest');
  assert.deepEqual(m.paused, { no: a.no, stockCode: 'SR001.013', productName: 'TEST SOMUN A', targetQty: 100, produced: 25, pct: 25, pausedAt: day(8), pauseReason: 'acil', sampleId: null, sampleCode: null, customer: '' });
});

test('elle bitirme: hic baslatilmamis eski is emri GERIYE DONUK bitirilir (adet elle, telemetriden SAYILMAZ); geri alinca PLANLANDI\'ya doner, UretIMDE\'ye degil', () => {
  const { p } = kur();
  const a = yeni(p);
  assert.throws(() => p.finishWorkOrderManually(a.no, { qty: -1 }), /tam sayı olmalı/);
  const finishedAt = day(8, 30, 0, 5); // 5 gun once
  const r = p.finishWorkOrderManually(a.no, { qty: 25, finishedAt, note: 'eski sistemden' }, { by: 'yonetici', now: NOW });
  assert.equal(r.status, 'bitti');
  assert.equal(r.startedAt, finishedAt, 'sahte baslangic = bitis ani');
  assert.equal(r.finishedAt, finishedAt);
  assert.equal(r.result.produced, 25);
  assert.equal(r.result.source, 'elle');
  assert.equal(r.result.note, 'eski sistemden');
  assert.ok(r.warnings.some((w) => /üzerinde/.test(w)), 'hedefin (20) uzerinde uyarilir');
  assert.equal(r.events.find((e) => e.kind === 'elle-bitirildi')?.detail, '25 adet · hedef 20 · elle girildi · eski sistemden');

  // zaten uretimde / bitmis / iptal is emrinde reddedilir
  const b = yeni(p);
  p.startWorkOrder(b.no, {}, { now: NOW });
  assert.throws(() => p.finishWorkOrderManually(b.no, { qty: 1 }), /üretimde: normal "Bitir"/);
  assert.throws(() => p.finishWorkOrderManually(a.no, { qty: 1 }), /zaten bitmiş/);
  const c = yeni(p);
  p.cancelWorkOrder(c.no, { reason: 'gerek yok' }, { now: NOW });
  assert.throws(() => p.finishWorkOrderManually(c.no, { qty: 1 }), /İptal edilmiş/);

  // geri alinca PLANLANDI'ya doner (UretIMDE'ye DEGIL - gercek bir uretim penceresi hic olmadi)
  const geri = p.reopenWorkOrder(a.no, { by: 'yonetici', now: NOW });
  assert.equal(geri.status, 'planlandi');
  assert.equal(geri.machineId, 'CNC-01', 'tezgah atamasi (olusturmadan) dokunulmadan kalir');
  assert.equal(geri.result, null);
  assert.equal(geri.events.at(-1).kind, 'yeniden-acildi');
  assert.match(geri.events.at(-1).detail, /planlandı durumuna döndü/);
  // artik normal akista calisir: tezgah atanir ve baslatilir
  assert.equal(p.startWorkOrder(a.no, { machineId: 'CNC-03' }, { now: NOW }).status, 'uretimde');
});

test('bitir (uretimde): istege bagli elle adet telemetri adedinin YERINE gecer, sayilan adet korunur; gecersiz adet reddedilir', () => {
  const { p, st } = kur();
  const a = yeni(p);
  p.startWorkOrder(a.no, { startAt: day(8) }, { now: day(8, 5) });
  st.events.push(ev(day(8, 10)), ev(day(8, 20)), ev(day(8, 30)));
  assert.throws(() => p.finishWorkOrder(a.no, { qty: 1.5 }, { now: day(9) }), /tam sayı olmalı/);
  assert.equal(p.getWorkOrder(a.no, { now: day(9) }).status, 'uretimde', 'gecersiz adet bitirmez');
  const r = p.finishWorkOrder(a.no, { qty: 17 }, { now: day(9) });
  assert.equal(r.status, 'bitti');
  assert.equal(r.result.produced, 17);
  assert.equal(r.result.source, 'elle-adet');
  assert.equal(r.result.telemetryProduced, 3, 'tezgahin saydigi adet kaybolmaz');
  assert.match(r.events.find((e) => e.kind === 'bitirildi').detail, /adet elle girildi \(tezgah 3 saymıştı\)/);
  // qty verilmezse eski davranis: telemetri adedi
  const b = yeni(p);
  p.startWorkOrder(b.no, { startAt: day(10) }, { now: day(10, 5) });
  assert.equal(p.finishWorkOrder(b.no, {}, { now: day(11) }).result.source, undefined);
});

test('adet duzelt (GECICI): BITMIS is emrinde adet "geri al + yeniden bitir" olmadan dogrudan duzeltilir; durum/deger/tip dogrulamalari, gecmise yazilir', () => {
  const { p, st } = kur();
  const a = yeni(p, { targetQty: 5 });
  p.startWorkOrder(a.no, { startAt: day(7) }, { now: NOW });
  assert.throws(() => p.correctFinishedQty(a.no, { qty: 3 }), (e) => e.code === 'bad-status', 'henuz bitmemis is emri duzeltilemez');

  st.events.push(ev(day(7, 30)), ev(day(8, 0))); // 2 adet
  p.finishWorkOrder(a.no, { endAt: day(8, 30) }, { now: NOW });
  assert.equal(p.getWorkOrder(a.no).progress.produced, 2);

  assert.throws(() => p.correctFinishedQty(a.no, { qty: -1 }), /tam sayı olmalı/);
  assert.throws(() => p.correctFinishedQty(a.no, { qty: 1.5 }), /tam sayı olmalı/);
  assert.throws(() => p.correctFinishedQty(a.no, { qty: 2 }), /zaten bu değerde/, 'ayni adetle duzeltme reddedilir');

  const r = p.correctFinishedQty(a.no, { qty: 7, note: 'usta yanlış saymış' }, { by: 'yonetici', now: NOW });
  assert.equal(r.status, 'bitti', 'durum degismez, dondurulmus sonuc yerinde guncellenir');
  assert.equal(r.result.produced, 7);
  assert.equal(r.result.telemetryProduced, 2, 'tezgahin ilk saydigi adet kaybolmaz');
  assert.equal(r.result.source, 'elle-adet');
  assert.ok(r.warnings.includes('Hedefin üzerinde: 7 / 5 adet.'));
  assert.equal(r.events.at(-1).kind, 'adet-duzeltildi');
  assert.equal(r.events.at(-1).detail, '2 → 7 adet · usta yanlış saymış');
  assert.equal(r.events.at(-1).by, 'yonetici');

  // ikinci duzeltme: ONCEKI telemetryProduced (2) korunur, zincirleme ilk degere gore kalir
  const r2 = p.correctFinishedQty(a.no, { qty: 4 }, { now: NOW });
  assert.equal(r2.result.produced, 4);
  assert.equal(r2.result.telemetryProduced, 2);
  assert.ok(r2.warnings.some((w) => /altında/.test(w)));

  // tamamen elle bitirilmis (finishWorkOrderManually) is emride source 'elle' kalir, telemetryProduced eklenmez
  const b = yeni(p, { machineId: 'CNC-03' });
  p.finishWorkOrderManually(b.no, { qty: 10 }, { now: NOW });
  const rb = p.correctFinishedQty(b.no, { qty: 12 }, { now: NOW });
  assert.equal(rb.result.produced, 12);
  assert.equal(rb.result.source, 'elle');
  assert.equal(rb.result.telemetryProduced, undefined);

  // iptal edilmis is emride de reddedilir (yalniz bitti durumu kabul edilir)
  const c = yeni(p, { machineId: 'CNC-01' });
  p.cancelWorkOrder(c.no, { reason: 'gerek yok' }, { now: NOW });
  assert.throws(() => p.correctFinishedQty(c.no, { qty: 1 }), (e) => e.code === 'bad-status');
});

/* ----------------------------------------------------- iptal, guncelleme, liste */

test('iptal: uretimdeki is emrinin adedi dondurulur; biten iptal edilmez; baslamis is emrinin tezgahi kilitlenir', () => {
  const { p, st } = kur();
  st.events.push(ev(day(7, 30)), ev(day(8, 0)));
  const a = yeni(p);
  p.startWorkOrder(a.no, { startAt: day(7) }, { now: NOW });
  assert.throws(() => p.updateWorkOrder(a.no, { machineId: 'CNC-03' }), (e) => e.code === 'machine-locked');
  assert.equal(p.updateWorkOrder(a.no, { machineId: 'CNC-01', note: 'x' }).note, 'x', 'ayni tezgahi yazmak sorun degil');

  const c = p.cancelWorkOrder(a.no, { reason: 'musteri vazgecti', now: day(8, 10) });
  assert.equal(c.status, 'iptal');
  assert.equal(c.progress.frozen, true);
  assert.equal(c.progress.produced, 2, 'iptale kadar sayilan adet gorunur');
  assert.equal(yeni(p).status, 'planlandi');
  const b = yeni(p);
  assert.equal(p.startWorkOrder(b.no, { startAt: day(7, 45) }, { now: NOW }).status, 'uretimde', 'iptal edilen is emri tezgahi mesgul etmez');

  p.finishWorkOrder(b.no, {}, { now: NOW });
  assert.throws(() => p.cancelWorkOrder(b.no, { reason: 'hata' }), (e) => e.code === 'finished');

  const hic = yeni(p, { machineId: 'CNC-03' });
  assert.equal(p.cancelWorkOrder(hic.no, { reason: 'hic baslamadi' }).progress, null);
});

test('liste: uretimdekiler en ustte, durum suzgecleri, adet ve yuzde; ozet durum sayilari', () => {
  const { p, st } = kur();
  st.events.push(ev(day(7, 30)), ev(day(8, 0)));
  const a = yeni(p);
  const b = yeni(p, { machineId: 'CNC-03' });
  const c = yeni(p);
  p.startWorkOrder(b.no, { startAt: day(7) }, { now: NOW });
  p.startWorkOrder(a.no, { startAt: day(7) }, { now: NOW });
  p.finishWorkOrder(a.no, { endAt: day(8, 30) }, { now: NOW });

  const hepsi = p.listWorkOrders({ status: 'tumu' }).items;
  assert.deepEqual(hepsi.map((w) => w.status), ['uretimde', 'planlandi', 'bitti'], 'uretimde en ustte, sonra yeni numaradan eskiye');
  assert.equal(hepsi[0].no, b.no);
  assert.deepEqual(p.listWorkOrders({ status: 'aktif' }).items.map((w) => w.no).sort(), [b.no, c.no].sort(), 'aktif = planlandi + uretimde');
  assert.deepEqual(p.listWorkOrders({ status: 'bitti' }).items.map((w) => [w.no, w.produced, w.pct]), [[a.no, 2, 10]]);
  assert.equal(p.listWorkOrders({ status: 'planlandi' }).items[0].produced, null, 'baslamamis is emrinde adet yok (0 degil)');
  assert.deepEqual(p.summary().workOrders, { planlandi: 1, uretimde: 1, bitti: 1, iptal: 0 });
});

/* --------------------------------------------------- hammadde rezervasyonu (F) */

test('rezervasyon: baslayinca hedef x brut kadar ayrilir; agirlik/hammadde yoksa ayrilmaz, uyarilir; fields override ile ayrilan degisir', () => {
  const { p } = kur();
  const a = yeni(p, { targetQty: 100 });
  const b = p.startWorkOrder(a.no, { startAt: day(7) }, { now: NOW });
  assert.deepEqual(b.reservation, { woNo: a.no, materialKey: 'HM614.YU23.00', material: 'HM614.YU23.00', reservedKg: 3.9, status: 'ayrildi', consumedKg: null, consumedQty: null, consumedSource: null, reservedAt: NOW, reservedBy: null, resolvedAt: null, resolvedBy: null });
  assert.equal(b.warnings.some((w) => w.includes('ayrılmadı')), false);

  // brut agirlik override (fields) ile baslatilirsa rezervasyon override'a gore (CNC-03 tek makine: her is emri bitirilip serbestlenir)
  const e = p.startWorkOrder(yeni(p, { targetQty: 10, machineId: 'CNC-03' }).no, { fields: { grossKg: 0.5 } }, { now: NOW });
  assert.equal(e.reservation.reservedKg, 5, '10 adet x 0,5 kg override');
  p.finishWorkOrder(e.no, {}, { now: NOW });

  // agirlik bilinmiyor: ayrilmaz, uyari verir
  const f = p.createWorkOrder({ stockCode: 'Nİ002.001', targetQty: 10, machineId: 'CNC-03', grossKg: null }, { now: NOW });
  const g = p.startWorkOrder(f.no, {}, { now: NOW });
  assert.equal(g.reservation, null);
  assert.match(g.warnings.join('|'), /Brüt ağırlık bilinmiyor: hammadde ayrılmadı/);
  p.finishWorkOrder(g.no, {}, { now: NOW });

  // hammadde kodu bos: ayrilmaz, ayri uyari
  const h = p.createWorkOrder({ stockCode: 'Nİ002.001', targetQty: 10, machineId: 'CNC-03' }, { now: NOW });
  p.updateWorkOrder(h.no, { material: null }, { now: NOW });
  const i = p.startWorkOrder(h.no, {}, { now: NOW });
  assert.equal(i.reservation, null);
  assert.match(i.warnings.join('|'), /Hammadde kodu yok: hammadde ayrılmadı/);
});

test('rezervasyon: bitince paketleme varsa GERCEK (adet+hurda) tuketime, yoksa teorige gecer; kg farkli olabilir', () => {
  const { p, st } = kur();
  const teorik = yeni(p, { targetQty: 30 });
  p.startWorkOrder(teorik.no, { startAt: day(7) }, { now: NOW });
  st.events.push(ev(day(7, 30), 30));
  const ft = p.finishWorkOrder(teorik.no, { endAt: day(8) }, { now: NOW });
  assert.deepEqual([ft.reservation.status, ft.reservation.consumedSource, ft.reservation.consumedKg], ['tuketildi', 'teorik', 1.17], '30 x 0,039 (sayac)');

  const paketli = yeni(p, { targetQty: 30, machineId: 'CNC-03' });
  p.startWorkOrder(paketli.no, { startAt: day(8, 30) }, { now: NOW });
  st.events.push(ev(day(9), 30, { machineId: 'CNC-03' }));
  p.packing.addRow({ stockCode: 'SR001.013', operator: 'Test', boxes: 1, boxQty: 28, scrapQty: 3, woNo: paketli.no }, { now: NOW }); // 28 sevk + 3 hurda = 31 (sayacin 30'undan farkli)
  const fp = p.finishWorkOrder(paketli.no, { endAt: day(9, 30) }, { now: NOW });
  assert.deepEqual([fp.reservation.status, fp.reservation.consumedSource, fp.reservation.consumedKg], ['tuketildi', 'paketleme', 1.209], '(28+3) x 0,039');
  assert.notEqual(fp.consumption.kg, ft.consumption.kg, 'gercek tuketim teorikten farkli cikabilir');
  assert.equal(fp.consumption.qtySource, 'paketleme');
});

test('rezervasyon: uretimdeyken iptal -> serbest birakilir; planlandiyken iptal -> hic rezervasyon acilmaz', () => {
  const { p } = kur();
  const a = yeni(p);
  p.startWorkOrder(a.no, { startAt: day(7) }, { now: NOW });
  const c = p.cancelWorkOrder(a.no, { reason: 'test iptal', now: day(7, 30) });
  assert.equal(c.reservation.status, 'serbest-birakildi');
  assert.ok(c.events.some((e) => e.kind === 'hammadde-serbest-birakildi'));
  assert.equal(c.events.at(-1).kind, 'iptal', 'iptal kaydi hammadde serbest birakmadan sonra, en son yazilir');

  const b = yeni(p, { machineId: 'CNC-03' });
  assert.equal(p.db.getReservation(b.no), null, 'hic baslamadi: rezervasyon hic olusmadi');
  const d = p.cancelWorkOrder(b.no, { reason: 'hic baslamadi' });
  assert.equal(d.reservation, null);
});

test('rezervasyon: bitmis is emri geri acilinca tuketim geri alinir, yeniden ayrilir (reserved_kg degismez)', () => {
  const { p, st } = kur();
  const a = yeni(p, { targetQty: 30 });
  p.startWorkOrder(a.no, { startAt: day(7) }, { now: NOW });
  st.events.push(ev(day(7, 30), 30));
  p.finishWorkOrder(a.no, { endAt: day(8) }, { now: NOW });
  const r = p.reopenWorkOrder(a.no, { now: NOW });
  assert.deepEqual([r.reservation.status, r.reservation.consumedKg, r.reservation.consumedSource, r.reservation.reservedKg], ['ayrildi', null, null, 1.17]);
});

test('rezervasyon: createReservation ikinci kez cagrilirsa no-op (ayni is emri icin tek satir)', () => {
  const { p } = kur();
  const a = yeni(p);
  assert.equal(p.db.createReservation(a.no, { materialKey: 'HM-X', material: 'HM-X', reservedKg: 1 }, { now: NOW }), true);
  assert.equal(p.db.createReservation(a.no, { materialKey: 'HM-Y', material: 'HM-Y', reservedKg: 2 }, { now: NOW }), false, 'ikinci cagri no-op');
  assert.equal(p.db.getReservation(a.no).material, 'HM-X', 'ilk deger degismez');
});

/* ------------------------------------------------ eski veritabani gecisi, HTTP */

test('gecis: C asamasindan once olusmus veritabani acilinca yeni sutunlar eklenir, eski is emri bozulmaz', () => {
  const dir = mkdtempSync(join(tmpdir(), 'planlama-gecis-'));
  const dbFile = join(dir, 'planlama.db');
  try {
    const p1 = new Planning({ dbFile, listMachines: () => MAKINELER });
    p1.importCsv(Buffer.from(ISEMRI, 'utf8'));
    const w = p1.createWorkOrder({ stockCode: 'SR001.013', targetQty: 20, machineId: 'CNC-01' }, { now: NOW });
    p1.close();

    const raw = new DatabaseSync(dbFile);
    for (const c of ['started_at', 'started_by', 'started_person', 'start_total', 'finished_at', 'finished_by', 'finished_person', 'finish_total', 'result_json']) {
      raw.exec(`ALTER TABLE work_orders DROP COLUMN ${c}`);
    }
    raw.close();

    const p2 = new Planning({ dbFile, listMachines: () => MAKINELER });
    const old = p2.getWorkOrder(w.no);
    assert.equal(old.status, 'planlandi');
    assert.equal(old.startedAt, null);
    assert.equal(p2.startWorkOrder(w.no, { startAt: NOW - 60_000 }, { now: NOW }).status, 'uretimde');
    p2.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('HTTP: baslat / bitir / geri al uclari ve hata kodlari', async () => {
  const { p } = kur();
  const routes = createPlanningRoutes({ planning: p });
  const srv = http.createServer(async (req, res) => {
    if (!(await routes(req, res, new URL(req.url, 'http://x')))) res.writeHead(404).end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const j = async (yol, method = 'GET', obj) => {
    const r = await fetch(base + yol, { method, headers: { 'content-type': 'application/json' }, ...(obj === undefined ? {} : { body: JSON.stringify(obj) }) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  try {
    const a = (await j('/api/planning/work-orders', 'POST', { stockCode: 'SR001.013', targetQty: 20, machineId: 'CNC-01' })).json;
    const b = (await j('/api/planning/work-orders', 'POST', { stockCode: 'SR001.013', targetQty: 20, machineId: 'CNC-01' })).json;

    const start = await j(`/api/planning/work-orders/${a.no}/start`, 'POST', { person: 'Ayşe' });
    assert.equal(start.status, 200);
    assert.equal(start.json.status, 'uretimde');
    assert.ok(Array.isArray(start.json.warnings));
    assert.equal((await j(`/api/planning/work-orders/${b.no}/start`, 'POST', {})).json.code, 'machine-busy');
    assert.equal((await j(`/api/planning/work-orders/${a.no}/start`, 'POST', {})).status, 409);
    assert.equal((await j(`/api/planning/work-orders/${b.no}/start`, 'POST', { startAt: 'saçma' })).status, 400);
    assert.equal((await j('/api/planning/work-orders/2026999999/start', 'POST', {})).status, 404);

    assert.equal((await j('/api/planning/work-orders?status=uretimde')).json.total, 1);
    const fin = await j(`/api/planning/work-orders/${a.no}/finish`, 'POST', {});
    assert.equal(fin.status, 200);
    assert.equal(fin.json.status, 'bitti');
    assert.equal((await j(`/api/planning/work-orders/${a.no}/cancel`, 'POST', { reason: 'hata var' })).json.code, 'finished');
    const geri = await j(`/api/planning/work-orders/${a.no}/reopen`, 'POST');
    assert.equal(geri.json.status, 'uretimde');
    assert.equal((await j(`/api/planning/work-orders/${a.no}/reopen`, 'POST')).status, 409);

    // tezgah duzelt (uretimdeki is emri): yanlis tezgaha baglanmisti, dogrusuna tasinir
    const duzelt = await j(`/api/planning/work-orders/${a.no}/reassign-machine`, 'POST', { machineId: 'CNC-03' });
    assert.equal(duzelt.status, 200, JSON.stringify(duzelt.json));
    assert.equal(duzelt.json.machineId, 'CNC-03');
    assert.equal((await j(`/api/planning/work-orders/${a.no}/reassign-machine`, 'POST', { machineId: 'YOK-99' })).status, 400);

    // duraklat / devam ettir: tezgah serbest kalir, baska is emri ayni tezgahta baslatilabilir (CNC-01 bu noktada bos: A, CNC-03'e tasindi)
    const d = (await j('/api/planning/work-orders', 'POST', { stockCode: 'SR001.013', targetQty: 20, machineId: 'CNC-01' })).json;
    await j(`/api/planning/work-orders/${d.no}/start`, 'POST', {});
    const pause = await j(`/api/planning/work-orders/${d.no}/pause`, 'POST', { note: 'acil siparis' });
    assert.equal(pause.status, 200, JSON.stringify(pause.json));
    assert.equal(pause.json.status, 'duraklatildi');
    const e = (await j('/api/planning/work-orders', 'POST', { stockCode: 'SR001.013', targetQty: 20, machineId: 'CNC-01' })).json;
    assert.equal((await j(`/api/planning/work-orders/${e.no}/start`, 'POST', {})).status, 200, 'CNC-01 serbest kaldi');
    assert.equal((await j(`/api/planning/work-orders/${d.no}/resume`, 'POST', {})).json.code, 'machine-busy', 'E hala uretimde');
    await j(`/api/planning/work-orders/${e.no}/finish`, 'POST', {});
    const resume = await j(`/api/planning/work-orders/${d.no}/resume`, 'POST', { person: 'Mehmet' });
    assert.equal(resume.status, 200, JSON.stringify(resume.json));
    assert.equal(resume.json.status, 'uretimde');
    assert.equal((await j(`/api/planning/work-orders/${d.no}/resume`, 'POST', {})).status, 409, 'zaten uretimde');

    // elle bitirme: hic baslatilmamis is emri geriye donuk, adet elle
    const c = (await j('/api/planning/work-orders', 'POST', { stockCode: 'SR001.013', targetQty: 5, machineId: 'CNC-01' })).json;
    const elle = await j(`/api/planning/work-orders/${c.no}/finish-manual`, 'POST', { qty: 5 });
    assert.equal(elle.status, 200, JSON.stringify(elle.json));
    assert.equal(elle.json.status, 'bitti');
    assert.equal(elle.json.result.source, 'elle');
    assert.equal((await j(`/api/planning/work-orders/${c.no}/finish-manual`, 'POST', { qty: 1 })).status, 409, 'zaten bitmis');
  } finally {
    await new Promise((r) => srv.close(r));
    p.close();
  }
});
