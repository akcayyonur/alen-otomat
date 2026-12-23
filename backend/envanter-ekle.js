/**
 * Guncellemede kullanicinin tezgah listesine SONRADAN gelen tezgahi ekler (2026-12-23, CNC-09).
 *
 * Neden: kurulum `config/machines.json`'i bilerek EZMEZ (ayarlar ekraninin yazdigi liste kullanicinindir), bu yuzden
 * projeye sonradan eklenen bir tezgah kurulu PC'ye hic ulasmazdi. Paket, depodaki listeyi `machines.paket.json`
 * olarak da tasir; bu betik (kurulum.ps1 cagirir) yalniz ADI GECEN tezgahlari, listede YOKSA ekler.
 *
 * Kurallar (testleri envanter-ekle.test.js):
 *  - Diger tezgahlara ve ust alanlara dokunulmaz; yazmadan once yedek alinir.
 *  - Her tezgah BIR KEZ eklenir (`data/envanter-eklemeleri.json`): yonetici sonradan silerse geri gelmez.
 *  - IP baska bir tezgahta kullaniliyorsa tezgah IP'siz eklenir.
 *  - Okunamayan (bozuk) liste ezilmez: hata firlatilir.
 *
 * Kullanim: node backend/envanter-ekle.js [proje-koku]
 */
import { existsSync, readFileSync, writeFileSync, renameSync, copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Sonradan eklenen tezgahlar. */
const EKLENECEKLER = ['CNC-09'];

const oku = (yol) => JSON.parse(readFileSync(yol, 'utf8').replace(/^\uFEFF/, ''));

/** @returns {{eklenen: string[], uyarilar: string[]}} */
export function envanterEkle(kok, { ids = EKLENECEKLER, now = new Date() } = {}) {
  const sonuc = { eklenen: [], uyarilar: [] };
  const hedefYolu = join(kok, 'config', 'machines.json');
  const paketYolu = join(kok, 'config', 'machines.paket.json');
  if (!existsSync(hedefYolu) || !existsSync(paketYolu)) return sonuc;

  const hedef = oku(hedefYolu);
  const paket = oku(paketYolu);
  const isaretYolu = join(kok, 'data', 'envanter-eklemeleri.json');
  const uygulanan = new Set(existsSync(isaretYolu) ? oku(isaretYolu) : []);
  const makineler = hedef.machines ?? [];
  const oncekiSayi = uygulanan.size;

  for (const id of ids) {
    if (uygulanan.has(id)) continue;
    const yeni = (paket.machines ?? []).find((m) => m.id === id);
    if (!yeni) continue;
    uygulanan.add(id);
    if (makineler.some((m) => m.id === id)) continue;
    const ayniIp = yeni.ip ? makineler.find((m) => m.ip === yeni.ip) : null;
    if (ayniIp) sonuc.uyarilar.push(`${id}: ${yeni.ip} adresi ${ayniIp.id} tezgahinda kayitli, IP bos eklendi.`);
    makineler.push(ayniIp ? { ...yeni, ip: null } : yeni);
    sonuc.eklenen.push(id);
  }

  if (sonuc.eklenen.length > 0) {
    const damga = now.toISOString().replace(/[-:T]/g, '').slice(0, 14);
    copyFileSync(hedefYolu, `${hedefYolu}.yedek-${damga}`);
    const gecici = `${hedefYolu}.tmp`;
    writeFileSync(gecici, `${JSON.stringify({ ...hedef, machines: makineler }, null, 2)}\n`, 'utf8');
    renameSync(gecici, hedefYolu);
  }
  if (uygulanan.size > oncekiSayi) {
    mkdirSync(dirname(isaretYolu), { recursive: true });
    writeFileSync(isaretYolu, `${JSON.stringify([...uygulanan])}\n`, 'utf8');
  }
  return sonuc;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const kok = process.argv[2] ?? resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const { eklenen, uyarilar } = envanterEkle(kok);
  console.log(eklenen.length ? `Tezgah listesine eklendi: ${eklenen.join(', ')}` : 'Tezgah listesi degismedi.');
  for (const u of uyarilar) console.log(u);
}
