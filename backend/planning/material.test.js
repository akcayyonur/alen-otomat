/**
 * Hammadde ve sarfiyat (planlama D asamasi): kg = islenen adet (sayac) x brut agirlik, cubuk, beklenen talas, ihtiyac (acik is emirlerinin tamami; Merkez + Rezerv stoguna dagitim),
 * hammadde bazinda toplamlar, Mikro sarfiyat fisi "elle girildi" takibi, Excel CSV, HTTP. TUM veriler sentetiktir.
 *
 * Calistirma:  npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Planning } from './planning.js';
import { createPlanningRoutes } from './routes.js';
import { allocateNeed, consumptionOf, groupByMaterial, materialKey, realConsumptionOf } from './material.js';
import { MERKEZ_DEPO_NO, REZERV_DEPO_NO } from './product-depot.js';

const day = (h, m = 0, s = 0, d = 12) => new Date(2026, 9, d, h, m, s).getTime();
const NOW = day(10);
const MAKINELER = [{ id: 'CNC-01', name: 'Torna 1' }, { id: 'CNC-03', name: 'Torna 3' }];
const ISEMRI = [
  'ÜRETİM EMRİ NO;TARİH;MAMÜL ADI;ALEN KOD;MÜŞTERİ KODU;MAKİNA NO;ADET;HAMMADDE;ALTERNATİF HM;ÜRETİM SN;HM TOPLAM;BRÜT GR;NET GR',
  '2026000001;02.01.2026;TEST SOMUN A;SR001.013;100000013;CNC;3500;HM614.YU23.00;HM614.YU24.00;27;62,65;0,039;0,0078',
  '2026000002;05.01.2026;TEST NİPEL;Nİ002.001;600000000001;CNC;500;HM617.YU18.00;;45;53;0,1065;0,036',
  '',
].join('\r\n');

function kur() {
  const st = { events: [] };
  const p = new Planning({
    dbFile: ':memory:',
    listMachines: () => MAKINELER,
    productionEvents: (machineId, from, to) => st.events.filter((e) => e.machineId === machineId && e.ts >= from && e.ts <= to).map(({ machineId: _m, ...e }) => e),
  });
  p.importCsv(Buffer.from(ISEMRI, 'utf8'));
  return { p, st };
}
const ev = (machineId, ts, qty = 1) => ({ machineId, ts, program: 'X', qty, partTotal: null, cycleSec: 24, gapMs: 0, suspect: false });
/** Bitmis is emri: baslangic/bitis ve uretilen adet (tek olay). */
function bitmis(p, st, { stock = 'SR001.013', machine = 'CNC-01', target = 100, start, end, qty, used = null, length = null }) {
  const w = p.createWorkOrder({ stockCode: stock, targetQty: target, machineId: machine, ...(length ? { lengthMm: length } : {}) }, { now: NOW });
  p.startWorkOrder(w.no, { startAt: start, fields: used ? { usedMaterial: used } : {} }, { now: NOW });
  st.events.push(ev(machine, start + 60_000, qty));
  return p.finishWorkOrder(w.no, { endAt: end }, { now: NOW });
}

test('hesap: kg = adet x brut, cubuk, beklenen talas; bilinmeyen null (0 degil); sifir adet bilinen sifir', () => {
  const w = { material: 'HM614.YU23.00', usedMaterial: null, altMaterial: 'HM614.YU24.00', grossKg: 0.039, netKg: 0.0078, lengthMm: 13 };
  const c = consumptionOf(w, 30);
  assert.deepEqual([c.kg, c.bars, c.netKg, c.scrapKg, c.material, c.qty], [1.17, 0.16, 0.234, 0.936, 'HM614.YU23.00', 30]);
  assert.deepEqual([consumptionOf(w, 0).kg, consumptionOf(w, 0).bars, consumptionOf(w, 0).scrapKg], [0, 0, 0], 'hic uretilmediyse kg 0 (biliniyor)');
  assert.equal(consumptionOf({ ...w, lengthMm: null }, 0).bars, null);
  const bilinmeyen = consumptionOf({ ...w, grossKg: null, netKg: null }, 30);
  assert.deepEqual([bilinmeyen.kg, bilinmeyen.scrapKg, bilinmeyen.netKg, bilinmeyen.grossKnown], [null, null, null, false]);
  assert.equal(consumptionOf(w, null).kg, null, 'adet bilinmiyorsa kg null');

  // gercek hammadde: planlidan farkli -> uyari; alternatifse beklenen sapma; ayni kod (buyuk/kucuk, Turkce harf) fark degil
  assert.deepEqual([consumptionOf({ ...w, usedMaterial: 'hm614.yu23.00' }, 1).differs, consumptionOf({ ...w, usedMaterial: 'hm614.yu23.00' }, 1).material], [false, 'hm614.yu23.00']);
  const alt = consumptionOf({ ...w, usedMaterial: 'HM614.YU24.00' }, 1);
  assert.deepEqual([alt.isAlt, alt.differs, alt.material], [true, false, 'HM614.YU24.00']);
  const farkli = consumptionOf({ ...w, usedMaterial: 'HM999.00' }, 1);
  assert.deepEqual([farkli.isAlt, farkli.differs], [false, true]);
  assert.equal(consumptionOf({ ...w, material: null, usedMaterial: '  ' }, 1).material, null);
  assert.equal(materialKey('Nİ002.001 '), materialKey('NI002.001'));
});

test('GERCEK sarfiyat (F): paketleme varsa (adet+hurda) x brut, yoksa teorik; net/talas hep teorik; brut yoksa kg null', () => {
  const w = { material: 'HM614.YU23.00', usedMaterial: null, grossKg: 0.039, netKg: 0.0078, lengthMm: 13 };
  const teorik = realConsumptionOf(w, null, 30);
  assert.deepEqual([teorik.qtySource, teorik.qty, teorik.kg], ['teorik', 30, 1.17], 'paketleme yok (null) -> teorige esit');
  assert.deepEqual([realConsumptionOf(w, { rows: 0, pieces: 0, scrap: 0 }, 30).qtySource], ['teorik'], 'paketleme satiri (rows=0) de yok sayilir');

  const paketli = realConsumptionOf(w, { rows: 2, boxes: 2, pieces: 28, scrap: 3 }, 30);
  assert.deepEqual([paketli.qtySource, paketli.packedQty, paketli.scrapQty, paketli.qty, paketli.kg], ['paketleme', 28, 3, 31, 1.209], '(28+3) x 0,039');
  assert.equal(paketli.netKg, teorik.netKg, 'net agirlik HER ZAMAN teorik (sayac) adedine gore');
  assert.equal(paketli.scrapKg, teorik.scrapKg, 'beklenen talas HER ZAMAN teorik');

  const agirliksiz = realConsumptionOf({ ...w, grossKg: null }, { rows: 1, pieces: 28, scrap: 3 }, 30);
  assert.equal(agirliksiz.kg, null, 'brut agirlik yoksa gercek kg da null');
});

test('hammadde bazinda toplam: kg, cubuk, talas, bekleyen; bilinmeyenler toplama girmez ama sayilir; kg azalan', () => {
  const g = groupByMaterial([
    { material: 'HM-A', kg: 1.5, bars: 0.2, scrapKg: 0.3, qty: 10, pendingKg: 1.5 },
    { material: 'hm-a', kg: 2.25, bars: 0.1, scrapKg: 0.4, qty: 20, pendingKg: 0 },
    { material: 'HM-B', kg: 10, bars: null, scrapKg: null, qty: 5 },
    { material: 'HM-C', kg: null, bars: null, scrapKg: null, qty: 7 },
    { material: null, kg: 0.5, qty: 1 },
  ]);
  assert.deepEqual(g.map((x) => [x.material, x.orders, x.kg, x.bars, x.scrapKg, x.pendingKg, x.unknownKg, x.qty]), [
    ['HM-B', 1, 10, 0, 0, 0, 0, 5], ['HM-A', 2, 3.75, 0.3, 0.7, 1.5, 0, 30], ['— (hammadde yok)', 1, 0.5, 0, 0, 0, 0, 1], ['HM-C', 1, 0, 0, 0, 0, 1, 7],
  ]);
});

/** Merkez ve Rezerv stogunun TAMAMINI yazar: {kod: {depoNo: kg}} (verilmeyen kayit silinir). */
function stok(p, codes) {
  p.db.replaceMaterialStock(
    Object.entries(codes).flatMap(([code, depots]) => Object.entries(depots)
      .map(([no, kg]) => ({ stockCode: code, depotNo: Number(no), materialKey: materialKey(code), onHandKg: kg }))),
    { depotNos: [MERKEZ_DEPO_NO, REZERV_DEPO_NO], now: NOW },
  );
}
/** Brut 1 kg/adet: adet = kg. */
const isEmri = (p, qty, o = {}) => p.createWorkOrder({ stockCode: 'SR001.013', targetQty: qty, machineId: 'CNC-01', grossKg: 1, ...o }, { now: NOW });
const ozet = (rows) => rows.map((r) => [r.no, r.kg, r.availableBeforeKg, r.shortKg, r.coverage]);

test('dagitim (saf): baslamislar once, sonra numara sirasi; bilinmeyen null, eksi stok 0, kayan nokta artigi eksik uretmez', () => {
  const rows = [
    { no: '2026000003', status: 'planlandi', material: 'a', kg: 5 },
    { no: '2026000002', status: 'duraklatildi', material: 'A', kg: 8 },
    { no: '2026000001', status: 'planlandi', material: 'A', kg: null },
    { no: '2026000004', status: 'planlandi', material: 'A', kg: 0 },
    { no: '2026000005', status: 'planlandi', material: 'YOK', kg: 1 },
    { no: '2026000006', status: 'planlandi', material: 'NULL-STOK', kg: 1 },
    { no: '2026000007', status: 'planlandi', material: 'EKSI', kg: 2 },
    { no: '2026000008', status: 'planlandi', material: 'F', kg: 0.1 + 0.2 },
    { no: '2026000009', status: 'planlandi', material: 'F', kg: 0 },
  ];
  const kopya = structuredClone(rows);
  const out = allocateNeed(rows, new Map([[materialKey('A'), 10], [materialKey('NULL-STOK'), null], [materialKey('EKSI'), -4], [materialKey('F'), 0.3]]));
  assert.deepEqual(rows, kopya, 'girdi degismez');
  assert.deepEqual(out.map((r) => [r.no.slice(-1), r.availableKg, r.availableBeforeKg, r.shortKg, r.coverage]), [
    ['2', 10, 10, 0, 'yeterli'], // duraklatilan (baslamis) once
    ['1', 10, 2, null, 'bilinmiyor'], // agirliksiz: pay almaz
    ['3', 10, 2, 3, 'kismen'],
    ['4', 10, 0, 0, 'yeterli'], // 0 kg her zaman yeterli
    ['5', null, null, null, 'bilinmiyor'],
    ['6', null, null, null, 'bilinmiyor'],
    ['7', -4, 0, 2, 'yok'],
    ['8', 0.3, 0.3, 0, 'yeterli'],
    ['9', 0.3, 0, 0, 'yeterli'],
  ]);
});

test('ihtiyac: kullanicinin ornegi - Merkez 1000, is emirleri 700 + 500 -> 200 kg eksik (hammadde ve is emri bazinda); 1400 kg -> 200 fazla', () => {
  const { p } = kur();
  stok(p, { 'HM614.YU23.00': { [MERKEZ_DEPO_NO]: 1000 } });
  const a = isEmri(p, 700);
  const b = isEmri(p, 500);

  const n = p.materialNeed({ now: NOW });
  assert.deepEqual(ozet(n.rows), [[a.no, 700, 1000, 0, 'yeterli'], [b.no, 500, 300, 200, 'kismen']]);
  const [g] = n.byMaterial;
  assert.deepEqual([g.orders, g.kg, g.stockKg, g.rezervKg, g.availableKg, g.balanceKg, g.shortKg], [2, 1200, 1000, null, 1000, -200, 200]);
  assert.equal('freeKg' in g, false);
  assert.deepEqual(n.totals, { orders: 2, kg: 1200, bars: n.totals.bars, noWeight: 0, noMaterial: 0, short: 1, shortKg: 200, shortOrders: 1, noStock: 0 });

  stok(p, { 'HM614.YU23.00': { [MERKEZ_DEPO_NO]: 1400 } });
  const f = p.materialNeed({ now: NOW });
  assert.deepEqual([f.byMaterial[0].balanceKg, f.byMaterial[0].shortKg, f.totals.short, f.totals.shortKg, f.totals.shortOrders], [200, 0, 0, 0, 0]);
});

test('ihtiyac: Merkez + Rezerv toplanir, ayri ayri da doner; yalniz Rezerv\'de kaydi olan hammadde; depo stogunda freeKg Merkez kalir', () => {
  const { p } = kur();
  stok(p, { 'HM614.YU23.00': { [MERKEZ_DEPO_NO]: 600, [REZERV_DEPO_NO]: 400 }, 'HM617.YU18.00': { [REZERV_DEPO_NO]: 30 } });
  isEmri(p, 700);
  isEmri(p, 50, { stockCode: 'Nİ002.001' });

  const n = p.materialNeed({ now: NOW });
  const a = n.byMaterial.find((g) => g.material === 'HM614.YU23.00');
  assert.deepEqual([a.stockKg, a.rezervKg, a.availableKg, a.balanceKg], [600, 400, 1000, 300]);
  const b = n.byMaterial.find((g) => g.material === 'HM617.YU18.00');
  assert.deepEqual([b.stockKg, b.rezervKg, b.availableKg, b.balanceKg, b.shortKg], [null, 30, 30, -20, 20]);

  const s = p.materialStock({ now: NOW });
  assert.deepEqual(s.rows.map((r) => [r.materialKey, r.stockKg, r.rezervKg, r.freeKg]), [
    [materialKey('HM614.YU23.00'), 600, 400, 600], [materialKey('HM617.YU18.00'), null, 30, null],
  ]);
  assert.deepEqual(s.totals, { materials: 2, freeKg: 600, rezervKg: 430 });

  // siralama: en cok stok once, Merkez'de kaydi olmayan sonda
  stok(p, { 'HM900.AA10': { [MERKEZ_DEPO_NO]: 900 }, 'HM901.AA10': { [MERKEZ_DEPO_NO]: 5 }, 'HM617.YU18.00': { [REZERV_DEPO_NO]: 30 } });
  assert.deepEqual(p.materialStock({ now: NOW }).rows.map((r) => r.stockKg), [900, 5, null]);
});

test('ihtiyac: is emrinin TAMAMI; baslamis ve duraklatilan once pay alir; numune ve biten girmez; hedefi asan uretimde uretilen adet', () => {
  const { p, st } = kur();
  stok(p, { 'HM614.YU23.00': { [MERKEZ_DEPO_NO]: 100 } });
  bitmis(p, st, { start: day(6), end: day(7), qty: 3, machine: 'CNC-03' });
  const plan = isEmri(p, 40);
  const durak = isEmri(p, 50, { machineId: 'CNC-03' });
  p.startWorkOrder(durak.no, { startAt: day(7) }, { now: NOW });
  st.events.push(ev('CNC-03', day(7, 30), 5));
  p.pauseWorkOrder(durak.no, {}, { now: day(8) });
  const run = isEmri(p, 30);
  p.startWorkOrder(run.no, { startAt: day(9) }, { now: NOW });
  st.events.push(ev('CNC-01', day(9, 30), 45)); // hedefi (30) asti
  p.startSampleWorkOrder(p.samples.create({ customer: 'Berg Metal', stockCode: 'SR001.013' }, { now: NOW }).id, { machineId: 'CNC-03', targetQty: 5 }, { now: NOW });

  const n = p.materialNeed({ now: NOW });
  assert.deepEqual(n.rows.map((r) => [r.no, r.status, r.produced, r.remaining, r.qty]), [
    [durak.no, 'duraklatildi', 5, 45, 50], [run.no, 'uretimde', 45, 0, 45], [plan.no, 'planlandi', 0, 40, 40],
  ]);
  assert.deepEqual(n.rows.map((r) => [r.availableBeforeKg, r.shortKg, r.coverage]), [[100, 0, 'yeterli'], [50, 0, 'yeterli'], [5, 35, 'kismen']]);
});

test('ihtiyac: bilinmeyenler null (agirliksiz is emri, stokta olmayan kod, eksi stok); siralama ve totals; materialNeedOf', () => {
  const { p, st } = kur();
  stok(p, { 'HM-EKSI': { [MERKEZ_DEPO_NO]: -10 }, 'HM-AZ': { [MERKEZ_DEPO_NO]: 90 }, 'HM-AGIRLIKSIZ': { [MERKEZ_DEPO_NO]: 50 } });
  const yeni = (material, qty, o = {}) => isEmri(p, qty, { material, ...o });
  const bol = yeni('HM-YOK', 500); // stokta yok: eksik bilinmiyor, ihtiyaci buyuk
  const az = yeni('HM-AZ', 100); // 10 kg eksik
  const eksi = yeni('HM-EKSI', 20); // eksi stok: fark -30, is emrinde 20
  const agirliksiz = yeni('HM-AGIRLIKSIZ', 10, { grossKg: null, netKg: null });
  const eksi2 = yeni('HM-EKSI', 1);

  const n = p.materialNeed({ now: NOW });
  assert.deepEqual(n.byMaterial.map((g) => [g.material, g.kg, g.availableKg, g.balanceKg, g.shortKg]), [
    ['HM-EKSI', 21, -10, -31, 31], ['HM-AZ', 100, 90, -10, 10], ['HM-YOK', 500, null, null, null], ['HM-AGIRLIKSIZ', 0, 50, null, null],
  ]);
  assert.deepEqual(ozet(n.rows), [
    [eksi.no, 20, 0, 20, 'yok'], [eksi2.no, 1, 0, 1, 'yok'], [az.no, 100, 90, 10, 'kismen'],
    [bol.no, 500, null, null, 'bilinmiyor'], [agirliksiz.no, null, 50, null, 'bilinmiyor'],
  ]);
  assert.deepEqual([n.totals.noWeight, n.totals.short, n.totals.shortKg, n.totals.shortOrders, n.totals.noStock], [1, 2, 41, 3, 1]);

  const bir = p.materialNeedOf(eksi2.no, { now: NOW });
  assert.deepEqual([bir.no, bir.row, bir.group], [eksi2.no, n.rows[1], n.byMaterial[0]]);
  const biten = bitmis(p, st, { start: day(7), end: day(8), qty: 3, machine: 'CNC-03' });
  assert.deepEqual(p.materialNeedOf(biten.no, { now: NOW }), { no: biten.no, row: null, group: null });
  const numune = p.startSampleWorkOrder(p.samples.create({ customer: 'Berg Metal' }, { now: NOW }).id, { machineId: 'CNC-03', targetQty: 5 }, { now: NOW });
  assert.deepEqual(p.materialNeedOf(numune.no, { now: NOW }), { no: numune.no, row: null, group: null });
  assert.throws(() => p.materialNeedOf('2026999999', { now: NOW }), (e) => e.status === 404);
});

test('sarfiyat: bitis tarih araligi, dondurulmus adet, hammadde bazinda toplam, uretimdekiler ayri', () => {
  const { p, st } = kur();
  bitmis(p, st, { machine: 'CNC-03', start: day(7, 0, 0, 11), end: day(8, 0, 0, 11), qty: 10 }); // E: dun, 0,39 kg (tezgahta zaman cakismasi olmasin diye ilk)
  bitmis(p, st, { start: day(7), end: day(9), qty: 30, used: 'hm614.yu23.00', length: 13 }); // A: 1,17 kg
  bitmis(p, st, { stock: 'Nİ002.001', machine: 'CNC-03', start: day(7), end: day(10), qty: 20, used: 'HM617.YU99.00' }); // B: 2,13 kg, planlidan farkli
  const c = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 40, machineId: 'CNC-01' }, { now: NOW });
  p.startWorkOrder(c.no, { startAt: day(9, 30) }, { now: NOW });
  st.events.push(ev('CNC-01', day(9, 45), 5));

  const bugun = p.materialConsumption({ from: '2026-10-12', to: '2026-10-12', now: NOW });
  assert.deepEqual(bugun.rows.map((r) => [r.stockCode, r.produced, r.kg, r.material, r.differs]), [['SR001.013', 30, 1.17, 'hm614.yu23.00', false], ['Nİ002.001', 20, 2.13, 'HM617.YU99.00', true]]);
  assert.deepEqual(bugun.byMaterial.map((g) => [g.material, g.kg, g.pendingKg]), [['HM617.YU99.00', 2.13, 2.13], ['hm614.yu23.00', 1.17, 1.17]]);
  assert.deepEqual([bugun.totals.orders, bugun.totals.qty, bugun.totals.kg, bugun.totals.bars, bugun.totals.pendingOrders, bugun.totals.pendingKg, bugun.totals.differs], [2, 50, 3.3, 0.16, 2, 3.3, 1]);
  assert.equal(bugun.totals.scrapKg, 2.346, 'beklenen talas (brut - net): 30 x 0,0312 + 20 x 0,0705');
  assert.deepEqual(bugun.inProgress.map((r) => [r.no === c.no, r.produced, r.kg]), [[true, 5, 0.195]], 'uretimdekiler fise girmez, bilgi olarak ayri');

  const iki = p.materialConsumption({ from: '2026-10-11', to: '2026-10-12', now: NOW });
  assert.equal(iki.rows.length, 3);
  assert.equal(iki.byMaterial.find((g) => g.material === 'HM614.YU23.00' || g.material === 'hm614.yu23.00').kg, 1.56, 'ayni hammadde (kucuk/buyuk harf) tek satirda');
  // varsayilan aralik: bu ayin basindan bugune
  assert.equal(p.materialConsumption({ now: NOW }).from, '2026-10-01');

  assert.throws(() => p.materialConsumption({ from: 'abc', now: NOW }), /yyyy-aa-gg/);
  assert.throws(() => p.materialConsumption({ from: '2026-10-12', to: '2026-10-11', now: NOW }), /sonra olamaz/);
  assert.throws(() => p.materialConsumption({ from: '2024-01-01', to: '2026-10-12', now: NOW }), /400 gün/);
});

test('sayim sonrasi yakalama (2026-12-14): sayimdan ONCE baslayip SONRA biten is emrinde yalniz SONRAKI uretilen adet sayilir (TOPLAM degil); SONRA baslayan TAM sayilir; sayimdan ONCE TAMAMEN biten HIC dahil edilmez', () => {
  const { p, st } = kur();
  const cutoff = day(0, 0, 0, 22); // "1 Aralik sayimi"nin esdegeri: 22. gunun gece yarisi
  const NOW2 = day(12, 0, 0, 24);

  // C: TAMAMI sayimdan ONCE bitti (gun 19, cutoff'tan 3 gun once) - catch-up'a hic girmemeli. (A ile AYNI tezgah - CNC-01 -
  // once bu biter, sonra A baslar: tezgah zaman cizelgesi tek yonlu artan olmali, yoksa "overlap" reddi gelir.)
  const c = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 100, machineId: 'CNC-01' }, { now: NOW2 });
  p.startWorkOrder(c.no, { startAt: day(7, 0, 0, 19) }, { now: day(7, 5, 0, 19) });
  st.events.push(ev('CNC-01', day(8, 0, 0, 19), 99));
  p.finishWorkOrder(c.no, { endAt: day(9, 0, 0, 19) }, { now: NOW2 });

  // A: sayimdan ONCE basladi (gun 21), SONRA bitti (gun 23); 20 parca ONCE (gun 21), 10 parca SONRA (gun 22, 02:00) uretildi.
  // Kullanicinin kendi ornegi: toplam 30 parca ama yalniz 10'u sayimdan SONRA - Merkez'den yalniz o 10'un kg'i dusulmeli, 30'un degil.
  const a = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 40, machineId: 'CNC-01', lengthMm: 13 }, { now: NOW2 });
  p.startWorkOrder(a.no, { startAt: day(8, 0, 0, 21) }, { now: day(8, 5, 0, 21) }); // 72 saat sinirini asmasin diye baslangica yakin "now"
  st.events.push(ev('CNC-01', day(9, 0, 0, 21), 20)); // cutoff'tan ONCE - ikinci kez dusulmemeli
  st.events.push(ev('CNC-01', day(2, 0, 0, 22), 10)); // cutoff'tan SONRA - gercekten yeni tuketim
  const fa = p.finishWorkOrder(a.no, { endAt: day(10, 0, 0, 23) }, { now: NOW2 });
  assert.equal(fa.result.produced, 30, 'dondurulmus TOPLAM 30 (20+10) - ama catch-up bunu kullanmamali');

  // B: sayimdan SONRA basladi (gun 23) ve bitti; TUM 15 parca zaten SONRA - TOPLAMLA birebir ayni cikmali.
  const b = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 30, machineId: 'CNC-03', lengthMm: 13 }, { now: NOW2 });
  p.startWorkOrder(b.no, { startAt: day(1, 0, 0, 23) }, { now: day(1, 5, 0, 23) });
  st.events.push(ev('CNC-03', day(2, 0, 0, 23), 15));
  st.events.push({ machineId: 'CNC-03', ts: day(2, 30, 0, 23), program: 'X', qty: 999, cycleSec: 24, gapMs: 0, suspect: true }); // supheli sicrama: sayilmamali
  p.finishWorkOrder(b.no, { endAt: day(3, 0, 0, 23) }, { now: NOW2 });

  const r = p.materialCatchUp({ cutoffMs: cutoff, now: NOW2 });
  assert.equal(r.rows.length, 2, 'C (cutoff\'tan tamamen once bitmis) hic dahil edilmedi');
  const ra = r.rows.find((x) => x.no === a.no);
  const rb = r.rows.find((x) => x.no === b.no);
  assert.deepEqual([ra.totalProduced, ra.sinceCutoffQty, ra.spansCutoff, ra.kg], [30, 10, true, 0.39], 'A: toplam 30 ama yalniz cutoff SONRASI 10 parca -> 10 x 0,039');
  assert.deepEqual([rb.totalProduced, rb.sinceCutoffQty, rb.spansCutoff, rb.kg], [15, 15, false, 0.585], 'B: hepsi zaten SONRA basladi, supheli olay sayilmadi -> TOPLAMLA ayni');
  assert.deepEqual([r.totals.orders, r.totals.spanning, r.totals.kg], [2, 1, 0.975]);
  const g = r.byMaterial.find((x) => x.material === 'HM614.YU23.00');
  assert.deepEqual([g.orders, g.kg], [2, 0.975], 'ayni hammadde iki is emrinden toplanir: 0,39 + 0,585');
  assert.deepEqual([g.stockKg, g.shortKg], [null, null], 'hic Mikro senkronu yoksa stok bilinmiyor -> null (0 degil)');
  assert.equal(r.totals.insufficient, 0, 'stok bilinmiyorsa "yetersiz" sayilmaz');

  // Kullanicinin gercek sorusu (2026-12-15): yakalanacak kg, Merkez'deki GUNCEL bilinen Mikro stogunu asarsa
  // gorunur olmali (virman muhtemelen reddedilecek) - asmiyorsa shortKg=0 (yeterli).
  p.db.replaceMaterialStock(
    [{ stockCode: 'HM614.YU23.00', depotNo: MERKEZ_DEPO_NO, materialKey: materialKey('HM614.YU23.00'), name: null, onHandKg: 0.5 }],
    { depotNos: [MERKEZ_DEPO_NO], now: NOW2 },
  );
  const r2 = p.materialCatchUp({ cutoffMs: cutoff, now: NOW2 });
  const g2 = r2.byMaterial.find((x) => x.material === 'HM614.YU23.00');
  assert.deepEqual([g2.stockKg, g2.shortKg], [0.5, 0.475], '0,975 kg gerekiyor ama Merkez\'de yalniz 0,5 kg var -> 0,475 kg eksik');
  assert.equal(r2.totals.insufficient, 1);

  p.db.replaceMaterialStock(
    [{ stockCode: 'HM614.YU23.00', depotNo: MERKEZ_DEPO_NO, materialKey: materialKey('HM614.YU23.00'), name: null, onHandKg: 50 }],
    { depotNos: [MERKEZ_DEPO_NO], now: NOW2 },
  );
  const r3 = p.materialCatchUp({ cutoffMs: cutoff, now: NOW2 });
  const g3 = r3.byMaterial.find((x) => x.material === 'HM614.YU23.00');
  assert.deepEqual([g3.stockKg, g3.shortKg], [50, 0], 'yeterli stok varsa eksik 0 (negatif degil)');
  assert.equal(r3.totals.insufficient, 0);

  assert.throws(() => p.materialCatchUp({ cutoffMs: NaN, now: NOW2 }), /kesim/i);
  assert.throws(() => p.materialCatchUp({ cutoffMs: 0, now: NOW2 }), /kesim/i);
  assert.throws(() => p.materialCatchUp({ cutoffMs: NOW2 + 1, now: NOW2 }), /kesim/i, 'gelecekte bir kesim ani kabul edilmez');
});

/** GERÇEK AĞ YOK: `p.mikro.client.call`'ı sahte bir fonksiyonla DEĞİŞTİRİR (product-depot.test.js'teki `kur({call})` ile
 * AYNI amaç, bu dosyanın kendi `kur()`'u mikroClient almadığı için burada doğrudan patch'leniyor). */
function sahteMikro(p, call = async () => ({ Data: { list: [{ evrakno_seri: 'CNCT', evrakno_sira: '1' }] } })) {
  p.mikroStock.writeEnabled = () => true;
  p.mikro.client.configured = () => true;
  const calls = [];
  p.mikro.client.call = async (endpoint, body, opts) => { calls.push({ endpoint, body, opts }); return call(endpoint, body); };
  return calls;
}

/** `SqlVeriOkuV2`'ye (yani `findUnmatchedSends`'in Mikro okumasına) sahte satırlar döner — `sahteMikro`'nun
 * yazma-odaklı mock'undan AYRI, çünkü `sqlQuery`'nin beklediği gövde şekli (`{Data:[{SQLResult1}]}`) farklı. */
function sahteMikroSql(p, rows) {
  p.mikro.client.configured = () => true;
  const calls = [];
  p.mikro.client.call = async (endpoint, body) => {
    calls.push({ endpoint, body });
    if (endpoint === 'SqlVeriOkuV2') return { Data: [{ SQLResult1: rows }] };
    return { Data: { list: [{ evrakno_seri: 'CNCT', evrakno_sira: '1' }] } };
  };
  return calls;
}

test('sayim sonrasi yakalama: GÖNDERİM TAKİBİ (material-catchup.js, 2026-12-15, kullanıcı isteği) — sentKg/remainingKg, shortKg artık KALAN ile kıyaslanır, AYNI (cutoff,hammadde) için delta doğru düşülür, FARKLI cutoff bağımsız defter', async () => {
  const { p, st } = kur();
  const cutoff = day(0, 0, 0, 22);
  const NOW2 = day(12, 0, 0, 24);
  const a = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 40, machineId: 'CNC-01', lengthMm: 13 }, { now: NOW2 });
  p.startWorkOrder(a.no, { startAt: day(1, 0, 0, 23) }, { now: day(1, 5, 0, 23) });
  st.events.push(ev('CNC-01', day(2, 0, 0, 23), 20)); // sayımdan sonra, 20 parça -> kg = 20 x 0,039 = 0,78
  p.finishWorkOrder(a.no, { endAt: day(3, 0, 0, 23) }, { now: NOW2 });

  const r0 = p.materialCatchUp({ cutoffMs: cutoff, now: NOW2 });
  const g0 = r0.byMaterial.find((x) => x.material === 'HM614.YU23.00');
  assert.deepEqual([g0.kg, g0.sentKg, g0.remainingKg], [0.78, 0, 0.78], 'hiç gönderim yokken remainingKg = kg (gross)');
  assert.deepEqual([r0.totals.kg, r0.totals.sentKg, r0.totals.remainingKg], [0.78, 0, 0.78]);

  const calls = sahteMikro(p);
  // Kısmi gönderim: 0,5 kg (0,78'in tamamı değil) - delta kalsın.
  const s1 = await p.materialCatchupSends.sendVirman({ cutoffMs: cutoff, material: 'HM614.YU23.00', kg: 0.5 }, { by: 'ortak', now: NOW2 });
  assert.equal(s1.sentKg, 0.5);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].opts, { nestInMikro: true });
  const satir = calls[0].body.evraklar[0].satirlar[0];
  assert.deepEqual(
    [satir.sth_stok_kod, satir.sth_miktar, satir.sth_cikis_depo_no, satir.sth_giris_depo_no, satir.sth_evraktip, satir.sth_tip, satir.sth_cins],
    ['HM614.YU23.00', 0.5, MERKEZ_DEPO_NO, MERKEZ_DEPO_NO, 6, 1, 3],
    'ÇIKAN (sarfiyat) virmanı, her zaman Merkez - admin hangi depo/yönü seçerse seçsin (panel bunu kilitler, bkz. dashboard)',
  );
  const r1 = p.materialCatchUp({ cutoffMs: cutoff, now: NOW2 });
  const g1 = r1.byMaterial.find((x) => x.material === 'HM614.YU23.00');
  assert.deepEqual([g1.kg, g1.sentKg, g1.remainingKg], [0.78, 0.5, 0.28], '0,78 - 0,5 = 0,28 kaldı (gross kg DEĞİŞMEDİ)');

  // Kalanı gönder: tam karşılanınca remainingKg 0'a düşer.
  await p.materialCatchupSends.sendVirman({ cutoffMs: cutoff, material: 'HM614.YU23.00', kg: 0.28 }, { now: NOW2 });
  const r2 = p.materialCatchUp({ cutoffMs: cutoff, now: NOW2 });
  const g2 = r2.byMaterial.find((x) => x.material === 'HM614.YU23.00');
  assert.deepEqual([g2.sentKg, g2.remainingKg], [0.78, 0]);
  assert.equal(calls.length, 2, 'iki ayrı (kısmi) gönderim, Mikro\'ya iki ayrı istek');

  // shortKg artık REMAINING ile kıyaslanır (gross kg ile DEĞİL): tamamı gönderildikten sonra Merkez'de 0 kg
  // bilinse bile "eksik" denmemeli (gönderilecek bir şey kalmadı).
  p.db.replaceMaterialStock(
    [{ stockCode: 'HM614.YU23.00', depotNo: MERKEZ_DEPO_NO, materialKey: materialKey('HM614.YU23.00'), name: null, onHandKg: 0 }],
    { depotNos: [MERKEZ_DEPO_NO], now: NOW2 },
  );
  const r3 = p.materialCatchUp({ cutoffMs: cutoff, now: NOW2 });
  const g3 = r3.byMaterial.find((x) => x.material === 'HM614.YU23.00');
  assert.deepEqual([g3.remainingKg, g3.shortKg], [0, 0], 'kalan 0 ise Merkez 0 kg bilinse bile eksik DEĞİL');

  // FARKLI bir cutoff'ta bu gönderimler HİÇ GÖRÜNMEZ - her sayım kendi defterini tutar.
  assert.equal(p.materialCatchupSends.sentKgFor(day(0, 0, 0, 21), materialKey('HM614.YU23.00')), 0, 'farklı cutoff, hiç gönderim görmemiş olmalı');
});

test('sendVirman: doğrulama hataları (geçersiz cutoff, kg<=0, boş hammadde) - Mikro\'ya hiç gidilmez', async () => {
  const { p } = kur();
  const calls = sahteMikro(p);
  await assert.rejects(() => p.materialCatchupSends.sendVirman({ cutoffMs: NaN, material: 'HM614.YU23.00', kg: 1 }));
  await assert.rejects(() => p.materialCatchupSends.sendVirman({ cutoffMs: 0, material: 'HM614.YU23.00', kg: 1 }));
  await assert.rejects(() => p.materialCatchupSends.sendVirman({ cutoffMs: NOW, material: 'HM614.YU23.00', kg: 0 }));
  await assert.rejects(() => p.materialCatchupSends.sendVirman({ cutoffMs: NOW, material: 'HM614.YU23.00', kg: -1 }));
  await assert.rejects(() => p.materialCatchupSends.sendVirman({ cutoffMs: NOW, material: '', kg: 1 }));
  assert.equal(calls.length, 0);
});

test('sendVirman: yazma KAPALIYKEN 409 mikro-write-disabled, Mikro\'ya hiçbir istek gitmez, hiçbir kayıt YAZILMAZ', async () => {
  const { p } = kur();
  const calls = sahteMikro(p);
  p.mikroStock.writeEnabled = () => false; // sahteMikro() zaten acik yapmisti, burada tekrar kapatiyoruz
  await assert.rejects(() => p.materialCatchupSends.sendVirman({ cutoffMs: NOW, material: 'HM614.YU23.00', kg: 1 }), (e) => e.status === 409 && e.code === 'mikro-write-disabled');
  assert.equal(calls.length, 0);
  assert.equal(p.materialCatchupSends.sentKgFor(NOW, materialKey('HM614.YU23.00')), 0, 'denenmedi: gecmise kaydedilmemis olmali');
});

test('sendVirman: Mikro hata dönerse BAŞARISIZ kaydedilir, remainingKg HÂLÂ gross kg (düşülmedi), yeniden denenebilir ve ikinci deneme başarıyla kapanır', async () => {
  const { p } = kur();
  let attempt = 0;
  sahteMikro(p, async () => { attempt += 1; if (attempt === 1) throw new Error('MikroAPI\'ye ulaşılamadı'); return { Data: { list: [{ evrakno_seri: 'CNCT', evrakno_sira: '9' }] } }; });
  await assert.rejects(() => p.materialCatchupSends.sendVirman({ cutoffMs: NOW, material: 'HM614.YU23.00', kg: 2 }), /ulaşılamadı/);
  assert.equal(p.materialCatchupSends.sentKgFor(NOW, materialKey('HM614.YU23.00')), 0);
  const r2 = await p.materialCatchupSends.sendVirman({ cutoffMs: NOW, material: 'HM614.YU23.00', kg: 2 }, { now: NOW });
  assert.equal(r2.sentKg, 2);
  assert.equal(r2.history.length, 2, 'başarısız deneme de tarihçede kalır');
});

test('HTTP: POST /api/planning/material/catch-up/virman-send', async () => {
  const { p } = kur();
  sahteMikro(p);
  const routes = createPlanningRoutes({ planning: p });
  const srv = http.createServer(async (req, res) => { if (!(await routes(req, res, new URL(req.url, 'http://x')))) res.writeHead(404).end(); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const r = await fetch(`${base}/api/planning/material/catch-up/virman-send`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cutoffMs: NOW, material: 'HM614.YU23.00', kg: 1.5 }),
    });
    const j = await r.json();
    assert.deepEqual([r.status, j.sentKg], [200, 1.5]);
  } finally {
    await new Promise((r) => srv.close(r));
    p.close();
  }
});

test('mergeCutoff: iki FARKLI cutoff\'ta ayri ayri birikmis gonderim gecmisi TEK cutoff altinda birlesir, AYNI hammaddenin iki kismi TOPLANIR - SAF SQL re-key, Mikro\'ya HICBIR ISTEK GITMEZ (2026-12-15, kullanicinin "Sayim ani sifirlandigi icin bazilarini 12:01den bazilarini 15:07den kestik" senaryosu)', async () => {
  const { p } = kur();
  const calls = sahteMikro(p);
  const cutoffA = day(0, 0, 0, 1); // "01.12 12:01" karsiligi, sembolik
  const cutoffB = day(3, 0, 0, 1); // "01.12 15:07" karsiligi, sembolik - FARKLI bir cutoff
  // Ayni hammadde (HM614.YU23.00) HER IKI cutoff'ta da ayri ayri gonderilmis olsun (kullanicinin gercek senaryosu).
  await p.materialCatchupSends.sendVirman({ cutoffMs: cutoffA, material: 'HM614.YU23.00', kg: 0.5 }, { now: NOW });
  await p.materialCatchupSends.sendVirman({ cutoffMs: cutoffB, material: 'HM614.YU23.00', kg: 0.3 }, { now: NOW });
  // Baska bir hammadde yalniz cutoffA'da gonderilmis olsun (tek-bucket, dokunulmamali diye kontrol icin).
  await p.materialCatchupSends.sendVirman({ cutoffMs: cutoffA, material: 'HM617.YU18.00', kg: 2 }, { now: NOW });
  assert.equal(calls.length, 3);

  const r = p.materialCatchupSends.mergeCutoff(cutoffB, cutoffA);
  assert.equal(r.movedRows, 1, 'yalniz cutoffB altindaki TEK satir tasinmali');
  assert.deepEqual(r.materials, ['HM614.YU23.00']);

  // cutoffA artik HER IKI gonderimin TOPLAMINI gormeli (0.5 + 0.3 = 0.8).
  assert.equal(p.materialCatchupSends.sentKgFor(cutoffA, materialKey('HM614.YU23.00')), 0.8);
  // cutoffB'de artik HICBIR SEY kalmamali (tasindi).
  assert.equal(p.materialCatchupSends.sentKgFor(cutoffB, materialKey('HM614.YU23.00')), 0);
  // Dokunulmamasi gereken hammadde etkilenmemis olmali.
  assert.equal(p.materialCatchupSends.sentKgFor(cutoffA, materialKey('HM617.YU18.00')), 2);
  assert.equal(calls.length, 3, 'merge Mikro\'ya HICBIR yeni istek atmamali - SAF SQL');
});

test('mergeCutoff: dogrulama hatalari (gecersiz/ayni cutoff) - Mikro\'ya hic gidilmez, hicbir satir tasinmaz', async () => {
  const { p } = kur();
  const calls = sahteMikro(p);
  assert.throws(() => p.materialCatchupSends.mergeCutoff(NaN, NOW), /sayım anı/i);
  assert.throws(() => p.materialCatchupSends.mergeCutoff(NOW, 0), /sayım anı/i);
  assert.throws(() => p.materialCatchupSends.mergeCutoff(NOW, NOW), /aynı olamaz/i);
  assert.equal(calls.length, 0);
});

test('HTTP: POST /api/planning/material/catch-up/merge-cutoff', async () => {
  const { p } = kur();
  sahteMikro(p);
  const cutoffA = day(0, 0, 0, 1);
  const cutoffB = day(3, 0, 0, 1);
  await p.materialCatchupSends.sendVirman({ cutoffMs: cutoffB, material: 'HM614.YU23.00', kg: 0.3 }, { now: NOW });
  const routes = createPlanningRoutes({ planning: p });
  const srv = http.createServer(async (req, res) => { if (!(await routes(req, res, new URL(req.url, 'http://x')))) res.writeHead(404).end(); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const r = await fetch(`${base}/api/planning/material/catch-up/merge-cutoff`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fromCutoffMs: cutoffB, toCutoffMs: cutoffA }),
    });
    const j = await r.json();
    assert.deepEqual([r.status, j.movedRows, j.materials], [200, 1, ['HM614.YU23.00']]);
    assert.equal(p.materialCatchupSends.sentKgFor(cutoffA, materialKey('HM614.YU23.00')), 0.3);
  } finally {
    await new Promise((r) => srv.close(r));
    p.close();
  }
});

test('findUnmatchedSends/applyReconciliation: Mikro\'da GERÇEKTEN gönderilmiş ama hiçbir satıra bağlanmamış virman (farklı/ikame hammadde ile), kg\'ya göre doğru satıra eşleşir; onaylanınca kalan 0 olur; AYNI eşleşme ikinci kez uygulanamaz (idempotent) — 2026-12-15, kullanıcının "hammadde değiştirip gönderdik ama sistemde görünmüyor" bulgusu', async () => {
  const { p, st } = kur();
  const cutoff = day(0, 0, 0, 10);
  bitmis(p, st, { start: day(1, 0, 0, 10), end: day(3, 0, 0, 10), qty: 20 }); // SR001.013 -> HM614.YU23.00, 20*0.039=0.78 kg
  const r0 = p.materialCatchUp({ cutoffMs: cutoff, now: NOW });
  const g0 = r0.byMaterial.find((x) => x.material === 'HM614.YU23.00');
  assert.deepEqual([g0.kg, g0.remainingKg], [0.78, 0.78]);
  assert.deepEqual(g0.sentMaterials, []);

  const sqlCalls = sahteMikroSql(p, [
    { stok_kod: 'HM614.YU99.00', sth_miktar: 0.78, sth_evrakno_seri: 'CNCT', sth_evrakno_sira: '42', sth_create_date: '2026-12-15 10:00:00' },
  ]);
  const found = await p.materialCatchupSends.findUnmatchedSends(cutoff, { now: NOW });
  assert.match(sqlCalls[0].body.SQLSorgu, /sth_evraktip = 6/);
  assert.match(sqlCalls[0].body.SQLSorgu, /sth_cikis_depo_no = 1/);
  assert.deepEqual(found.candidates, [{
    nominalMaterial: 'HM614.YU23.00', nominalKg: 0.78, sentMaterial: 'HM614.YU99.00',
    kg: 0.78, evrakSeri: 'CNCT', evrakSira: '42', at: '2026-12-15 10:00:00',
  }]);
  assert.deepEqual([found.ambiguousSends, found.ambiguousRows], [[], []]);

  const applied = p.materialCatchupSends.applyReconciliation({ cutoffMs: cutoff, matches: found.candidates }, { by: 'ortak', now: NOW });
  assert.deepEqual(applied, { applied: 1, skipped: 0 });

  const r1 = p.materialCatchUp({ cutoffMs: cutoff, now: NOW });
  const g1 = r1.byMaterial.find((x) => x.material === 'HM614.YU23.00');
  assert.deepEqual([g1.sentKg, g1.remainingKg], [0.78, 0]);
  assert.deepEqual(g1.sentMaterials, ['HM614.YU99.00']);

  const applied2 = p.materialCatchupSends.applyReconciliation({ cutoffMs: cutoff, matches: found.candidates }, { by: 'ortak', now: NOW });
  assert.deepEqual(applied2, { applied: 0, skipped: 1 }, 'ayni evrak ikinci kez eklenmez');
  p.close();
});

test('findUnmatchedSends: zaten BU cutoff\'ta dogru kayitli bir gonderim aday listesine hic GİRMEZ', async () => {
  const { p, st } = kur();
  const cutoff = day(0, 0, 0, 10);
  bitmis(p, st, { start: day(1, 0, 0, 10), end: day(3, 0, 0, 10), qty: 20 });
  sahteMikro(p, async () => ({ Data: { list: [{ evrakno_seri: 'CNCT', evrakno_sira: '7' }] } }));
  await p.materialCatchupSends.sendVirman({ cutoffMs: cutoff, material: 'HM614.YU23.00', kg: 0.78 }, { now: NOW });

  // SqlVeriOkuV2 artik AYNI (CNCT-7) evraki geri dondursun.
  p.mikro.client.call = async (endpoint) => {
    if (endpoint === 'SqlVeriOkuV2') {
      return { Data: [{ SQLResult1: [{ stok_kod: 'HM614.YU23.00', sth_miktar: 0.78, sth_evrakno_seri: 'CNCT', sth_evrakno_sira: '7', sth_create_date: 'x' }] }] };
    }
    throw new Error('beklenmeyen endpoint: ' + endpoint);
  };
  const found = await p.materialCatchupSends.findUnmatchedSends(cutoff, { now: NOW });
  assert.deepEqual([found.candidates, found.ambiguousSends, found.ambiguousRows], [[], [], []]);
  p.close();
});

test('findUnmatchedSends: ayni kg\'a esit IKI gonderim TEK satirla eslesirse belirsiz sayilir, candidates\'e KONMAZ', async () => {
  const { p, st } = kur();
  const cutoff = day(0, 0, 0, 10);
  bitmis(p, st, { start: day(1, 0, 0, 10), end: day(3, 0, 0, 10), qty: 20 }); // 0.78 kg
  sahteMikroSql(p, [
    { stok_kod: 'HM614.YU99.00', sth_miktar: 0.78, sth_evrakno_seri: 'CNCT', sth_evrakno_sira: '1', sth_create_date: 'x' },
    { stok_kod: 'HM614.YU88.00', sth_miktar: 0.78, sth_evrakno_seri: 'CNCT', sth_evrakno_sira: '2', sth_create_date: 'y' },
  ]);
  const found = await p.materialCatchupSends.findUnmatchedSends(cutoff, { now: NOW });
  assert.equal(found.candidates.length, 0);
  assert.equal(found.ambiguousRows.length, 1);
  assert.equal(found.ambiguousRows[0].nominalMaterial, 'HM614.YU23.00');
  assert.equal(found.ambiguousRows[0].candidateSends.length, 2);
  p.close();
});

test('findUnmatchedSends: tek bir gonderimin kg\'i IKI FARKLI satirla eslesirse belirsiz sayilir, candidates\'e KONMAZ (tekrarli girdi de olusmaz)', async () => {
  const { p, st } = kur();
  const cutoff = day(0, 0, 0, 10);
  bitmis(p, st, { machine: 'CNC-01', start: day(1, 0, 0, 10), end: day(3, 0, 0, 10), qty: 20 }); // HM614.YU23.00, 0.78 kg
  bitmis(p, st, { machine: 'CNC-03', start: day(1, 0, 0, 10), end: day(3, 0, 0, 10), qty: 20, used: 'HM614.YU77.00' }); // farkli materyal, AYNI 0.78 kg
  sahteMikroSql(p, [
    { stok_kod: 'HM614.YU99.00', sth_miktar: 0.78, sth_evrakno_seri: 'CNCT', sth_evrakno_sira: '1', sth_create_date: 'x' },
  ]);
  const found = await p.materialCatchupSends.findUnmatchedSends(cutoff, { now: NOW });
  assert.equal(found.candidates.length, 0);
  assert.equal(found.ambiguousSends.length, 1, 'ayni gonderim IKI satirla eslesse de TEK satirda gorunur (tekrarlanmaz)');
  assert.equal(found.ambiguousSends[0].evrakSira, '1');
  assert.deepEqual(found.ambiguousSends[0].candidateMaterials.sort(), ['HM614.YU23.00', 'HM614.YU77.00']);
  p.close();
});

test('findUnmatchedSends/applyReconciliation: dogrulama hatalari', async () => {
  const { p } = kur();
  await assert.rejects(() => p.materialCatchupSends.findUnmatchedSends(NaN), /sayım anı/i);
  p.mikro.client.configured = () => false;
  await assert.rejects(() => p.materialCatchupSends.findUnmatchedSends(NOW), /yapılandırılmadı/i);
  assert.throws(() => p.materialCatchupSends.applyReconciliation({ cutoffMs: NOW, matches: [] }), /matches/i);
  assert.throws(
    () => p.materialCatchupSends.applyReconciliation({ cutoffMs: NOW, matches: [{ nominalMaterial: 'X', kg: -1, evrakSeri: 'A', evrakSira: '1' }] }),
    /nominalMaterial, kg, evrakSeri, evrakSira/,
  );
  p.close();
});

test('sendVirman: actualMaterial verilince Mikro\'ya GERCEK/ikame kod gider, defter NOMINAL materyalin altinda kalir, sentMaterial gorunur', async () => {
  const { p } = kur();
  const cutoff = day(0, 0, 0, 10);
  const calls = sahteMikro(p);
  const s = await p.materialCatchupSends.sendVirman(
    { cutoffMs: cutoff, material: 'HM614.AA30.00XYU19.00', kg: 0.78, actualMaterial: 'HM614.AA30.00XYU18.00' },
    { now: NOW },
  );
  assert.equal(calls[0].body.evraklar[0].satirlar[0].sth_stok_kod, 'HM614.AA30.00XYU18.00', 'Mikro\'ya GERCEK/ikame kod gitmeli');
  assert.equal(s.sentKg, 0.78);
  const status = p.materialCatchupSends.statusFor(cutoff, materialKey('HM614.AA30.00XYU19.00'));
  assert.equal(status.history[0].sentMaterial, 'HM614.AA30.00XYU18.00');
  assert.equal(status.history[0].material, 'HM614.AA30.00XYU19.00', 'nominal kod ledger key\'inde degismez');
  assert.deepEqual(p.materialCatchupSends.sentMaterialsFor(cutoff, materialKey('HM614.AA30.00XYU19.00')), ['HM614.AA30.00XYU18.00']);

  // actualMaterial VERİLMEZSE (eski davranış) sentMaterial null kalir.
  const s2 = await p.materialCatchupSends.sendVirman({ cutoffMs: cutoff, material: 'HM617.YU18.00', kg: 0.3 }, { now: NOW });
  const status2 = p.materialCatchupSends.statusFor(cutoff, materialKey('HM617.YU18.00'));
  assert.equal(status2.history[0].sentMaterial, null);
  assert.deepEqual(p.materialCatchupSends.sentMaterialsFor(cutoff, materialKey('HM617.YU18.00')), []);
  assert.equal(calls[1].body.evraklar[0].satirlar[0].sth_stok_kod, 'HM617.YU18.00');
  p.close();
});

test('HTTP: GET/POST /api/planning/material/catch-up/reconcile', async () => {
  const { p, st } = kur();
  const cutoff = day(0, 0, 0, 10);
  bitmis(p, st, { start: day(1, 0, 0, 10), end: day(3, 0, 0, 10), qty: 20 });
  sahteMikroSql(p, [
    { stok_kod: 'HM614.YU99.00', sth_miktar: 0.78, sth_evrakno_seri: 'CNCT', sth_evrakno_sira: '5', sth_create_date: 'x' },
  ]);
  const routes = createPlanningRoutes({ planning: p });
  const srv = http.createServer(async (req, res) => { if (!(await routes(req, res, new URL(req.url, 'http://x')))) res.writeHead(404).end(); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const rGet = await fetch(`${base}/api/planning/material/catch-up/reconcile?cutoffMs=${cutoff}`);
    const jGet = await rGet.json();
    assert.equal(rGet.status, 200);
    assert.equal(jGet.candidates.length, 1);
    assert.equal(jGet.candidates[0].sentMaterial, 'HM614.YU99.00');

    const rPost = await fetch(`${base}/api/planning/material/catch-up/reconcile`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cutoffMs: cutoff, matches: jGet.candidates }),
    });
    const jPost = await rPost.json();
    assert.deepEqual([rPost.status, jPost.applied, jPost.skipped], [200, 1, 0]);
  } finally {
    await new Promise((r) => srv.close(r));
    p.close();
  }
});

test('fis takibi: yalniz biten is emri, cift fis yok, kg varsayilan hesaplanan / tek is emrinde elle, toplu evrak no, geri al, gecmis', async () => {
  const { p, st } = kur();
  const d = bitmis(p, st, { stock: 'Nİ002.001', machine: 'CNC-03', start: day(7, 0, 0, 11), end: day(8, 0, 0, 11), qty: 4 }); // dun (zaman cakismasi olmasin diye ilk)
  const a = bitmis(p, st, { start: day(7), end: day(9), qty: 30 });
  const b = bitmis(p, st, { stock: 'Nİ002.001', machine: 'CNC-03', start: day(7), end: day(10), qty: 20 });
  const c = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 40, machineId: 'CNC-01' }, { now: NOW });
  // `sendVirman: false` - bu test SALT YEREL isaretleme/bookkeeping mantigini sinar; Mikro'ya GERCEKTEN gonderme
  // akisi (varsayilan sendVirman:true) ayri testlerde (asagida) sahte bir Mikro istemcisiyle sinanir.
  await assert.rejects(p.markFis({ orders: [c.no], sendVirman: false }), (e) => e.code === 'bad-status');
  await assert.rejects(p.markFis({ orders: [], sendVirman: false }), /1–200/);
  await assert.rejects(p.markFis({ orders: ['2026999999'], sendVirman: false }), (e) => e.status === 404);
  await assert.rejects(p.markFis({ orders: [a.no, b.no], kg: 5, sendVirman: false }), /tek iş emri/);

  const r = await p.markFis({ orders: [a.no, b.no], docNo: 'SF-0042', note: 'ekim', sendVirman: false }, { by: 'ofis', now: NOW });
  assert.deepEqual(r, { marked: 2, kg: 3.3 });
  const g = p.getWorkOrder(a.no, { now: NOW });
  assert.deepEqual([g.consumption.fis.status, g.consumption.fis.docNo, g.consumption.fis.kg, g.consumption.fis.by, g.consumption.kg], ['girildi', 'SF-0042', 1.17, 'ofis', 1.17]);
  assert.match(g.events.at(-1).detail, /1.17 kg · evrak SF-0042 · ekim/);
  await assert.rejects(p.markFis({ orders: [a.no], sendVirman: false }), (e) => e.status === 409 && e.code === 'fis-exists' && /SF-0042/.test(e.message));

  assert.deepEqual(p.materialConsumption({ from: '2026-10-12', to: '2026-10-12', fis: 'bekleyen', now: NOW }).rows, []);
  assert.equal(p.materialConsumption({ from: '2026-10-12', to: '2026-10-12', fis: 'girildi', now: NOW }).rows.length, 2);
  assert.equal(p.materialConsumption({ from: '2026-10-12', to: '2026-10-12', now: NOW }).totals.pendingKg, 0);

  assert.deepEqual(p.clearFis({ orders: [b.no] }, { now: NOW }), { cleared: 1 });
  assert.throws(() => p.clearFis({ orders: [b.no] }), (e) => e.code === 'no-fis');
  // tek is emrinde Mikro'ya yazilan fiili kg elle girilebilir
  assert.deepEqual(await p.markFis({ orders: [b.no], kg: '2,2', docNo: 'SF-0043', sendVirman: false }, { now: NOW }), { marked: 1, kg: 2.2 });
  assert.equal(p.getWorkOrder(b.no, { now: NOW }).consumption.fis.kg, 2.2);

  // brut agirligi olmayan is emri: hesaplanamaz -> kg elle girilmeden fis kesilmez
  p.updateWorkOrder(d.no, { grossKg: 0.1065 }, { now: NOW }); // once agirlik var
  p.db.updateWorkOrder(d.no, { gross_kg: null }, { now: NOW }); // sonra silindi (eski/eksik kayit)
  await assert.rejects(p.markFis({ orders: [d.no], sendVirman: false }), (e) => e.code === 'no-weight');
  assert.equal((await p.markFis({ orders: [d.no], kg: 0.4, sendVirman: false }, { now: NOW })).kg, 0.4);
});

/* ============================== markFis: sendVirman VARSAYILAN (true) - hem virman GONDERIR hem isaretler (2026-12-21, kullanici istegi) */

test('markFis: sendVirman VARSAYILAN (true) - once Merkez\'den CIKAN sarfiyat virman fisi GONDERILIR, SONRA fis girildi isaretlenir', async () => {
  const { p, st } = kur();
  const calls = sahteMikro(p);
  const a = bitmis(p, st, { start: day(7), end: day(9), qty: 30 }); // SR001.013, HM614.YU23.00, 1.17 kg
  const r = await p.markFis({ orders: [a.no] }, { by: 'ofis', now: NOW }); // sendVirman hic verilmedi -> varsayilan true
  assert.deepEqual(r, { marked: 1, kg: 1.17, failed: [] });
  assert.equal(calls.length, 1, 'Mikro\'ya GERCEKTEN TEK bir virman cagrisi gider');
  const satir = calls[0].body.evraklar[0].satirlar[0];
  assert.deepEqual([satir.sth_stok_kod, satir.sth_miktar, satir.sth_cikis_depo_no, satir.sth_giris_depo_no, satir.sth_evraktip, satir.sth_tip, satir.sth_cins], ['HM614.YU23.00', 1.17, MERKEZ_DEPO_NO, MERKEZ_DEPO_NO, 6, 1, 3]);
  assert.equal(satir.sth_belge_no, a.no, 'is emri numarasi otomatik olarak Mikro\'nun Belge No (sth_belge_no) alanina yazilir (2026-12-21, kullanici istegi)');
  const g = p.getWorkOrder(a.no, { now: NOW });
  assert.equal(g.consumption.fis.status, 'girildi');
  assert.equal(g.consumption.fis.docNo, 'CNCT-1', 'docNo elle verilmediyse Mikro\'nun gercek evrak no\'suna dusuyor');
  assert.match(g.events.at(-1).detail, /1.17 kg · evrak CNCT-1 · Mikro'ya virman gönderildi/);
});

test('markFis: toplu gonderimde HER iş emri KENDI numarasiyla sth_belge_no gonderir (tek bir docNo kutusuna sigmayan N farkli deger)', async () => {
  const { p, st } = kur();
  const calls = sahteMikro(p);
  const a = bitmis(p, st, { start: day(2), end: day(4), qty: 30 });
  const b = bitmis(p, st, { start: day(6), end: day(8), qty: 10 });
  await p.markFis({ orders: [a.no, b.no], docNo: 'TOPLU-ORTAK' }, { now: NOW });
  assert.equal(calls.length, 2);
  const belgeNolar = calls.map((c) => c.body.evraklar[0].satirlar[0].sth_belge_no).sort();
  assert.deepEqual(belgeNolar, [a.no, b.no].sort(), 'docNo ORTAK kutuda ayni yazilsa bile, Mikroya giden belge no HER satirda KENDI is emri numarasidir');
});

test('markFis: docNo ELLE verilirse Mikro\'nun gercek evrak no\'sunun ONUNE GECER (fis_doc_no kullanicinin yazdigi kalir)', async () => {
  const { p, st } = kur();
  sahteMikro(p);
  const a = bitmis(p, st, { start: day(7), end: day(9), qty: 30 });
  await p.markFis({ orders: [a.no], docNo: 'SF-ELLE-1' }, { now: NOW });
  assert.equal(p.getWorkOrder(a.no, { now: NOW }).consumption.fis.docNo, 'SF-ELLE-1');
});

test('markFis: virman BASARISIZ olursa (TEK is emri) hata firlatilir, GIRILDI ISARETLENMEZ, pending kalir', async () => {
  const { p, st } = kur();
  const calls = sahteMikro(p, async () => { throw new Error('Mikro\'ya ulaşılamadı: zaman aşımı'); });
  const a = bitmis(p, st, { start: day(7), end: day(9), qty: 30 });
  await assert.rejects(p.markFis({ orders: [a.no] }, { now: NOW }), /zaman aşımı/);
  assert.equal(calls.length, 1, 'deneme GERCEKTEN yapildi (Mikro cagrisi gitti)');
  assert.equal(p.getWorkOrder(a.no, { now: NOW }).consumption.fis.status, 'bekliyor', 'basarisiz virman is emrini GIRILDI isaretlemez');
});

test('markFis: MIKRO_WRITE_ENABLED kapaliyken (varsayilan test ortami) sendVirman:true hic Mikro\'ya GITMEDEN reddeder, isaretlemez', async () => {
  const { p, st } = kur(); // sahteMikro HIC cagrilmadi - writeEnabled varsayilan false
  const a = bitmis(p, st, { start: day(7), end: day(9), qty: 30 });
  await assert.rejects(p.markFis({ orders: [a.no] }, { now: NOW }), (e) => e.code === 'mikro-write-disabled');
  assert.equal(p.getWorkOrder(a.no, { now: NOW }).consumption.fis.status, 'bekliyor');
});

test('markFis: TOPLU gonderimde biri BASARISIZ olursa YALNIZ o isaretlenmez, digerleri basariyla isaretlenir - hata FIRLATILMAZ, failed[] doner', async () => {
  const { p, st } = kur();
  const calls = sahteMikro(p, async (endpoint, body) => {
    const kod = body.evraklar[0].satirlar[0].sth_stok_kod;
    if (kod === 'HM617.YU18.00') throw new Error('Nİ002.001\'in hammaddesi reddedildi (test)');
    return { Data: { list: [{ evrakno_seri: 'CNCT', evrakno_sira: '7' }] } };
  });
  const a = bitmis(p, st, { start: day(7), end: day(9), qty: 30 }); // SR001.013, HM614.YU23.00 -> BASARILI
  const b = bitmis(p, st, { stock: 'Nİ002.001', machine: 'CNC-03', start: day(7), end: day(10), qty: 20 }); // HM617.YU18.00 -> BASARISIZ
  const r = await p.markFis({ orders: [a.no, b.no] }, { now: NOW });
  assert.equal(calls.length, 2, 'iki is emri de DENENDI, biri basarisiz oldu diye digeri atlanmadi');
  assert.deepEqual([r.marked, r.failed.length, r.failed[0].no], [1, 1, b.no]);
  assert.match(r.failed[0].error, /reddedildi/);
  assert.deepEqual(
    [p.getWorkOrder(a.no, { now: NOW }).consumption.fis.status, p.getWorkOrder(b.no, { now: NOW }).consumption.fis.status],
    ['girildi', 'bekliyor'],
    'basarili (a) girildi isaretlendi, basarisiz (b) pending kaldi - admin "Girildi…"yi b icin TEKRAR deneyebilir',
  );
});

test('markFis: hammadde yazili degilse (sendVirman varsayilan true) Mikro\'ya HIC GIDILMEDEN "no-material" hatasi verir', async () => {
  const { p, st } = kur();
  const calls = sahteMikro(p);
  const a = bitmis(p, st, { start: day(7), end: day(9), qty: 30 });
  p.db.updateWorkOrder(a.no, { material: null, used_material: null }, { now: NOW }); // hammadde hic yazili degil (eski/eksik kayit)
  await assert.rejects(p.markFis({ orders: [a.no] }, { now: NOW }), (e) => e.code === 'no-material');
  assert.equal(calls.length, 0, 'hammadde eksikse Mikro\'ya hic istek gitmez');
});

test('markFis: sendVirman:false ELLE zaten "Virman fişi kes (Mikro)…" ile gonderilmis bir is emri icin Mikro\'ya HIC GITMEDEN yalniz isaretler', async () => {
  const { p, st } = kur();
  const calls = sahteMikro(p); // yazma ACIK ve basarili olurdu - ama sendVirman:false hic cagirmamali
  const a = bitmis(p, st, { start: day(7), end: day(9), qty: 30 });
  const r = await p.markFis({ orders: [a.no], sendVirman: false, docNo: 'ELLE-GIRILDI-1' }, { now: NOW });
  assert.deepEqual(r, { marked: 1, kg: 1.17 }, 'eski kisiti olmayan [marked,kg] sekli, failed alani YOK');
  assert.equal(calls.length, 0, 'virman fisini zaten elle gonderdigini soyleyen admin icin Mikro\'ya IKINCI bir istek gitmemeli');
  assert.equal(p.getWorkOrder(a.no, { now: NOW }).consumption.fis.docNo, 'ELLE-GIRILDI-1');
});

test('sarfiyat gizleme: iş emri KAYDI SİLİNMEZ, yalnız rapordan/toplamlardan çıkar; yalnız fişi bekleyen gizlenebilir; geri getirilebilir', async () => {
  const { p, st } = kur();
  const a = bitmis(p, st, { start: day(7), end: day(9), qty: 30 }); // 1,17 kg, fisi bekliyor
  const b = bitmis(p, st, { stock: 'Nİ002.001', machine: 'CNC-03', start: day(7), end: day(10), qty: 20 }); // 2,13 kg
  await p.markFis({ orders: [b.no], sendVirman: false }, { now: NOW }); // b'nin fisi zaten girildi

  assert.throws(() => p.hideConsumption({ orders: [] }), /1–200/);
  assert.throws(() => p.hideConsumption({ orders: ['2026999999'] }), (e) => e.status === 404);
  assert.throws(() => p.hideConsumption({ orders: [b.no] }), (e) => e.status === 409 && e.code === 'fis-exists', 'fisi girilmis kayit gizlenemez');

  const r = p.hideConsumption({ orders: [a.no] }, { by: 'ofis', now: NOW });
  assert.deepEqual(r, { hidden: 1 });
  assert.deepEqual(p.hideConsumption({ orders: [a.no] }, { now: NOW }), { hidden: 1 }, 'zaten gizliyse no-op, hata vermez');

  const normal = p.materialConsumption({ from: '2026-10-12', to: '2026-10-12', now: NOW });
  assert.deepEqual(normal.rows.map((r2) => r2.no), [b.no], 'gizlenen (a) normal listede yok');
  assert.equal(normal.totals.orders, 1);
  assert.equal(normal.totals.hidden, 1, 'tarihte kac gizli satir oldugu toplamda her zaman gorunur');
  assert.deepEqual(normal.totals.orders === 1 && normal.rows.every((r2) => r2.no !== a.no), true);

  const gizli = p.materialConsumption({ from: '2026-10-12', to: '2026-10-12', hidden: true, now: NOW });
  assert.deepEqual(gizli.rows.map((r2) => [r2.no, r2.excluded]), [[a.no, true]], 'hidden:true -> YALNIZ gizli satirlar, fis filtresi yoksayilir');

  const g = p.getWorkOrder(a.no, { now: NOW });
  assert.equal(g.status, 'bitti', 'is emri KAYDI aynen duruyor, silinmedi');
  assert.match(g.events.at(-1).detail ?? '', /gizlendi|^$/); // detail yok (null), kind yeterli
  assert.equal(g.events.at(-1).kind, 'sarfiyat-listesinden-gizlendi');

  assert.throws(() => p.unhideConsumption({ orders: [b.no] }), (e) => e.code === 'not-hidden');
  assert.deepEqual(p.unhideConsumption({ orders: [a.no] }, { by: 'ofis', now: NOW }), { unhidden: 1 });
  assert.equal(p.materialConsumption({ from: '2026-10-12', to: '2026-10-12', now: NOW }).rows.length, 2, 'geri getirilince normal listede tekrar gorunur');
});

test('CSV: Excel uyumlu (BOM, sep=;, ondalik virgul), is emri bazli ve hammadde bazli', async () => {
  const { p, st } = kur();
  bitmis(p, st, { start: day(7), end: day(9), qty: 30, used: 'HM614.YU23.00' });
  bitmis(p, st, { stock: 'Nİ002.001', machine: 'CNC-03', start: day(7), end: day(10), qty: 20 });
  await p.markFis({ orders: [p.listWorkOrders({ status: 'bitti' }).items.find((w) => w.stockCode === 'SR001.013').no], docNo: 'SF-1', sendVirman: false }, { now: NOW });

  const is = p.materialCsv({ from: '2026-10-12', to: '2026-10-12', now: NOW }, 'is-emri');
  assert.equal(is.filename, 'sarfiyat-is-emirleri-2026-10-12_2026-10-12.csv');
  const lines = is.text.split('\r\n');
  assert.equal(lines[0], '﻿sep=;');
  assert.match(lines[1], /^İş emri;Bitiş;Tezgah;Stok kodu;Ürün;Hammadde \(kullanılan\);/);
  const a = lines.find((l) => l.includes('SR001.013'));
  assert.match(a, /;30;39;1,17;/, 'brut gram (39) ve sarfiyat kg ondalik virgulle');
  assert.match(a, /;girildi;SF-1;1,17$/);
  assert.match(lines.find((l) => l.includes('Nİ002.001')), /;bekliyor;;$/);

  const h = p.materialCsv({ from: '2026-10-12', to: '2026-10-12', now: NOW }, 'hammadde');
  assert.equal(h.filename, 'hammadde-sarfiyat-2026-10-12_2026-10-12.csv');
  assert.match(h.text, /Hammadde;İş emri;Adet;Sarfiyat \(kg\);Çubuk \(BOY\);Beklenen talaş \(kg\);Fişi bekleyen \(kg\)/);
  assert.match(h.text, /HM617.YU18.00;1;20;2,13;/);
});

test('depo stogu (F): "serbest" artik DOGRUDAN Mikro\'daki guncel stoktur - acik rezervasyon ve fis-girilmemis tuketim artik CIKARILMAZ ' +
  '(2026-12-14, kullanici "Girildi tusu hic kullanilmadi" dedi: eski cikarma gercek fis zaten girilmis stoktan ikinci kez dusuyordu)', async () => {
  const { p, st } = kur();
  // Yalniz MERKEZ (depotNo:1) sayilir (2026-12-01, kullanici karari: GECICI depo hammadde icin degil, bitmis
  // urun akisinin kendi deposu - bkz. planning.js#materialStock doc-comment); eskiden MERKEZ(150)+GECICI(50)=200
  // toplaniyordu, simdi yalniz MERKEZ'deki 200 kg tek satirda.
  p.db.replaceMaterialStock([
    { stockCode: 'HM614.YU23.00', depotNo: 1, materialKey: materialKey('HM614.YU23.00'), name: 'Pirinç çubuk', onHandKg: 200 },
  ], { depotNos: [1], now: NOW });

  const bos = p.materialStock({ now: NOW });
  assert.deepEqual(bos.rows, [{ materialKey: materialKey('HM614.YU23.00'), name: 'Pirinç çubuk', stockKg: 200, rezervKg: null, stockCodes: ['HM614.YU23.00'], freeKg: 200 }]);

  const w = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 100, machineId: 'CNC-01' }, { now: NOW });
  p.startWorkOrder(w.no, { startAt: day(7) }, { now: NOW });
  assert.equal(p.materialStock({ now: NOW }).rows[0].freeKg, 200, 'uretime baslamak artik stoktan hic dusmuyor');

  st.events.push(ev('CNC-01', day(7, 30), 100));
  p.finishWorkOrder(w.no, { endAt: day(8) }, { now: NOW });
  assert.equal(p.materialStock({ now: NOW }).rows[0].freeKg, 200, 'bitti, fis Mikro\'ya GIRILMEDI (girildi tusu hic kullanilmiyor) - yine de dusmuyor');

  await p.markFis({ orders: [w.no], sendVirman: false }, { now: NOW });
  assert.equal(p.materialStock({ now: NOW }).rows[0].freeKg, 200, 'fis isaretlemek de etkilemiyor (artik hicbir rezervasyon/fis durumu bu sayiyi degistirmiyor)');

  p.clearFis({ orders: [w.no] }, { now: NOW });
  assert.equal(p.materialStock({ now: NOW }).rows[0].freeKg, 200, 'geri alinca da degismez - tek kaynak Mikro\'daki stok');
});

test('HTTP: ihtiyac, sarfiyat (json ve csv), fis isaretle ve geri al', async () => {
  const { p, st } = kur();
  const w = bitmis(p, st, { start: day(7), end: day(9), qty: 30 });
  const routes = createPlanningRoutes({ planning: p });
  const srv = http.createServer(async (req, res) => {
    if (!(await routes(req, res, new URL(req.url, 'http://x')))) res.writeHead(404).end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const j = async (yol, method = 'GET', obj) => {
    const r = await fetch(base + yol, { method, headers: { 'content-type': 'application/json' }, ...(obj === undefined ? {} : { body: JSON.stringify(obj) }) });
    return { status: r.status, json: await r.json().catch(() => null), headers: r.headers };
  };
  try {
    assert.equal((await j('/api/planning/material/need')).status, 200);
    const acik = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 10, machineId: 'CNC-01' }, { now: NOW });
    const bir = await j(`/api/planning/material/need/${acik.no}`);
    assert.deepEqual([bir.status, bir.json.row.no, bir.json.group.kg], [200, acik.no, 0.39]);
    assert.deepEqual((await j(`/api/planning/material/need/${w.no}`)).json, { no: w.no, row: null, group: null });
    assert.equal((await j('/api/planning/material/need/2026999999')).status, 404);
    const q = '?from=2026-10-12&to=2026-10-12';
    const c = await j(`/api/planning/material/consumption${q}`);
    assert.equal(c.json.rows.length, 1);
    assert.equal(c.json.totals.pendingKg, 1.17);
    assert.equal((await j('/api/planning/material/consumption?from=bozuk')).status, 400);
    assert.equal((await j(`/api/planning/material/consumption${q}&fis=bozuk`)).json.fis, 'tumu', 'bilinmeyen filtre tumu sayilir');

    const csv = await fetch(`${base}/api/planning/material/consumption.csv${q}&view=hammadde`);
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('content-type'), /text\/csv/);
    assert.match(csv.headers.get('content-disposition'), /hammadde-sarfiyat-2026-10-12_2026-10-12\.csv/);
    assert.match(await csv.text(), /HM614.YU23.00;1;30;1,17;/);

    assert.equal((await j('/api/planning/material/fis', 'POST', { orders: [w.no], docNo: 'SF-9', sendVirman: false })).json.kg, 1.17);
    assert.equal((await j('/api/planning/material/fis', 'POST', { orders: [w.no], sendVirman: false })).json.code, 'fis-exists');
    assert.equal((await j('/api/planning/material/fis', 'POST', { orders: 'x', sendVirman: false })).status, 400);
    assert.equal((await j('/api/planning/material/fis/undo', 'POST', { orders: [w.no] })).json.cleared, 1);
    assert.equal((await j(`/api/planning/work-orders/${w.no}`)).json.consumption.fis.status, 'bekliyor');

    assert.equal((await j('/api/planning/material/consumption/hide', 'POST', { orders: [w.no] })).json.hidden, 1);
    assert.equal((await j(`/api/planning/material/consumption${q}`)).json.rows.length, 0, 'gizlendikten sonra normal listede yok');
    assert.equal((await j(`/api/planning/material/consumption${q}&hidden=1`)).json.rows.length, 1, 'hidden=1 ile goruluyor');
    assert.equal((await j(`/api/planning/work-orders/${w.no}`)).json.status, 'bitti', 'is emri KAYDI silinmedi');
    assert.equal((await j('/api/planning/material/consumption/unhide', 'POST', { orders: [w.no] })).json.unhidden, 1);
    assert.equal((await j(`/api/planning/material/consumption${q}`)).json.rows.length, 1, 'geri getirilince tekrar goruluyor');

    const cu = await j(`/api/planning/material/catch-up?cutoffMs=${day(0)}`);
    assert.equal(cu.status, 200);
    assert.deepEqual(cu.json.rows.map((x) => [x.no, x.sinceCutoffQty, x.spansCutoff]), [[w.no, 30, false]], 'cutoff is emrinden once -> TAM adet, is emri sayimdan sonra basladigi icin spansCutoff=false');
    assert.equal((await j('/api/planning/material/catch-up?cutoffMs=abc')).status, 400, 'gecersiz cutoffMs reddedilir');
  } finally {
    await new Promise((r) => srv.close(r));
    p.close();
  }
});
