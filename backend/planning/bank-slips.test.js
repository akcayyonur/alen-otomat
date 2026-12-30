/**
 * BANKA FİŞLERİ: ekstre okuma, fiş kurma, ad eşleştirme ve hafıza, Mikro ile karşılaştırma (YALNIZ OKUMA), HTTP.
 * TÜM adlar, IBAN'lar ve tutarlar uydurmadır; Mikro sahtedir.
 *
 * Çalıştırma:  npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { Planning } from './planning.js';
import { createPlanningRoutes } from './routes.js';
import { readXlsx } from './xlsx-read.js';
import { parseAmount, parseStatement, buildSlips, matchAccounts } from './bank-slips.js';
import { xlsxOf } from './test/xlsx-fixture.js';

const IBAN = 'TR120004600000000000000001';
const TAKIM = 'Örnek Kesici Takım San. ve Tic. Ltd. Şti.';
const BOYA = 'Deneme Boya Sanayi A.Ş.';

const tl = (kurus) => `${new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2 }).format(kurus / 100)} TL`;
const at = (day, time = '10.00.00.000001') => `2026-11-${String(day).padStart(2, '0')}-${time}`;
const line = (when, amount, description) => ({ when, amount, description });

/** Dosya yeniden eskiye dizilir; bakiye eskiden yeniye hesaplanır. */
function statement(lines, { iban = IBAN, shift = 0, opening = 10_000_000 } = {}) {
  let balance = opening;
  const rows = [...lines].sort((a, b) => a.when.localeCompare(b.when)).map((l) => {
    balance += l.amount;
    return [l.when, tl(l.amount), tl(balance), l.description];
  }).reverse();
  const pad = (row) => [...Array(shift).fill(null), ...row];
  return xlsxOf([{ name: 'Sayfa1', rows: [['Şube', 'Örnek Şube'], ['HesapNo', '1234567'], ['IBAN', iban], ['Kullanılabilir Bakiye', tl(balance)],
    ['Tarih Aralığı', '01.11.2026 - 30.11.2026'], ['Tarih', 'Tutar', 'Bakiye', 'Açıklama'], ...rows].map(pad) }]);
}
const lines = (buf) => parseStatement(readXlsx(buf).sheets);

function fakeMikro({ cards = [], people = [], moves = [] } = {}) {
  const fake = {
    cards, people, moves, down: false, queries: [],
    call() { throw new Error('Mikro\'ya yazma yolu çağrıldı'); },
    async sqlQuery(sql) {
      assert.ok(sql.startsWith('SELECT '), sql);
      fake.queries.push(sql);
      if (fake.down) throw new Error('ulaşılamıyor');
      if (sql.includes('CARI_PERSONEL_TANIMLARI')) return fake.people;
      if (sql.includes('CARI_HESAP_HAREKETLERI')) return fake.moves;
      return fake.cards;
    },
  };
  return fake;
}
const card = (kod, u1) => ({ kod, u1, u2: '' });
const move = (tip, sira, kod, tutar, tarih, extra = {}) =>
  ({ tip, seri: 'A', sira, satir: 0, yon: 0, cins: 0, kod, banka: '102.01.001', tutar, tarih: `2026-11-${String(tarih).padStart(2, '0')}`, ...extra });

function kur(mikro = {}) {
  const client = fakeMikro(mikro);
  const planning = new Planning({ dbFile: ':memory:', mikroClient: client });
  const upload = (rows, opts) => planning.bankSlips.importStatement(statement(rows, opts), { filename: 'ekstre.xlsx', by: 'ali' });
  const slips = (id) => planning.bankSlips.get(id).slips;
  return { client, planning, bank: planning.bankSlips, upload, slips };
}

test('tutar: Turkce yazim ve sayi hucresi; okunamayan null', () => {
  assert.equal(parseAmount('-12.345,60 TL'), -1234560);
  assert.equal(parseAmount('-0,80 TL'), -80);
  assert.equal(parseAmount('1.000 TL'), 100000);
  assert.equal(parseAmount('-12345.6'), -1234560);
  assert.equal(parseAmount('250'), 25000);
  for (const bad of ['', 'abc', null]) assert.equal(parseAmount(bad), null);
});

test('ekstre: kaymis sutunlar, hesap bilgisi, okunamayan satir uyarisi, bakiye kopmasi', () => {
  const rows = [line(at(1), -100, 'Bir Firma - Örnek Bank'), line(at(2), -200, 'Bir Firma - Örnek Bank'), line(at(3), 500, 'Diğer - Örnek Bank')];
  const parsed = lines(statement(rows, { shift: 1 }));
  assert.equal(parsed.account.iban, IBAN);
  assert.equal(parsed.account.accountNo, '1234567');
  assert.deepEqual(parsed.lines.map((l) => [l.dateKey, l.amount]), [['2026-11-03', 500], ['2026-11-02', -200], ['2026-11-01', -100]]);
  assert.equal(parsed.gaps, 0);
  const broken = lines(statement([...rows, line('bozuk tarih', -1, 'x')]));
  assert.equal(broken.lines.length, 3);
  assert.match(broken.warnings[0], /^Satır \d+: tarih/);
  // ortadaki satiri silinmis ekstre
  const sheets = readXlsx(statement(rows)).sheets;
  sheets[0].rows.splice(7, 1);
  assert.equal(parseStatement(sheets).gaps, 1);
});

test('fis turu kurallari', () => {
  const kind = (description, amount = -100) => {
    const [s] = buildSlips(lines(statement([line(at(1), amount, description)])).lines);
    return [s.kind, s.accountCode];
  };
  assert.deepEqual(kind('Kredi Kartı Ödeme 1234'), ['kart', '103.01.008']);
  assert.deepEqual(kind('Para Çekme ATM'), ['nakit', '100.01']);
  assert.deepEqual(kind('TAK.TİC.KRD 55'), ['virman', '102.01.006']);
  assert.deepEqual(kind('7777/MBL aktarım'), ['virman', '102.01.008']);
  assert.deepEqual(kind('Alen_Otomat Ltd - Kuveyt Türk'), ['virman', '102.01.009']);
  assert.deepEqual(kind('ALEN OTOMAT - T.c. Ziraat Ban'), ['virman', '102.01.003']);
  assert.deepEqual(kind('ALEN OTOMAT - Türk Ekonomi Ba'), ['virman', '102.01.005']);
  assert.deepEqual(kind('ALEN OTOMAT - Akbank'), ['virman', '102.01.008']);
  assert.deepEqual(kind('ALEN OTOMAT - Başka Bank'), ['virman', null]);
  assert.deepEqual(kind(`${TAKIM} - Örnek Bank`), ['giden', null]);
  assert.deepEqual(kind(`${TAKIM} - Örnek Bank`, 100), ['gelen', null]);
  assert.deepEqual(kind('Aidat'), ['bilinmiyor', null]);
});

test('komisyon ve BSMV ayni saniyedeki odemeye eklenir; sahipsiz kesinti ayri fis; satir kaybolmaz', () => {
  const rows = [
    line(at(5, '13.00.00.000001'), -100000, `${TAKIM} - Örnek Bank`),
    line(at(5, '13.00.00.000002'), -1250, `${TAKIM} - Örnek Bank- Komisyon`),
    line(at(5, '13.00.00.000003'), -80, `${TAKIM} - Örnek Bank- Vergi (BSMV)`),
    line(at(5, '14.00.00.000001'), -200000, `${TAKIM} - Örnek Bank`),
    line(at(5, '14.00.00.000002'), -500, `${TAKIM} - Örnek Bank- Komisyon`),
    line(at(6), -300, `${BOYA} - Örnek Bank- Komisyon`),
  ];
  const slips = buildSlips(lines(statement(rows)).lines);
  assert.deepEqual(slips.map((s) => [s.kind, s.amount, s.fee, s.tax]).sort((a, b) => a[1] - b[1]),
    [['giden', -200000, -500, 0], ['giden', -100000, -1250, -80], ['bilinmiyor', -300, 0, 0]]);
  assert.equal(slips.reduce((n, s) => n + s.lineKeys.length, 0), rows.length);
  assert.equal(new Set(slips.flatMap((s) => s.lineKeys)).size, rows.length);
});

test('ad eslestirme: tek tam puanli secilir; kisaltma ve ayni adli iki kart sorulur', () => {
  const cards = [{ code: '320.1', name: TAKIM }, { code: '320.2', name: BOYA }];
  assert.equal(matchAccounts('Örnek_Kesici Takım San_ve_tic_ltd_şti_', cards).auto.code, '320.1');
  const short = matchAccounts('Örnek Kesici Tak', cards);
  assert.equal(short.auto, null);
  assert.equal(short.candidates[0].code, '320.1');
  const twins = matchAccounts('Deneme Boya', [...cards, { code: '120.9', name: 'Deneme Boya Ltd.' }]);
  assert.equal(twins.auto, null);
  assert.deepEqual(twins.candidates.map((c) => c.code), ['120.9', '320.2']);
  assert.deepEqual(matchAccounts('San. Tic. Ltd.', cards), { candidates: [], auto: null });
});

test('elle secim hafizaya alinir, ayni addaki bos fisler dolar, sonraki ekstrede hatirlanir', async () => {
  const { bank, upload, slips } = kur({ cards: [card('320.7', 'Bambaşka Unvan')] });
  const first = await upload([line(at(1), -100, 'Kısa Ad - Örnek Bank'), line(at(2), -200, 'Kısa Ad - Örnek Bank'), line(at(3), 300, 'Kısa Ad - Örnek Bank')]);
  const target = slips(first.id).find((s) => s.amount === -100);
  const r = await bank.updateSlip(target.id, { accountCode: '320.7' }, { by: 'ali' });
  assert.deepEqual([r.slip.accountName, r.slip.accountSource, r.alsoFilled], ['Bambaşka Unvan', 'elle', 1]);
  assert.deepEqual(slips(first.id).map((s) => [s.amount, s.accountCode]), [[-100, '320.7'], [-200, '320.7'], [300, null]], 'gelen yon ayri hatirlanir');
  await assert.rejects(bank.updateSlip(target.id, { accountCode: '999' }), /Mikro'da yok/);
  await assert.rejects(bank.updateSlip(target.id, { kind: 'x' }), /fiş türü/);
  const second = await upload([line(at(20), -400, 'Kısa Ad - Örnek Bank')]);
  assert.deepEqual(slips(second.id).map((s) => [s.accountCode, s.accountSource]), [['320.7', 'hafiza']]);
});

test('ortusen ekstre yalniz yeni fisleri ekler; hepsi eskiyse 409 ve bos yukleme kalmaz', async () => {
  const { bank, upload, slips } = kur();
  const a = line(at(1), -100, 'Bir Firma - Örnek Bank');
  const b = line(at(2), -200, 'Bir Firma - Örnek Bank');
  await upload([a]);
  const second = await upload([a, b]);
  assert.deepEqual([second.added, second.already, slips(second.id).length], [1, 1, 1]);
  await assert.rejects(upload([a, b]), (e) => e.status === 409);
  assert.equal(bank.list().items.length, 2);
});

test('komisyonu sonradan gelen odeme ve once tek basina yuklenen komisyon tekrar sayilmaz', async () => {
  const { bank, upload } = kur();
  const pay = line(at(1, '09.00.00.000001'), -1000, 'Bir Firma - Örnek Bank');
  const fee = line(at(1, '09.00.00.000002'), -50, 'Bir Firma - Örnek Bank- Komisyon');
  await upload([fee], { opening: 10_000_000 - 1000 }); // ayni satirin bakiyesi iki dosyada ayni
  await upload([pay, fee]);
  const all = bank.list().items.flatMap((s) => bank.get(s.id).slips);
  assert.equal(all.reduce((n, s) => n + s.amount + s.fee, 0), -1050);
});

test('yanlis banka, doviz ve baska IBAN reddedilir', async () => {
  const { bank, upload } = kur();
  const row = [line(at(1), -100, 'Bir Firma - Örnek Bank')];
  await assert.rejects(upload(row, { iban: 'TR120001000000000000000001' }), /yalnız Akbank TL/);
  const usd = xlsxOf([{ name: 's', rows: [['IBAN', IBAN], ['Tarih', 'Tutar', 'Bakiye', 'Açıklama'], [at(1), '-1,00 USD', '5,00 USD', 'x']] }]);
  await assert.rejects(bank.importStatement(usd), /yalnız Akbank TL/);
  await upload(row);
  await assert.rejects(upload(row, { iban: 'TR990004600000000000000002' }), (e) => e.status === 409 && /farklı bir hesaba/.test(e.message));
});

test('Mikro karsilastirmasi: yon, bire bir, farkli hesap, yok, fisten ogrenme', async () => {
  const { bank, upload, slips, client } = kur({
    cards: [card('320.1', TAKIM), card('320.5', 'Başka Kart'), card('320.8', 'Gizli Unvan')],
    moves: [
      move(35, 1, '320.1', 1000, 5), // iki esit tutardan yalniz biri
      move(35, 2, '320.5', 30, 6), // hesap farkli
      move(35, 3, '320.8', 77, 7), // bos hesap, ayni gun tek: ogrenilir
      move(34, 4, '320.1', 55, 8), // yon ters: eslesmez
      move(35, 5, '320.1', 0.8, 5, { cins: 5 }), // masraf satiri odeme degil
      move(58, 6, '102.01.001', 12, 9, { yon: 1 }), move(58, 6, '102.01.009', 12, 9, { satir: 1 }),
      move(7, 7, '102.01.001', 40, 10, { yon: 1, banka: '100.01' }),
    ],
  });
  const r = await upload([
    line(at(5, '10.00.00.000001'), -100000, `${TAKIM} - Örnek Bank`),
    line(at(5, '11.00.00.000001'), -100000, `${TAKIM} - Örnek Bank`),
    line(at(6), -3000, `${TAKIM} - Örnek Bank`),
    line(at(7), -7700, 'Kısa Ad - Örnek Bank'),
    line(at(8), -5500, `${TAKIM} - Örnek Bank`),
    line(at(9), -1200, 'ALEN OTOMAT - Kuveyt'),
    line(at(10), -4000, 'Para Çekme ATM'),
  ]);
  assert.equal(r.mikroError, null);
  const got = slips(r.id).map((s) => [s.date.slice(8), s.mikroState, s.accountCode, s.accountSource, s.mikroDoc?.account ?? null]);
  assert.deepEqual(got, [
    ['05', 'kesilmis', '320.1', 'ad', '320.1'],
    ['05', 'yok', '320.1', 'ad', null],
    ['06', 'farkli', '320.1', 'ad', '320.5'],
    ['07', 'kesilmis', '320.8', 'mikro', '320.8'],
    ['08', 'yok', '320.1', 'ad', null],
    ['09', 'kesilmis', '102.01.009', 'kural', '102.01.009'],
    ['10', 'kesilmis', '100.01', 'kural', '100.01'],
  ]);
  const s = bank.get(r.id).statement.summary;
  assert.deepEqual([s.total, s.inMikro, s.different, s.notInMikro, s.guessRight, s.guessWrong, s.guessEmpty], [7, 4, 1, 2, 3, 1, 1]);
  assert.match(client.queries.at(-1), /cha_tarihi>='20261101' AND cha_tarihi<='20261114'/);

  // elle secim Mikro karsilastirmasinda ezilmez
  const other = slips(r.id).find((x) => x.date.endsWith('07'));
  await bank.updateSlip(other.id, { accountCode: '320.5' });
  await bank.check(r.id);
  const after = slips(r.id).find((x) => x.id === other.id);
  assert.deepEqual([after.accountCode, after.accountSource, after.mikroState, after.guessCode], ['320.5', 'elle', 'farkli', null]);
  // tur degisince karsilastirma sifirlanir
  assert.equal((await bank.updateSlip(other.id, { kind: 'virman', skipped: true, note: 'bak' })).slip.mikroState, 'bakilmadi');
});

test('Mikro kapaliyken yukleme basarili; sonra karsilastirinca ad ve fis bulunur', async () => {
  const { bank, upload, slips, client } = kur({ cards: [card('320.1', TAKIM)], moves: [move(35, 1, '320.1', 1, 1)] });
  client.down = true;
  const r = await upload([line(at(1), -100, `${TAKIM} - Örnek Bank`)]);
  assert.match(r.mikroError, /Mikro okunamadı/);
  assert.deepEqual(slips(r.id).map((s) => [s.mikroState, s.accountCode]), [['bakilmadi', null]]);
  assert.match((await bank.accounts('ziraat')).mikroError, /Mikro okunamadı/);
  client.down = false;
  assert.equal((await bank.check(r.id)).mikroError, null);
  assert.deepEqual(slips(r.id).map((s) => [s.mikroState, s.accountCode, s.guessCode]), [['kesilmis', '320.1', null]]);
});

test('HTTP: yukle, ac, hesap ara, duzelt, karsilastir, sil', async () => {
  const { planning } = kur({ cards: [card('320.1', TAKIM)], people: [{ kod: '335.1', a: 'Deneme', s: 'Kişi' }] });
  const routes = createPlanningRoutes({ planning });
  const srv = http.createServer(async (req, res) => {
    req.user = { isAdmin: true, username: 'ali' };
    if (!(await routes(req, res, new URL(req.url, 'http://x')))) res.writeHead(404).end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}/api/planning/bank`;
  const j = async (path, method = 'GET', body) => {
    const r = await fetch(base + path, { method, body });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  try {
    const up = await j('/statements?filename=a.xlsx', 'POST', statement([line(at(1), -100, 'Deneme Kişi - Örnek Bank')]));
    assert.deepEqual([up.status, up.json.added, up.json.statement.filename, up.json.statement.createdBy], [201, 1, 'a.xlsx', 'ali']);
    const one = await j(`/statements/${up.json.id}`);
    assert.equal(one.json.slips[0].accountCode, '335.1');
    assert.equal(one.json.kinds.length, 6);
    assert.equal((await j('/statements')).json.items.length, 1);
    assert.deepEqual((await j('/accounts?q=kisi')).json.items.map((c) => c.code), ['335.1']);
    const put = await j(`/slips/${one.json.slips[0].id}`, 'PUT', JSON.stringify({ skipped: true }));
    assert.deepEqual([put.status, put.json.slip.skipped, put.json.summary.skipped], [200, true, 1]);
    assert.equal((await j(`/statements/${up.json.id}/check`, 'POST')).status, 200);
    assert.equal((await j('/statements', 'POST', 'bozuk')).status, 400);
    assert.equal((await j(`/statements/${up.json.id}`, 'DELETE')).status, 200);
    assert.equal((await j(`/statements/${up.json.id}`)).status, 404);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test('Mikro\'ya yalniz bank-send.js yazar: iki kayit komutu, silme yok', () => {
  const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
  for (const file of ['./bank-slips.js', './bank-draft.js']) {
    assert.ok(!read(file).includes('.call('), file);
    assert.ok(!/\b(INSERT INTO|UPDATE|DELETE FROM)\s+CARI_/i.test(read(file)), file);
  }
  const send = read('./bank-send.js');
  assert.deepEqual([...new Set(send.match(/\w+V2\b/g))].sort(), ['DekontKaydetV2', 'TahsilatTediyeKaydetV2']);
  assert.equal(send.match(/\.call\(/g).length, 1);
  assert.ok(!send.includes('Sil') && !/\b(INSERT INTO|UPDATE|DELETE FROM)\s/i.test(send));
});
