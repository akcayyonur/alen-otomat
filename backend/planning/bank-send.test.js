/**
 * BANKA FİŞİ GÖNDERİMİ: onay, düzenleme, Mikro'ya yazma ve "bir fiş iki kez yazılmaz" güvenceleri.
 * TÜM veriler uydurmadır; Mikro sahtedir (yazdığını geri okutur).
 *
 * Çalıştırma:  npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Planning } from './planning.js';
import { PlanningError } from './errors.js';
import { BankSlips } from './bank-slips.js';
import { sendSlip } from './bank-send.js';
import { buildDraft } from './bank-draft.js';
import { createPlanningRoutes } from './routes.js';
import { xlsxOf } from './test/xlsx-fixture.js';

const T0 = Date.UTC(2026, 10, 20);
const MIN = 60_000;

function fakeMikro() {
  const fake = {
    rows: [], calls: [], mode: 'ok', down: false, gate: null, sira: 100,
    cards: [{ kod: '320.1', u1: 'Deneme Tedarik', u2: '' }, { kod: '320.2', u1: 'Örnek Boya', u2: '' }],
    write(body) {
      const lines = body.evraklar[0].satirlar;
      const sira = (fake.sira += 1);
      return lines.map((l, i) => {
        const row = {
          guid: `00000000-0000-4000-8000-${String(sira * 10 + i).padStart(12, '0')}`, tip: l.cha_evrak_tip, seri: l.cha_evrakno_seri, sira, satir: i,
          yon: l.cha_tip, cins: l.cha_cari_cins, kod: l.cha_kod, banka: l.cha_kasa_hizkod ?? '', tutar: l.cha_meblag, tarih: l.cha_tarihi,
        };
        fake.rows.push(row);
        return { guid: row.guid, evrakno_seri: 'bozuk', evrakno_sira: String(sira) };
      });
    },
    async call(endpoint, body, opts) {
      fake.calls.push({ endpoint, body: structuredClone(body), opts });
      if (fake.gate) await fake.gate;
      if (fake.mode === 'reject') throw new PlanningError('MikroAPI: hesap kapalı', 502, 'mikro-api-error');
      if (fake.mode === 'timeout') throw new PlanningError('MikroAPI: Time-out', 502, 'mikro-timeout');
      const list = fake.write(body);
      if (fake.mode === 'timeout-written') throw new PlanningError('MikroAPI: Time-out', 502, 'mikro-timeout');
      return endpoint === 'DekontKaydetV2' ? { StatusCode: 200, Data: { list }, IsError: false } : { data: { list }, success: true, errorText: '' };
    },
    async sqlQuery(sql) {
      assert.ok(sql.startsWith('SELECT '), sql);
      if (fake.down) throw new Error('ulaşılamıyor');
      if (sql.includes('CARI_PERSONEL_TANIMLARI')) return [];
      if (!sql.includes('CARI_HESAP_HAREKETLERI')) return fake.cards;
      if (sql.includes('cha_evrak_tip IN (')) return fake.rows;
      const guids = /cha_Guid IN \(([^)]*)\)/.exec(sql)?.[1];
      if (guids) return fake.rows.filter((r) => guids.toUpperCase().includes(r.guid.toUpperCase()));
      const tip = Number(/cha_evrak_tip=(\d+)/.exec(sql)[1]);
      const day = /cha_tarihi>='(\d+)'/.exec(sql)[1];
      const same = fake.rows.filter((r) => r.tip === tip && r.tarih.replace(/-/g, '') === day);
      const sira = /cha_evrakno_sira=(\d+)/.exec(sql)?.[1];
      if (sira) return same.filter((r) => r.sira === Number(sira));
      const [low, high] = [/cha_meblag>([\d.]+)/, /cha_meblag<([\d.]+)/].map((re) => Number(re.exec(sql)[1]));
      return same.filter((r) => r.tutar > low && r.tutar < high);
    },
  };
  return fake;
}

const PAY = (amount = '-1.000,00 TL', time = '10.00.00.000001') => [`2026-11-05-${time}`, amount, 'Deneme Tedarik - Örnek Bank'];

/** Ekstre satırları: [zaman, tutar, açıklama] */
async function setup(lines = [PAY()]) {
  const client = fakeMikro();
  const planning = new Planning({ dbFile: ':memory:', mikroClient: client });
  const bank = planning.bankSlips;
  bank.writeEnabled = () => true;
  const sheet = xlsxOf([{ name: 's', rows: [['IBAN', 'TR120004600000000000000001'], ['Tarih', 'Tutar', 'Bakiye', 'Açıklama'],
    ...lines.map(([at, amount, text]) => [at, amount, '0,00 TL', text])] }]);
  const { id } = await bank.importStatement(sheet, { now: T0 });
  const slips = () => bank.get(id).slips;
  const slip = (i = 0) => slips()[i];
  const approveSend = async (slipId, now = T0) => { await bank.approve(slipId, { by: 'ali', now }); return bank.send(slipId, { by: 'ali', now }); };
  return { client, planning, bank, id, slips, slip, approveSend };
}
const code = (wanted) => (e) => e.status === 409 && e.code === wanted;

test('havale: onaysiz gitmez; taslaktaki govde aynen gider, evrak numarasi kayittan okunur, ikinci kez gitmez', async () => {
  const { client, bank, id, slip, approveSend } = await setup([PAY(), ['2026-11-05-10.00.00.000002', '-5,00 TL', 'Deneme Tedarik - Örnek Bank- Komisyon']]);
  await assert.rejects(bank.send(slip().id), code('not-approved'));
  assert.equal(client.calls.length, 0);
  const expected = buildDraft(slip()).body;
  const r = await approveSend(slip().id);
  assert.deepEqual([r.state, r.error, r.slip.sentDoc, r.slip.sentBy], ['gonderildi', null, { type: 35, seri: 'GİDEN', sira: 101, guid: client.rows[0].guid }, 'ali']);
  assert.deepEqual([client.calls.length, client.calls[0].endpoint, client.calls[0].opts], [1, 'TahsilatTediyeKaydetV2', { nestInMikro: true, timeoutMs: 125_000 }]);
  assert.deepEqual(client.calls[0].body, expected);
  assert.deepEqual([r.slip.mikroState, r.slip.sendable, r.summary.sent, r.summary.guessRight], ['kesilmis', false, 1, 0]);
  await assert.rejects(bank.send(slip().id), code('already-in-mikro'));
  await assert.rejects(bank.approve(slip().id), code('already-in-mikro'));
  await assert.rejects(bank.updateSlip(slip().id, { amount: '5,00' }), code('already-in-mikro'));
  assert.equal((await bank.updateSlip(slip().id, { note: 'bak', skipped: false })).slip.note, 'bak');
  await bank.check(id);
  assert.deepEqual([slip().sendState, slip().mikroState, client.calls.length], ['gonderildi', 'kesilmis', 1]);
});

test('virman dekontla gider ve karsilastirmada taninir', async () => {
  const { client, bank, id, slip, approveSend } = await setup([['2026-11-05-10.00.00.000001', '-250,00 TL', 'ALEN OTOMAT - Kuveyt']]);
  const r = await approveSend(slip().id);
  assert.deepEqual([r.state, r.slip.sentDoc.type, r.slip.sentDoc.sira, client.calls[0].endpoint], ['gonderildi', 58, 101, 'DekontKaydetV2']);
  const own = client.rows.find((x) => x.kod === '102.01.001').guid; // banka satiri
  assert.equal(r.slip.mikroDoc.id, own);
  await bank.check(id);
  assert.deepEqual([slip().mikroDoc.id, slip().mikroState], [own, 'kesilmis']);
});

test('yanit satirlari beklenenden farkliysa uyari yazilir; izinli olmayan komut hic cagrilmaz', async () => {
  const { client, slip, approveSend } = await setup();
  const original = client.write;
  client.write = (body) => { const list = original(body); client.rows.at(-1).kod = '320.9'; return list; };
  const r = await approveSend(slip().id);
  assert.equal(r.state, 'gonderildi');
  assert.match(r.error, /uyuşmuyor/);
  await assert.rejects(sendSlip(client, { endpoint: 'BaskaKomut', body: {} }), code('slip-not-ready'));
  assert.equal(client.calls.length, 1);
});

test('duzenleme onayi siler; bankadaki degerler saklanir ve bankadaki tutarla kesilen fis bulunur', async () => {
  const { client, bank, id, slip } = await setup();
  const slipId = slip().id;
  await bank.approve(slipId);
  assert.equal((await bank.updateSlip(slipId, { note: 'x' })).slip.approved, true);
  const r = await bank.updateSlip(slipId, { amount: '12.345', date: '2026-11-09', fee: '12,50', tax: 0.8 });
  assert.deepEqual([r.slip.approved, r.slip.amount, r.slip.date, r.slip.fee, r.slip.tax, r.slip.mikroState],
    [false, -1234500, '2026-11-09', -1250, -80, 'bakilmadi']);
  assert.deepEqual(r.slip.bankValues, { date: '2026-11-05', amount: -100000, fee: 0, tax: 0 });
  for (const bad of [{ amount: '0' }, { amount: '1,000.50' }, { fee: '-5' }, { date: '2026-02-30' }, { date: '2027-01-01' }]) {
    await assert.rejects(bank.updateSlip(slipId, bad), PlanningError, JSON.stringify(bad));
  }
  assert.equal((await bank.updateSlip(slipId, { amount: '12345.60' })).slip.amount, -1234560);
  // bankadaki tutar ve tarihle elle kesilmis fis
  client.rows.push({ guid: 'x', tip: 35, seri: 'A', sira: 7, satir: 0, yon: 0, cins: 0, kod: '320.1', banka: '102.01.001', tutar: 1000, tarih: '2026-11-05' });
  await bank.check(id);
  assert.equal(slip().mikroState, 'kesilmis');
});

test('yazma kapaliysa ve fis son anda Mikro\'da varsa istek gitmez', async () => {
  const { client, bank, slip } = await setup();
  const slipId = slip().id;
  await bank.approve(slipId);
  bank.writeEnabled = () => false;
  await assert.rejects(bank.send(slipId), code('mikro-write-disabled'));
  bank.writeEnabled = () => true;
  client.down = true;
  await assert.rejects(bank.send(slipId), (e) => e.status === 502);
  assert.equal(slip().sendState, null);
  client.down = false;
  client.rows.push({ guid: 'x', tip: 35, seri: 'A', sira: 7, satir: 0, yon: 0, cins: 0, kod: '320.1', banka: '102.01.001', tutar: 1000, tarih: '2026-11-05' });
  await assert.rejects(bank.send(slipId), (e) => code('already-in-mikro')(e) && /evrak A-7/.test(e.message));
  assert.equal(client.calls.length, 0);
});

test('acik ret "hata" olur; onay durur ve yeniden gonderilebilir', async () => {
  const { client, bank, slip, approveSend } = await setup();
  client.mode = 'reject';
  const r = await approveSend(slip().id);
  assert.deepEqual([r.state, r.slip.approved, r.slip.sendable], ['hata', true, true]);
  assert.match(r.error, /hesap kapalı/);
  client.mode = 'ok';
  assert.equal((await bank.send(slip().id)).state, 'gonderildi');
  assert.equal(client.calls.length, 2);
});

test('zaman asiminda fis olusmussa "gonderildi"; istek yinelenmez', async () => {
  const { client, slip, approveSend } = await setup();
  client.mode = 'timeout-written';
  const r = await approveSend(slip().id);
  assert.deepEqual([r.state, r.slip.sentDoc.sira, client.calls.length], ['gonderildi', 101, 1]);
});

test('zaman asiminda fis yoksa "belirsiz": yeniden gonderilmez, 10 dakika sonra karsilastirma cozer', async () => {
  for (const appears of [false, true]) {
    const { client, bank, id, slip, approveSend } = await setup();
    const slipId = slip().id;
    client.mode = 'timeout';
    assert.equal((await approveSend(slipId)).state, 'belirsiz');
    await assert.rejects(bank.send(slipId, { now: T0 + MIN }), code('slip-unresolved'));
    await assert.rejects(bank.approve(slipId), code('slip-unresolved'));
    await assert.rejects(bank.updateSlip(slipId, { skipped: true }), code('slip-unresolved'));
    assert.throws(() => bank.unapprove(slipId), code('slip-unresolved'));
    assert.throws(() => bank.remove(id), code('slip-unresolved'));
    await bank.check(id, { now: T0 + 9 * MIN });
    assert.equal(slip().sendState, 'belirsiz');
    if (appears) client.write(client.calls[0].body);
    await bank.check(id, { now: T0 + 11 * MIN });
    assert.deepEqual([slip().sendState, slip().approved], appears ? ['gonderildi', true] : ['hata', false]);
    assert.equal(client.calls.length, 1);
    if (appears) assert.equal(slip().sentDoc.sira, 101);
  }
});

test('yarida kalan "gonderiliyor" karsilastirmayla cozulur', async () => {
  const { bank, id, slip } = await setup();
  bank.db.prepare("UPDATE bank_slips SET send_state = 'gonderiliyor', send_started_at = ?").run(T0);
  await bank.check(id, { now: T0 + 11 * MIN });
  assert.equal(slip().sendState, 'hata');
  assert.match(slip().sendError, /bulunamadı/);
});

test('ayni anda iki gonderim tek istek yapar; yazma surerken karsilastirma sonucu ezmez', async () => {
  const { client, bank, id, slip } = await setup();
  const slipId = slip().id;
  await bank.approve(slipId);
  let release;
  client.gate = new Promise((r) => { release = r; });
  const first = bank.send(slipId, { now: T0 });
  await assert.rejects(bank.send(slipId), code('busy'));
  while (client.calls.length === 0) await new Promise((r) => setImmediate(r));
  await bank.check(id, { now: T0 + 10 * MIN });
  assert.equal(slip().sendState, 'gonderiliyor');
  release();
  assert.equal((await first).state, 'gonderildi');
  assert.equal(client.calls.length, 1);
});

test('ayni gun ayni tutarda iki odeme iki evrak olur ve her fis kendi evrakinda kalir', async () => {
  const { client, bank, id, slips, approveSend } = await setup([PAY(), PAY('-1.000,00 TL', '11.00.00.000001')]);
  const [a, b] = slips();
  // once sonraki gonderilir: eslestirme zaman sirasina degil kendi evrakina bakmali
  await approveSend(b.id);
  await approveSend(a.id);
  await bank.check(id);
  assert.deepEqual(slips().map((s) => [s.sentDoc.sira, s.mikroDoc.sira]), [[102, 102], [101, 101]]);
  assert.equal(client.calls.length, 2);
});

test('hepsini onayla: biri olmazsa digerleri surer', async () => {
  const { bank, id, slips } = await setup([PAY(), ['2026-11-05-11.00.00.000001', '-20,00 TL', 'Bilinmeyen Kişi - Örnek Bank']]);
  const r = await bank.approveAll(id);
  assert.deepEqual([r.approved, r.approvedIds, r.failed.length, r.summary.approved], [1, [slips()[0].id], 1, 1]);
  assert.match(r.failed[0].reason, /Hesap seçilmedi/);
});

test('Mikro\'da elle silinen fis yeniden onaylanmadan gonderilmez', async () => {
  const { client, bank, id, slip, approveSend } = await setup();
  const slipId = slip().id;
  await approveSend(slipId);
  client.rows.length = 0;
  await bank.check(id);
  assert.deepEqual([slip().sendState, slip().mikroState, slip().approved, slip().sendable], ['gonderildi', 'yok', false, false]);
  await assert.rejects(bank.send(slipId), code('not-approved'));
  assert.equal((await bank.approveAll(id)).approved, 0, 'silinen fis toplu onaylanmaz');
  assert.equal((await approveSend(slipId)).state, 'gonderildi');
  assert.equal(client.calls.length, 2);
});

test('gonderilen fisin tutari ya da tarihi Mikro\'da degistirilse de "silinmis" sayilmaz', async () => {
  const { client, bank, id, slip, approveSend } = await setup();
  await approveSend(slip().id);
  Object.assign(client.rows[0], { tutar: 999, tarih: '2026-11-08' });
  await bank.check(id);
  assert.deepEqual([slip().sendState, slip().mikroState], ['gonderildi', 'kesilmis']);
  await assert.rejects(bank.approve(slip().id), code('already-in-mikro'));
});

test('silinen fisin numarasi baska fise verilirse o fis baska ekstrede "Mikro\'da yok" gorunmez', async () => {
  const { client, bank, slip, approveSend } = await setup();
  await approveSend(slip().id); // evrak 101
  client.rows.length = 0; // Mikro'da elle silindi; bu ekstre yeniden karsilastirilmadi
  const other = xlsxOf([{ name: 's', rows: [['IBAN', 'TR120004600000000000000001'], ['Tarih', 'Tutar', 'Bakiye', 'Açıklama'],
    ['2026-11-06-10.00.00.000001', '-70,00 TL', '0,00 TL', 'Deneme Tedarik - Örnek Bank']] }]);
  client.rows.push({ guid: '99999999-0000-4000-8000-000000000001', tip: 35, seri: 'GİDEN', sira: 101, satir: 0, yon: 0, cins: 0, kod: '320.1', banka: '102.01.001', tutar: 70, tarih: '2026-11-06' });
  const second = await bank.importStatement(other, { now: T0 });
  assert.equal(bank.get(second.id).slips[0].mikroState, 'kesilmis');
});

test('eski tablo semasi yeni sutunlarla genisler', async () => {
  const { planning, id } = await setup();
  const db = planning.db.db;
  for (const c of ['approved_at', 'approved_by', 'send_state', 'send_error', 'send_started_at', 'sent_doc', 'sent_at', 'sent_by', 'bank_values']) {
    db.exec(`ALTER TABLE bank_slips DROP COLUMN ${c}`);
  }
  const [slip] = new BankSlips({ planning }).get(id).slips;
  assert.deepEqual([slip.approved, slip.sendState, slip.bankValues], [false, null, null]);
});

test('HTTP: onayla, geri al, hepsini onayla, gonder', async () => {
  const { planning, bank, id, slip } = await setup();
  const routes = createPlanningRoutes({ planning });
  const srv = http.createServer(async (req, res) => {
    req.user = { isAdmin: true, username: 'ali' };
    if (!(await routes(req, res, new URL(req.url, 'http://x')))) res.writeHead(404).end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const post = async (path) => {
    const r = await fetch(`http://127.0.0.1:${srv.address().port}/api/planning/bank${path}`, { method: 'POST' });
    return { status: r.status, json: await r.json() };
  };
  try {
    const n = slip().id;
    assert.equal((await post(`/slips/${n}/approve`)).json.slip.approvedBy, 'ali');
    assert.equal((await post(`/slips/${n}/unapprove`)).json.slip.approved, false);
    assert.equal((await post(`/statements/${id}/approve-all`)).json.approved, 1);
    bank.writeEnabled = () => false;
    assert.equal(bank.get(id).writeEnabled, false);
    const off = await post(`/slips/${n}/send`);
    assert.deepEqual([off.status, off.json.code], [409, 'mikro-write-disabled']);
    bank.writeEnabled = () => true;
    const sent = await post(`/slips/${n}/send`);
    assert.deepEqual([sent.status, sent.json.state, sent.json.slip.sentBy], [200, 'gonderildi', 'ali']);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});
