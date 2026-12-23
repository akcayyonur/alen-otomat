/**
 * Guncellemede kullanicinin tezgah listesine yeni tezgahi ekleme (envanter-ekle.js) testleri.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { envanterEkle } from './envanter-ekle.js';

const CNC09 = { id: 'CNC-09', name: 'ST-366', driverId: 'focas', ip: '192.168.88.95', port: 8193, schedulable: false };

function kur(t, { hedef, paket = { machines: [{ id: 'CNC-01' }, CNC09] } } = {}) {
  const kok = mkdtempSync(join(tmpdir(), 'envanter-'));
  t.after(() => rmSync(kok, { recursive: true, force: true }));
  mkdirSync(join(kok, 'config'));
  if (hedef !== undefined) {
    writeFileSync(join(kok, 'config', 'machines.json'), typeof hedef === 'string' ? hedef : JSON.stringify(hedef));
  }
  if (paket) writeFileSync(join(kok, 'config', 'machines.paket.json'), JSON.stringify(paket));
  const oku = () => JSON.parse(readFileSync(join(kok, 'config', 'machines.json'), 'utf8'));
  const yedekler = () => readdirSync(join(kok, 'config')).filter((f) => f.startsWith('machines.json.yedek-'));
  return { kok, oku, yedekler };
}

const fabrika = { _not: 'kullanicinin', defaults: { driverId: 'syntec-remoteapi' }, machines: [{ id: 'CNC-01', ip: '192.168.88.91', name: 'Benim adim' }] };

test('eksik tezgah eklenir; digerleri ve ust alanlar aynen kalir, yedek alinir', (t) => {
  const { kok, oku, yedekler } = kur(t, { hedef: fabrika });
  const r = envanterEkle(kok);
  assert.deepEqual(r.eklenen, ['CNC-09']);
  const son = oku();
  assert.equal(son._not, 'kullanicinin');
  assert.deepEqual(son.defaults, fabrika.defaults);
  assert.deepEqual(son.machines[0], fabrika.machines[0]);
  assert.deepEqual(son.machines[1], CNC09);
  assert.equal(yedekler().length, 1);
  assert.deepEqual(JSON.parse(readFileSync(join(kok, 'config', yedekler()[0]), 'utf8')), fabrika);
});

test('listede zaten varsa dosyaya dokunulmaz (kullanicinin ayari korunur)', (t) => {
  const hedef = { machines: [{ id: 'CNC-09', ip: '10.0.0.9' }] };
  const { kok, oku, yedekler } = kur(t, { hedef });
  assert.deepEqual(envanterEkle(kok).eklenen, []);
  assert.deepEqual(oku(), hedef);
  assert.equal(yedekler().length, 0);
});

test('bir kez eklendikten sonra yonetici silerse geri gelmez', (t) => {
  const { kok, oku } = kur(t, { hedef: fabrika });
  envanterEkle(kok);
  writeFileSync(join(kok, 'config', 'machines.json'), JSON.stringify(fabrika));
  assert.deepEqual(envanterEkle(kok).eklenen, []);
  assert.equal(oku().machines.length, 1);
});

test('IP baska tezgahta kullaniliyorsa tezgah IP bos eklenir ve uyarilir', (t) => {
  const { kok, oku } = kur(t, { hedef: { machines: [{ id: 'CNC-05', ip: '192.168.88.95' }] } });
  const r = envanterEkle(kok);
  assert.equal(oku().machines[1].ip, null);
  assert.match(r.uyarilar[0], /CNC-05/);
});

test('BOM ile kaydedilmis liste okunur', (t) => {
  const { kok, oku } = kur(t, { hedef: `\uFEFF${JSON.stringify(fabrika)}` });
  assert.deepEqual(envanterEkle(kok).eklenen, ['CNC-09']);
  assert.equal(oku().machines.length, 2);
});

test('bozuk liste ezilmez: hata firlatir, dosya aynen kalir', (t) => {
  const { kok } = kur(t, { hedef: '{ bozuk' });
  assert.throws(() => envanterEkle(kok));
  assert.equal(readFileSync(join(kok, 'config', 'machines.json'), 'utf8'), '{ bozuk');
  assert.equal(existsSync(join(kok, 'data', 'envanter-eklemeleri.json')), false);
});

test('liste ya da paket yoksa hicbir sey yapilmaz', (t) => {
  assert.deepEqual(envanterEkle(kur(t, {}).kok).eklenen, []);
  assert.deepEqual(envanterEkle(kur(t, { hedef: fabrika, paket: null }).kok).eklenen, []);
});
