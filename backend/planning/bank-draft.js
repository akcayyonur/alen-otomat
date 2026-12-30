/**
 * Banka fişi TASLAĞI: bir fiş için Mikro'ya YAZILACAK OLAN satırlar. Saf fonksiyon: girdi/çıktı yok,
 * istemci yok; ekranda gösterilir, onaylanırsa bank-send.js aynı gövdeyi gönderir. Alan değerleri Mikro'da
 * elle kesilmiş fişlerden alınmıştır.
 */

export const BANK_ACCOUNT = '102.01.001';
export const FIXED_ACCOUNTS = Object.freeze({
  '102.01.003': 'Ziraat TL',
  '102.01.005': 'TEB',
  '102.01.006': 'Akbank Kredi',
  '102.01.008': 'Akbank Serbest Hesap',
  '102.01.009': 'Kuveyt Türk',
  '103.01.008': 'Şirket kredi kartı',
  '100.01': 'TL Kasa',
});

const BANK_NAME = 'Akbank TL hesabı';
const FEES = Object.freeze([
  { field: 'fee', code: '780.01.0001', name: 'EFT komisyonu', text: 'Komisyon' },
  { field: 'tax', code: '780.01.0002', name: 'EFT BSMV', text: 'BSMV' },
]);
const SCREENS = Object.freeze({
  giden: { screen: 'Giden Havale (42410)', endpoint: 'TahsilatTediyeKaydetV2', tip: 35, side: 0, seri: 'GİDEN', text: 'Ödeme' },
  gelen: { screen: 'Gelen Havale (42310)', endpoint: 'TahsilatTediyeKaydetV2', tip: 34, side: 1, seri: 'GELEN', text: 'Tahsilat' },
  virman: { screen: 'Bankalar Arası Virman Dekontu (43320)', endpoint: 'DekontKaydetV2', tip: 58, seri: '' },
});

const tl = (kurus) => Math.abs(kurus) / 100;
const docNo = (d) => (d?.seri ? `${d.seri}-${d.sira}` : String(d?.sira ?? '?'));

/** Taslağın kurulmasını engelleyen sorunlar (satır üretilemez). */
function blockers(slip) {
  if (slip.kind === 'bilinmiyor') return ['Fiş türü seçilmedi.'];
  if (!SCREENS[slip.kind]) return ['Bu tür için Mikro\'nun kayıt komutu henüz doğrulanmadı; elle kesilir.'];
  const out = [];
  const code = slip.accountCode;
  const fees = Boolean(slip.fee || slip.tax);
  if (!code) out.push('Hesap seçilmedi.');
  if (slip.kind === 'virman') {
    if (fees) out.push('Virmanda komisyon/BSMV var; nasıl kesileceği belli değil.');
    if (code && (!code.startsWith('102.') || code === BANK_ACCOUNT)) out.push('Virmanın karşı hesabı başka bir banka hesabı (102…) olmalı.');
  } else {
    if (code && (code === BANK_ACCOUNT || FIXED_ACCOUNTS[code])) out.push('Havalede karşı hesap banka, kart ya da kasa olamaz; cari ya da personel seçin.');
    if (slip.kind === 'giden' ? slip.amount >= 0 : slip.amount <= 0) out.push('Tutarın yönü fiş türüyle uyuşmuyor.');
    if (slip.kind === 'gelen' && fees) out.push('Gelen havalede komisyon/BSMV var; nasıl kesileceği belli değil.');
  }
  return out;
}

/** Fiş kurulabilir ama kesilmemesi gereken durumlar (satırlar yine gösterilir). */
function warnings(slip) {
  const out = [];
  if (slip.mikroState === 'kesilmis' || slip.mikroState === 'farkli') out.push(`Bu fiş Mikro'da zaten kesilmiş (evrak ${docNo(slip.mikroDoc)}).`);
  if (slip.mikroState === 'bakilmadi') out.push('Mikro ile karşılaştırılmadı; önce kesilmiş mi diye bakın.');
  if (slip.skipped) out.push('Bu satır atlandı.');
  return out;
}

function build(slip, person) {
  const def = SCREENS[slip.kind];
  const lines = [];
  const satirlar = [];
  const add = ({ code, name, text, side, amount, cins, cari, extra }) => {
    satirlar.push({
      cha_tarihi: slip.date, cha_evrak_tip: def.tip, cha_tip: side, cha_cinsi: cins, cha_cari_cins: cari, cha_kod: code,
      cha_d_cins: 0, cha_d_kur: 1, cha_meblag: tl(amount), cha_normal_Iade: 0, cha_evrakno_seri: def.seri, ...extra,
    });
    lines.push({ accountCode: code, accountName: name, text, side: side === 0 ? 'borc' : 'alacak', amount: Math.abs(amount) });
  };
  if (slip.kind === 'virman') {
    const bank = { code: BANK_ACCOUNT, name: BANK_NAME };
    const counter = { code: slip.accountCode, name: slip.accountName };
    const [from, to] = slip.amount < 0 ? [bank, counter] : [counter, bank];
    const common = { amount: slip.amount, cins: 5, cari: 2, extra: { cha_grupno: 1 } };
    // Elle kesilen fişlerdeki sıra: önce giren, sonra çıkan hesap.
    add({ ...to, ...common, text: 'Giren hesap', side: 0 });
    add({ ...from, ...common, text: 'Çıkan hesap', side: 1 });
  } else {
    const extra = { cha_kasa_hizmet: 2, cha_kasa_hizkod: BANK_ACCOUNT, cha_karsidgrupno: 1, cha_grupno: 0, cha_vade: slip.date.replace(/-/g, '') };
    add({ code: slip.accountCode, name: slip.accountName, text: def.text, side: def.side, amount: slip.amount, cins: 0, cari: person ? 1 : 0, extra });
    for (const f of FEES) {
      if (slip[f.field]) add({ code: f.code, name: f.name, text: f.text, side: def.side, amount: slip[f.field], cins: 0, cari: 5, extra });
    }
  }
  return { lines, body: { evraklar: [{ evrak_aciklamalari: [], satirlar }] } };
}

/**
 * @param {object} slip bank-slips.js'in fiş görünümü (tutarlar kuruş)
 * @param {{person?: boolean}} [opts] person: karşı hesap personel kartı (cari cins 1)
 * @returns {{ready: boolean, problems: string[], screen: string|null, endpoint: string|null, lines: object[], body: object|null}}
 */
export function buildDraft(slip, { person = false } = {}) {
  const def = SCREENS[slip.kind] ?? null;
  const blocking = blockers(slip);
  const problems = [...blocking, ...warnings(slip)];
  const built = blocking.length === 0 ? build(slip, person) : { lines: [], body: null };
  return { ready: problems.length === 0, problems, screen: def?.screen ?? null, endpoint: built.body ? def.endpoint : null, ...built };
}
