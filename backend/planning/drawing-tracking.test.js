/**
 * Teknik resim takip (drawing-tracking.js, EYS.LS.007): her urunun teknik resim durumu/rev no/tarihleri.
 * `products` ile BAGLANMAZ (ad/kod oradan gelir); REV NO sistem tarafindan otomatik artirilir. TUM veriler sentetiktir.
 *
 * Yetki ('teknikresim' ekrani read/write, Excel ici aktarma admin-only) backend/auth/policy.test.js'te sinanir;
 * burada yalniz is mantigi, `recordDrawingChange`'in "ilk dijital esleme vs gercek revizyon" ayrimi ve HTTP uclari.
 *
 * Calistirma:  npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Planning } from './planning.js';
import { createPlanningRoutes } from './routes.js';
import { xlsxOf, serial } from './test/xlsx-fixture.js';
import { pdf } from './test/doc-fixture.js';

const at = (h, m = 0, d = 12) => new Date(2026, 9, d, h, m).getTime();

function kur() {
  const p = new Planning({ dbFile: ':memory:' });
  p.createProduct({ stockCode: 'SR001.013', name: 'TEST SOMUN' }, { by: 'test' });
  p.createProduct({ stockCode: 'SR002.014', name: 'TEST NİPEL' }, { by: 'test' });
  return p;
}

/* ====================================================================================== recordDrawingChange (doc-folder.js kancasi) */

test('recordDrawingChange: hic izlenmeyen urunde ilk dijital esleme rev_no=0 ile baslar, revizyon rev_no=1 ile', () => {
  const p = kur();
  p.drawingTracking.recordDrawingChange('SR001.013', { isRevision: false, now: at(10) });
  const a = p.drawingTracking.list({ q: 'SR001.013' }).items[0];
  assert.equal(a.revNo, 0);
  assert.equal(a.yayinTarihi, at(10));
  assert.equal(a.revTarihi, null);

  const p2 = kur();
  p2.drawingTracking.recordDrawingChange('SR002.014', { isRevision: true, now: at(11) });
  const b = p2.drawingTracking.list({ q: 'SR002.014' }).items[0];
  assert.equal(b.revNo, 1, 'savunmaci: satir yoktu ama revizyon denildi');
  assert.equal(b.revTarihi, at(11));
  p.close(); p2.close();
});

test('recordDrawingChange: Excel baseline\'i olan urune ILK dijital esleme rev_no/rev_tarihine DOKUNMAZ, yalniz yayin_tarihi bossa doldurur', () => {
  const p = kur();
  p.drawingTracking.update('SR001.013', { revNo: 7, revTarihi: '13.10.2025' }, { now: at(9) });
  p.drawingTracking.recordDrawingChange('SR001.013', { isRevision: false, now: at(10) });
  const a = p.drawingTracking.list({ q: 'SR001.013' }).items[0];
  assert.equal(a.revNo, 7, 'Excel\'den gelen rev no korunur');
  assert.equal(a.revTarihi, new Date(2025, 9, 13).getTime(), 'rev tarihi korunur');
  assert.equal(a.yayinTarihi, at(10), 'yayin tarihi bos oldugu icin dolduruldu');

  // yayin tarihi de doluysa HICBIR SEY degismez
  const before = { ...a };
  p.drawingTracking.recordDrawingChange('SR001.013', { isRevision: false, now: at(12) });
  assert.deepEqual(p.drawingTracking.list({ q: 'SR001.013' }).items[0], before);
  p.close();
});

test('recordDrawingChange: zaten dijital resmi olan urunun dosyasi DEGISIRSE (gercek revizyon) rev_no +1 artar', () => {
  const p = kur();
  p.drawingTracking.recordDrawingChange('SR001.013', { isRevision: false, now: at(9) }); // ilk esleme: rev_no=0
  p.drawingTracking.recordDrawingChange('SR001.013', { isRevision: true, now: at(10) }); // gercek revizyon
  let a = p.drawingTracking.list({ q: 'SR001.013' }).items[0];
  assert.equal(a.revNo, 1);
  assert.equal(a.revTarihi, at(10));

  p.drawingTracking.recordDrawingChange('SR001.013', { isRevision: true, now: at(14) }); // ikinci revizyon
  a = p.drawingTracking.list({ q: 'SR001.013' }).items[0];
  assert.equal(a.revNo, 2);
  assert.equal(a.revTarihi, at(14));
  p.close();
});

test('doc-folder.js kancasi: ilk esleme rev_no artirmaz, klasorden DEGISEN dosya (update) +1 artirir', () => {
  const p = kur();
  // doc-folder.js'in match()'i 'had' (onceden cizim dosyasi var miydi) degerini aninda hesaplar: ilk eklemede false, update dalinda true
  p.drawingTracking.recordDrawingChange('SR001.013', { isRevision: false, now: at(9) });
  assert.equal(p.drawingTracking.list({ q: 'SR001.013' }).items[0].revNo, 0, 'had=false: ilk ekleme, artmadi');
  p.drawingTracking.recordDrawingChange('SR001.013', { isRevision: true, now: at(10) });
  assert.equal(p.drawingTracking.list({ q: 'SR001.013' }).items[0].revNo, 1, 'had=true (update dali): gercek revizyon, artti');
  p.close();
});

/* ====================================================================================== elle PDF yukleme (planning.js#addProductDrawing, "Duzenle" penceresi) */

test('addProductDrawing: ilk yukleme rev no artirmaz, kaynagi "elle"dir; ikinci (farkli icerikli) yukleme gercek revizyon sayilir', () => {
  const p = kur();
  const once = p.addProductDrawing('SR001.013', { name: 'resim.pdf', data: pdf('birinci') }, { now: at(9) });
  assert.equal(once.kind, 'cizim');
  assert.equal(once.source, 'elle');
  let a = p.drawingTracking.list({ q: 'SR001.013' }).items[0];
  assert.equal(a.drawingCount, 1);
  assert.equal(a.revNo, 0, 'ilk dijital esleme: artmadi');

  p.addProductDrawing('SR001.013', { name: 'resim-v2.pdf', data: pdf('ikinci') }, { now: at(10) });
  a = p.drawingTracking.list({ q: 'SR001.013' }).items[0];
  assert.equal(a.drawingCount, 2, 'ayni urune farkli icerikli ikinci dosya da baglanir');
  assert.equal(a.revNo, 1, 'zaten resmi olan urune EKLENEN yeni dosya gercek revizyon sayilir');
  p.close();
});

test('addProductDrawing: urun karti yoksa 404; aynı PDF iki kez yuklenemez (duplicate)', () => {
  const p = kur();
  assert.throws(() => p.addProductDrawing('OLMAYAN-URUN', { name: 'x.pdf', data: pdf('x') }), /bulunamadı/);
  const buf = pdf('ayni');
  p.addProductDrawing('SR001.013', { name: 'a.pdf', data: buf }, { now: at(9) });
  assert.throws(() => p.addProductDrawing('SR001.013', { name: 'b.pdf', data: buf }), /zaten ekli/);
  p.close();
});

test('addProductDrawing: urune yeni baglanan resim, henuz resmi olmayan BITMEMIS is emrine de otomatik baglanir', () => {
  const p = kur();
  const wo = p.createWorkOrder({ stockCode: 'SR001.013', targetQty: 10 }, { by: 'test' });
  assert.equal(p.quality.listDrawings(wo.no).length, 0, 'henuz urunde de is emrinde de resim yok');
  p.addProductDrawing('SR001.013', { name: 'c.pdf', data: pdf('ucuncu') }, { now: at(10) });
  assert.equal(p.quality.listDrawings(wo.no).length, 1, 'yeni eklenen resim bitmemis is emrine de baglandi (doc-folder.js\'teki ayni yan etki)');
  p.close();
});

test('productDrawingFiles: DAR uc yalniz cizim dosyalarini doner (etiket haric), "urunler" ekranina bagimli degil; urun karti yoksa 404', () => {
  const p = kur();
  assert.throws(() => p.productDrawingFiles('OLMAYAN-URUN'), /bulunamadı/);
  assert.deepEqual(p.productDrawingFiles('SR001.013'), { items: [], previous: [] });
  p.addProductDrawing('SR001.013', { name: 'a.pdf', data: pdf('a') }, { now: at(9) });
  const codeKey = p.getProduct('SR001.013').codeKey;
  p.quality.addProductFile(codeKey, 'etiket', { name: 'etiket.docx', data: Buffer.from([0x50, 0x4b, 3, 4, 0, 0]) });
  const { items: files, previous } = p.productDrawingFiles('SR001.013');
  assert.equal(files.length, 1, 'yalniz cizim donuyor, etiket yok');
  assert.equal(files[0].name, 'a.pdf');
  assert.deepEqual(previous, [], 'henuz hic revizyon yok');
  p.close();
});

test('klasorden guncellenen teknik resim SILINMEZ, "onceki revizyon" olarak arsivlenir; en fazla 1 nesil gecmis tutulur (2026-12-09, kullanici istegi)', () => {
  const p = kur();
  const codeKey = p.getProduct('SR001.013').codeKey;
  // v1
  p.addProductDrawing('SR001.013', { name: 'v1.pdf', data: pdf('v1') }, { now: at(1) });
  let { items, previous } = p.productDrawingFiles('SR001.013');
  assert.deepEqual([items.map((f) => f.name), previous], [['v1.pdf'], []]);

  // v1 "elle" eklendigi icin klasorden guncelleme onu etkilemez; klasor-kaynakli bir dosyayla simule edelim
  p.quality.db.addProductFile(codeKey, 'cizim', { name: 'klasor-v1.pdf', sha: 'sha-v1', size: 10, pages: 1, data: Buffer.from('v1'), source: 'klasor', relPath: 'klasor-v1.pdf' }, { now: at(2) });
  const klasorV1Id = p.quality.db.productFiles(codeKey, 'cizim').find((f) => f.name === 'klasor-v1.pdf').id;

  // v2: ayni (relPath) klasor dosyasi degisince eskisi SILINMEZ, arsivlenir
  p.quality.purgeArchivedProductFiles(codeKey, 'cizim');
  p.quality.archiveProductFile(klasorV1Id, { now: at(3) });
  p.quality.db.addProductFile(codeKey, 'cizim', { name: 'klasor-v2.pdf', sha: 'sha-v2', size: 10, pages: 1, data: Buffer.from('v2'), source: 'klasor', relPath: 'klasor-v1.pdf' }, { now: at(3) });

  ({ items, previous } = p.productDrawingFiles('SR001.013'));
  assert.deepEqual(items.map((f) => f.name).sort(), ['klasor-v2.pdf', 'v1.pdf'], 'aktif: yeni klasor dosyasi + elle eklenen v1');
  assert.deepEqual(previous.map((f) => f.name), ['klasor-v1.pdf'], 'arsiv: bir onceki klasor revizyonu SILINMEDI');
  assert.equal(previous[0].archivedAt, at(3));

  // v3: ikinci bir guncelleme - en fazla 1 nesil tutulur, v1 arsivi TAMAMEN silinir (v2 arsivlenir)
  const klasorV2Id = p.quality.db.productFiles(codeKey, 'cizim').find((f) => f.name === 'klasor-v2.pdf').id;
  p.quality.purgeArchivedProductFiles(codeKey, 'cizim');
  p.quality.archiveProductFile(klasorV2Id, { now: at(4) });
  p.quality.db.addProductFile(codeKey, 'cizim', { name: 'klasor-v3.pdf', sha: 'sha-v3', size: 10, pages: 1, data: Buffer.from('v3'), source: 'klasor', relPath: 'klasor-v1.pdf' }, { now: at(4) });

  ({ previous } = p.productDrawingFiles('SR001.013'));
  assert.deepEqual(previous.map((f) => f.name), ['klasor-v2.pdf'], 'yalniz EN SON nesil arsivde kalir, v1 tamamen silinmis');
  // aktif dosya sayaci (fileCount/productFileCounts) arsivlenenleri SAYMAZ
  assert.equal(p.quality.db.productFileCounts([codeKey]).get(codeKey).cizim, 2, 'v1.pdf (elle) + klasor-v3.pdf, arsiv sayilmaz');

  // arsivlenen dosya icerigi hala indirilebilir (ayni /product-files/:id ucu, archived_at filtrelenmez)
  const arsivId = p.quality.db.archivedProductFiles(codeKey, 'cizim')[0].id;
  assert.equal(p.quality.productFileData(arsivId).name, 'klasor-v2.pdf');
  p.close();
});

/* ====================================================================================== update (elle duzeltme) */

test('update: yalniz gonderilen alanlar degisir; satir yoksa olusturulur', () => {
  const p = kur();
  const a = p.drawingTracking.update('SR001.013', { musteri: 'AYVAZ', resimNo: 'R-100' }, { by: 'kalite', now: at(10) });
  assert.equal(a.musteri, 'AYVAZ');
  assert.equal(a.resimNo, 'R-100');
  assert.equal(a.revNo, 0, 'hic gonderilmedi: varsayilan');

  const b = p.drawingTracking.update('SR001.013', { durumu: 'revize edildi' }, { now: at(11) });
  assert.equal(b.musteri, 'AYVAZ', 'onceki alan dokunulmadi');
  assert.equal(b.durumu, 'revize edildi');
  assert.throws(() => p.drawingTracking.update('OLMAYAN-URUN', { musteri: 'x' }), /bulunamadı/);
  assert.throws(() => p.drawingTracking.update('SR001.013', { revNo: -1 }), /Rev no/);
  assert.throws(() => p.drawingTracking.update('SR001.013', { revNo: 1.5 }), /Rev no/);
  p.close();
});

test('update: urun kartindaki ad/stok kodu/musteri kodu ve drawingCount compose edilir', () => {
  const p = kur();
  const a = p.drawingTracking.update('SR001.013', { musteri: 'AYVAZ' }, { now: at(10) });
  assert.equal(a.stockCode, 'SR001.013');
  assert.equal(a.name, 'TEST SOMUN');
  assert.equal(a.drawingCount, 0);
  p.close();
});

/* ====================================================================================== list */

test('list: urun listesiyle ayni arama; izlenmeyen urunler varsayilan degerlerle gelir', () => {
  const p = kur();
  p.drawingTracking.update('SR001.013', { musteri: 'AYVAZ' }, { now: at(10) });
  const r = p.drawingTracking.list({});
  assert.equal(r.total, 2);
  const nipel = r.items.find((x) => x.stockCode === 'SR002.014');
  assert.equal(nipel.revNo, 0);
  assert.equal(nipel.musteri, null);
  const somun = r.items.find((x) => x.stockCode === 'SR001.013');
  assert.equal(somun.musteri, 'AYVAZ');
  assert.equal(p.drawingTracking.list({ q: 'SR001' }).total, 1);
  p.close();
});

test('customers: DISTINCT musteri adlarini alfabetik doner; hic kaydi olmayan urun katilmaz', () => {
  const p = kur();
  p.drawingTracking.update('SR001.013', { musteri: 'AYVAZ' }, { now: at(10) });
  p.drawingTracking.update('SR002.014', { musteri: 'Berg Metal' }, { now: at(10) });
  p.createProduct({ stockCode: 'SR003.015', name: 'ÜÇÜNCÜ ÜRÜN' }, { by: 'test' }); // hic teknik resim takip kaydi yok
  assert.deepEqual(p.drawingTracking.customers(), ['AYVAZ', 'Berg Metal']);
  p.close();
});

test('list: customer ile filtrelenince yalnız o müşterinin kaydı olan ürünler gelir; q ile BİRLİKTE de çalışır', () => {
  const p = kur();
  p.drawingTracking.update('SR001.013', { musteri: 'AYVAZ' }, { now: at(10) });
  p.drawingTracking.update('SR002.014', { musteri: 'Berg Metal' }, { now: at(10) });
  const r = p.drawingTracking.list({ customer: 'AYVAZ' });
  assert.equal(r.total, 1);
  assert.equal(r.items[0].stockCode, 'SR001.013');
  assert.equal(p.drawingTracking.list({ customer: 'Berg Metal' }).items[0].stockCode, 'SR002.014');
  assert.equal(p.drawingTracking.list({ customer: 'Olmayan Müşteri' }).total, 0);
  // q ile birlikte: ayni musteride iki urun olsa bile q eslesen tek urune daraltir
  p.drawingTracking.update('SR002.014', { musteri: 'AYVAZ' }, { now: at(11) });
  assert.equal(p.drawingTracking.list({ customer: 'AYVAZ' }).total, 2);
  assert.equal(p.drawingTracking.list({ customer: 'AYVAZ', q: 'SR001' }).total, 1);
  p.close();
});

/* ====================================================================================== Excel'den iceri aktarma (EYS.LS.007) */

const DRAWING_HEADERS = [
  'SIRA NO', 'RESİM NO', 'ÜRÜN ADI', 'MÜŞTERİ ÜRÜN KODU', 'ALEN OTOMAT ÜRÜN KODU', 'MÜŞTERİ', 'ALEN OTOMAT KAYIT TARİHİ',
  'REV. NO', 'YAYIN TARİHİ', 'REV. TARİHİ', 'TUTULDUĞU ORTAM', 'ÜRETİM BÖLÜMÜ', 'DAĞITIM TARİHİ', 'KALİTE KONTROL B.', 'DAĞITIM TARİHİ',
  null, null, 'ÜRETİM BÖLÜMÜ', 'TOPLAMA TARİHİ', 'KALİTE KONTROL B.', 'TOPLAMA TARİHİ', null, 'DURUMU', 'BÖLÜMDE', 'ARŞİVDE', 'Revizyon Nedeni',
];

function drawingRow({ resimNo = null, alenCode = '', musteri = '', kayit = null, revNo = 0, yayin = null, rev = null, ortam = 'BİLGİSAYAR', durumu = null } = {}) {
  return [95, resimNo, 'ÜRÜN ADI', null, alenCode, musteri, kayit, revNo, yayin, rev, ortam, 1, kayit, '-', '-', null, null, null, null, null, null, null, durumu];
}

test('iceri aktarma: baslik gercek Excel gibi 6. satirda (ustunde lejant); eslesen satirlar isleniyor', () => {
  const p = kur();
  const buf = xlsxOf([{
    name: 'TEKNİK RESİM TAKİP',
    rows: [
      [null, null, 'LİSTE TAKİP SORUMLUSU', 'DOKÜMAN NO:', null, 'EYS.LS.007', null, null, null, 'REVİZYON NO:', null, 0],
      [null, null, 'KALİTE BÖLÜMÜ', 'YAYIN TARİHİ:', null, { s: 2, n: serial(2024, 10, 4) }],
      [null, null, null, 'GÜNCELLEME TARİHİ:', null, { s: 2, n: serial(2025, 5, 14) }],
      ['SERİ ÜRETİM TEKNİK RESİM TAKİP LİSTESİ'],
      [null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, 'DAĞITILAN BİRİMLER'],
      DRAWING_HEADERS,
      drawingRow({ resimNo: '601037010525', alenCode: 'SR001.013', musteri: 'AYVAZ', kayit: { s: 2, n: serial(2025, 1, 4) }, revNo: 1, yayin: { s: 2, n: serial(2019, 5, 28) } }),
      drawingRow({ alenCode: 'SR002.014', musteri: 'BHW KONTROL', kayit: { s: 2, n: serial(2025, 1, 4) }, durumu: 'revize edildi' }),
    ],
  }]);
  const r = p.drawingTracking.importXlsx(buf, { by: 'kalite', now: at(10) });
  assert.equal(r.total, 2);
  assert.equal(r.matched, 2);
  assert.equal(r.duplicates, 0);
  assert.equal(r.noProduct, 0);
  assert.deepEqual(r.warnings, []);

  const a = p.drawingTracking.list({ q: 'SR001.013' }).items[0];
  assert.equal(a.resimNo, '601037010525');
  assert.equal(a.musteri, 'AYVAZ');
  assert.equal(a.revNo, 1);
  assert.equal(a.yayinTarihi, new Date(2019, 4, 28).getTime());
  assert.equal(a.kayitTarihi, new Date(2025, 0, 4).getTime());

  const b = p.drawingTracking.list({ q: 'SR002.014' }).items[0];
  assert.equal(b.durumu, 'revize edildi');
  assert.equal(b.revNo, 0);
  p.close();
});

test('iceri aktarma: urun karti olmayan Alen kodu uyariyla ATLANIR, bos satir sayilmaz', () => {
  const p = kur();
  const buf = xlsxOf([{
    name: 'Sayfa1',
    rows: [
      DRAWING_HEADERS,
      drawingRow({ alenCode: '' }), // alen kodu yok: bos satir sayilir, hic sayilmaz
      drawingRow({ alenCode: 'SR999.999', musteri: 'YOK' }), // urun karti yok
      drawingRow({ alenCode: 'SR001.013', musteri: 'AYVAZ' }),
    ],
  }]);
  const r = p.drawingTracking.importXlsx(buf, { now: at(10) });
  assert.equal(r.total, 2, 'bos alen kodlu satir hic sayilmadi');
  assert.equal(r.matched, 1);
  assert.equal(r.noProduct, 1);
  assert.match(r.warnings[0], /ürün kartı yok/);
  p.close();
});

test('iceri aktarma: ayni Alen kodundan BIRDEN COK satir -> en YENI (rev/yayin/kayit tarihi) baz alinir, digeri yinelenen uyarisiyla atlanir', () => {
  const p = kur();
  const buf = xlsxOf([{
    name: 'Sayfa1',
    rows: [
      DRAWING_HEADERS,
      drawingRow({ alenCode: 'SR001.013', musteri: 'ESKİ', revNo: 1, rev: { s: 2, n: serial(2020, 1, 1) } }),
      drawingRow({ alenCode: 'SR001.013', musteri: 'YENİ', revNo: 2, rev: { s: 2, n: serial(2026, 1, 1) } }),
    ],
  }]);
  const r = p.drawingTracking.importXlsx(buf, { now: at(10) });
  assert.equal(r.total, 2);
  assert.equal(r.matched, 1);
  assert.equal(r.duplicates, 1);
  assert.match(r.warnings[0], /yinelenen/);
  const a = p.drawingTracking.list({ q: 'SR001.013' }).items[0];
  assert.equal(a.musteri, 'YENİ', 'en yeni (rev tarihi en ileri) kazandi');
  assert.equal(a.revNo, 2);
  p.close();
});

test('iceri aktarma: baslik bulunamazsa anlasilir hata', () => {
  const p = kur();
  const buf = xlsxOf([{ name: 'Sayfa1', rows: [['A', 'B', 'C'], [1, 2, 3]] }]);
  assert.throws(() => p.drawingTracking.importXlsx(buf), /EYS\.LS\.007/);
  p.close();
});

/* ====================================================================================== HTTP */

test('HTTP: listele, duzenle, Excel iceri aktar', async () => {
  const p = kur();
  const routes = createPlanningRoutes({ planning: p });
  const srv = http.createServer(async (req, res) => { if (!(await routes(req, res, new URL(req.url, 'http://x')))) res.writeHead(404).end(); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const j = async (yol, method = 'GET', obj) => {
    const r = await fetch(base + yol, { method, headers: { 'content-type': 'application/json' }, ...(obj === undefined ? {} : { body: JSON.stringify(obj) }) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  try {
    const liste = await j('/api/planning/drawing-tracking');
    assert.equal(liste.json.total, 2);

    const duzenle = await j('/api/planning/drawing-tracking/SR001.013', 'PUT', { musteri: 'AYVAZ', resimNo: 'R-1' });
    assert.equal(duzenle.status, 200);
    assert.equal(duzenle.json.musteri, 'AYVAZ');

    assert.deepEqual((await j('/api/planning/drawing-tracking/customers')).json.items, ['AYVAZ']);
    const musteriyeGore = await j('/api/planning/drawing-tracking?customer=AYVAZ');
    assert.deepEqual(musteriyeGore.json.items.map((x) => x.stockCode), ['SR001.013']);

    assert.equal((await j('/api/planning/drawing-tracking/OLMAYAN', 'PUT', { musteri: 'x' })).status, 404);

    // "Duzenle" penceresinden ELLE PDF yukleme (2026-11-25): /api/planning/products/:kod/drawings
    const rUp = await fetch(`${base}/api/planning/products/SR001.013/drawings?${new URLSearchParams({ name: 'elle.pdf' })}`, {
      method: 'POST', headers: { 'content-type': 'application/pdf' }, body: pdf('elle yuklenen'),
    });
    assert.equal(rUp.status, 201);
    const upJson = await rUp.json();
    assert.equal(upJson.kind, 'cizim');
    assert.equal(upJson.source, 'elle');
    assert.equal((await j('/api/planning/drawing-tracking?q=SR001.013')).json.items[0].drawingCount, 1);
    const rFile = await fetch(`${base}/api/planning/product-files/${upJson.id}`);
    assert.equal(rFile.status, 200);
    assert.equal(rFile.headers.get('content-type'), 'application/pdf');
    assert.equal((await j('/api/planning/products/OLMAYAN-URUN/drawings', 'POST')).status, 404);

    // DAR dosya listesi ucu ("Duzenle" penceresi ve satira basinca PDF acma bunu kullanir, 'urunler' GEREKMEZ)
    const dosyalar = await j('/api/planning/drawing-tracking/SR001.013/files');
    assert.equal(dosyalar.status, 200);
    assert.deepEqual(dosyalar.json.items.map((f) => f.name), ['elle.pdf']);
    assert.equal((await j('/api/planning/drawing-tracking/OLMAYAN-URUN/files')).status, 404);

    const buf = xlsxOf([{ name: 'Sayfa1', rows: [DRAWING_HEADERS, drawingRow({ alenCode: 'SR002.014', musteri: 'HTTP TEST' })] }]);
    const rImport = await fetch(`${base}/api/planning/drawing-tracking/import`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: buf });
    assert.equal(rImport.status, 200);
    const importJson = await rImport.json();
    assert.equal(importJson.matched, 1);
  } finally {
    await new Promise((r) => srv.close(r));
    p.close();
  }
});
