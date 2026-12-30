/**
 * Izin tablosu (policy.js): kim hangi ucu cagirabilir. Kural "varsayilan reddet": listede olmayan her /api yolu admin.
 * Esnek rol sisteminde (2026-10-30) classify() cogu /api/planning/* yolu icin bir rol adi degil {screen, level}
 * ciftini doner (shared/screens.js'teki ekran id'si + 'read'|'write'); http.js bunu req.user.grants'a gore degerlendirir.
 * Bu test, her ekranin TAM OLARAK hangi uclari actigini sabitler: yeni bir uc eklenince yanlislikla baska ekrana acilmaz.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, redactMachine, redactSnapshot, redactDetail, SCREEN_ROUTES } from './policy.js';
import { screenById, SCREEN_IDS } from '../../shared/screens.js';

const K = (m, p) => classify(m, p);
/** Belirli bir ekrana/seviyeye duser mi? */
const S = (m, p, screen, level) => assert.deepEqual(K(m, p), { screen, level }, `${m} ${p}`);

test('public: statik dosyalar, oturum durumu, giris/kurulum, saglik', () => {
  for (const p of ['/', '/app.js', '/styles.css', '/auth-view.js', '/bilinmeyen-yol']) assert.equal(K('GET', p), 'public', p);
  assert.equal(K('GET', '/api/session'), 'public');
  assert.equal(K('POST', '/api/auth/login'), 'public');
  assert.equal(K('POST', '/api/auth/setup'), 'public');
  assert.equal(K('GET', '/api/health'), 'public');
});

test('local: yalniz ajanin kullandigi uclar (sunucu bilgisayarindan)', () => {
  assert.equal(K('POST', '/api/ingest'), 'local');
  assert.equal(K('GET', '/api/agent/machines'), 'local');
  // ayni yollar baska yontemle local DEGIL (varsayilan admin)
  assert.equal(K('GET', '/api/ingest'), 'admin');
  assert.equal(K('POST', '/api/agent/machines'), 'admin');
});

test('viewer: giris yapmis HERKESE acik temel izleme (ekran yetkisine bagli degil)', () => {
  assert.equal(K('GET', '/api/stream'), 'viewer');
  assert.equal(K('GET', '/api/machines'), 'viewer');
  for (const alt of ['', '/history', '/spans', '/summary', '/downtimes', '/export.csv']) {
    assert.equal(K('GET', `/api/machines/CNC-01${alt}`), 'viewer', alt || 'ayrinti');
  }
  assert.equal(K('GET', '/api/machines/CNC%2001/history'), 'viewer');
  assert.equal(K('GET', '/api/production'), 'viewer');
  assert.equal(K('GET', '/api/production/export.csv'), 'viewer');
  assert.equal(K('GET', '/api/production/runs'), 'viewer');
  assert.equal(K('GET', '/api/production/runs.csv'), 'viewer');
  assert.equal(K('GET', '/api/planning/summary'), 'viewer');
  assert.equal(K('POST', '/api/production/runs'), 'admin');
  assert.equal(K('POST', '/api/production'), 'admin');
  assert.equal(K('GET', '/api/production/baska'), 'admin');
  assert.equal(K('POST', '/api/planning/summary'), 'admin');
  assert.equal(K('POST', '/api/auth/logout'), 'viewer');
  assert.equal(K('POST', '/api/auth/password'), 'viewer');
});

test('yapisal: SCREEN_ROUTES yalniz gecerli ekran id\'lerini kullanir; writable:false ekranda ASLA write rotasi yok', () => {
  for (const [, , screenOrList, level] of SCREEN_ROUTES) {
    assert.ok(level === 'read' || level === 'write', `${screenOrList}: gecersiz seviye ${level}`);
    for (const screen of Array.isArray(screenOrList) ? screenOrList : [screenOrList]) {
      const s = screenById(screen);
      assert.ok(s, `bilinmeyen ekran: ${screen}`);
      if (level === 'write') assert.ok(s.writable, `${screen} writable:false ama bir 'write' rotasi var`);
    }
  }
  // isemirleri ve olcuraporlari HER ZAMAN salt okunur: shared/screens.js'te de writable:false olmali
  assert.equal(screenById('isemirleri').writable, false);
  assert.equal(screenById('olcuraporlari').writable, false);
  // her SCREENS girdisi en az bir yerde (rota ya da 'telemetri' app'i) kullanilir
  assert.ok(SCREEN_IDS.includes('telemetri') && SCREEN_IDS.includes('fiyat'));
});

test('ekran: tezgah basi (fabrika PC\'si) - baslat/bitir/duraklat/devam ettir/tezgah duzelt, durus, kasa/kart, olcu kontrolu', () => {
  for (const [m, p] of [
    ['POST', '/api/planning/work-orders/2026001055/start'], ['POST', '/api/planning/work-orders/2026001055/finish'],
    ['POST', '/api/planning/work-orders/2026001055/pause'], ['POST', '/api/planning/work-orders/2026001055/resume'],
    ['POST', '/api/planning/shop/downtime-reasons'], ['DELETE', '/api/planning/shop/downtime-reasons/17'],
    ['POST', '/api/planning/work-orders/2026001055/crates'], ['POST', '/api/planning/work-orders/2026001055/cards'],
    ['POST', '/api/planning/work-orders/2026001055/fields'], ['PUT', '/api/planning/work-orders/2026001055/measure-plan'],
    ['POST', '/api/planning/work-orders/2026001055/measurements'],
    ['POST', '/api/planning/crates/7/close'], ['POST', '/api/planning/crates/7/void'], ['POST', '/api/planning/crates/7/issue'],
    ['POST', '/api/planning/work-orders/2026001055/second-pass'], ['POST', '/api/planning/second-pass/7/finish'], ['POST', '/api/planning/second-pass/7/cancel'],
    ['POST', '/api/planning/shop/samples/7/start'],
  ]) S(m, p, 'tezgahbasi', 'write');
  S('GET', '/api/planning/shop/samples', 'tezgahbasi', 'read');
  for (const [m, p] of [
    ['GET', '/api/planning/downtime-codes'], ['GET', '/api/planning/shop/overview'], ['GET', '/api/planning/shop/stops'], ['GET', '/api/planning/shop/setup'],
    ['GET', '/api/planning/crates'], ['GET', '/api/planning/crates/7'], ['GET', '/api/planning/crates/7/sheet'],
    ['GET', '/api/planning/work-orders/2026001055/measurements'], ['GET', '/api/planning/second-pass/7'],
  ]) S(m, p, 'tezgahbasi', 'read');
  // benzer ama farkli: admin (kayitsiz)
  for (const [m, p] of [
    ['PUT', '/api/planning/shop/downtime-reasons'], ['DELETE', '/api/planning/shop/downtime-reasons/abc'],
    ['PUT', '/api/planning/crates/sequence'], ['GET', '/api/planning/crates/abc'], ['DELETE', '/api/planning/crates/7'],
  ]) assert.equal(K(m, p), 'admin', `${m} ${p}`);
  S('POST', '/api/planning/crates/7/pack', 'paketleme', 'write'); // kesin paketleme adedi: paketleme ekranina ait, tezgahbasi'na DEGIL
});

test('ekran: paketleme formu (EYS.FR.007)', () => {
  for (const [m, p] of [
    ['GET', '/api/planning/packing/sheet'], ['GET', '/api/planning/packing/suggest'],
    ['GET', '/api/planning/packing/product-search'],
  ]) {
    S(m, p, 'paketleme', 'read');
  }
  for (const [m, p] of [
    ['PUT', '/api/planning/packing/sheet/air'], ['POST', '/api/planning/packing/rows'], ['PUT', '/api/planning/packing/rows/5'],
    ['DELETE', '/api/planning/packing/rows/5'], ['POST', '/api/planning/crates/7/pack'],
  ]) S(m, p, 'paketleme', 'write');
  assert.equal(K('DELETE', '/api/planning/product-files/9'), 'admin', 'klasor eslestirme/dosya kaldirma yonetici');
});

test('ekran: product-files/:id UC AYRI ekranin PAYLASTIGI kaynak - herhangi birinde okuma yetkisi yeterli (2026-11-30, "Operatör" rolunde gercek 403 bulundu)', () => {
  assert.deepEqual(K('GET', '/api/planning/product-files/9'), { screen: ['urunler', 'teknikresim', 'paketleme'], level: 'read' });
});

test('ekran: is emirleri - HER ZAMAN salt okunur, hic yazma rotasi yok', () => {
  for (const [m, p] of [
    ['GET', '/api/planning/work-orders'], ['GET', '/api/planning/work-orders/2026001055'],
    ['GET', '/api/planning/work-orders/2026001055/drawings.pdf'], ['GET', '/api/planning/work-orders/2026001055/print.pdf'],
  ]) S(m, p, 'isemirleri', 'read');
  // olusturma/duzenleme/iptal/geri alma/numara/tezgah duzeltme: kayitsiz -> admin (is emirleri "Yazabilir" olamaz kurali boylece yapisal)
  for (const [m, p] of [
    ['POST', '/api/planning/work-orders'], ['PUT', '/api/planning/work-orders/2026001055'],
    ['POST', '/api/planning/work-orders/2026001055/cancel'], ['POST', '/api/planning/work-orders/2026001055/reopen'],
    ['POST', '/api/planning/work-orders/2026001055/finish-manual'], ['POST', '/api/planning/work-orders/2026001055/reassign-machine'],
    ['POST', '/api/planning/work-orders/2026001055/correct-qty'],
    ['GET', '/api/planning/work-orders/next'], ['PUT', '/api/planning/work-orders/sequence'], ['GET', '/api/planning/work-orders/material-options'],
  ]) assert.equal(K(m, p), 'admin', `${m} ${p}`);
});

test('ekran: satin alma fisi (atolye malzeme/takim talebi, ekran id\'si siparisfisi) - olustur/duzenle/durum role\'e; silme kayitsiz -> admin', () => {
  S('GET', '/api/planning/supply-requests', 'siparisfisi', 'read');
  S('POST', '/api/planning/supply-requests', 'siparisfisi', 'write');
  S('GET', '/api/planning/supply-requests/5', 'siparisfisi', 'read');
  S('PUT', '/api/planning/supply-requests/5', 'siparisfisi', 'write');
  for (const p of ['order', 'receive', 'back']) S('POST', `/api/planning/supply-requests/5/${p}`, 'siparisfisi', 'write');
  assert.equal(K('DELETE', '/api/planning/supply-requests/5'), 'admin');
});

test('ekran: GKK rapor no - okuma herkese, usta numara alir/duzeltir/siler (2026-12-03); numara tabani yonetici', () => {
  S('GET', '/api/planning/gkk', 'gkk', 'read');
  S('POST', '/api/planning/gkk', 'gkk', 'write');
  S('PUT', '/api/planning/gkk/5', 'gkk', 'write');
  S('DELETE', '/api/planning/gkk/5', 'gkk', 'write');
  // GET /api/planning/gkk/:id (tekil) backend'de hic yok (yalniz liste GET'i var, dashboard satiri zaten yuklu
  // listeden okur) - bu yuzden kayitsiz, varsayilan admin kalir.
  assert.equal(K('GET', '/api/planning/gkk/5'), 'admin');
  assert.equal(K('PUT', '/api/planning/gkk/sequence'), 'admin');
});

test('ekran: ilk onay raporu - okuma herkese; numara alma/elle kayit/duzeltme yazabilen role; sil/taban yonetici', () => {
  S('GET', '/api/planning/first-approvals', 'ilkonay', 'read');
  S('POST', '/api/planning/first-approvals', 'ilkonay', 'write');
  S('PUT', '/api/planning/first-approvals/5', 'ilkonay', 'write');
  for (const [m, p] of [
    ['DELETE','/api/planning/first-approvals/5'], ['PUT', '/api/planning/first-approvals/sequence'], ['GET', '/api/planning/first-approvals/5'],
  ]) assert.equal(K(m, p), 'admin', `${m} ${p}`);
});

test('ekran: GKK kalite raporu PDF\'leri (rapor numarasina gore) - okuma herkese; ekleme (klasorden ve elle) + klasor ayari/esleme + kaldirma "gkk" yazanlara acik (2026-11-25/12-03/12-09, kalite rolu)', () => {
  S('GET', '/api/planning/gkk/5/files', 'gkk', 'read');
  S('POST', '/api/planning/gkk/5/files', 'gkk', 'write');
  S('GET', '/api/planning/gkk-files/5', 'gkk', 'read');
  S('DELETE', '/api/planning/gkk-files/5', 'gkk', 'write');
  S('GET', '/api/planning/gkk-folder', 'gkk', 'write');
  S('PUT', '/api/planning/gkk-folder/dir', 'gkk', 'write');
  S('POST', '/api/planning/gkk-folder/match', 'gkk', 'write');
});

test('ekran: GKK kalite kontrol onayi (EYS.FR.006, dijital) - okuma herkese, kaydetme "gkk" yazanlara acik', () => {
  S('GET', '/api/planning/gkk/5/approval', 'gkk', 'read');
  S('GET', '/api/planning/gkk/5/approval/suggest', 'gkk', 'read');
  S('PUT', '/api/planning/gkk/5/approval', 'gkk', 'write');
});

test('ekran: takim ve pens takip (EYS.LS.026) - okuma/ekleme/duzenleme role\'e; silme ve Excel iceri aktarma kayitsiz -> admin', () => {
  S('GET', '/api/planning/tool-setups', 'takimesleme', 'read');
  S('GET', '/api/planning/tool-setups/items', 'takimesleme', 'read');
  S('GET', '/api/planning/tool-setups/program', 'takimesleme', 'read');
  S('PUT', '/api/planning/tool-setups/program/tool', 'takimesleme', 'write');
  S('POST', '/api/planning/tool-setups/program/copy', 'takimesleme', 'write');
  S('POST', '/api/planning/tool-setups/program/pens', 'takimesleme', 'write');
  S('DELETE', '/api/planning/tool-setups/program/pens', 'takimesleme', 'write');
  S('GET', '/api/planning/bank/statements', 'bankafisleri', 'read');
  S('POST', '/api/planning/bank/statements', 'bankafisleri', 'write');
  S('GET', '/api/planning/bank/statements/1', 'bankafisleri', 'read');
  S('DELETE', '/api/planning/bank/statements/1', 'bankafisleri', 'write');
  S('POST', '/api/planning/bank/statements/1/check', 'bankafisleri', 'write');
  S('PUT', '/api/planning/bank/slips/1', 'bankafisleri', 'write');
  S('GET', '/api/planning/bank/accounts', 'bankafisleri', 'read');
  S('GET', '/api/planning/bank/slips/1/draft', 'bankafisleri', 'read');
  S('POST', '/api/planning/bank/slips/1/approve', 'bankafisleri', 'write');
  S('POST', '/api/planning/bank/slips/1/unapprove', 'bankafisleri', 'write');
  S('POST', '/api/planning/bank/statements/1/approve-all', 'bankafisleri', 'write');
  assert.equal(K('POST', '/api/planning/bank/slips/1/send'), 'admin'); // Mikro'ya yazar
  S('POST', '/api/planning/tool-items/5/holders', 'takimtakip', 'write');
  S('DELETE', '/api/planning/tool-items/5/holders/7', 'takimtakip', 'write');
  S('GET', '/api/planning/tool-items', 'takimtakip', 'read');
  S('POST', '/api/planning/tool-items', 'takimtakip', 'write');
  S('GET', '/api/planning/tool-items/categories', 'takimtakip', 'read');
  S('GET', '/api/planning/tool-items/5', 'takimtakip', 'read');
  S('PUT', '/api/planning/tool-items/5', 'takimtakip', 'write');
  for (const [m, p] of [['DELETE', '/api/planning/tool-items/5'], ['POST', '/api/planning/tool-items/import']]) assert.equal(K(m, p), 'admin', `${m} ${p}`);
});

test('ekran: bakim (EYS.FR.016 + Bakim Sicil Kartlari) - genel gorunum okuma + tik/log yazma role\'e; tip/kalem/makine CRUD, Excel iceri aktarma, log silme, otomatik tik anahtari ve vardiya kadrosu kayitsiz -> admin', () => {
  S('GET', '/api/planning/maintenance', 'bakim', 'read');
  S('GET', '/api/planning/maintenance/assets/5/logs', 'bakim', 'read');
  S('POST', '/api/planning/maintenance/assets/5/logs', 'bakim', 'write');
  S('GET', '/api/planning/maintenance/assets/5/items/7/grid', 'bakim', 'read');
  for (const [m, p] of [
    ['POST', '/api/planning/maintenance/import'],
    ['POST', '/api/planning/maintenance/types'], ['PUT', '/api/planning/maintenance/types/5'], ['DELETE', '/api/planning/maintenance/types/5'],
    ['POST', '/api/planning/maintenance/types/5/items'], ['PUT', '/api/planning/maintenance/items/5'], ['DELETE', '/api/planning/maintenance/items/5'],
    ['POST', '/api/planning/maintenance/assets'], ['PUT', '/api/planning/maintenance/assets/5'], ['DELETE', '/api/planning/maintenance/assets/5'],
    ['DELETE', '/api/planning/maintenance/logs/5'],
    ['GET', '/api/planning/maintenance/auto-tick'], ['PUT', '/api/planning/maintenance/auto-tick'],
    ['GET', '/api/planning/maintenance/shift-roster'], ['PUT', '/api/planning/maintenance/shift-roster'],
  ]) assert.equal(K(m, p), 'admin', `${m} ${p}`);
});

test('ekran: yeni siparisler (mail/PDF taslak) - taslak okuma/olusturma/karar role\'e; Mikro\'ya yazma (tek satir VE 2026-11-19 tek-evrak toplu) kayitsiz -> admin', () => {
  S('GET', '/api/planning/incoming-orders', 'yenisiparis', 'read');
  S('GET', '/api/planning/incoming-orders/product-search', 'yenisiparis', 'read');
  S('GET', '/api/planning/incoming-orders/5', 'yenisiparis', 'read');
  S('POST', '/api/planning/incoming-orders/pdf', 'yenisiparis', 'write');
  S('POST', '/api/planning/incoming-orders/email-table', 'yenisiparis', 'write');
  S('PUT', '/api/planning/incoming-orders/lines/5', 'yenisiparis', 'write');
  S('POST', '/api/planning/incoming-orders/lines/5/approve', 'yenisiparis', 'write');
  S('POST', '/api/planning/incoming-orders/lines/5/reject', 'yenisiparis', 'write');
  S('POST', '/api/planning/incoming-orders/5/approve-matched', 'yenisiparis', 'write');
  S('DELETE', '/api/planning/incoming-orders/5', 'yenisiparis', 'write');
  for (const [m, p] of [
    ['GET', '/api/planning/incoming-orders/mikro/customers'], ['GET', '/api/planning/incoming-orders/lines/5/mikro-customer'],
    ['POST', '/api/planning/incoming-orders/lines/5/mikro-preview'], ['POST', '/api/planning/incoming-orders/lines/5/mikro-send'],
    ['GET', '/api/planning/incoming-orders/5/mikro-customer'],
    ['POST', '/api/planning/incoming-orders/5/mikro-preview'], ['POST', '/api/planning/incoming-orders/5/mikro-send'],
  ]) assert.equal(K(m, p), 'admin', `${m} ${p}`);
});

test('ekran: numune takip (EYS.FR.012) - olustur/duzenle/karar herkese, sira tabani/silme yonetici', () => {
  S('GET', '/api/planning/samples', 'numune', 'read');
  S('POST', '/api/planning/samples', 'numune', 'write');
  S('GET', '/api/planning/samples/5', 'numune', 'read');
  S('PUT', '/api/planning/samples/5', 'numune', 'write');
  S('POST', '/api/planning/samples/5/decide', 'numune', 'write');
  S('POST', '/api/planning/samples/5/reopen', 'numune', 'write');
  for (const [m, p] of [['DELETE', '/api/planning/samples/5'], ['PUT', '/api/planning/samples/sequence']]) {
    assert.equal(K(m, p), 'admin', `${m} ${p}`);
  }
});

test('ekran: numune - yeni urun kodu olusturma (grup listesi/onizleme okuma, Mikro yeniden deneme yazma)', () => {
  S('GET', '/api/planning/samples/customer-groups', 'numune', 'read');
  S('GET', '/api/planning/samples/next-stock-code', 'numune', 'read');
  S('POST', '/api/planning/samples/5/retry-mikro-product', 'numune', 'write');
  S('POST', '/api/planning/samples/5/retry-mikro-weight', 'numune', 'write');
});

test('ekran: numune - hammadde aramasi (Mikro canli) okuma, teknik resim yukleme/silme yazma', () => {
  S('GET', '/api/planning/samples/materials', 'numune', 'read');
  S('GET', '/api/planning/samples/5/drawings', 'numune', 'read');
  S('POST', '/api/planning/samples/5/drawings', 'numune', 'write');
  S('GET', '/api/planning/samples/5/drawings/9', 'numune', 'read');
  S('DELETE', '/api/planning/samples/5/drawings/9', 'numune', 'write');
});

test('ekran: olcu raporlari - HER ZAMAN salt okunur (girisler tezgah basindan)', () => {
  S('GET', '/api/planning/measure-reports', 'olcuraporlari', 'read');
  S('GET', '/api/planning/work-orders/2026001055/measure-report', 'olcuraporlari', 'read');
  assert.equal(K('GET', '/api/planning/measure-reports/1'), 'admin');
});

test('ekran: program eslemesi - okuma + dar urun aramasi + esle/kaldir/onayla', () => {
  for (const [m, p] of [['GET', '/api/planning/programs'], ['GET', '/api/planning/programs/product-search']]) S(m, p, 'programlar', 'read');
  for (const [m, p] of [['PUT', '/api/planning/programs/map'], ['DELETE', '/api/planning/programs/map'], ['POST', '/api/planning/programs/confirm-exact']]) {
    S(m, p, 'programlar', 'write');
  }
  for (const [m, p] of [['POST', '/api/planning/programs'], ['GET', '/api/planning/programs/map'], ['PUT', '/api/planning/programs/product-search']]) {
    assert.equal(K(m, p), 'admin', `${m} ${p}`);
  }
});

test('ekran: olcum cihazlari takip (EYS.LS.006) - okuma/ekleme/duzenleme/dosya role\'e; silme ve Excel iceri aktarma kayitsiz -> admin', () => {
  S('GET', '/api/planning/devices', 'olcucihazlari', 'read');
  S('POST', '/api/planning/devices', 'olcucihazlari', 'write');
  S('GET', '/api/planning/devices/names', 'olcucihazlari', 'read');
  S('GET', '/api/planning/devices/departments', 'olcucihazlari', 'read');
  S('GET', '/api/planning/devices/5/similar', 'olcucihazlari', 'read');
  S('GET', '/api/planning/devices/5', 'olcucihazlari', 'read');
  S('PUT', '/api/planning/devices/5', 'olcucihazlari', 'write');
  S('GET', '/api/planning/devices/5/files', 'olcucihazlari', 'read');
  S('POST', '/api/planning/devices/5/files', 'olcucihazlari', 'write');
  S('GET', '/api/planning/device-files/7', 'olcucihazlari', 'read');
  S('DELETE', '/api/planning/devices/5/files/7', 'olcucihazlari', 'write');
  for (const [m, p] of [['DELETE', '/api/planning/devices/5'], ['POST', '/api/planning/devices/import']]) assert.equal(K(m, p), 'admin', `${m} ${p}`);
});

test('ekran: teknik resim takip (EYS.LS.007) - okuma/duzenleme/dosya listesi role\'e; Excel iceri aktarma kayitsiz -> admin', () => {
  S('GET', '/api/planning/drawing-tracking', 'teknikresim', 'read');
  S('GET', '/api/planning/drawing-tracking/customers', 'teknikresim', 'read');
  S('PUT', '/api/planning/drawing-tracking/SR001.013', 'teknikresim', 'write');
  S('GET', '/api/planning/drawing-tracking/SR001.013/files', 'teknikresim', 'read');
  // "Duzenle" penceresinden ELLE teknik resim yukleme (2026-11-25): klasorden eslemeyle AYNI uc/yan etki
  S('POST', '/api/planning/products/SR001.013/drawings', 'teknikresim', 'write');
  assert.equal(K('POST', '/api/planning/drawing-tracking/import'), 'admin');
});

test('ekran: urun kartlari / siparisler / hammadde / verimlilik / cizelgeleme / fiyat - admin-disi rollere ACILABILIR', () => {
  S('GET', '/api/planning/products', 'urunler', 'read');
  S('POST', '/api/planning/products', 'urunler', 'write');
  S('GET', '/api/planning/products/SR001.013', 'urunler', 'read');
  S('PUT', '/api/planning/products/SR001.013', 'urunler', 'write');
  S('PUT', '/api/planning/products/SR001.013/measure-plan', 'urunler', 'write');
  S('GET', '/api/planning/orders', 'siparisler', 'read');
  S('GET', '/api/planning/orders/lines', 'siparisler', 'read');
  S('GET', '/api/planning/material/need', 'hammadde', 'read');
  S('GET', '/api/planning/material/need/2026000001', 'hammadde', 'read');
  S('GET', '/api/planning/material/consumption', 'hammadde', 'read');
  S('GET', '/api/planning/material/mikro/depots', 'hammadde', 'read');
  S('POST', '/api/planning/material/mikro/transfer-preview', 'hammadde', 'read');
  S('POST', '/api/planning/material/fis', 'hammadde', 'write');
  S('POST', '/api/planning/material/fis/undo', 'hammadde', 'write');
  S('POST', '/api/planning/material/consumption/hide', 'hammadde', 'write');
  S('POST', '/api/planning/material/consumption/unhide', 'hammadde', 'write');
  S('POST', '/api/planning/material/mikro/transfer-send', 'hammadde', 'write');
  S('GET', '/api/planning/material/stock-count', 'hammadde', 'read');
  S('POST', '/api/planning/material/stock-count', 'hammadde', 'write');
  S('DELETE', '/api/planning/material/stock-count/5', 'hammadde', 'write');
  S('PUT', '/api/planning/material/stock-count/lines/5', 'hammadde', 'write');
  S('POST', '/api/planning/material/mikro/virman-send', 'hammadde', 'write');
  S('POST', '/api/planning/material/catch-up/virman-send', 'hammadde', 'write');
  S('POST', '/api/planning/material/catch-up/merge-cutoff', 'hammadde', 'write');
  S('GET', '/api/planning/material/catch-up/reconcile', 'hammadde', 'read'); // material/* joker izniyle (satır 226)
  S('POST', '/api/planning/material/catch-up/reconcile', 'hammadde', 'write');
  S('GET', '/api/planning/efficiency', 'verimlilik', 'read');
  S('GET', '/api/planning/efficiency.csv', 'verimlilik', 'read');
  S('GET', '/api/planning/downtime-report', 'verimlilik', 'read');
  S('GET', '/api/planning/cycle-compare', 'cevrimkarsilastirma', 'read');
  S('GET', '/api/planning/cycle-compare.csv', 'cevrimkarsilastirma', 'read');
  S('GET', '/api/planning/scrap-report', 'hurdaanalizi', 'read');
  S('GET', '/api/planning/scrap-report.csv', 'hurdaanalizi', 'read');
  S('GET', '/api/planning/scrap-quantities', 'hurdaanalizi', 'read');
  S('GET', '/api/planning/scrap-quantities.csv', 'hurdaanalizi', 'read');
  S('POST', '/api/planning/schedule/suggest', 'cizelgeleme', 'read');
  S('POST', '/api/planning/schedule/apply', 'cizelgeleme', 'write');
  S('GET', '/api/planning/price-studies', 'fiyat', 'read');
  S('GET', '/api/planning/price-studies/3', 'fiyat', 'read');
  S('GET', '/api/planning/price-studies/3/drawing.pdf', 'fiyat', 'read');
  S('PUT', '/api/planning/price-studies/3/fill', 'fiyat', 'write');
  // olusturma/silme (teknik resim yukleme) her zaman admin: 'fiyat' ekranina kayitli degil
  assert.equal(K('POST', '/api/planning/price-studies'), 'admin');
  assert.equal(K('DELETE', '/api/planning/price-studies/3'), 'admin');
  // ice aktarma / kaynak klasoru: "gkk" yazanlar da kullanabilir (2026-11-25, kalite rolu, GKK sekmesinden); Mikro durum admin kalir (hicbir ekrana kayitli degil)
  for (const [m, p] of [['POST', '/api/planning/import'], ['GET', '/api/planning/sources'], ['PUT', '/api/planning/sources/dir'], ['POST', '/api/planning/sources/refresh']]) {
    S(m, p, 'gkk', 'write');
  }
  assert.equal(K('GET', '/api/planning/mikro'), 'admin');
});

test('admin: program kutuphanesi, tezgah programlari/klasorleri, aktarim, ayarlar, kullanicilar/roller', () => {
  const adminUclar = [
    ['GET', '/api/library/config'], ['GET', '/api/library/programs'], ['POST', '/api/library/programs'],
    ['POST', '/api/library/programs/text'], ['GET', '/api/library/programs/1/versions/1'], ['GET', '/api/library/matrix'],
    ['POST', '/api/library/programs/delete'], ['GET', '/api/library/log'],
    ['GET', '/api/machines/CNC-01/programs'], ['POST', '/api/machines/CNC-01/programs/scan'],
    ['POST', '/api/machines/CNC-01/programs/import'], ['POST', '/api/machines/CNC-01/folders'],
    ['POST', '/api/transfers'], ['POST', '/api/transfers/precheck'], ['GET', '/api/transfers'],
    ['GET', '/api/config'], ['PUT', '/api/config/machines'], ['GET', '/api/drivers'],
    ['GET', '/api/users'], ['POST', '/api/users'], ['DELETE', '/api/users/3'], ['PUT', '/api/users/3/password'],
    ['GET', '/api/roles'], ['POST', '/api/roles'], ['PUT', '/api/roles/1'], ['DELETE', '/api/roles/1'],
    ['GET', '/api/auth/audit'],
    ['POST', '/api/machines/CNC-01/programs/import-plan'], ['GET', '/api/machines/CNC-01/programs/import-plan/abc123'],
    ['GET', '/api/machines/CNC-01/programs/import-plan/abc123/diff'], ['POST', '/api/machines/CNC-01/programs/import-apply'],
    ['POST', '/api/machines/CNC-01/programs/delete-precheck'], ['POST', '/api/machines/CNC-01/programs/delete'],
    ['POST', '/api/machines/CNC-01/programs/push-plan'], ['GET', '/api/machines/CNC-01/programs/push-plan/abc123'],
    ['POST', '/api/machines/CNC-01/programs/push-apply'], ['POST', '/api/machines/CNC-01/programs/push-stop'],
    ['GET', '/api/library/backups/1'], ['POST', '/api/library/backups/1/restore'],
  ];
  for (const [m, p] of adminUclar) assert.equal(K(m, p), 'admin', `${m} ${p}`);
});

test('varsayilan reddet: bilinmeyen /api yollari, buyuk/kucuk harf ve yol kandirmalari admin', () => {
  for (const p of ['/api/yeni-bir-uc', '/api/', '/api', '/API/library/config', '/Api/Machines', '/api/machines/CNC-01/programs/', '/api/machines/CNC-01/history/x', '/api/machines/a/b/c']) {
    assert.equal(K('GET', p), 'admin', p);
  }
  // viewer ucunun YONTEMI degisirse admin
  for (const m of ['POST', 'PUT', 'DELETE', 'PATCH']) assert.equal(K(m, '/api/machines'), 'admin', m);
  assert.equal(K('DELETE', '/api/machines/CNC-01'), 'admin');
  // yol gezinmesi: tezgah kimligi / icermez
  assert.equal(K('GET', '/api/machines/../library/config'), 'admin');
});

test('viewer verisi suzulur: IP/port gibi ic ag bilgisi cikarilir, geri kalani aynen kalir', () => {
  const m = { machineId: 'CNC-01', name: 'Torna 1', ip: '192.168.88.91', ftpPort: 21, port: 5566, state: 'RUNNING', telemetry: { partCount: 5 } };
  const r = redactMachine(m);
  assert.deepEqual(r, { machineId: 'CNC-01', name: 'Torna 1', state: 'RUNNING', telemetry: { partCount: 5 } });
  assert.equal(m.ip, '192.168.88.91', 'orijinal degismez (admin ayni nesneyi kullaniyor)');

  const snap = redactSnapshot({ counts: { RUNNING: 1 }, machines: [m] });
  assert.equal(snap.machines[0].ip, undefined);
  assert.deepEqual(snap.counts, { RUNNING: 1 });

  const det = redactDetail({ machine: m, live: [1, 2], summary: { a: 1 } });
  assert.equal(det.machine.ip, undefined);
  assert.deepEqual(det.live, [1, 2]);
  assert.equal(redactDetail(undefined), undefined);
  assert.equal(redactMachine(null), null);
});
