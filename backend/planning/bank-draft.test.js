/**
 * BANKA FİŞ TASLAĞI: her tür, satır sırası, cari/personel, tutarlar, engeller, HTTP ve "yazma yok" güvencesi.
 * Tüm veriler uydurmadır; Mikro sahtedir.
 *
 * Çalıştırma:  npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { buildDraft } from './bank-draft.js';
import { Planning } from './planning.js';
import { createPlanningRoutes } from './routes.js';
import { xlsxOf } from './test/xlsx-fixture.js';

const slip = (extra = {}) => ({
  id: 1, date: '2026-11-05', kind: 'giden', amount: -100050, fee: 0, tax: 0, accountCode: '320.1', accountName: 'Örnek Tedarik',
  mikroState: 'yok', mikroDoc: null, skipped: false, ...extra,
});
const rows = (d) => d.body.evraklar[0].satirlar;

test('giden: odeme + komisyon + BSMV satirlari, alanlar ve gorunum', () => {
  const d = buildDraft(slip({ fee: -1596, tax: -80 }));
  assert.deepEqual([d.ready, d.problems, d.screen, d.endpoint], [true, [], 'Giden Havale (42410)', 'TahsilatTediyeKaydetV2']);
  const common = {
    cha_tarihi: '2026-11-05', cha_evrak_tip: 35, cha_tip: 0, cha_cinsi: 0, cha_d_cins: 0, cha_d_kur: 1, cha_normal_Iade: 0, cha_evrakno_seri: 'GİDEN',
    cha_kasa_hizmet: 2, cha_kasa_hizkod: '102.01.001', cha_karsidgrupno: 1, cha_grupno: 0, cha_vade: '20261105',
  };
  assert.deepEqual(rows(d), [
    { ...common, cha_cari_cins: 0, cha_kod: '320.1', cha_meblag: 1000.5 },
    { ...common, cha_cari_cins: 5, cha_kod: '780.01.0001', cha_meblag: 15.96 },
    { ...common, cha_cari_cins: 5, cha_kod: '780.01.0002', cha_meblag: 0.8 },
  ]);
  assert.deepEqual(d.body.evraklar[0].evrak_aciklamalari, []);
  assert.ok(!('cha_evrakno_sira' in rows(d)[0]));
  assert.deepEqual(d.lines.map((l) => [l.text, l.accountName, l.side, l.amount]),
    [['Ödeme', 'Örnek Tedarik', 'borc', 100050], ['Komisyon', 'EFT komisyonu', 'borc', 1596], ['BSMV', 'EFT BSMV', 'borc', 80]]);
  assert.equal(rows(buildDraft(slip(), { person: true }))[0].cha_cari_cins, 1);
});

test('gelen: tek satir, alacak', () => {
  const d = buildDraft(slip({ kind: 'gelen', amount: 5000 }));
  assert.deepEqual([d.ready, d.screen, rows(d).length], [true, 'Gelen Havale (42310)', 1]);
  const [r] = rows(d);
  assert.deepEqual([r.cha_evrak_tip, r.cha_tip, r.cha_evrakno_seri, r.cha_meblag, r.cha_kasa_hizkod], [34, 1, 'GELEN', 50, '102.01.001']);
  assert.deepEqual([d.lines[0].text, d.lines[0].side], ['Tahsilat', 'alacak']);
});

test('virman: once paranin ciktigi hesap; kasa/vade alani yok', () => {
  const out = buildDraft(slip({ kind: 'virman', accountCode: '102.01.009' }));
  assert.deepEqual([out.ready, out.screen, out.endpoint], [true, 'Bankalar Arası Virman Dekontu (43320)', 'DekontKaydetV2']);
  assert.deepEqual(rows(out).map((r) => [r.cha_kod, r.cha_tip, r.cha_meblag]), [['102.01.001', 1, 1000.5], ['102.01.009', 0, 1000.5]]);
  assert.deepEqual([...new Set(rows(out).map((r) => `${r.cha_evrak_tip}|${r.cha_cinsi}|${r.cha_cari_cins}|${r.cha_grupno}|${r.cha_evrakno_seri}`))], ['58|5|2|1|']);
  for (const r of rows(out)) assert.ok(!('cha_vade' in r) && !('cha_kasa_hizkod' in r) && !('cha_karsidgrupno' in r));
  assert.deepEqual(out.lines.map((l) => [l.text, l.side]), [['Çıkan hesap', 'alacak'], ['Giren hesap', 'borc']]);
  const into = buildDraft(slip({ kind: 'virman', accountCode: '102.01.009', amount: 700 }));
  assert.deepEqual(rows(into).map((r) => [r.cha_kod, r.cha_tip]), [['102.01.009', 1], ['102.01.001', 0]]);
});

test('kurulamayan fisler: neden soylenir, govde yok', () => {
  const cases = [
    [{ kind: 'bilinmiyor' }, /Fiş türü seçilmedi/],
    [{ kind: 'kart', accountCode: '103.01.008' }, /doğrulanmadı/],
    [{ kind: 'nakit', accountCode: '100.01' }, /doğrulanmadı/],
    [{ accountCode: null }, /Hesap seçilmedi/],
    [{ kind: 'virman', accountCode: '102.01.009', fee: -5 }, /komisyon\/BSMV var/],
    [{ kind: 'virman', accountCode: '320.1' }, /102/],
    [{ kind: 'virman', accountCode: '102.01.001' }, /102/],
    [{ accountCode: '102.01.003' }, /banka, kart ya da kasa/],
    [{ kind: 'gelen', amount: 100, accountCode: '100.01' }, /banka, kart ya da kasa/],
    [{ kind: 'gelen' }, /yönü/],
    [{ amount: 100 }, /yönü/],
  ];
  for (const [extra, message] of cases) {
    const d = buildDraft(slip(extra));
    assert.equal(d.ready, false);
    assert.match(d.problems.join(' '), message, JSON.stringify(extra));
    assert.deepEqual([d.body, d.endpoint, d.lines], [null, null, []]);
  }
});

test('kesilmis / bakilmamis / atlanan fis goruntulenir ama hazir degil', () => {
  const cases = [
    [{ mikroState: 'kesilmis', mikroDoc: { seri: 'A', sira: 12 } }, /zaten kesilmiş \(evrak A-12\)/],
    [{ mikroState: 'farkli', mikroDoc: { seri: '', sira: 7 } }, /evrak 7\)/],
    [{ mikroState: 'bakilmadi' }, /karşılaştırılmadı/],
    [{ skipped: true }, /atlandı/],
  ];
  for (const [extra, message] of cases) {
    const d = buildDraft(slip(extra));
    assert.equal(d.ready, false);
    assert.match(d.problems[0], message);
    assert.equal(rows(d).length, 1);
    assert.equal(d.lines.length, 1);
  }
});

test('HTTP: taslak; personel karti cari cins 1; Mikro kapaliyken kesilemez', async () => {
  let down = false;
  const client = {
    call() { throw new Error('Mikro\'ya yazma yolu çağrıldı'); },
    async sqlQuery(sql) {
      assert.ok(sql.startsWith('SELECT '), sql);
      if (down) throw new Error('ulaşılamıyor');
      return sql.includes('PERSONEL') ? [{ kod: '335.1', a: 'Deneme', s: 'Kişi' }] : [];
    },
  };
  const planning = new Planning({ dbFile: ':memory:', mikroClient: client });
  const sheet = xlsxOf([{ name: 's', rows: [['IBAN', 'TR120004600000000000000001'], ['Tarih', 'Tutar', 'Bakiye', 'Açıklama'],
    ['2026-11-05-10.00.00.000001', '-10,00 TL', '90,00 TL', 'Deneme Kişi - Örnek Bank']] }]);
  const { id } = await planning.bankSlips.importStatement(sheet);
  const slipId = planning.bankSlips.get(id).slips[0].id;
  const routes = createPlanningRoutes({ planning });
  const srv = http.createServer(async (req, res) => {
    req.user = { isAdmin: true, username: 'ali' };
    if (!(await routes(req, res, new URL(req.url, 'http://x')))) res.writeHead(404).end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const get = async (n) => {
    const r = await fetch(`http://127.0.0.1:${srv.address().port}/api/planning/bank/slips/${n}/draft`);
    return { status: r.status, json: await r.json() };
  };
  try {
    const ok = await get(slipId);
    assert.deepEqual([ok.status, ok.json.ready, ok.json.body.evraklar[0].satirlar[0].cha_cari_cins], [200, true, 1]);
    down = true;
    planning.bankSlips.cardCache = null;
    const off = await get(slipId);
    assert.deepEqual([off.json.ready, off.json.body, off.json.lines], [false, null, []]);
    assert.match(off.json.problems.join(' '), /Mikro okunamadı/);
    assert.equal((await get(999)).status, 404);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test('taslak modulunde Mikro istemcisi ya da yazma cagrisi yok', () => {
  const source = readFileSync(new URL('./bank-draft.js', import.meta.url), 'utf8');
  assert.ok(!/^\s*import\s/m.test(source), 'hicbir sey ice aktarmaz (istemci de yok)');
  assert.ok(!source.includes('.call(') && !source.includes('sqlQuery') && !source.includes('fetch('));
});
