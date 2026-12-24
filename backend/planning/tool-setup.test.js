/**
 * TAKIM-UÇ-PENS EŞLEME: T ayrıştırma, varyantlar (aynı T kümesi = tek eşleme), program düzenlenince eşlemenin
 * korunması, takım/uç kuralları, öğrenilen uç-takım bağlantısı, pens, kopyalama, geçmiş, HTTP.
 * TÜM programlar sentetiktir.
 *
 * Çalıştırma:  npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Planning } from './planning.js';
import { createPlanningRoutes } from './routes.js';
import { parseProgramTools } from './program-tools.js';

const NOW = new Date(2026, 11, 24, 9).getTime();

const PROGRAM = [
  '//DENEME PARCA', '$1', '/M98 P9001', 'T3636 G0 X0. Z-28. //BOY ALMA', 'T4 G0 X60.', 'T43 G0 X60. (KANAL)',
  'T4 G0 X60.', '$2', 'T13G0 X30.', 'T12. G0 X0. // T99 yorumda sayilmaz', 'GOTO10', 'T0101;',
].join('\r\n');

test('T ayristirma: kanal, haneler, yorumlar, satir numaralari; yorumdaki ve sozcuk icindeki T sayilmaz', () => {
  const r = parseProgramTools(PROGRAM);
  assert.deepEqual(r.channels.map((c) => [c.channel, c.tools.map((t) => t.code)]), [['1', ['T3636', 'T4', 'T43']], ['2', ['T13', 'T12', 'T0101']]]);
  const t4 = r.channels[0].tools[1];
  assert.deepEqual(t4.lines, [5, 7]);
  assert.deepEqual(r.channels[0].tools[0].comments, ['BOY ALMA']);
  assert.deepEqual(r.channels[0].tools[2].comments, ['KANAL']);
  assert.equal(r.signature, '1:T3636,T4,T43|2:T0101,T12,T13');
  // kanalsiz program ve sira farki: ayni kume ayni imza
  assert.equal(parseProgramTools('T1 M3\nT2').signature, parseProgramTools('T2\nT1 M3').signature);
  assert.equal(parseProgramTools('G0 X1').signature, '');
});

/** Bellekte sahte kutuphane: kopyalar degistirilebilir (program duzenleme senaryosu). */
function kur(copies) {
  const p = new Planning({
    dbFile: ':memory:',
    libraryIndex: () => copies.map(({ library, customer, name }) => ({ library, customer, name })),
    libraryCopies: (names) => copies.filter((c) => names.includes(c.name)).map((c) => ({ versionNo: 1, createdAt: NOW, ...c })),
  });
  const item = (category, name, extra = {}) => p.toolInventory.create({ category, name, ...extra }, { now: NOW }).id;
  return {
    p,
    copies,
    ids: {
      tutucu: item('Takım Tutucu', 'SDJCR 1212', { brand: 'ORNEK' }),
      matkap: item('Matkap', 'D8'),
      uc: item('Takım Ucu', 'DCMT 11T3'),
      uc2: item('Takım Ucu', 'VCGT 1103'),
      pens: item('Pens - Yuvarlak', 'Ø28'),
      pens2: item('Pens - Yuvarlak', 'Ø30'),
    },
  };
}
const copy = (library, text, name = 'SR001-016') => ({ library, customer: 'DENEME', name, text });

test('liste: ada gore tekil, urun kodu addan; program sayfasi ayni T kumesini tek varyant sayar', () => {
  const { p } = kur([copy('CNC-01', 'T34 M3\nT4'), copy('CNC-03', 'T32 M3\nT4'), copy('CNC-04', 'T4\nT32'), copy('ortak', 'T1', 'O9001')]);
  const list = p.toolSetups.list();
  assert.deepEqual(list.programs.map((x) => [x.program, x.stockCode, x.copies, x.libraries]),
    [['O9001', null, 1, ['Ortak']], ['SR001-016', 'SR001.016', 3, ['CNC-01', 'CNC-03', 'CNC-04']]]);
  assert.ok(list.customerGroups.some((g) => g.code === '016'));
  const d = p.toolSetups.get('sr001-016'); // ad buyuk/kucuk duyarsiz
  assert.deepEqual(d.variants.map((v) => v.label), ['CNC-01', 'CNC-03, CNC-04']);
  assert.equal(d.twoPens, false);
  assert.throws(() => p.toolSetups.get('YOK'), (e) => e.status === 404);
});

test('eslemede kurallar: uc takima bagli, takim degisince uc bosalir, hepsi bosalinca kayit silinir, gecmis yazilir', () => {
  const { p, ids } = kur([copy('CNC-01', 'T4 G0 X1')]);
  const s = p.toolSetups;
  const variant = s.get('SR001-016').variants[0].key;
  const save = (patch) => s.saveTool('SR001-016', { variant, channel: '', code: 'T4', ...patch }, { by: 'ayse', now: NOW }).variants[0].channels[0].tools[0].setup;

  assert.throws(() => save({ insertId: ids.uc }), /Önce takımı seçin/);
  assert.throws(() => save({ holderId: ids.uc }), /Takım alanına/);
  assert.throws(() => save({ holderId: ids.pens }), /Takım alanına/);
  assert.throws(() => save({ holderId: 9999 }), (e) => e.status === 404);
  assert.throws(() => s.saveTool('SR001-016', { variant, channel: '', code: 'T9' }), (e) => e.status === 404);
  assert.throws(() => s.saveTool('SR001-016', { variant: 'baska', channel: '', code: 'T4' }), (e) => e.status === 409);

  let setup = save({ holderId: ids.tutucu, person: 'Mehmet' });
  assert.deepEqual([setup.holder.label, setup.insert, setup.person, setup.updatedBy], ['ORNEK · SDJCR 1212', null, 'Mehmet', 'ayse']);
  setup = save({ insertId: ids.uc, note: '15 mm açıkta bağla' });
  assert.deepEqual([setup.holder.id, setup.insert.id, setup.note], [ids.tutucu, ids.uc, '15 mm açıkta bağla']);
  // cift ogrenildi: o takim secilince uc en ustte ve "bagli"
  const found = s.items({ kind: 'insert', holderId: ids.tutucu }).items;
  assert.deepEqual([found[0].id, found[0].linked], [ids.uc, true]);
  assert.ok(!s.items({ kind: 'holder' }).items.some((x) => x.id === ids.uc || x.id === ids.pens));
  assert.deepEqual(s.items({ kind: 'pens', q: '28' }).items.map((x) => x.id), [ids.pens]);
  // yalniz not degisince takim/uc durur
  assert.equal(save({ note: 'yeni not' }).insert.id, ids.uc);
  setup = save({ holderId: ids.matkap });
  assert.deepEqual([setup.holder.id, setup.insert], [ids.matkap, null]);
  assert.equal(save({ holderId: null, note: '' }), null);
  const history = s.get('SR001-016').history;
  assert.equal(history.length, 5);
  assert.equal(history[0].after, null);
  assert.match(history.at(-1).after, /takım: ORNEK/);
  // ayni degeri yeniden yazmak gecmise satir eklemez
  save({ note: '' });
  assert.equal(s.get('SR001-016').history.length, 5);
});

test('program duzenlenince esleme kaybolmaz; kaldirilan T eski esleme olarak gorunur; silinen takim adiyla kalir', () => {
  const copies = [copy('CNC-01', 'T4\nT5')];
  const { p, ids } = kur(copies);
  const s = p.toolSetups;
  const variant = s.get('SR001-016').variants[0].key;
  s.saveTool('SR001-016', { variant, channel: '', code: 'T4', holderId: ids.tutucu }, { now: NOW });
  s.saveTool('SR001-016', { variant, channel: '', code: 'T5', holderId: ids.matkap }, { now: NOW });
  copies[0].text = 'T4\nT6'; // T5 kalkti, T6 geldi: imza degisti
  let v = s.get('SR001-016').variants[0];
  assert.equal(v.channels[0].tools.find((t) => t.code === 'T4').setup.holder.id, ids.tutucu);
  assert.deepEqual(v.orphans.map((o) => [o.code, o.setup.holder.label]), [['T5', 'Matkap · D8']]);
  p.toolInventory.delete(ids.tutucu);
  v = s.get('SR001-016').variants[0];
  assert.deepEqual([v.channels[0].tools[0].setup.holder.missing, v.channels[0].tools[0].setup.holder.label], [true, 'ORNEK · SDJCR 1212']);
});

test('varyant ayrilmasi: ayrilan kopya eslemeleri "kontrol edin" isaretiyle devralir; onaylayinca ya da degistirince isaret kalkar', () => {
  const copies = [copy('CNC-01', 'T4\nT5'), copy('CNC-02', 'T4\nT5')];
  const { p, ids } = kur(copies);
  const s = p.toolSetups;
  const variant = s.get('SR001-016').variants[0].key;
  s.saveTool('SR001-016', { variant, channel: '', code: 'T4', holderId: ids.tutucu, note: 'n' }, { now: NOW });
  s.saveTool('SR001-016', { variant, channel: '', code: 'T5', holderId: ids.matkap }, { now: NOW });
  copies[1].text = 'T4\nT5\nT7';
  const [a, b] = s.get('SR001-016').variants;
  const tools = (label) => s.get('SR001-016').variants.find((v) => v.label === label).channels[0].tools;
  const own = () => tools('CNC-02').map((t) => (t.setup ? [t.setup.holder.id, t.setup.note, t.setup.inheritedFrom] : null));
  assert.equal(a.channels[0].tools[0].setup.inheritedFrom, null);
  assert.deepEqual(own(), [[ids.tutucu, 'n', 'CNC-01'], [ids.matkap, null, 'CNC-01'], null]);
  const forM = s.forMachine({ machineId: 'CNC-02', program: 'SR001-016' });
  assert.equal(forM.variants.find((v) => v.key === forM.preferred).channels[0].tools[0].setup.inheritedFrom, 'CNC-01');

  // kaynak sonradan degisse de ayrilan kopya ayrildigi andaki eslemeyi korur
  s.saveTool('SR001-016', { variant: a.key, channel: '', code: 'T4', note: 'yeni' }, { now: NOW });
  assert.deepEqual(own()[0], [ids.tutucu, 'n', 'CNC-01']);
  // "Dogru": deger ayni kalir, isaret kalkar ve gecmise yazilir
  s.saveTool('SR001-016', { variant: b.key, channel: '', code: 'T4', confirm: true }, { now: NOW });
  assert.deepEqual(own().slice(0, 2), [[ids.tutucu, 'n', null], [ids.matkap, null, 'CNC-01']]);
  assert.match(s.get('SR001-016').history[0].after, /kontrol edildi/);
  // degistirince de kalkar
  s.saveTool('SR001-016', { variant: b.key, channel: '', code: 'T5', note: 'elle' }, { now: NOW });
  assert.deepEqual(own()[1], [ids.matkap, 'elle', null]);
  const r = s.copy('SR001-016', { from: a.key, to: b.key, person: 'Ali' }, { now: NOW });
  assert.deepEqual([r.copied, r.skipped], [0, 2]);
  assert.throws(() => s.copy('SR001-016', { from: a.key, to: a.key }), /aynı varyant/);
  assert.equal(s.list().programs[0].tools, 2); // iki varyantta ayni yuva tek sayilir

  // hepsi temizlenince kaynaktan yeniden devralinmaz
  for (const code of ['T4', 'T5']) s.saveTool('SR001-016', { variant: b.key, channel: '', code, holderId: null, note: '' }, { now: NOW });
  assert.deepEqual(own(), [null, null, null]);
  p.close();
});

test('kopyalama: hic ortak olmamis varyanta yalniz bos yuvalar kopyalanir', () => {
  const { p, ids } = kur([copy('CNC-01', 'T4\nT5'), copy('CNC-02', 'T4\nT5\nT7')]);
  const s = p.toolSetups;
  const [a, b] = s.get('SR001-016').variants.map((v) => v.key);
  s.saveTool('SR001-016', { variant: a, channel: '', code: 'T4', holderId: ids.tutucu, note: 'n' }, { now: NOW });
  s.saveTool('SR001-016', { variant: a, channel: '', code: 'T5', holderId: ids.matkap }, { now: NOW });
  s.saveTool('SR001-016', { variant: b, channel: '', code: 'T5', note: 'elle' }, { now: NOW });
  const r = s.copy('SR001-016', { from: a, to: b, person: 'Ali' }, { now: NOW });
  assert.deepEqual([r.copied, r.skipped], [1, 1]);
  const tools = r.detail.variants[1].channels[0].tools;
  assert.deepEqual([tools[0].setup.holder.id, tools[0].setup.note, tools[0].setup.inheritedFrom, tools[1].setup.note], [ids.tutucu, 'n', null, 'elle']);
  p.close();
});

test('bos varyant kaydi birakilmaz: sonradan ayni T kumesine gelen kopyanin dolu eslemesi gorunur kalir', () => {
  const copies = [copy('CNC-01', 'T4'), copy('CNC-02', 'T4\nT5')];
  const { p, ids } = kur(copies);
  const s = p.toolSetups;
  const [a, b] = s.get('SR001-016').variants.map((v) => v.key);
  const records = () => Number(p.db.db.prepare('SELECT COUNT(*) AS n FROM tool_setup_variants').get().n);
  s.saveTool('SR001-016', { variant: a, channel: '', code: 'T4', holderId: ids.tutucu }, { now: NOW });
  s.saveTool('SR001-016', { variant: b, channel: '', code: 'T5', note: '' }, { now: NOW }); // degisiklik yok
  assert.equal(records(), 1);
  s.saveTool('SR001-016', { variant: b, channel: '', code: 'T5', note: 'gecici' }, { now: NOW });
  s.saveTool('SR001-016', { variant: b, channel: '', code: 'T5', note: '' }, { now: NOW });
  assert.equal(records(), 1);
  copies[0].text = 'T4\nT5'; // iki kopya ayni T kumesine geldi
  const [only] = s.get('SR001-016').variants;
  assert.equal(only.channels[0].tools[0].setup.holder.id, ids.tutucu);
});

test('pens: yuva basina alternatifler, yalniz pens secilir; CNC-09 kopyasi iki yuva onerir', () => {
  const { p, ids } = kur([copy('CNC-09', 'T1')]);
  const s = p.toolSetups;
  assert.equal(s.get('SR001-016').twoPens, true);
  s.addPens('SR001-016', { slot: 1, itemId: ids.pens }, { now: NOW });
  s.addPens('SR001-016', { slot: 1, itemId: ids.pens2 }, { now: NOW });
  s.addPens('SR001-016', { slot: 1, itemId: ids.pens2 }, { now: NOW }); // ikinci kez eklenmez
  let d = s.addPens('SR001-016', { slot: 2, itemId: ids.pens }, { now: NOW });
  assert.deepEqual(d.pens.map((x) => x.items.map((i) => i.label)), [['Ø28', 'Ø30'], ['Ø28']]);
  assert.equal(d.history.length, 3);
  assert.throws(() => s.addPens('SR001-016', { slot: 3, itemId: ids.pens }), /yuva/);
  assert.throws(() => s.addPens('SR001-016', { slot: 1, itemId: ids.matkap }), /yalnız pens/);
  d = s.removePens('SR001-016', { slot: '1', itemId: String(ids.pens) }, { now: NOW });
  assert.deepEqual(d.pens[0].items.map((i) => i.id), [ids.pens2]);
  assert.throws(() => s.removePens('SR001-016', { slot: 1, itemId: ids.pens }), (e) => e.status === 404);
  assert.equal(s.list().programs[0].pens, 2);
});

test('Tezgah basi ayar bilgisi: tezgahin kendi kopyasi, yoksa Ortak; urun koduyla tek program ya da secenek', () => {
  const { p } = kur([copy('CNC-01', 'T1'), copy('CNC-03', 'T2'), copy('ortak', 'T3'), copy('CNC-01', 'T1', 'SR001-016 (2)')]);
  const s = p.toolSetups;
  const own = s.forMachine({ machineId: 'CNC-03', program: 'SR001-016' });
  assert.deepEqual([own.preferred, own.machineCopy, own.history], [':T2', true, undefined]);
  const other = s.forMachine({ machineId: 'CNC-05', program: 'SR001-016' });
  assert.deepEqual([other.preferred, other.machineCopy], [':T3', false]);
  const many = s.forMachine({ machineId: 'CNC-01', stockCode: 'SR001.016' });
  assert.deepEqual(many.choices.map((c) => c.program), ['SR001-016', 'SR001-016 (2)']);
  assert.deepEqual(s.forMachine({ machineId: 'CNC-01', stockCode: 'SR999.016' }).choices, []);
  assert.throws(() => s.forMachine({ machineId: 'CNC-01' }), (e) => e.status === 400);
  assert.throws(() => s.forMachine({ machineId: 'CNC-01', program: 'YOK' }), (e) => e.status === 404);
  const tek = kur([copy('CNC-01', 'T1')]).p.toolSetups.forMachine({ machineId: 'CNC-01', stockCode: 'sr001.016' });
  assert.equal(tek.program, 'SR001-016');
});

test('uc-takim baglantisi Takim ve Pens Takip\'ten elle eklenir/kaldirilir', () => {
  const { p, ids } = kur([]);
  const ti = p.toolInventory;
  assert.deepEqual(ti.addHolder(ids.uc2, ids.tutucu).holders.map((h) => h.id), [ids.tutucu]);
  assert.throws(() => ti.addHolder(ids.uc2, ids.pens), /bir takıma/);
  assert.throws(() => ti.addHolder(ids.uc2, ids.uc), /bir takıma/);
  assert.deepEqual(ti.removeHolder(ids.uc2, ids.tutucu).holders, []);
  ti.addHolder(ids.uc2, ids.tutucu);
  ti.delete(ids.tutucu);
  assert.deepEqual(ti.get(ids.uc2).holders, []);
});

test('HTTP: liste, secim aramasi, program, esleme, pens, baglanti', async () => {
  const { p, ids } = kur([copy('CNC-01', 'T4', 'SR001-016 (2)')]);
  const routes = createPlanningRoutes({ planning: p });
  const srv = http.createServer(async (req, res) => {
    req.user = { isAdmin: true, username: 'ali' };
    if (!(await routes(req, res, new URL(req.url, 'http://x')))) res.writeHead(404).end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const j = async (yol, method = 'GET', obj) => {
    const r = await fetch(base + yol, { method, headers: { 'content-type': 'application/json' }, ...(obj === undefined ? {} : { body: JSON.stringify(obj) }) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  try {
    const name = 'SR001-016 (2)';
    const enc = encodeURIComponent(name);
    assert.equal((await j('/api/planning/tool-setups')).json.programs[0].stockCode, 'SR001.016');
    assert.equal((await j('/api/planning/tool-setups/items?kind=holder&q=sdjcr')).json.total, 1);
    assert.equal((await j('/api/planning/tool-setups/items?kind=x')).status, 400);
    const shop = await j(`/api/planning/shop/setup?machine=CNC-01&program=${enc}`);
    assert.deepEqual([shop.status, shop.json.machineCopy], [200, true]);
    // tezgah basi yetkisi program metnini almaz (esleme ekrani alir)
    assert.equal(shop.json.variants.some((v) => 'text' in v), false);
    const d = await j(`/api/planning/tool-setups/program?name=${enc}`);
    const variant = d.json.variants[0].key;
    const put = await j('/api/planning/tool-setups/program/tool', 'PUT', { name, variant, channel: '', code: 'T4', holderId: ids.tutucu });
    assert.deepEqual([put.status, put.json.history[0].by], [200, 'ali']);
    assert.equal((await j('/api/planning/tool-setups/program/pens', 'POST', { name, slot: 1, itemId: ids.pens })).status, 200);
    assert.equal((await j(`/api/planning/tool-setups/program/pens?name=${enc}&slot=1&itemId=${ids.pens}`, 'DELETE')).json.pens[0].items.length, 0);
    assert.deepEqual((await j(`/api/planning/tool-items/${ids.uc}/holders`, 'POST', { holderId: ids.tutucu })).json.holders.map((h) => h.id), [ids.tutucu]);
    assert.equal((await j(`/api/planning/tool-items/${ids.uc}/holders/${ids.tutucu}`, 'DELETE')).json.holders.length, 0);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});
