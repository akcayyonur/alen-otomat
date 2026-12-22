/**
 * Paketleme formu (EYS.FR.007): vardiya sayfasi, satir dogrulama, koli ici adedin OGRENILMESI ve onerisi, duzeltme / iptal, is emri toplami,
 * yetki ve kapali bolum. TUM veriler sentetiktir.
 *
 * Calistirma:  npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Planning } from './planning.js';
import { createPlanningRoutes } from './routes.js';
import { classify } from '../auth/policy.js';
import { docx } from './test/doc-fixture.js';

const NOW = new Date(2026, 9, 15, 10).getTime(); // gunduz vardiyasi
const ISEMRI = [
  'ÜRETİM EMRİ NO;TARİH;MAMÜL ADI;ALEN KOD;MÜŞTERİ KODU;MAKİNA NO;ADET;HAMMADDE;ALTERNATİF HM;ÜRETİM SN;HM TOPLAM;BRÜT GR;NET GR',
  '2026000001;02.01.2026;123456789 TEST SOMUN A;SR001.013;;CNC;3500;HM614.YU23.00;;27;62,65;0,039;0,0078',
  '2026000002;03.01.2026;ORNEK NIPEL;SR002.013;;CNC;100;HM614.YU23.00;;27;5;0,039;0,0078',
  '',
].join('\r\n');

function kur(opts = {}) {
  const p = new Planning({ dbFile: ':memory:', listMachines: () => [{ id: 'CNC-01', name: 'Torna 1' }], productionEvents: () => [], liveMachine: () => null, ...opts });
  p.importFile(Buffer.from(ISEMRI, 'utf8'));
  return p;
}
const satir = (ek = {}) => ({ stockCode: 'SR001.013', operator: 'Ayşe', boxes: 3, boxQty: 300, halfQty: 183, visualCheck: true, scrapQty: 3, ...ek });

test('sayfa: bos vardiya; satir eklenince toplam = koli x koli ici adet + yarim koli; hurda ayri; varsayilan tarih/vardiya simdiki uretim gunu', () => {
  const p = kur();
  const bos = p.packing.sheet({}, { now: NOW });
  assert.deepEqual([bos.day, bos.shift, bos.shiftLabel, bos.rows.length, bos.airBar], ['2026-10-15', 'gunduz', 'Gündüz', 0, null]);
  const r = p.packing.addRow(satir(), { by: 'fabrika', now: NOW });
  assert.deepEqual([r.total, r.boxes, r.boxQty, r.halfQty, r.visualCheck, r.scrapQty, r.operator, r.createdBy], [1083, 3, 300, 183, true, 3, 'Ayşe', 'fabrika']);
  assert.deepEqual([r.productName, r.customerCode], ['123456789 TEST SOMUN A', '123456789'], 'urun adi ve musteri urun kodu satira kopyalanir');
  p.packing.addRow(satir({ stockCode: 'SR002.013', boxes: 1, boxQty: 567, halfQty: null, scrapQty: 43, visualCheck: false }), { now: NOW });
  const s = p.packing.sheet({}, { now: NOW });
  assert.deepEqual(s.totals, { rows: 2, boxes: 4, pieces: 1083 + 567, scrap: 46 });
  // gece vardiyasi ve baska gun ayri sayfadir
  assert.equal(p.packing.sheet({ day: '2026-10-15', shift: 'gece' }, { now: NOW }).rows.length, 0);
  assert.equal(p.packing.sheet({ day: '2026-10-14' }, { now: NOW }).rows.length, 0);
  p.close();
});

test('sayfa basligi: hava basinci kaydedilir / silinir; gecersiz tarih, vardiya, basinc reddedilir', () => {
  const p = kur();
  assert.equal(p.packing.setAirBar({ airBar: '7,5' }, { by: 'ali', now: NOW }).airBar, 7.5);
  assert.equal(p.packing.sheet({}, { now: NOW }).airBar, 7.5);
  assert.equal(p.packing.sheet({ shift: 'gece' }, { now: NOW }).airBar, null, 'vardiya basina ayri');
  assert.equal(p.packing.setAirBar({ airBar: '' }, { now: NOW }).airBar, null);
  assert.throws(() => p.packing.setAirBar({ airBar: 25 }, { now: NOW }), /0 ile 20 bar/);
  assert.throws(() => p.packing.sheet({ day: '2026-13-40' }, { now: NOW }), /yyyy-aa-gg/);
  assert.throws(() => p.packing.sheet({ shift: 'ogle' }, { now: NOW }), /gunduz ya da gece/);
  p.close();
});

test('satir dogrulama: urun karti, operator, adetler, is emri eslesmesi', () => {
  const p = kur();
  const a = (ek) => p.packing.addRow(satir(ek), { now: NOW });
  assert.throws(() => a({ stockCode: 'SR999.999' }), (e) => e.status === 404 && e.code === 'no-product');
  assert.throws(() => a({ stockCode: '' }), /Ürün/);
  assert.throws(() => a({ operator: '  ' }), /Operatör ismi/);
  assert.throws(() => a({ boxes: 2, boxQty: 0 }), /koli içi adet de girilmeli/);
  assert.throws(() => a({ boxes: 0, boxQty: 0, halfQty: null, scrapQty: null }), /Adet girilmedi/);
  assert.throws(() => a({ boxes: -1 }), /tam sayı/);
  assert.throws(() => a({ boxQty: 12.5 }), /tam sayı/);
  assert.throws(() => a({ woNo: '2026009999' }), (e) => e.status === 404);
  const w2 = p.createWorkOrder({ stockCode: 'SR002.013', targetQty: 100 }, { now: NOW });
  assert.throws(() => a({ woNo: w2.no }), (e) => e.status === 409 && e.code === 'wo-mismatch', 'baska urunun is emri');
  const w1 = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 100 }, { now: NOW });
  assert.equal(a({ woNo: w1.no }).woNo, w1.no);
  assert.equal(a({ boxes: 0, boxQty: 0, halfQty: null, scrapQty: 9 }).total, 0, 'yalniz hurda satiri olabilir');
  assert.equal(a({ boxes: 0, boxQty: 0, halfQty: 120, scrapQty: null }).total, 120, 'yalniz yarim koli');
  p.close();
});

test('OGRENME: ilk koli standart koli ici adedi urun kartina yazar (bir kere, "elle duzenlendi" sayilmaz); sonraki paketlemeler degistirmez; yarim koli ogretmez', () => {
  const p = kur();
  assert.equal(p.getProduct('SR001.013').boxQty, null);
  const yarim = p.packing.addRow(satir({ boxes: 0, boxQty: 0, halfQty: 90, scrapQty: null }), { now: NOW });
  assert.deepEqual([yarim.learned, p.getProduct('SR001.013').boxQty], [false, null], 'tam koli yok: ogrenilmez');

  const ilk = p.packing.addRow(satir({ boxes: 2, boxQty: 300 }), { now: NOW });
  assert.deepEqual([ilk.learned, ilk.standardBoxQty], [true, 300]);
  const kart = p.getProduct('SR001.013');
  assert.deepEqual([kart.boxQty, kart.edited], [300, false], 'kart elle duzenlenmis sayilmaz: Excel iceri almasi onu guncellemeye devam eder');

  const ikinci = p.packing.addRow(satir({ boxes: 1, boxQty: 567 }), { now: NOW }); // kutuya fazla sikistirilmis
  assert.deepEqual([ikinci.learned, ikinci.standardBoxQty, p.getProduct('SR001.013').boxQty], [false, 300, 300], '+- degisimi standardi oynatmaz');
  // yonetici urun kartindan degistirir
  p.updateProduct('SR001.013', { boxQty: 310 });
  assert.equal(p.getProduct('SR001.013').boxQty, 310);
  assert.throws(() => p.updateProduct('SR001.013', { boxQty: 12.5 }), /tam sayı/);
  assert.equal(p.updateProduct('SR001.013', { boxQty: null }).boxQty, null);
  p.close();
});

test('duzeltme ve iptal: duzeltme toplami yeniler (urun degismez); iptal edilen satir sayfada ve toplamda yok, kayitta durur', () => {
  const p = kur();
  const r = p.packing.addRow(satir(), { now: NOW });
  const d = p.packing.updateRow(r.id, { boxes: 4, halfQty: 10, operator: 'Canan' }, { by: 'ali', now: NOW + 1000 });
  assert.deepEqual([d.boxes, d.total, d.operator, d.stockCode, d.updatedBy], [4, 1210, 'Canan', 'SR001.013', 'ali']);
  assert.throws(() => p.packing.updateRow(r.id, { boxes: 2, boxQty: 0 }, { now: NOW }), /koli içi adet/);
  assert.equal(p.packing.sheet({}, { now: NOW }).totals.pieces, 1210);

  p.packing.voidRow(r.id, { reason: 'yanlış ürün' }, { by: 'ali', now: NOW });
  assert.equal(p.packing.sheet({}, { now: NOW }).rows.length, 0);
  assert.deepEqual({ ...p.db.db.prepare('SELECT void_reason, voided_by FROM packing_rows WHERE id = ?').get(r.id) }, { void_reason: 'yanlış ürün', voided_by: 'ali' });
  assert.throws(() => p.packing.updateRow(r.id, {}, { now: NOW }), (e) => e.status === 404);
  assert.throws(() => p.packing.voidRow(9999, {}, { now: NOW }), (e) => e.status === 404);
  p.close();
});

test('oneri: standart koli ici adet, son paketlemelerde sik gorulenler, secilebilir is emirleri (uretimde once), etiket dosyalari', () => {
  const p = kur();
  assert.deepEqual(p.packing.suggest('SR001.013'), {
    stockCode: 'SR001.013', name: '123456789 TEST SOMUN A', customerCode: '123456789', boxQty: null, common: [], orders: [], stickers: [], packingSpec: null,
  });
  for (const q of [300, 300, 310, 300, 567]) p.packing.addRow(satir({ boxes: 1, boxQty: q, halfQty: null }), { now: NOW });
  const bekleyen = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 50 }, { now: NOW });
  const eski = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 50, machineId: 'CNC-01' }, { now: NOW });
  p.startWorkOrder(eski.no, {}, { now: NOW });
  const etiket = p.quality.addProductFile('SR001.013', 'etiket', { name: 'SR001.013 etiket.docx', data: docx('SR001.013') }, { now: NOW });

  const s = p.packing.suggest('sr001.013'); // kucuk harf de olur
  assert.equal(s.boxQty, 300, 'ilk tam koli');
  assert.deepEqual(s.common, [{ boxQty: 300, count: 3 }, { boxQty: 567, count: 1 }, { boxQty: 310, count: 1 }].sort((a, b) => b.count - a.count || b.boxQty - a.boxQty));
  assert.deepEqual(s.orders.map((o) => [o.no, o.status]), [[eski.no, 'uretimde'], [bekleyen.no, 'planlandi']]);
  assert.deepEqual(s.stickers, [{ id: etiket.id, name: 'SR001.013 etiket.docx', size: etiket.size, folder: '' }]);
  assert.throws(() => p.packing.suggest('SR999.999'), (e) => e.status === 404);
  p.close();
});

test('paketleme listesi (EYS.LS.005): ilk kez paketlenen urun bos kalan alanlara ogrenir, var olan kayda dokunmaz, oneri once bu listeden gelir', () => {
  const p = kur();
  // ilk satir: urunun hic paketleme listesi kaydi yok -> girilen alanlar ogrenilir
  p.packing.addRow(satir({
    boxes: 2, boxQty: 500, musteri: 'AYVAZ', koliBoyutu: '25 X 25 X 17', kasaOzelligi: 'STANDART', katSayisi: '3 X 85', koliEtiketi: 'QR', koliAgirligiKg: '12,5',
  }), { now: NOW });
  let spec = p.packingSpecs.find(p.db.getProduct('SR001.013').codeKey);
  assert.deepEqual(
    [spec.musteri, spec.koliBoyutu, spec.kasaOzelligi, spec.katSayisi, spec.koliIciAdet, spec.koliEtiketi, spec.koliAgirligiKg],
    ['AYVAZ', '25 X 25 X 17', 'STANDART', '3 X 85', 500, 'QR', 12.5],
  );
  // ikinci satir: ayni urun icin farkli deger girilse bile DOLU alanlara dokunulmaz (yalniz ilk oyrenme)
  p.packing.addRow(satir({ boxes: 1, boxQty: 600, musteri: 'BASKA MUSTERI' }), { now: NOW });
  spec = p.packingSpecs.find(p.db.getProduct('SR001.013').codeKey);
  assert.equal(spec.musteri, 'AYVAZ', 'dolu alan ezilmedi');
  assert.equal(spec.koliIciAdet, 500, 'koli ici adet de ezilmedi');
  // oneri artik bu listeden geliyor (products.box_qty'den DEGIL, ilk satirda o da 500 oldu zaten ayrica)
  const s = p.packing.suggest('SR001.013');
  assert.equal(s.boxQty, 500);
  assert.deepEqual(s.packingSpec.musteri, 'AYVAZ');
  p.close();
});

test('paketleme listesi: elle "Duzenle" ile BOS olan alan sonradan paketleme formundan ogrenilebilir (yalniz bos alanlar)', () => {
  const p = kur();
  p.packingSpecs.update('SR001.013', { musteri: 'AYVAZ', koliBoyutu: '25 X 25 X 17' }, { now: NOW });
  p.packing.addRow(satir({ boxes: 1, boxQty: 300, musteri: 'BASKA', kasaOzelligi: 'STANDART', koliAgirligiKg: '9' }), { now: NOW });
  const spec = p.packingSpecs.find(p.db.getProduct('SR001.013').codeKey);
  assert.equal(spec.musteri, 'AYVAZ', 'elle girilen dolu alan korunur');
  assert.equal(spec.koliBoyutu, '25 X 25 X 17', 'elle girilen dolu alan korunur');
  assert.equal(spec.kasaOzelligi, 'STANDART', 'bos olan alan satirdan ogrenildi');
  assert.equal(spec.koliAgirligiKg, 9, 'bos olan alan satirdan ogrenildi');
  assert.equal(spec.koliIciAdet, 300, 'koli ici adet de bos oldugu icin ogrenildi');
  p.close();
});

test('IZLENEBILIRLIK: satir urun tanitim kartina (crates) baglanir; is emri secilmeden kart secilemez, kart baska is emrine aitse reddedilir', () => {
  const p = kur();
  const w = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 100, machineId: 'CNC-01' }, { now: NOW });
  p.startWorkOrder(w.no, {}, { now: NOW });
  const k1 = p.issueCard(w.no, {}, { by: 'ali', now: NOW });
  const k2 = p.issueCard(w.no, {}, { by: 'ali', now: NOW + 1000 });
  p.finishWorkOrder(w.no, {}, { now: NOW + 2000 }); // tezgahi serbest birak: kart basma 'bitti' durumunda da calisir
  const w2 = p.createWorkOrder({ stockCode: 'SR002.013', targetQty: 50, machineId: 'CNC-01' }, { now: NOW });
  p.startWorkOrder(w2.no, {}, { now: NOW + 2000 });
  const kBaska = p.issueCard(w2.no, {}, { by: 'ali', now: NOW + 2000 });

  // is emri secilmeden kart secilemez
  assert.throws(() => p.packing.addRow(satir({ crateIds: [k1.id] }), { now: NOW }), /önce iş emri seçilmeli/);
  // baska is emrinin karti reddedilir
  assert.throws(() => p.packing.addRow(satir({ woNo: w.no, crateIds: [kBaska.id] }), { now: NOW }), (e) => e.status === 409 && e.code === 'crate-mismatch');
  // olmayan kart id'si
  assert.throws(() => p.packing.addRow(satir({ woNo: w.no, crateIds: [999999] }), { now: NOW }), (e) => e.status === 409 && e.code === 'crate-mismatch');

  // tek kart: cardNo + tezgah dogru cikar
  const r = p.packing.addRow(satir({ woNo: w.no, crateIds: [k1.id] }), { now: NOW });
  assert.deepEqual(r.crateIds, [k1.id]);
  assert.deepEqual(r.crateCards, [{ id: k1.id, cardNo: 'K000001', state: 'kapali', machineId: 'CNC-01' }]);

  // birden fazla kart, tekrar edenler silinir; sheet() de kart bilgisini tasir
  const r2 = p.packing.addRow(satir({ woNo: w.no, stockCode: 'SR001.013', crateIds: [k2.id, k1.id, k2.id] }), { now: NOW });
  assert.deepEqual(r2.crateIds, [k2.id, k1.id]);
  const s = p.packing.sheet({}, { now: NOW });
  assert.deepEqual(s.rows.find((x) => x.id === r2.id).crateCards.map((c) => c.cardNo), ['K000002', 'K000001']);

  // duzeltme: kart listesi guncellenebilir, bos verilince kaldirilir
  const d = p.packing.updateRow(r.id, { crateIds: [k2.id] }, { now: NOW });
  assert.deepEqual(d.crateIds, [k2.id]);
  const bos = p.packing.updateRow(r.id, { crateIds: [] }, { now: NOW });
  assert.deepEqual([bos.crateIds, bos.crateCards], [[], []]);

  // cardsForOrder: dar uc, is emrindeki kartlari listeler (tezgahbasi yetkisine bagli degil)
  assert.deepEqual(p.packing.cardsForOrder(w.no).map((c) => c.cardNo), ['K000001', 'K000002']);
  assert.deepEqual(p.packing.cardsForOrder(''), []);
  assert.throws(() => p.packing.cardsForOrder('2026009999'), (e) => e.status === 404);
  p.close();
});

test('is emri ayrintisinda paketleme toplami: satir, koli, adet, hurda (iptal edilenler hariç)', () => {
  const p = kur();
  const w = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 2000 }, { now: NOW });
  assert.deepEqual(p.getWorkOrder(w.no, { now: NOW }).packing, { rows: 0, boxes: 0, pieces: 0, scrap: 0 });
  p.packing.addRow(satir({ woNo: w.no }), { now: NOW });
  const iptal = p.packing.addRow(satir({ woNo: w.no, boxes: 1, boxQty: 100, halfQty: null, scrapQty: 5 }), { now: NOW });
  p.packing.addRow(satir({ boxes: 9, boxQty: 9 }), { now: NOW }); // is emrine bagli degil
  p.packing.voidRow(iptal.id, {}, { now: NOW });
  assert.deepEqual(p.getWorkOrder(w.no, { now: NOW }).packing, { rows: 1, boxes: 3, pieces: 1083, scrap: 3 });
  p.close();
});

test('scrapByProduct (Hurda analizi "Miktarlar" sekmesi, 2026-12-16): fromKey/toKey verilmezse TUM zamanlar toplanir, iptal edilen ve hurdasiz satirlar disarida kalir', () => {
  const p = kur();
  p.packing.addRow(satir({ scrapQty: 100 }), { now: NOW }); // is emrine bagli degil, yine de sayilmali
  p.packing.addRow(satir({ scrapQty: 50 }), { now: NOW }); // ayni urun, IKINCI satir - TOPLANIR
  const iptal = p.packing.addRow(satir({ scrapQty: 7 }), { now: NOW });
  p.packing.voidRow(iptal.id, {}, { now: NOW }); // iptal edilen hurdasi SAYILMAZ
  p.packing.addRow(satir({ stockCode: 'SR002.013', boxes: 1, boxQty: 10, halfQty: null, scrapQty: null }), { now: NOW }); // hurdasiz - hic sutuna girmez
  const g = p.packing.scrapByProduct();
  assert.equal(g.length, 1, 'yalniz SR001.013; SR002.013 hic hurda uretmedigi icin HAVING ile elendi');
  assert.deepEqual([g[0].stockCode, g[0].scrapQty], ['SR001.013', 150], 'iki satir TOPLANDI, iptal edilenin 7si dahil degil');
  p.close();
});

test('scrapByProduct: fromKey/toKey verilince (Hurda analizi "Miktarlar" sekmesi tarih araligi, 2026-12-17) yalniz o vardiya gunleri araligi sayilir', () => {
  const p = kur();
  p.packing.addRow(satir({ day: '2026-10-05', scrapQty: 100 }));
  p.packing.addRow(satir({ day: '2026-10-15', scrapQty: 50 }));
  p.packing.addRow(satir({ day: '2026-10-25', scrapQty: 20 }));
  const g = p.packing.scrapByProduct({ fromKey: '2026-10-10', toKey: '2026-10-20' });
  assert.equal(g.length, 1);
  assert.equal(g[0].scrapQty, 50, 'yalniz 15 Ekim (araliga dahil); 5 ve 25 Ekim DISARIDA');
  // sinirlar DAHIL (BETWEEN)
  const g2 = p.packing.scrapByProduct({ fromKey: '2026-10-05', toKey: '2026-10-05' });
  assert.deepEqual([g2.length, g2[0]?.scrapQty], [1, 100], 'tek gunluk aralik, baslangic/bitis DAHIL');
  p.close();
});

/* -------------------------------------------------------- "Aralik" gorunumu (gun gun + interval, 2026-12-17) */

test('rangeReport: aralikta GUN x VARDIYA toplamlari (byDay) + GENEL toplam (totals) + tum satirlar (rows); iptal edilen ve aralik disi satirlar DISARIDA', () => {
  const p = kur();
  p.packing.addRow(satir({ day: '2026-10-10', shift: 'gunduz', operator: 'Ayşe', boxes: 2, boxQty: 100, halfQty: null, scrapQty: 5 }));
  p.packing.addRow(satir({ day: '2026-10-10', shift: 'gunduz', operator: 'Mehmet', boxes: 1, boxQty: 50, halfQty: null, scrapQty: 0 })); // AYNI gun+vardiya - IKINCI satir, byDay TOPLANMALI
  p.packing.addRow(satir({ day: '2026-10-10', shift: 'gece', boxes: 1, boxQty: 20, halfQty: null, scrapQty: 2 })); // AYNI gun, FARKLI vardiya - ayri byDay grubu
  p.packing.addRow(satir({ day: '2026-10-12', shift: 'gunduz', boxes: 1, boxQty: 10, halfQty: null, scrapQty: 1 })); // farkli GUN
  const iptal = p.packing.addRow(satir({ day: '2026-10-11', shift: 'gunduz', boxes: 1, boxQty: 999, halfQty: null, scrapQty: 999 }));
  p.packing.voidRow(iptal.id, {});
  p.packing.addRow(satir({ day: '2026-10-25', shift: 'gunduz', boxes: 1, boxQty: 777, halfQty: null, scrapQty: 77 })); // ARALIK DISI (toKey'den sonra)

  const r = p.packing.rangeReport({ fromKey: '2026-10-10', toKey: '2026-10-20' });
  assert.equal(r.rows.length, 4, 'iptal edilen ve 25 Ekim (aralik disi) satirlar sayilmadi');
  assert.ok(r.rows.every((x) => x.day >= '2026-10-10' && x.day <= '2026-10-20'));
  assert.ok(r.rows[0].shiftLabel, 'her satir kendi vardiya ADINI (Gündüz/Gece) tasiyor');

  assert.equal(r.byDay.length, 3, '10 Ekim gunduz, 10 Ekim gece, 12 Ekim gunduz - 3 AYRI grup');
  const g1010gunduz = r.byDay.find((x) => x.day === '2026-10-10' && x.shift === 'gunduz');
  assert.deepEqual([g1010gunduz.rows, g1010gunduz.boxes, g1010gunduz.pieces, g1010gunduz.scrap, g1010gunduz.shiftLabel],
    [2, 3, 200 + 50, 5, 'Gündüz'], 'AYNI gun+vardiyadaki IKI satir TOPLANDI (2 koli, 250 adet, 5 hurda)');
  const g1010gece = r.byDay.find((x) => x.day === '2026-10-10' && x.shift === 'gece');
  assert.deepEqual([g1010gece.rows, g1010gece.pieces, g1010gece.shiftLabel], [1, 20, 'Gece']);

  assert.deepEqual([r.totals.rows, r.totals.boxes, r.totals.pieces, r.totals.scrap], [4, 2 + 1 + 1 + 1, 250 + 20 + 10, 5 + 0 + 2 + 1], 'genel toplam = TUM 4 satirin toplami');
  // sinirlar DAHIL (BETWEEN)
  const r2 = p.packing.rangeReport({ fromKey: '2026-10-10', toKey: '2026-10-10' });
  assert.equal(r2.rows.length, 3, 'tek gunluk aralik, baslangic/bitis DAHIL (10 Ekim gunduz x2 + gece x1)');
  p.close();
});

test('Planning#packingRangeReport/packingRangeCsv (uctan uca): #dayRange ile AYNI varsayilan/kisit, iki CSV gorunumu Excel uyumlu', () => {
  const p = kur();
  p.packing.addRow(satir({ day: '2026-10-05', shift: 'gunduz', scrapQty: 3 }), { now: NOW });
  p.packing.addRow(satir({ day: '2026-10-15', shift: 'gece', scrapQty: 1 }), { now: NOW });

  // Varsayilan araliga NOW (15 Ekim) ustunden #dayRange ile AYNI kural: bu ayin basindan bugune
  const rep = p.packingRangeReport({ now: NOW });
  assert.deepEqual([rep.from, rep.to], ['2026-10-01', '2026-10-15']);
  assert.equal(rep.rows.length, 2);

  const rep2 = p.packingRangeReport({ from: '2026-10-10', to: '2026-10-20', now: NOW });
  assert.equal(rep2.rows.length, 1, 'yalniz 15 Ekim satiri araliktaki; 5 Ekim disarida');

  const satirlar = p.packingRangeCsv({ from: '2026-10-01', to: '2026-10-15' }, 'satirlar');
  assert.equal(satirlar.filename, 'paketleme-satirlar-2026-10-01_2026-10-15.csv');
  const sLines = satirlar.text.split('\r\n');
  assert.equal(sLines[0], '﻿sep=;');
  assert.match(sLines[1], /^Tarih;Vardiya;Operatör;Alen ürün kodu;Müşteri ürün kodu;Ürün tanımı;İş emri;Koli;Koli içi;Yarım koli;%100 görsel;Hurda;Toplam adet;Not/);
  assert.match(sLines.find((l) => l.includes('2026-10-15')), /Gece/, 'vardiya adi (Gece) dogru yazildi');

  const gunGun = p.packingRangeCsv({ from: '2026-10-01', to: '2026-10-15' }, 'gun-gun');
  assert.equal(gunGun.filename, 'paketleme-gun-gun-2026-10-01_2026-10-15.csv');
  const gLines = gunGun.text.split('\r\n');
  assert.match(gLines[1], /^Tarih;Vardiya;Satır sayısı;Koli;Adet;Hurda/);
  assert.equal(gLines.filter((l) => /^2026-10-/.test(l)).length, 2, 'iki ayri gun+vardiya grubu');
  p.close();
});

test('HTTP: packing/range ve packing/range.csv (gorunum secimiyle)', async () => {
  const p = kur();
  p.packing.addRow(satir({ day: '2026-10-10', shift: 'gunduz', scrapQty: 2 }));
  const routes = createPlanningRoutes({ planning: p });
  const srv = http.createServer(async (req, res) => { if (!(await routes(req, res, new URL(req.url, 'http://x')))) res.writeHead(404).end(); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const qs = new URLSearchParams({ from: '2026-10-01', to: '2026-10-20' });
    const r = await fetch(`${base}/api/planning/packing/range?${qs}`);
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.deepEqual([j.from, j.to, j.rows.length], ['2026-10-01', '2026-10-20', 1]);

    const rCsv = await fetch(`${base}/api/planning/packing/range.csv?${qs}&view=gun-gun`);
    assert.equal(rCsv.status, 200);
    assert.equal(rCsv.headers.get('content-type'), 'text/csv; charset=utf-16le');
    assert.match(rCsv.headers.get('content-disposition'), /paketleme-gun-gun-2026-10-01_2026-10-20\.csv/);

    const rBad = await fetch(`${base}/api/planning/packing/range?${new URLSearchParams({ from: '2026-10-20', to: '2026-10-01' })}`);
    assert.equal(rBad.status, 400, 'baslangic bitisten sonra olamaz');
  } finally {
    await new Promise((r) => srv.close(r));
    p.close();
  }
});

/* ------------------------------------------------------------ yetki ve HTTP */

test('yetki: paketleme formu "paketleme" ekranina bagli (read/write), izleyiciye kapali; klasor eslestirme ve dosya kaldirma yalniz yonetici', () => {
  for (const [m, yol] of [
    ['GET', '/api/planning/packing/sheet'], ['GET', '/api/planning/packing/suggest'], ['GET', '/api/planning/packing/cards'],
    ['GET', '/api/planning/packing/range'], ['GET', '/api/planning/packing/range.csv'],
  ]) {
    assert.deepEqual(classify(m, yol), { screen: 'paketleme', level: 'read' }, `${m} ${yol}`);
  }
  for (const [m, yol] of [
    ['PUT', '/api/planning/packing/sheet/air'], ['POST', '/api/planning/packing/rows'], ['PUT', '/api/planning/packing/rows/12'], ['DELETE', '/api/planning/packing/rows/12'],
  ]) assert.deepEqual(classify(m, yol), { screen: 'paketleme', level: 'write' }, `${m} ${yol}`);
  // etiket dosyasini acma ('GET .../product-files/:id') UC AYRI ekranin ('urunler'/'teknikresim'/'paketleme') PAYLASTIGI
  // kaynak - herhangi birinde okuma yetkisi yeterli (bkz. policy.js, 2026-11-30'da bulunan gercek 403 duzeltmesi).
  assert.deepEqual(classify('GET', '/api/planning/product-files/5'), { screen: ['urunler', 'teknikresim', 'paketleme'], level: 'read' });
  for (const [m, yol] of [
    ['DELETE', '/api/planning/product-files/5'], ['GET', '/api/planning/drawing-folder'], ['PUT', '/api/planning/drawing-folder/dir'], ['POST', '/api/planning/drawing-folder/match'],
    ['GET', '/api/planning/sticker-folder'], ['PUT', '/api/planning/sticker-folder/dir'], ['POST', '/api/planning/sticker-folder/match'],
  ]) assert.equal(classify(m, yol), 'admin', `${m} ${yol}`);
});

async function sunucu(p, closedSections = []) {
  const routes = createPlanningRoutes({ planning: p, closedSections });
  const srv = http.createServer(async (req, res) => { if (!(await routes(req, res, new URL(req.url, 'http://x')))) res.writeHead(404).end(); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const j = async (yol, init) => { const r = await fetch(base + yol, init); return { status: r.status, headers: r.headers, json: await r.json().catch(() => null) }; };
  const json = (method, obj) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(obj) });
  return { base, j, json, kapat: () => new Promise((r) => srv.close(r)) };
}

test('HTTP: sayfa, satir ekle/duzelt/iptal, oneri, hava basinci; hatali girdi 400; kapali paketleme bolumunde 403 section-closed', async () => {
  const p = kur();
  const s = await sunucu(p);
  try {
    const ekle = await s.j('/api/planning/packing/rows', s.json('POST', satir()));
    assert.equal(ekle.status, 201, JSON.stringify(ekle.json));
    assert.deepEqual([ekle.json.total, ekle.json.learned, ekle.json.standardBoxQty], [1083, true, 300]);
    assert.equal((await s.j('/api/planning/packing/rows', s.json('POST', satir({ operator: '' })))).status, 400);
    assert.equal((await s.j('/api/planning/packing/rows', s.json('POST', satir({ stockCode: 'YOK.000' })))).status, 404);
    const d = await s.j(`/api/planning/packing/rows/${ekle.json.id}`, s.json('PUT', { boxes: 5 }));
    assert.deepEqual([d.status, d.json.total], [200, 1683]);
    const hava = await s.j('/api/planning/packing/sheet/air', s.json('PUT', { airBar: 7 }));
    assert.equal(hava.json.airBar, 7);
    const sayfa = (await s.j('/api/planning/packing/sheet')).json;
    assert.deepEqual([sayfa.rows.length, sayfa.totals.pieces, sayfa.airBar], [1, 1683, 7]);
    assert.equal((await s.j('/api/planning/packing/suggest?stockCode=SR001.013')).json.boxQty, 300);
    // dar urun aramasi (`programs/product-search`'un kopyasi degil): `paketleme` roluyle de erisilebilir olmali
    // (2026-11-26, fabrika PC'sinde bulundu: `programlar` erisimi olmayan bir rol icin dropdown bos kaliyordu).
    const ara = (await s.j('/api/planning/packing/product-search?q=SR001')).json;
    assert.ok(ara.items.some((x) => x.stockCode === 'SR001.013'), JSON.stringify(ara));
    // izlenebilirlik: is emrindeki kartlari listeleyen DAR uc + var olan satirin karta baglanmasi (duzeltme)
    const w = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 100, machineId: 'CNC-01' }, { now: NOW });
    p.startWorkOrder(w.no, {}, { now: NOW });
    const kart = p.issueCard(w.no, {}, { now: NOW });
    const kartlar = (await s.j(`/api/planning/packing/cards?${new URLSearchParams({ woNo: w.no })}`)).json;
    assert.deepEqual(kartlar.items.map((c) => c.cardNo), [kart.cardNo]);
    const baglandi = await s.j(`/api/planning/packing/rows/${ekle.json.id}`, s.json('PUT', { woNo: w.no, crateIds: [kart.id] }));
    assert.deepEqual([baglandi.status, baglandi.json.crateIds, baglandi.json.crateCards[0].cardNo], [200, [kart.id], kart.cardNo]);
    assert.equal((await s.j(`/api/planning/packing/rows/${ekle.json.id}?reason=hata`, { method: 'DELETE' })).json.voided, true);
    assert.equal((await s.j('/api/planning/packing/sheet')).json.rows.length, 0);
  } finally { await s.kapat(); }

  const kapali = await sunucu(p, ['paketleme']);
  try {
    for (const [yol, init] of [['/api/planning/packing/sheet'], ['/api/planning/packing/suggest?stockCode=SR001.013'], ['/api/planning/packing/product-search?q=SR'],
      ['/api/planning/packing/cards?woNo=2026000001'], ['/api/planning/packing/rows', kapali.json('POST', satir())]]) {
      const r = await kapali.j(yol, init);
      assert.deepEqual([r.status, r.json.code, r.json.section], [403, 'section-closed', 'paketleme'], yol);
    }
  } finally { await kapali.kapat(); p.close(); }
});
