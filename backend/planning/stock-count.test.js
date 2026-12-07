/**
 * Hammadde sayımı (stock-count.js): fiziksel sayım Excel'i -> taslak -> onay -> Mikro stok virman fişi.
 * GERÇEK AĞ YOK (mikroStock.client sahte fonksiyonlarla beslenir, material-quarantine.test.js'teki desenin aynısı).
 *
 * Çalıştırma:  npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Planning } from './planning.js';
import { materialKey } from './material.js';
import { createPlanningRoutes } from './routes.js';
import { findStockCountHeader, countedKgFromXlsx } from './stock-count.js';
import { PlanningDb } from './planning-db.js';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { xlsxOf } from './test/xlsx-fixture.js';

const NOW = new Date(2026, 10, 30, 10).getTime();

function kur({ writeEnabled = true, call = async () => ({ Data: { list: [{ evrakno_seri: 'CNCT', evrakno_sira: '42' }] } }) } = {}) {
  const calls = [];
  const client = {
    configured: () => true,
    sqlQuery: async () => [],
    call: async (endpoint, body, opts) => { calls.push({ endpoint, body, opts }); return call(endpoint, body); },
  };
  const p = new Planning({ dbFile: ':memory:', listMachines: () => [], productionEvents: () => [], liveMachine: () => null, mikroClient: client });
  p.mikroStock.writeEnabled = () => writeEnabled;
  return { p, calls };
}

function seedStock(p, rows, { depotNo = 1 } = {}) {
  p.db.replaceMaterialStock(rows.map((r) => ({ stockCode: r.stockCode, depotNo, materialKey: materialKey(r.stockCode), name: r.name ?? null, onHandKg: r.onHandKg })), { depotNos: [depotNo], now: NOW });
}

const sayimXlsx = (rows) => xlsxOf([{ name: 'Sayım', rows: [['Stok Kodu', 'Hammadde Adı', 'Sayılan Miktar (Kg)'], ...rows] }]);

/* ---------------------------------------------------------------- saf fonksiyonlar */

test('findStockCountHeader: aday baslik anahtarlarindan birini her alan icin bulur, ad sutunu isteğe bağlı', () => {
  assert.deepEqual(findStockCountHeader([['Stok Kodu', 'Sayılan Miktar']]), { headerRow: 0, codeCol: 0, qtyCol: 1, nameCol: -1 });
  assert.deepEqual(findStockCountHeader([['Hammadde Kodu', 'Hammadde Adı', 'Miktar (Kg)']]), { headerRow: 0, codeCol: 0, qtyCol: 2, nameCol: 1 });
  assert.equal(findStockCountHeader([['A', 'B']]), null, 'ne kod ne miktar anahtari varsa null');
  assert.equal(findStockCountHeader([['Kod']]), null, 'yalniz kod varsa (miktar yok) null');
});

test('findStockCountHeader: GERCEK dosyanin basligi ("Stok Listesi" baslik satiri + Stok Kodu/ADET/HESABI/BIRIM FIYAT/TOPLAM TUTAR) - HESABI (kg) secilir, ADET (cubuk sayisi) DEGIL (2026-12-01 duzeltmesi)', () => {
  const rows = [['Stok Listesi'], ['Stok Kodu', 'ADET', 'HESABI', 'BİRİM FİYAT', 'TOPLAM TUTAR']];
  assert.deepEqual(findStockCountHeader(rows), { headerRow: 1, codeCol: 0, qtyCol: 2, nameCol: -1 }, 'HESABI (index 2, gercek kg) sayilan miktar sutunu olarak bulunur; ADET (index 1, cubuk sayisi) ASLA secilmemeli, ad sutunu yok');
});

test('countedKgFromXlsx: nokta ASLA binlik ayraci degil (readXlsx noktali ondalik metin verir), 0 kabul edilir, virgul ondalik', () => {
  assert.equal(countedKgFromXlsx('173.177'), 173.177, 'nokta ondalik - 173177 DEGIL');
  assert.equal(countedKgFromXlsx('45,5'), 45.5);
  assert.equal(countedKgFromXlsx('0'), 0, 'tukenmis hammadde gercek bir sonuc');
  assert.equal(countedKgFromXlsx(''), null);
  assert.equal(countedKgFromXlsx(undefined), null);
  assert.equal(countedKgFromXlsx('abc'), null, 'gecersiz deger satiri dusurmez, yalniz null doner');
  assert.equal(countedKgFromXlsx('-5'), null, 'negatif gecersiz');
});

test('material_stock PER DEPO: ayni kod iki ayri depoda farkli bilinen miktar tasir, sayim HANGI DEPODA yapildiysa O depoyla karsilastirilir', () => {
  const { p } = kur();
  p.db.replaceMaterialStock([
    { stockCode: 'HM1', depotNo: 1, materialKey: materialKey('HM1'), name: 'Pirinç', onHandKg: 100 },
    { stockCode: 'HM1', depotNo: 2, materialKey: materialKey('HM1'), name: 'Pirinç', onHandKg: 7 },
  ], { depotNos: [1, 2], now: NOW });

  const depo1 = p.stockCount.importXlsx(sayimXlsx([['HM1', '', '90']]), { depotNo: 1, now: NOW });
  assert.deepEqual([depo1.lines[0].matchStatus, depo1.lines[0].knownKg, depo1.lines[0].diffKg], ['tam', 100, -10]);

  const depo2 = p.stockCount.importXlsx(sayimXlsx([['HM1', '', '5']]), { depotNo: 2, now: NOW });
  assert.deepEqual([depo2.lines[0].matchStatus, depo2.lines[0].knownKg, depo2.lines[0].diffKg], ['tam', 7, -2]);

  // depo 1 ve 2'de HM1 bilinirken, hic hiç senkronize edilmemis depo 5'te (KARANTINA) sayim HALA "bilinen taban yok"
  const depo5 = p.stockCount.importXlsx(sayimXlsx([['HM1', '', '3']]), { depotNo: 5, now: NOW });
  assert.deepEqual([depo5.lines[0].matchStatus, depo5.lines[0].knownKg, depo5.lines[0].diffKg], ['yok', null, null], 'baska depoda bilinen deger VAR ama bu depoda YOK - karistirilmaz');
});

test('veritabani gecisi: depot_no sutunu olmayan ESKI material_stock (stock_code TEK PK, on_hand_kg=Fiili/pending_kg=Gecici) acilinca depo 1/2 satirina BOLUNUR, net/tare_kg atilir', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cnc-matstock-'));
  const file = join(dir, 'eski.db');
  const eski = new DatabaseSync(file);
  eski.exec(`CREATE TABLE material_stock (
    stock_code TEXT PRIMARY KEY, material_key TEXT NOT NULL, name TEXT,
    on_hand_kg REAL, pending_kg REAL, net_kg REAL, tare_kg REAL, imported_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
  eski.prepare('INSERT INTO material_stock (stock_code, material_key, name, on_hand_kg, pending_kg, net_kg, tare_kg, imported_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run('HM614.AA25.00', materialKey('HM614.AA25.00'), 'Pirinç çubuk', 150, 50, 0.0078, 0.0005, 111, 111);
  // pending_kg NULL olan eski satir: depo 2'ye hic satir ACILMAZ (bilinen bir sey yok)
  eski.prepare('INSERT INTO material_stock (stock_code, material_key, name, on_hand_kg, pending_kg, net_kg, tare_kg, imported_at, updated_at) VALUES (?,?,?,?,NULL,NULL,NULL,?,?)')
    .run('HM999', materialKey('HM999'), null, 10, 111, 111);
  eski.close();

  const db = new PlanningDb(file);
  try {
    const rows = db.listMaterialStock();
    assert.deepEqual(
      rows.map((r) => [r.stockCode, r.depotNo, r.onHandKg]),
      [['HM614.AA25.00', 1, 150], ['HM614.AA25.00', 2, 50], ['HM999', 1, 10]],
      'depo 1 = eski on_hand_kg, depo 2 = eski pending_kg (SADECE doluysa); net_kg/tare_kg goc edilmedi',
    );
    assert.equal(db.getMaterialStockByCode('HM614.AA25.00', 1).name, 'Pirinç çubuk');
    assert.equal(db.getMaterialStockByCode('HM999', 2), null, 'eski pending_kg NULL oldugu icin depo 2 satiri yok');
  } finally { db.close(); }
});

/* ---------------------------------------------------------------- importXlsx + esleme */

test('importXlsx: tam stok kodu eslesirse bilinen kg + fark hesaplanir; depo ZORUNLU', () => {
  const { p } = kur();
  seedStock(p, [{ stockCode: 'HM614.AA25.00', name: 'Pirinç çubuk', onHandKg: 150 }]);
  const buf = sayimXlsx([['HM614.AA25.00', 'Pirinç çubuk', '173.177']]);
  const b = p.stockCount.importXlsx(buf, { depotNo: 1, depotName: 'MERKEZ DEPO', now: NOW });
  assert.equal(b.lines.length, 1);
  const l = b.lines[0];
  assert.equal(l.countedKg, 173.177);
  assert.equal(l.matchedStockCode, 'HM614.AA25.00');
  assert.equal(l.matchStatus, 'tam');
  assert.equal(l.knownKg, 150);
  assert.equal(l.diffKg, 23.177, 'sayilan - bilinen');
  assert.equal(l.status, 'bekliyor');
  assert.equal(l.sent.status, 'gonderilmedi');

  assert.throws(() => p.stockCount.importXlsx(buf, { now: NOW }), (e) => e.status === 400 && e.code === 'bad-depot');
});

test('importXlsx: eslesmeyen kod "yok", materialKey ile BIRDEN FAZLA stok koduna duserse "belirsiz" (ASLA rastgele secilmez)', () => {
  const { p } = kur();
  seedStock(p, [{ stockCode: 'HM1.A', onHandKg: 10 }, { stockCode: 'hm1.a', onHandKg: 20 }]); // ayni materialKey, iki FARKLI gercek Mikro karti
  const buf = sayimXlsx([['HM-OLMAYAN', '', '5'], ['HM1.A', '', '12']]);
  const b = p.stockCount.importXlsx(buf, { depotNo: 1, now: NOW });
  assert.equal(b.lines[0].matchStatus, 'yok');
  assert.equal(b.lines[0].knownKg, null);
  assert.equal(b.lines[0].diffKg, null);
  // 'HM1.A' tam kod olarak zaten KAYITLI, bu yuzden exact match once denenip 'tam' bulunur (materialKey belirsizligine hic inmez)
  assert.equal(b.lines[1].matchStatus, 'tam');
  assert.equal(b.lines[1].knownKg, 10);
});

test('importXlsx: materialKey ile GERCEKTEN birden fazla farkli koda duserse "belirsiz" sayilir', () => {
  const { p } = kur();
  // materialKey yalniz buyuk/kucuk harf + Turkce harf katlar (tire/nokta/bosluk AYNEN kalir, bkz. material.js#materialKey);
  // bu yuzden gercek bir carpisma iki FARKLI kaydin yalniz BUYUK/KUCUK HARFTE ayrisan ayni yazimidir.
  seedStock(p, [{ stockCode: 'hm1.a', onHandKg: 10 }, { stockCode: 'HM1.A', onHandKg: 20 }]); // iki FARKLI gercek kayit, ayni materialKey ('HM1.A')
  const buf = sayimXlsx([['Hm1.A', '', '5']]); // ne 'hm1.a' ne 'HM1.A' ile TAM eslesir (case-sensitive PK), materialKey'de IKISINE de duser
  const b = p.stockCount.importXlsx(buf, { depotNo: 1, now: NOW });
  assert.equal(b.lines[0].matchStatus, 'belirsiz');
  assert.equal(b.lines[0].candidateCount, 2);
  assert.equal(b.lines[0].knownKg, null, 'belirsizken bilinen kg atanmaz');
});

test('importXlsx: sonundaki "(1M)" gibi DEPOLAMA BIRIMI notu (uzun hammadde 1 metrelik parcalara bolunup depolaniyor, Mikro\'da AYNI kod) tam kod olarak bulunamayinca atilip tekrar denenir (2026-12-01, gercek kullanici bulgusu)', () => {
  const { p } = kur();
  seedStock(p, [
    { stockCode: 'HM614.SK52.00XYU22.00', onHandKg: 0 },
    { stockCode: 'HM614.SK52.00XYU28.00', onHandKg: 3032 },
  ]);
  const buf = sayimXlsx([
    ['HM614.SK52.00XYU22.00(1M)', '', '6'],
    ['HM614.SK52.00XYU28.00(1M)', '', '3'],
    ['HM614.SK52.00XYU28.00 (2M)', '', '1'], // boslukLU + farkli rakam da calismali
    ['HM614.SK52.00XYU28.00(3m)', '', '1'], // kucuk harf "m" de calismali
  ]);
  const b = p.stockCount.importXlsx(buf, { depotNo: 1, now: NOW });
  assert.equal(b.lines[0].matchStatus, 'tam');
  assert.equal(b.lines[0].matchedStockCode, 'HM614.SK52.00XYU22.00', 'eslesen kod TEMIZ, "(1M)" tasimamali');
  assert.equal(b.lines[0].knownKg, 0);
  assert.equal(b.lines[0].diffKg, 6, '6 - 0');
  assert.equal(b.lines[1].matchStatus, 'tam');
  assert.equal(b.lines[1].matchedStockCode, 'HM614.SK52.00XYU28.00');
  assert.equal(b.lines[1].knownKg, 3032);
  assert.equal(b.lines[1].diffKg, -3029, '3 - 3032');
  assert.equal(b.lines[2].matchStatus, 'tam', '"(2M)" ve aradaki bosluk da calismali');
  assert.equal(b.lines[2].matchedStockCode, 'HM614.SK52.00XYU28.00');
  assert.equal(b.lines[3].matchStatus, 'tam', 'kucuk harf "(3m)" de calismali');
  assert.equal(b.lines[3].matchedStockCode, 'HM614.SK52.00XYU28.00');
});

test('importXlsx: Mikro\'da GERCEKTEN "(1M)" ekli bir kod varsa (teorik) onek atilmadan ILK denemede bulunur - sonek atma yalniz ilk deneme "yok" donerse calisir', () => {
  const { p } = kur();
  seedStock(p, [{ stockCode: 'HM614.SK52.00XYU22.00(1M)', onHandKg: 42 }]);
  const buf = sayimXlsx([['HM614.SK52.00XYU22.00(1M)', '', '50']]);
  const b = p.stockCount.importXlsx(buf, { depotNo: 1, now: NOW });
  assert.equal(b.lines[0].matchStatus, 'tam');
  assert.equal(b.lines[0].matchedStockCode, 'HM614.SK52.00XYU22.00(1M)', 'onek atilmadan dogrudan kendi kodu bulunmali');
});

test('importXlsx: hic tanimadigi baslik satiri yoksa reddeder; bos satirlar atlanir', () => {
  const { p } = kur();
  assert.throws(() => p.stockCount.importXlsx(xlsxOf([{ name: 'X', rows: [['A', 'B'], ['1', '2']] }]), { depotNo: 1, now: NOW }), (e) => e.status === 400 && /bulunamadı/.test(e.message));
  const buf = sayimXlsx([['HM1', '', '5'], ['', '', ''], ['HM2', '', '10']]);
  const b = p.stockCount.importXlsx(buf, { depotNo: 1, now: NOW });
  assert.equal(b.lines.length, 2, 'tamamen bos satir sayilmaz');
});

test('importXlsx: GERCEK dosyanin sekli (Stok Kodu/ADET/HESABI baslik, HESABI=kg secilir ADET=cubuk sayisi ASLA, bos HESABI = okunamadi, sondaki "Toplam" ozet satiri) uctan uca - 2026-12-01 duzeltmesi, satirlar GERCEK dosyadan', () => {
  const { p } = kur();
  seedStock(p, [{ stockCode: 'HM614.AA12.00', onHandKg: 150 }]);
  const buf = xlsxOf([{
    name: 'Sheet1',
    rows: [
      ['Stok Listesi'],
      ['Stok Kodu', 'ADET', 'HESABI', 'BİRİM FİYAT', 'TOPLAM TUTAR'],
      ['HM614.AA12.00', '195', '637.65', '', '0'], // ADET=195 (cubuk), HESABI=637.65 (gercek kg) - gercek dosyadaki ayni bicimde
      ['HM614.AA36.00', '', '0', '', '0'], // gercek dosyada da gorulen desen: ADET bos ama HESABI='0' (GERCEK sifir, bos DEGIL)
      ['HM614.AA65.00XYU48.00  (1M) ', '9', '', '', '0'], // gercek dosyadaki satir 73: ADET=9 ama HESABI BOS - burada okunamadi (null) olmali
      ['TALAŞ', '0', '0', '', '0'],
      ['Toplam', '', '29768.64', '', '0'], // ozet satiri: veri degil, atlanir (gercek dosyadaki deger)
    ],
  }]);
  const b = p.stockCount.importXlsx(buf, { depotNo: 1, now: NOW });
  assert.equal(b.lines.length, 4, '"Toplam" satiri iceri alinmaz');
  assert.deepEqual(b.lines.map((l) => l.rawCode), ['HM614.AA12.00', 'HM614.AA36.00', 'HM614.AA65.00XYU48.00  (1M)', 'TALAŞ']); // rawCode okunurken trim'lenir, hucredeki sondaki bosluk kalmaz
  assert.deepEqual([b.lines[0].countedKg, b.lines[0].knownKg, b.lines[0].diffKg], [637.65, 150, 487.65], 'HESABI (637.65) okunur, ADET (195) ASLA');
  assert.equal(b.lines[1].countedKg, 0, 'HESABI gercekten "0" ise sayilan 0 olmali (ADET bos olmasi onemli degil, artik ADET\'e hic bakilmiyor)');
  assert.equal(b.lines[2].countedKg, null, 'HESABI hucresi GERCEKTEN bos ise okunamadi (null); ADET dolu (9) olsa bile ASLA ona dusulmez');
  assert.equal(b.lines[3].countedKg, 0, 'TALAS satirinin HESABI\'si de "0"');

  // "toplam" buyuk/kucuk harf ve sondaki/bastaki bosluktan bagimsiz atlanir (ADET artik taninmadigi icin burada
  // ayri, tanilan bir baslik - "Miktar" - kullanilir)
  const buf2 = xlsxOf([{ name: 'S', rows: [['Stok Kodu', 'Miktar'], ['HM1', '5'], ['  toplam  ', '1000']] }]);
  const b2 = p.stockCount.importXlsx(buf2, { depotNo: 1, now: NOW });
  assert.equal(b2.lines.length, 1, 'kucuk harfli/boslukli "toplam" satiri da atlanir');
});

test('importXlsx: yalniz "ADET" basligi olan (HESABI/baska bir kg sutunu hic yoksa) bir dosya REDDEDILIR - ADET artik kg adayi degil, sessizce yanlis okunmamali', () => {
  const { p } = kur();
  assert.throws(
    () => p.stockCount.importXlsx(xlsxOf([{ name: 'S', rows: [['Stok Kodu', 'ADET'], ['HM1', '5']] }]), { depotNo: 1, now: NOW }),
    (e) => e.status === 400 && /bulunamadı/.test(e.message),
  );
});

/* ---------------------------------------------------------------- duzenle / onay / red */

test('updateLine: bekleyen satirda sayilan kg ve elle hammadde eslemesi degistirilebilir; karara baglanmis satir degismez', () => {
  const { p } = kur();
  seedStock(p, [{ stockCode: 'HM1', onHandKg: 100 }]);
  const b = p.stockCount.importXlsx(sayimXlsx([['HM-YANLIS-YAZIM', '', '90']]), { depotNo: 1, now: NOW });
  const id = b.lines[0].id;
  assert.equal(b.lines[0].matchStatus, 'yok');

  const l1 = p.stockCount.updateLine(id, { stockCode: 'HM1' });
  assert.deepEqual([l1.matchedStockCode, l1.matchStatus, l1.knownKg, l1.diffKg], ['HM1', 'tam', 100, -10]);

  const l2 = p.stockCount.updateLine(id, { countedKg: '95,5' });
  assert.equal(l2.countedKg, 95.5);
  assert.equal(l2.diffKg, -4.5);

  assert.throws(() => p.stockCount.updateLine(id, { stockCode: 'HM-HIC-YOK' }), (e) => e.status === 404);

  p.stockCount.approveLine(id, { now: NOW });
  assert.throws(() => p.stockCount.updateLine(id, { countedKg: 1 }), (e) => e.status === 409);
});

test('approveLine: eslesmemis satir stockCode olmadan onaylanamaz; stockCode verilince hem esler hem onaylar', () => {
  const { p } = kur();
  seedStock(p, [{ stockCode: 'HM1', onHandKg: 5 }]);
  const b = p.stockCount.importXlsx(sayimXlsx([['BILINMEYEN', '', '3']]), { depotNo: 1, now: NOW });
  const id = b.lines[0].id;
  assert.throws(() => p.stockCount.approveLine(id, { now: NOW }), (e) => e.status === 400 && e.code === 'no-match');
  const r = p.stockCount.approveLine(id, { stockCode: 'HM1', now: NOW, by: 'ayse' });
  assert.deepEqual([r.status, r.matchedStockCode, r.decidedBy], ['onaylandi', 'HM1', 'ayse']);
  assert.throws(() => p.stockCount.approveLine(id, { now: NOW }), (e) => e.status === 409);
});

test('rejectLine: bekleyen satiri reddeder, ikinci kez karar verilemez', () => {
  const { p } = kur();
  const b = p.stockCount.importXlsx(sayimXlsx([['HM1', '', '3']]), { depotNo: 1, now: NOW });
  const r = p.stockCount.rejectLine(b.lines[0].id, { now: NOW });
  assert.equal(r.status, 'reddedildi');
  assert.throws(() => p.stockCount.rejectLine(b.lines[0].id, { now: NOW }), (e) => e.status === 409);
});

test('approveMatched: yalniz tam eslesen bekleyen satirlari toplu onaylar, belirsiz/yok olanlari atlar', () => {
  const { p } = kur();
  seedStock(p, [{ stockCode: 'HM1', onHandKg: 5 }, { stockCode: 'HM2', onHandKg: 8 }]);
  const b = p.stockCount.importXlsx(sayimXlsx([['HM1', '', '6'], ['HM2', '', '7'], ['HM-YOK', '', '1']]), { depotNo: 1, now: NOW });
  const r = p.stockCount.approveMatched(b.id, { now: NOW, by: 'fab' });
  assert.equal(r.approved, 2);
  const after = p.stockCount.getBatch(b.id);
  assert.deepEqual(after.lines.map((l) => l.status), ['onaylandi', 'onaylandi', 'bekliyor']);
});

/* ---------------------------------------------------------------- Mikro'ya gonderme */

test('previewLine/sendLine: DOGRU govde (giren/cikan, depo, hammaddenin kendi stok kodu) kurulur; basariyla GONDERILINCE material_stock HEMEN guncellenir', async () => {
  const { p, calls } = kur();
  seedStock(p, [{ stockCode: 'HM1', name: 'Pirinç', onHandKg: 100 }], { depotNo: 4 });
  const b = p.stockCount.importXlsx(sayimXlsx([['HM1', '', '123.456']]), { depotNo: 4, now: NOW });
  const id = b.lines[0].id;
  p.stockCount.approveLine(id, { now: NOW });

  const prev = p.stockCount.previewLine(id);
  assert.equal(calls.length, 0, 'onizleme hicbir Mikro istegi atmaz');
  const satir = prev.body.evraklar[0].satirlar[0];
  assert.deepEqual([satir.sth_stok_kod, satir.sth_miktar, satir.sth_cikis_depo_no, satir.sth_giris_depo_no, satir.sth_evraktip, satir.sth_tip, satir.sth_cins],
    ['HM1', 23.456, 4, 4, 6, 0, 3], '123,456 - 100 = +23,456 -> GIREN (tip=0), depo 4 icinde');

  const sent = await p.stockCount.sendLine(id, { now: NOW, by: 'ayse' });
  assert.equal(calls.length, 1);
  assert.deepEqual([sent.sent.status, sent.sent.evrakSeri, sent.sent.evrakSira], ['gonderildi', 'CNCT', '42']);

  const stock = p.db.getMaterialStockByCode('HM1', 4);
  assert.equal(stock.onHandKg, 123.456, 'Depo stogu HEMEN sayilan degere guncellendi');
  assert.equal(stock.name, 'Pirinç', 'ad korunur');

  await assert.rejects(() => p.stockCount.sendLine(id, { now: NOW }), (e) => e.status === 409 && e.code === 'already-sent');
});

test('sendLine: eksi fark CIKAN virman uretir', async () => {
  const { p, calls } = kur();
  seedStock(p, [{ stockCode: 'HM1', onHandKg: 50 }]);
  const b = p.stockCount.importXlsx(sayimXlsx([['HM1', '', '20']]), { depotNo: 1, now: NOW });
  const id = b.lines[0].id;
  p.stockCount.approveLine(id, { now: NOW });
  await p.stockCount.sendLine(id, { now: NOW });
  const satir = calls[0].body.evraklar[0].satirlar[0];
  assert.deepEqual([satir.sth_miktar, satir.sth_tip], [30, 1], '20 - 50 = -30 -> CIKAN (tip=1), miktar mutlak deger');
});

test('sendLine: fark sifirsa / satir henuz onayli degilse reddeder; hicbir Mikro istegi atmaz', async () => {
  const { p, calls } = kur();
  seedStock(p, [{ stockCode: 'HM1', onHandKg: 10 }]);
  const b = p.stockCount.importXlsx(sayimXlsx([['HM1', '', '10']]), { depotNo: 1, now: NOW });
  const farkYok = b.lines[0];

  await assert.rejects(() => p.stockCount.sendLine(farkYok.id, { now: NOW }), (e) => e.status === 409, 'henuz onaylanmadi');
  p.stockCount.approveLine(farkYok.id, { now: NOW });
  await assert.rejects(() => p.stockCount.sendLine(farkYok.id, { now: NOW }), (e) => e.status === 400 && e.code === 'no-diff');
  assert.equal(calls.length, 0);
});

test('approveLine: bilinen tabani olmayan (hic goruilmemis, elle de eslenmemis) bir satir onaylanamaz - no-match', () => {
  const { p } = kur();
  const b = p.stockCount.importXlsx(sayimXlsx([['HM-YENI', '', '5']]), { depotNo: 1, now: NOW });
  const id = b.lines[0].id;
  assert.throws(() => p.stockCount.approveLine(id, { now: NOW }), (e) => e.status === 400 && e.code === 'no-match');
});

test('kapi: MIKRO_WRITE_ENABLED kapaliyken sendLine hicbir Mikro istegi atmadan 409 verir, satir "basarisiz" isaretlenir', async () => {
  const { p, calls } = kur({ writeEnabled: false });
  seedStock(p, [{ stockCode: 'HM1', onHandKg: 10 }]);
  const b = p.stockCount.importXlsx(sayimXlsx([['HM1', '', '15']]), { depotNo: 1, now: NOW });
  const id = b.lines[0].id;
  p.stockCount.approveLine(id, { now: NOW });
  await assert.rejects(() => p.stockCount.sendLine(id, { now: NOW }), (e) => e.status === 409 && e.code === 'mikro-write-disabled');
  assert.equal(calls.length, 0);
  assert.equal(p.stockCount.getBatch(b.id).lines[0].sent.status, 'basarisiz');
});

test('sendLine: Mikro cagrisi basarisiz olursa material_stock DEGISMEZ, satir "basarisiz" kalir ve yeniden denenebilir', async () => {
  let fail = true;
  const { p } = kur({ call: async () => { if (fail) { fail = false; throw new Error('ağ hatası'); } return { Data: { list: [{ evrakno_seri: 'CNCT', evrakno_sira: '1' }] } }; } });
  seedStock(p, [{ stockCode: 'HM1', onHandKg: 10 }]);
  const b = p.stockCount.importXlsx(sayimXlsx([['HM1', '', '15']]), { depotNo: 1, now: NOW });
  const id = b.lines[0].id;
  p.stockCount.approveLine(id, { now: NOW });
  await assert.rejects(() => p.stockCount.sendLine(id, { now: NOW }), /ağ hatası/);
  assert.equal(p.db.getMaterialStockByCode('HM1', 1).onHandKg, 10, 'basarisiz denemede stok DEGISMEDI');
  const r = await p.stockCount.sendLine(id, { now: NOW });
  assert.equal(r.sent.status, 'gonderildi');
  assert.equal(p.db.getMaterialStockByCode('HM1', 1).onHandKg, 15);
});

test('sendAll: onayli+farki olan+gonderilmemis TUM satirlari sirayla gonderir; biri basarisiz olursa digerlerini DURDURMAZ', async () => {
  let n = 0;
  const { p } = kur({ call: async () => { n += 1; if (n === 2) throw new Error('ikinci satır hata'); return { Data: { list: [{ evrakno_seri: 'CNCT', evrakno_sira: String(n) }] } }; } });
  seedStock(p, [{ stockCode: 'HM1', onHandKg: 10 }, { stockCode: 'HM2', onHandKg: 20 }, { stockCode: 'HM3', onHandKg: 30 }]);
  const b = p.stockCount.importXlsx(sayimXlsx([['HM1', '', '15'], ['HM2', '', '25'], ['HM3', '', '30']]), { depotNo: 1, now: NOW }); // HM3: fark yok
  p.stockCount.approveMatched(b.id, { now: NOW });
  const r = await p.stockCount.sendAll(b.id, { now: NOW });
  assert.deepEqual([r.sent, r.failed], [1, 1], 'HM3 fark olmadigi icin zaten hic denenmedi, sendAll listesine girmedi');
  const after = p.stockCount.getBatch(b.id);
  assert.deepEqual(after.lines.map((l) => l.sent.status), ['gonderildi', 'basarisiz', 'gonderilmedi']);
});

/* ---------------------------------------------------------------- HTTP */

test('deleteBatch: yanlis/eski bir sayim dosyasi TAMAMEN silinir (satirlar dahil) - Mikro\'ya hic gonderilmemisse (2026-12-01, kullanici isteği: "eski sayimlari silebilmek icin bir sey koyalim")', () => {
  const { p } = kur();
  const b = p.stockCount.importXlsx(sayimXlsx([['HM1', '', '5'], ['HM2', '', '10']]), { depotNo: 1, now: NOW });
  const r = p.stockCount.deleteBatch(b.id);
  assert.deepEqual(r, { ok: true });
  assert.throws(() => p.stockCount.getBatch(b.id), (e) => e.status === 404);
  const kalan = p.db.db.prepare('SELECT COUNT(*) AS n FROM stock_count_lines WHERE batch_id = ?').get(b.id).n;
  assert.equal(kalan, 0, 'satirlar da silinmeli');
});

test('deleteBatch: olmayan bir sayim 404 verir', () => {
  const { p } = kur();
  assert.throws(() => p.stockCount.deleteBatch(999), (e) => e.status === 404);
});

test('deleteBatch: Mikro\'ya GERCEKTEN gonderilmis bir satiri olan sayim SILINEMEZ (has-sent-lines)', async () => {
  const { p } = kur();
  seedStock(p, [{ stockCode: 'HM1', onHandKg: 10 }]);
  const b = p.stockCount.importXlsx(sayimXlsx([['HM1', '', '18']]), { depotNo: 1, now: NOW });
  const lineId = b.lines[0].id;
  p.stockCount.approveLine(lineId);
  await p.stockCount.sendLine(lineId);
  assert.throws(() => p.stockCount.deleteBatch(b.id), (e) => e.status === 409 && e.code === 'has-sent-lines');
  // sayim hala duruyor (silinmedi)
  assert.equal(p.stockCount.getBatch(b.id).lines.length, 1);
});

test('HTTP: GET liste bos / POST yukle / GET ayrinti / PUT duzenle / POST onayla-toplu / GET onizleme / POST gonder / POST topluca-gonder', async () => {
  const { p } = kur();
  seedStock(p, [{ stockCode: 'HM1', onHandKg: 10 }]);
  const routes = createPlanningRoutes({ planning: p });
  const srv = http.createServer(async (req, res) => { if (!(await routes(req, res, new URL(req.url, 'http://x')))) res.writeHead(404).end(); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const j = async (yol, init) => { const r = await fetch(base + yol, init); return { status: r.status, json: await r.json().catch(() => null) }; };
  const gonder = (yol, method, obj) => j(yol, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(obj) });
  try {
    assert.deepEqual((await j('/api/planning/material/stock-count')).json.batches, []);

    const buf = sayimXlsx([['HM1', '', '18']]);
    const yukle = await j(`/api/planning/material/stock-count?depotNo=1&depotName=${encodeURIComponent('MERKEZ DEPO')}&filename=sayim.xlsx`,
      { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: buf });
    assert.equal(yukle.status, 201);
    const batchId = yukle.json.id;
    assert.equal(yukle.json.depotName, 'MERKEZ DEPO');
    const lineId = yukle.json.lines[0].id;

    const ayrinti = await j(`/api/planning/material/stock-count/${batchId}`);
    assert.equal(ayrinti.json.lines[0].diffKg, 8);

    assert.equal((await gonder(`/api/planning/material/stock-count/lines/${lineId}`, 'PUT', { countedKg: '20' })).json.diffKg, 10);

    const toplu = await gonder(`/api/planning/material/stock-count/${batchId}/approve-matched`, 'POST', {});
    assert.equal(toplu.json.approved, 1);

    const onizle = await j(`/api/planning/material/stock-count/lines/${lineId}/preview`);
    assert.equal(onizle.status, 200);
    assert.equal(onizle.json.body.evraklar[0].satirlar[0].sth_miktar, 10);

    const gonderildi = await gonder(`/api/planning/material/stock-count/lines/${lineId}/send`, 'POST', {});
    assert.equal(gonderildi.status, 200);
    assert.equal(gonderildi.json.sent.status, 'gonderildi');

    const topluGonder = await gonder(`/api/planning/material/stock-count/${batchId}/send-all`, 'POST', {});
    assert.deepEqual([topluGonder.json.sent, topluGonder.json.failed], [0, 0], 'zaten gonderilmisti, sendAll ikinci kez göndermez');

    assert.equal(p.db.getMaterialStockByCode('HM1', 1).onHandKg, 20);

    // DELETE: gonderilmis satiri olan batchId SILINEMEZ (409); ayri, HIC gonderilmemis ikinci bir sayim SILINEBILIR
    const engellendi = await j(`/api/planning/material/stock-count/${batchId}`, { method: 'DELETE' });
    assert.equal(engellendi.status, 409);
    const buf2 = sayimXlsx([['HM1', '', '5']]);
    const yukle2 = await j('/api/planning/material/stock-count?depotNo=1&filename=eski.xlsx',
      { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: buf2 });
    const sil = await j(`/api/planning/material/stock-count/${yukle2.json.id}`, { method: 'DELETE' });
    assert.deepEqual(sil, { status: 200, json: { ok: true } });
    assert.equal((await j(`/api/planning/material/stock-count/${yukle2.json.id}`)).status, 404);
  } finally {
    await new Promise((r) => srv.close(r));
    p.close();
  }
});
