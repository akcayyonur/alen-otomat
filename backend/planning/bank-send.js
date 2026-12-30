/**
 * Onaylanmış bir banka fişini Mikro'ya YAZAR. Banka fişlerinde `client.call` kullanan TEK modül budur.
 * Yazma isteği ASLA yinelenmez: yanıt şüpheliyse Mikro'ya bakılır, yine anlaşılamazsa sonuç 'belirsiz' kalır.
 */
import { PlanningError } from './errors.js';
import { BANK_ACCOUNT } from './bank-draft.js';

const ENDPOINTS = Object.freeze(['TahsilatTediyeKaydetV2', 'DekontKaydetV2']);
const WRITE_TIMEOUT_MS = 125_000;
const GUID = /^\{?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\}?$/i;
const FROM = 'FROM CARI_HESAP_HAREKETLERI';
const COLUMNS = 'SELECT CONVERT(varchar(40),cha_Guid) guid, cha_evrakno_seri seri, cha_evrakno_sira sira, cha_satir_no satir, ' +
  'cha_kod kod, cha_meblag tutar, cha_tip yon, cha_cari_cins cins';

const trimmed = (v) => String(v ?? '').trim();
const guidOf = (v) => GUID.exec(trimmed(v))?.[1].toUpperCase() ?? null;
const docKey = (r) => `${trimmed(r.seri)}|${Number(r.sira)}`;
const lineText = (kod, amount, side) => `${trimmed(kod)}|${Math.round(Math.abs(Number(amount)) * 100)}|${Number(side)}`;

const UNSURE = 'Fişin Mikro\'ya yazılıp yazılmadığı anlaşılamadı; Mikro\'da kontrol edin ya da 10 dakika sonra "Mikro ile karşılaştır" deyin.';
const MISMATCH = 'Fiş yazıldı ama satırları beklenenle uyuşmuyor; Mikro\'da kontrol edin.';

/**
 * @param {import('./mikro-client.js').MikroClient} client @param {{endpoint: string, body: object}} draft buildDraft çıktısı
 * @returns {Promise<{state: 'gonderildi'|'hata'|'belirsiz', doc: {type: number, seri: string, sira: number, satir: number, guid: string|null}|null, error: string|null}>}
 * Yalnız Mikro'ya HİÇBİR ŞEY gönderilmediyse hata fırlatır.
 */
export async function sendSlip(client, draft) {
  if (!ENDPOINTS.includes(draft?.endpoint)) throw new PlanningError('Bu fiş türü Mikro\'ya gönderilemez.', 409, 'slip-not-ready');
  const lines = draft.body.evraklar[0].satirlar;
  const [main] = lines;
  const type = Number(main.cha_evrak_tip);
  const amount = Number(main.cha_meblag);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(main.cha_tarihi) || !Number.isInteger(type) || !(amount > 0)) throw new PlanningError('Fiş taslağı geçersiz.', 409, 'slip-not-ready');
  const day = main.cha_tarihi.replace(/-/g, '');
  const scope = `cha_iptal=0 AND cha_evrak_tip=${type} AND cha_tarihi>='${day}' AND cha_tarihi<='${day}'`;
  const sameAmount = () => client.sqlQuery(`${COLUMNS} ${FROM} WHERE ${scope} AND cha_meblag>${(amount - 0.005).toFixed(3)} AND cha_meblag<${(amount + 0.005).toFixed(3)}`);

  const before = new Set((await sameAmount()).map((r) => guidOf(r.guid)));

  const written = (rows) => {
    const expected = lines.map((l) => lineText(l.cha_kod, l.cha_meblag, l.cha_tip)).sort().join(';');
    const actual = rows.map((r) => lineText(r.kod, r.tutar, r.yon)).sort().join(';');
    // Karşılaştırmanın fişi tanıdığı satır (bank-slips.js mikroLines): virmanda banka satırı, havalede masraf olmayan.
    const own = rows.find((r) => (type === 58 ? trimmed(r.kod) === BANK_ACCOUNT : Number(r.cins) !== 5)) ?? rows[0];
    return {
      state: 'gonderildi',
      doc: { type, seri: trimmed(own.seri), sira: Number(own.sira), satir: Number(own.satir), guid: guidOf(own.guid) },
      error: expected === actual ? null : MISMATCH,
    };
  };

  let response = null;
  let failure = null;
  try {
    response = await client.call(draft.endpoint, draft.body, { nestInMikro: true, timeoutMs: WRITE_TIMEOUT_MS });
  } catch (err) {
    failure = err;
  }

  try {
    const guids = ((response?.data ?? response?.Data)?.list ?? []).map((x) => guidOf(x?.guid)).filter(Boolean);
    if (guids.length > 0) {
      // Yanıttaki seri bozuk kodlanmış geliyor: evrak numarası kayıttan okunur.
      const rows = await client.sqlQuery(`${COLUMNS} ${FROM} WHERE cha_Guid IN (${guids.map((g) => `'${g}'`).join(',')})`);
      if (rows.length > 0) return written(rows);
    }
    const fresh = (await sameAmount()).filter((r) => !before.has(guidOf(r.guid)));
    const docs = new Set(fresh.map(docKey));
    if (docs.size === 1) {
      const sira = Number(fresh[0].sira);
      const rows = await client.sqlQuery(`${COLUMNS} ${FROM} WHERE ${scope} AND cha_evrakno_sira=${sira}`);
      const doc = rows.filter((r) => docKey(r) === docKey(fresh[0]));
      return written(doc.length > 0 ? doc : fresh);
    }
    if (docs.size === 0 && failure?.code === 'mikro-api-error') return { state: 'hata', doc: null, error: failure.message };
  } catch { /* Mikro'ya bakılamadı: sonuç belirsiz */ }
  return { state: 'belirsiz', doc: null, error: failure ? `${UNSURE} (${failure.message})` : UNSURE };
}
