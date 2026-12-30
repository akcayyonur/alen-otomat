/**
 * Planlama > Banka fişleri: Akbank TL hesap ekstresinden (.xlsx) muhasebe fişlerini HAZIRLAR, Mikro'da
 * zaten kesilmiş olanlarla karşılaştırır ve yalnız ONAYLANMIŞ fişleri Mikro'ya gönderir. Bu modül Mikro'yu
 * yalnız OKUR (`client.sqlQuery` ile SELECT); yazma bank-send.js'tedir. Bir fiş asla iki kez yazılmamalı:
 * gönderimden hemen önce yeniden karşılaştırılır, sonucu anlaşılamayan gönderim yinelenmez.
 * Tutarlar kuruş (tam sayı); okunamayan değer null.
 */
import { PlanningError } from './errors.js';
import { readXlsx, XlsxError } from './xlsx-read.js';
import { foldTr, headerKey } from './normalize.js';
import { buildDraft, BANK_ACCOUNT, FIXED_ACCOUNTS } from './bank-draft.js';
import { sendSlip } from './bank-send.js';

export { BANK_ACCOUNT, FIXED_ACCOUNTS };
export const KINDS = Object.freeze({
  giden: { label: 'Giden Havale', type: 35 },
  gelen: { label: 'Gelen Havale', type: 34 },
  virman: { label: 'Bankalar Arası Virman', type: 58 },
  kart: { label: 'Kredi Kartı Ödemesi', type: 131 },
  nakit: { label: 'Bankadan Kasaya Nakit', type: 7 },
  bilinmiyor: { label: 'Türü belirlenemedi', type: null },
});

const BANK_CODE = '00046';
const WINDOW_DAYS = 4;
const CARD_CACHE_MS = 5 * 60_000;
const hasPayee = (kind) => kind === 'giden' || kind === 'gelen';
/** Bu süreden genç, sonuçlanmamış gönderim Mikro'da henüz bitmemiş olabilir. */
const RESOLVE_AFTER_MS = 10 * 60_000;
const MAX_DATE_SHIFT_DAYS = 31;
const isUnresolved = (state) => state === 'gonderiliyor' || state === 'belirsiz';
const UNRESOLVED_TEXT = 'Bu fişin gönderimi sonuçlanmadı; önce "Mikro ile karşılaştır" deyin.';
const SENT_TEXT = 'Bu fiş Mikro\'ya gönderildi ve orada duruyor; değiştirilemez.';

/* ============================================================================== ekstre okuma */

/** "-12.345,60 TL" ya da sayı hücresi "-12345.6" → kuruş; okunamazsa null. */
export function parseAmount(value) {
  const raw = String(value ?? '').replace(/\s/g, '');
  const turkish = /TL|TRY|₺|,/i.test(raw);
  let s = raw.replace(/TL|TRY|₺/gi, '');
  if (turkish) s = s.replace(/\./g, '').replace(',', '.');
  if (!/^[+-]?\d+(\.\d+)?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}

const FOREIGN = /USD|EUR|GBP|CHF|JPY|SAR|\$|€|£/i;

function dateKeyOf(raw) {
  const m = /^(\d{4})-(\d{2})-(\d{2})-(\d{2})\.(\d{2})\.(\d{2})/.exec(raw);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3] || +m[4] > 23 || +m[5] > 59 || +m[6] > 59) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

const COLUMNS = ['TARIH', 'TUTAR', 'BAKIYE', 'ACIKLAMA'];

function findColumns(sheets) {
  for (const sheet of sheets) {
    for (let r = 0; r < Math.min(sheet.rows.length, 20); r += 1) {
      const keys = sheet.rows[r].map((c) => headerKey(c));
      if (COLUMNS.every((k) => keys.includes(k))) return { sheet, headerRow: r, col: COLUMNS.map((k) => keys.indexOf(k)) };
    }
  }
  return null;
}

/** Başlık satırlarından hesap bilgisi: etiket hücresinden sonraki ilk dolu hücre. */
function accountOf(rows) {
  const after = (label) => {
    for (const row of rows) {
      const i = row.findIndex((c) => headerKey(c) === label);
      if (i >= 0) return row.slice(i + 1).find((c) => c) ?? null;
    }
    return null;
  };
  const iban = rows.map((r) => /TR\d{24}/i.exec(r.join(' ').replace(/(?<=\d) (?=\d)/g, ''))?.[0]).find(Boolean) ?? null;
  return { branch: after('SUBE'), accountNo: after('HESAPNO'), iban: iban?.toUpperCase() ?? null };
}

/** Zamana göre sıralı bakiye zincirinin koptuğu yer sayısı (satır silinmiş/eksik). */
function countGaps(lines) {
  // Dosya yeniden eskiye dizili: eşit zaman damgalarında ters dosya sırası korunur.
  const sorted = [...lines].reverse().sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  let gaps = 0;
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1];
    const cur = sorted[i];
    if (prev.balance !== null && cur.balance !== null && cur.balance !== prev.balance + cur.amount) gaps += 1;
  }
  return gaps;
}

/** @param {{rows: string[][], rowNumbers?: number[]}[]} sheets readXlsx çıktısındaki sayfalar */
export function parseStatement(sheets) {
  const found = findColumns(sheets);
  if (!found) throw new PlanningError('Dosyada "Tarih / Tutar / Bakiye / Açıklama" sütunları bulunamadı: Akbank internet şubesinden indirilen ekstreyi yükleyin.');
  const { sheet, headerRow, col: [dateCol, amountCol, balanceCol, textCol] } = found;
  const lines = [];
  const warnings = [];
  for (let r = headerRow + 1; r < sheet.rows.length; r += 1) {
    const row = sheet.rows[r];
    const rowNo = sheet.rowNumbers?.[r] ?? r + 1;
    const at = String(row[dateCol] ?? '').trim();
    const amountText = String(row[amountCol] ?? '').trim();
    const balanceText = String(row[balanceCol] ?? '').trim();
    if (!at && !amountText) continue;
    if (FOREIGN.test(amountText) || FOREIGN.test(balanceText)) throw new PlanningError('Şimdilik yalnız Akbank TL hesabı destekleniyor.');
    const dateKey = dateKeyOf(at);
    const amount = parseAmount(amountText);
    if (!dateKey || amount === null) {
      warnings.push(`Satır ${rowNo}: ${!dateKey ? 'tarih' : 'tutar'} okunamadı, bu satır alınmadı.`);
      continue;
    }
    lines.push({ at, dateKey, second: at.slice(0, 19), amount, balance: parseAmount(balanceText), description: String(row[textCol] ?? '').trim(), rowNo });
  }
  return { account: accountOf(sheet.rows.slice(0, headerRow)), lines, warnings, gaps: countGaps(lines) };
}

const MONEY = /^(\d{1,3}(\.\d{3})+|\d+)(,\d{1,2})?$|^\d+(\.\d{1,2})?$/;

/** Elle girilen artı tutar → kuruş. "12.345" on iki bin üç yüz kırk beştir. */
function enteredMoney(value, label) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.round(value * 100);
  const s = String(value ?? '').replace(/\s|TL|TRY|₺/gi, '');
  if (!MONEY.test(s)) throw new PlanningError(`${label} okunamadı: 12.345,60 biçiminde yazın.`);
  return parseAmount(/^\d{1,3}(\.\d{3})+$/.test(s) ? `${s} TL` : s);
}

/* ============================================================================== fiş kurma */

const FEE_SUFFIX = /\s*-\s*(komisyon|vergi\s*\(bsmv\))\s*$/i;

function splitDescription(description) {
  const fee = FEE_SUFFIX.exec(description);
  const rest = fee ? description.slice(0, fee.index) : description;
  const i = rest.lastIndexOf(' - ');
  return {
    fee: fee ? (/^komisyon$/i.test(fee[1]) ? 'fee' : 'tax') : null,
    name: (i >= 0 ? rest.slice(0, i) : rest).trim(),
    bank: i >= 0 ? rest.slice(i + 3).trim() : '',
  };
}

function ownAccount(bank) {
  const b = foldTr(bank);
  if (b.includes('KUVEYT')) return '102.01.009';
  if (b.includes('ZIRAAT')) return '102.01.003';
  if (b.includes('EKONOMI') || /\bTEB\b/.test(b)) return '102.01.005';
  if (b.includes('AKBANK')) return '102.01.008';
  return null;
}

function kindOf(line, { name, bank }) {
  const text = foldTr(line.description);
  if (text.startsWith('KREDI KARTI ODEME')) return ['kart', '103.01.008'];
  if (text.startsWith('PARA CEKME')) return ['nakit', '100.01'];
  if (text.startsWith('TAK.TIC.KRD')) return ['virman', '102.01.006'];
  if (text.startsWith('7777/MBL')) return ['virman', '102.01.008'];
  if (foldTr(name).replace(/[_\s]+/g, ' ').startsWith('ALEN OTOMAT')) return ['virman', ownAccount(bank)];
  if (line.description.includes(' - ') && line.amount !== 0) return [line.amount < 0 ? 'giden' : 'gelen', null];
  return ['bilinmiyor', null];
}

const lineKey = (l) => `${l.at}|${l.amount}|${l.balance}`;

/** Her satır tam olarak bir fişe girer; komisyon/BSMV aynı saniyede aynı ada giden ödemeye eklenir. */
export function buildSlips(lines) {
  const parsed = lines.map((line) => ({ line, ...splitDescription(line.description) }));
  const payments = new Map(); // saniye|ad -> ödeme fişleri
  const slips = [];
  const make = ({ line, name, bank, fee }) => {
    const [kind, accountCode] = fee ? ['bilinmiyor', null] : kindOf(line, { name, bank });
    const slip = {
      key: lineKey(line), at: line.at, date: line.dateKey, kind, amount: line.amount, fee: 0, tax: 0,
      description: line.description, name, nameKey: headerKey(name), accountCode, lineKeys: [lineKey(line)],
    };
    slips.push(slip);
    return slip;
  };
  for (const p of parsed) {
    if (p.fee) continue;
    const slip = make(p);
    if (p.line.amount >= 0) continue;
    const k = `${p.line.second}|${foldTr(p.name)}`;
    if (!payments.has(k)) payments.set(k, []);
    payments.get(k).push(slip);
  }
  for (const p of parsed) {
    if (!p.fee) continue;
    const slip = p.line.amount < 0 ? payments.get(`${p.line.second}|${foldTr(p.name)}`)?.find((s) => s[p.fee] === 0) : null;
    if (!slip) { make(p); continue; }
    slip[p.fee] = p.line.amount;
    slip.lineKeys.push(lineKey(p.line));
  }
  return slips;
}

/* ============================================================================== ad eşleştirme */

const LEGAL_WORDS = new Set(['SAN', 'SANAYI', 'TIC', 'TICARET', 'LTD', 'LIMITED', 'STI', 'SIRKETI', 'SIRKET', 'SIRK', 'ANONIM', 'AS', 'A', 'S', 'VE', 'T', 'C']);
const tokens = (name) => foldTr(name).split(/[^A-Z0-9]+/).filter((t) => t && !LEGAL_WORDS.has(t));
const prefixMatch = (a, b) => a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a));

function score(a, b) {
  const left = [...b];
  const rest = [];
  let common = 0;
  for (const t of a) { // önce birebir, sonra kesik sözcükler
    const i = left.indexOf(t);
    if (i >= 0) { left.splice(i, 1); common += 1; } else rest.push(t);
  }
  for (const t of rest) {
    const i = left.findIndex((u) => prefixMatch(t, u));
    if (i >= 0) { left.splice(i, 1); common += 1; }
  }
  return common / (a.length + b.length - common);
}

/**
 * @param {string} name @param {{code: string, name: string}[]} cards
 * @returns {{candidates: {code: string, name: string, score: number}[], auto: {code: string, name: string}|null}}
 *          auto yalnız TEK bir aday tam puanlıysa dolu (asla tahmin edilmez).
 */
export function matchAccounts(name, cards) {
  const mine = tokens(name);
  if (mine.length === 0) return { candidates: [], auto: null };
  const all = [];
  for (const card of cards) {
    const theirs = tokens(card.name);
    if (theirs.length === 0) continue;
    const s = score(mine, theirs);
    if (s >= 0.3) all.push({ code: card.code, name: card.name, score: Math.round(s * 100) / 100, exact: s === 1 });
  }
  all.sort((a, b) => b.score - a.score || a.code.localeCompare(b.code));
  const exact = all.filter((c) => c.exact);
  return {
    candidates: all.slice(0, 5).map(({ code, name: n, score: s }) => ({ code, name: n, score: s })),
    auto: exact.length === 1 ? { code: exact[0].code, name: exact[0].name } : null,
  };
}

/* ============================================================================== Mikro satırlarını yorumlama */

const trimmed = (v) => String(v ?? '').trim();

/** Satırın değişmeyen kimliği. Evrak numarası kimlik OLAMAZ: Mikro silinen fişin numarasını yeniden kullanır. */
const lineId = ({ guid, type, seri, sira, satir }) => guid ?? `${type}|${seri}|${sira}|${satir}`;

/** Cari hareket satırlarından "bizim bankadan giren/çıkan" fiş satırları. */
function mikroLines(rows) {
  const docs = new Map();
  for (const r of rows) {
    const row = {
      type: Number(r.tip), seri: trimmed(r.seri), sira: Number(r.sira), satir: Number(r.satir), yon: Number(r.yon), cins: Number(r.cins),
      kod: trimmed(r.kod), banka: trimmed(r.banka), amount: Math.round(Number(r.tutar) * 100), date: trimmed(r.tarih).slice(0, 10),
      guid: trimmed(r.guid).replace(/[{}]/g, '').toUpperCase() || null,
    };
    const key = `${row.type}|${row.seri}|${row.sira}`;
    if (!docs.has(key)) docs.set(key, []);
    docs.get(key).push(row);
  }
  const out = [];
  const add = (row, direction, account) => out.push({
    id: lineId(row), guid: row.guid, type: row.type, seri: row.seri, sira: row.sira, satir: row.satir,
    date: row.date, amount: Math.abs(row.amount), direction, account: account || null,
  });
  for (const doc of docs.values()) {
    for (const row of doc) {
      if (row.type === 34 || row.type === 35) {
        if (row.banka === BANK_ACCOUNT && row.cins !== 5) add(row, row.type === 35 ? -1 : 1, row.kod);
      } else if (row.kod === BANK_ACCOUNT) {
        const others = doc.filter((o) => o !== row && o.kod !== BANK_ACCOUNT && o.cins !== 5);
        const counter = row.type === 7 ? row.banka : (others.find((o) => Math.abs(o.amount) === Math.abs(row.amount)) ?? others[0])?.kod;
        add(row, row.yon === 1 ? -1 : 1, counter);
      }
    }
  }
  return out;
}

const dayNumber = (key) => Date.parse(`${key}T00:00:00Z`) / 86_400_000;
const shiftKey = (key, days) => new Date((dayNumber(key) + days) * 86_400_000).toISOString().slice(0, 10);
function sqlDate(key) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key) || Number.isNaN(dayNumber(key))) throw new PlanningError('Geçersiz tarih.');
  return key.replace(/-/g, '');
}

const stateOf = (accountCode, doc) => (!accountCode || !doc.account || accountCode === doc.account ? 'kesilmis' : 'farkli');

/* ============================================================================== sınıf */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS bank_statements (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  filename   TEXT,
  iban       TEXT NOT NULL,
  account_no TEXT,
  from_date  TEXT NOT NULL,
  to_date    TEXT NOT NULL,
  line_count INTEGER NOT NULL,
  gaps       INTEGER NOT NULL,
  warnings   TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  created_by TEXT,
  checked_at INTEGER
);
CREATE TABLE IF NOT EXISTS bank_slips (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  statement_id   INTEGER NOT NULL,
  slip_key       TEXT NOT NULL UNIQUE,
  line_keys      TEXT NOT NULL,
  at             TEXT NOT NULL,
  date           TEXT NOT NULL,
  kind           TEXT NOT NULL,
  amount         INTEGER NOT NULL,
  fee            INTEGER NOT NULL,
  tax            INTEGER NOT NULL,
  description    TEXT NOT NULL,
  name           TEXT NOT NULL,
  name_key       TEXT NOT NULL,
  account_code   TEXT,
  account_name   TEXT,
  account_source TEXT,
  guess_code     TEXT,
  candidates     TEXT NOT NULL,
  mikro_doc      TEXT,
  mikro_state    TEXT NOT NULL,
  skipped        INTEGER NOT NULL DEFAULT 0,
  note           TEXT,
  updated_at     INTEGER,
  updated_by     TEXT
);
CREATE INDEX IF NOT EXISTS idx_bank_slips_statement ON bank_slips (statement_id);
CREATE TABLE IF NOT EXISTS bank_payees (
  name_key     TEXT NOT NULL,
  direction    TEXT NOT NULL,
  account_code TEXT NOT NULL,
  account_name TEXT,
  updated_at   INTEGER NOT NULL,
  updated_by   TEXT,
  PRIMARY KEY (name_key, direction)
);
`;

/** Tablo kurulu bilgisayarlarda zaten var: sonradan eklenen sütunlar ALTER ile gelir. */
const ADDED_COLUMNS = Object.freeze({
  approved_at: 'INTEGER', approved_by: 'TEXT', send_state: 'TEXT', send_error: 'TEXT', send_started_at: 'INTEGER',
  sent_doc: 'TEXT', sent_at: 'INTEGER', sent_by: 'TEXT', bank_values: 'TEXT',
});

function migrate(db) {
  const have = new Set(db.prepare('PRAGMA table_info(bank_slips)').all().map((c) => c.name));
  for (const [name, type] of Object.entries(ADDED_COLUMNS)) {
    if (!have.has(name)) db.exec(`ALTER TABLE bank_slips ADD COLUMN ${name} ${type}`);
  }
}

const json = (text) => (text ? JSON.parse(text) : null);

function slipView(r) {
  const slip = {
    id: Number(r.id), at: r.at, date: r.date, kind: r.kind, kindLabel: KINDS[r.kind].label,
    amount: Number(r.amount), fee: Number(r.fee), tax: Number(r.tax), description: r.description, name: r.name,
    accountCode: r.account_code, accountName: r.account_name, accountSource: r.account_source, guessCode: r.guess_code,
    candidates: JSON.parse(r.candidates), mikroDoc: json(r.mikro_doc), mikroState: r.mikro_state,
    skipped: Number(r.skipped) === 1, note: r.note,
    approved: r.approved_at !== null, approvedBy: r.approved_by, sendState: r.send_state, sendError: r.send_error,
    sentDoc: json(r.sent_doc), sentAt: r.sent_at === null ? null : Number(r.sent_at), sentBy: r.sent_by, bankValues: json(r.bank_values),
  };
  slip.problem = buildDraft(slip).problems[0] ?? null;
  slip.sendable = slip.approved && !slip.skipped && slip.mikroState === 'yok' && !isUnresolved(slip.sendState) &&
    slip.sendState !== 'gonderildi' && slip.problem === null;
  return slip;
}

function summarize(slips) {
  const s = { total: slips.length, needAccount: 0, inMikro: 0, different: 0, notInMikro: 0, unchecked: 0, skipped: 0, approved: 0, sent: 0, guessRight: 0, guessWrong: 0, guessEmpty: 0 };
  for (const slip of slips) {
    if (slip.sendable) s.approved += 1;
    if (slip.sendState === 'gonderildi') s.sent += 1;
    // Buradan gönderilen fiş programın kendi hesabını "doğrulamaz".
    if (slip.mikroDoc?.account && slip.sendState !== 'gonderildi') {
      if (!slip.guessCode) s.guessEmpty += 1;
      else if (slip.guessCode === slip.mikroDoc.account) s.guessRight += 1;
      else s.guessWrong += 1;
    }
    if (slip.skipped) { s.skipped += 1; continue; }
    if (!slip.accountCode) s.needAccount += 1;
    if (slip.mikroState === 'kesilmis') s.inMikro += 1;
    else if (slip.mikroState === 'farkli') s.different += 1;
    else if (slip.mikroState === 'yok') s.notInMikro += 1;
    else s.unchecked += 1;
  }
  return s;
}

export class BankSlips {
  /** @param {{planning: import('./planning.js').Planning, writeEnabled?: () => boolean}} deps */
  constructor({ planning, writeEnabled = () => process.env.MIKRO_WRITE_ENABLED === '1' }) {
    this.planning = planning;
    this.writeEnabled = writeEnabled;
    this.db = planning.db.db; // ayni sqlite baglantisi
    this.db.exec(SCHEMA);
    migrate(this.db);
    this.cardCache = null;
    this.sending = null; // süren gönderim (aynı anda yalnız bir tane)
    this.writing = null; // Mikro'ya yazılmakta olan fiş
    this.writes = 0;
    this.writtenAt = new Map(); // fiş id -> yazma sıra numarası (eski okuma sonucu ezmesin diye)
  }

  /* -------------------------------------------------------------- Mikro (yalnız okuma) */

  /**
   * Bu modülün Mikro'yu okuduğu yer: yalnız SELECT. Tarih verilmezse yalnız kartlar okunur.
   * @param {string|null} [fromKey] @param {string|null} [toKey]
   */
  async readMikro(fromKey = null, toKey = null) {
    const client = this.planning.mikro.client;
    const companies = await client.sqlQuery('SELECT cari_kod kod, cari_unvan1 u1, cari_unvan2 u2 FROM CARI_HESAPLAR');
    const people = await client.sqlQuery('SELECT cari_per_kod kod, cari_per_adi a, cari_per_soyadi s FROM CARI_PERSONEL_TANIMLARI');
    const cards = [
      ...companies.map((r) => ({ code: r.kod, a: r.u1, b: r.u2, person: false })),
      ...people.map((r) => ({ code: r.kod, a: r.a, b: r.s, person: true })),
    ].map(({ code, a, b, person }) => ({ code: trimmed(code), name: [trimmed(a), trimmed(b)].filter(Boolean).join(' '), person }))
      .filter((c) => c.code);
    this.cardCache = { at: Date.now(), cards };
    if (!fromKey || !toKey) return { cards, lines: [] };
    const from = sqlDate(shiftKey(fromKey, -WINDOW_DAYS));
    const to = sqlDate(shiftKey(toKey, WINDOW_DAYS));
    const rows = await client.sqlQuery(
      'SELECT cha_evrak_tip tip, cha_evrakno_seri seri, cha_evrakno_sira sira, cha_satir_no satir, cha_tip yon, cha_cari_cins cins, ' +
      'cha_kod kod, cha_kasa_hizkod banka, cha_meblag tutar, CONVERT(varchar(10),cha_tarihi,120) tarih, CONVERT(varchar(40),cha_Guid) guid ' +
      `FROM CARI_HESAP_HAREKETLERI WHERE cha_iptal=0 AND cha_evrak_tip IN (7,34,35,58,131) AND cha_tarihi>='${from}' AND cha_tarihi<='${to}'`);
    return { cards, lines: mikroLines(rows) };
  }

  async #cards() {
    if (this.cardCache && Date.now() - this.cardCache.at < CARD_CACHE_MS) return this.cardCache.cards;
    try {
      return (await this.readMikro()).cards;
    } catch (err) {
      if (this.cardCache) return this.cardCache.cards;
      throw err;
    }
  }

  #accountName(code, cards = this.cardCache?.cards ?? []) {
    return FIXED_ACCOUNTS[code] ?? cards.find((c) => c.code === code)?.name ?? null;
  }

  /* -------------------------------------------------------------- yükleme */

  async importStatement(buffer, { filename = null, by = null, now = Date.now() } = {}) {
    let book;
    try { book = readXlsx(buffer); } catch (err) { throw err instanceof XlsxError ? new PlanningError(err.message) : err; }
    const parsed = parseStatement(book.sheets);
    const iban = parsed.account.iban;
    if (!iban || iban.slice(4, 9) !== BANK_CODE) throw new PlanningError('Şimdilik yalnız Akbank TL hesabı destekleniyor.');
    if (this.db.prepare('SELECT 1 FROM bank_statements WHERE iban != ? LIMIT 1').get(iban)) {
      throw new PlanningError('Bu dosya farklı bir hesaba ait: önceki yüklemelerle IBAN uyuşmuyor.', 409, 'other-account');
    }
    if (parsed.lines.length === 0) throw new PlanningError('Ekstrede okunabilir hareket yok.');

    const { id, added, already } = this.#transaction(() => this.#insert(parsed, { filename, by, now }));
    const { mikroError } = await this.#compare(id, { initial: true, now });
    return { id, added, already, mikroError, statement: this.get(id).statement };
  }

  #insert(parsed, { filename, by, now }) {
    // satir anahtari -> onu daha once icine almis fis (ortusen ekstreler icin)
    const owners = new Map();
    for (const r of this.db.prepare('SELECT id, slip_key, line_keys, fee, tax FROM bank_slips').all()) {
      for (const k of JSON.parse(r.line_keys)) owners.set(k, r);
    }
    const dates = parsed.lines.map((l) => l.dateKey).sort();
    const id = Number(this.db.prepare(
      'INSERT INTO bank_statements (filename, iban, account_no, from_date, to_date, line_count, gaps, warnings, created_at, created_by) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(filename, parsed.account.iban, parsed.account.accountNo, dates[0], dates.at(-1), parsed.lines.length, parsed.gaps, JSON.stringify(parsed.warnings), now, by).lastInsertRowid);
    const insert = this.db.prepare(
      'INSERT INTO bank_slips (statement_id, slip_key, line_keys, at, date, kind, amount, fee, tax, description, name, name_key, account_code, account_name, account_source, guess_code, candidates, mikro_state) ' +
      "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'[]','bakilmadi')");
    let added = 0;
    let already = 0;
    for (const slip of buildSlips(parsed.lines)) {
      const owner = owners.get(slip.key);
      if (owner) {
        already += 1;
        this.#completeFees(owner, slip);
        continue;
      }
      // Once tek basina alinmis komisyon/BSMV simdi odemesine baglandi: tekil fisi kaldir.
      for (const k of slip.lineKeys.slice(1)) {
        const orphan = owners.get(k);
        if (orphan?.slip_key === k) this.db.prepare('DELETE FROM bank_slips WHERE id = ?').run(orphan.id);
      }
      const memory = hasPayee(slip.kind) ? this.#memory(slip.nameKey, slip.kind) : null;
      const code = slip.accountCode ?? memory?.account_code ?? null;
      const source = slip.accountCode ? 'kural' : memory ? 'hafiza' : null;
      const name = slip.accountCode ? this.#accountName(slip.accountCode) : memory?.account_name ?? null;
      const rowId = insert.run(id, slip.key, JSON.stringify(slip.lineKeys), slip.at, slip.date, slip.kind, slip.amount, slip.fee, slip.tax,
        slip.description, slip.name, slip.nameKey, code, name, source, code).lastInsertRowid;
      for (const k of slip.lineKeys) owners.set(k, { id: rowId, slip_key: slip.key, line_keys: JSON.stringify(slip.lineKeys), fee: slip.fee, tax: slip.tax });
      added += 1;
    }
    if (added === 0) throw new PlanningError('Bu ekstredeki bütün hareketler daha önce yüklenmiş.', 409, 'nothing-new');
    return { id, added, already };
  }

  /** Daha once komisyonu/BSMV'si eksik yuklenmis odemeye yeni dosyadaki kesintiyi ekler. */
  #completeFees(owner, slip) {
    if (owner.slip_key !== slip.key) return;
    const current = this.db.prepare('SELECT fee, tax, bank_values FROM bank_slips WHERE id = ?').get(owner.id);
    const original = json(current.bank_values);
    const bank = original ?? { fee: Number(current.fee), tax: Number(current.tax) };
    const fee = bank.fee || slip.fee;
    const tax = bank.tax || slip.tax;
    if (fee === bank.fee && tax === bank.tax) return;
    for (const k of slip.lineKeys.slice(1)) this.db.prepare('DELETE FROM bank_slips WHERE slip_key = ?').run(k);
    const keys = [...new Set([...JSON.parse(owner.line_keys), ...slip.lineKeys])];
    // Elle değiştirilmiş kesinti korunur.
    const kept = (field, value) => (Number(current[field]) === bank[field] ? value : Number(current[field]));
    this.db.prepare('UPDATE bank_slips SET fee = ?, tax = ?, line_keys = ?, bank_values = ?, approved_at = NULL, approved_by = NULL WHERE id = ?')
      .run(kept('fee', fee), kept('tax', tax), JSON.stringify(keys), original ? JSON.stringify({ ...original, fee, tax }) : null, owner.id);
  }

  #transaction(fn) {
    this.db.exec('BEGIN');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  #memory(nameKey, direction) {
    if (!nameKey) return null;
    return this.db.prepare('SELECT * FROM bank_payees WHERE name_key = ? AND direction = ?').get(nameKey, direction) ?? null;
  }

  #remember(nameKey, direction, code, name, { by, now }) {
    if (!nameKey) return;
    this.db.prepare(
      'INSERT INTO bank_payees (name_key, direction, account_code, account_name, updated_at, updated_by) VALUES (?,?,?,?,?,?) ' +
      'ON CONFLICT(name_key, direction) DO UPDATE SET account_code = excluded.account_code, account_name = excluded.account_name, updated_at = excluded.updated_at, updated_by = excluded.updated_by')
      .run(nameKey, direction, code, name, now, by);
  }

  /* -------------------------------------------------------------- Mikro ile karşılaştırma */

  async check(statementId, { now = Date.now() } = {}) {
    this.#statement(statementId);
    const { mikroError } = await this.#compare(statementId, { now });
    return { ...this.get(statementId), mikroError };
  }

  /** `initial`: yüklemedeki ilk bakış; addan bulunan hesap "tahmin" olarak da saklanır. */
  async #compare(statementId, { initial = false, now }) {
    const statement = this.#statement(statementId);
    // Elle değiştirilmiş ve bankadaki tarihlerin hepsi okunan aralığa girmeli.
    const dates = [statement.from_date, statement.to_date,
      ...this.#rows(statementId).flatMap((r) => [r.date, json(r.bank_values)?.date ?? r.date])].sort();
    const writesBefore = this.writes;
    let data;
    try {
      data = await this.readMikro(dates[0], dates.at(-1));
    } catch (err) {
      return { mikroError: `Mikro okunamadı: ${err.message}` };
    }
    this.#statement(statementId); // okuma surerken silinmis olabilir
    this.#transaction(() => {
      this.#matchNames(statementId, data.cards, { initial });
      this.#matchDocs(statementId, data, { now, writesBefore });
      this.db.prepare('UPDATE bank_statements SET checked_at = ? WHERE id = ?').run(now, statementId);
    });
    return { mikroError: null };
  }

  #rows(statementId) {
    return this.db.prepare('SELECT * FROM bank_slips WHERE statement_id = ? ORDER BY at, id').all(statementId);
  }

  /** Hesabı boş havaleler: hafıza → tek tam ad eşleşmesi → boş (adaylar saklanır). */
  #matchNames(statementId, cards, { initial }) {
    const update = this.db.prepare('UPDATE bank_slips SET account_code = ?, account_name = ?, account_source = ?, candidates = ? WHERE id = ?');
    for (const r of this.#rows(statementId)) {
      if (!hasPayee(r.kind)) continue;
      const { candidates, auto } = matchAccounts(r.name, cards);
      let [code, name, source] = [r.account_code, r.account_name, r.account_source];
      if (!code) {
        const memory = this.#memory(r.name_key, r.kind);
        if (memory) [code, name, source] = [memory.account_code, memory.account_name, 'hafiza'];
        else if (auto) {
          [code, name, source] = [auto.code, auto.name, 'ad'];
          if (initial) this.db.prepare('UPDATE bank_slips SET guess_code = ? WHERE id = ?').run(auto.code, r.id);
        }
      }
      update.run(code, name, source, JSON.stringify(candidates), r.id);
    }
  }

  /** Fişleri Mikro satırlarıyla bire bir eşler: en yakın tarih önce. */
  #matchDocs(statementId, { cards, lines }, { now, writesBefore }) {
    // Şu an yazılan ya da okuma sürerken yazılan fişe dokunulmaz: eldeki Mikro verisi ondan eski olabilir.
    const stale = (r) => this.writing === Number(r.id) || (this.writtenAt.get(Number(r.id)) ?? 0) > writesBefore;
    const all = this.#rows(statementId);
    const taken = new Set([
      ...this.db.prepare('SELECT mikro_doc FROM bank_slips WHERE statement_id != ? AND mikro_doc IS NOT NULL').all(statementId),
      ...all.filter((r) => stale(r) && r.mikro_doc),
    ].map((r) => JSON.parse(r.mikro_doc).id));
    const free = lines.filter((l) => !taken.has(l.id));
    const rows = all.filter((r) => !stale(r));
    const pairs = [];
    for (const r of rows) {
      const type = KINDS[r.kind].type;
      const bank = json(r.bank_values);
      const sent = json(r.sent_doc);
      const amounts = [r.amount, bank?.amount ?? r.amount].map((a) => Math.abs(Number(a)));
      for (const l of free) {
        // Kendi gönderdiğimiz satır, tutarı ya da tarihi Mikro'da değiştirilmiş olsa da tanınır (yeniden gönderilmesin).
        const own = sent?.guid && sent.guid === l.guid ? 0 : 1;
        const distance = Math.min(...[r.date, bank?.date ?? r.date].map((d) => Math.abs(dayNumber(l.date) - dayNumber(d))));
        if (own === 1 && (l.direction !== Math.sign(Number(r.amount)) || !amounts.includes(l.amount) || (type !== null && l.type !== type) || distance > WINDOW_DAYS)) continue;
        pairs.push({ r, l, own, waiting: isUnresolved(r.send_state) ? 0 : 1, distance, mismatch: r.account_code && r.account_code !== l.account ? 1 : 0 });
      }
    }
    // Önce kendi gönderdiğimiz evrak, sonra sonucu beklenen gönderim.
    pairs.sort((a, b) => a.own - b.own || a.waiting - b.waiting || a.distance - b.distance || a.mismatch - b.mismatch ||
      Number(a.r.skipped) - Number(b.r.skipped) || a.r.at.localeCompare(b.r.at) || a.l.sira - b.l.sira || a.l.satir - b.l.satir);
    const found = new Map(); // fis id -> Mikro satiri
    const used = new Set();
    for (const { r, l } of pairs) {
      if (found.has(r.id) || used.has(l.id)) continue;
      found.set(r.id, l);
      used.add(l.id);
    }
    // Mikro'dan ogrenme: ayni gunde o fise tek satir, o satira tek fis uyuyorsa.
    const sameDay = pairs.filter((p) => p.distance === 0);
    for (const { r, l } of sameDay) {
      if (r.account_code || !l.account || found.get(r.id) !== l) continue;
      if (sameDay.filter((p) => p.r.id === r.id).length !== 1 || sameDay.filter((p) => p.l === l).length !== 1) continue;
      r.account_code = l.account;
      r.account_name = this.#accountName(l.account, cards);
      this.db.prepare("UPDATE bank_slips SET account_code = ?, account_name = ?, account_source = 'mikro' WHERE id = ?").run(r.account_code, r.account_name, r.id);
      if (hasPayee(r.kind)) this.#remember(r.name_key, r.kind, r.account_code, r.account_name, { by: null, now });
    }
    for (const r of rows) {
      if (!r.account_code && hasPayee(r.kind)) {
        const memory = this.#memory(r.name_key, r.kind);
        if (memory) {
          r.account_code = memory.account_code;
          this.db.prepare("UPDATE bank_slips SET account_code = ?, account_name = ?, account_source = 'hafiza' WHERE id = ?").run(memory.account_code, memory.account_name, r.id);
        }
      }
      const l = found.get(r.id);
      const doc = l ? { id: l.id, guid: l.guid, type: l.type, seri: l.seri, sira: l.sira, date: l.date, account: l.account, accountName: l.account ? this.#accountName(l.account, cards) : null } : null;
      this.db.prepare('UPDATE bank_slips SET mikro_doc = ?, mikro_state = ? WHERE id = ?')
        .run(doc ? JSON.stringify(doc) : null, doc ? stateOf(r.account_code, doc) : 'yok', r.id);
      this.#resolveSend(r, doc, { now });
    }
  }

  /** Karşılaştırma sonucuna göre gönderim durumu. */
  #resolveSend(r, doc, { now }) {
    if (isUnresolved(r.send_state)) {
      if (doc) {
        const sent = r.sent_doc ?? JSON.stringify({ type: doc.type, seri: doc.seri, sira: doc.sira, guid: doc.guid });
        this.db.prepare("UPDATE bank_slips SET send_state = 'gonderildi', send_error = NULL, sent_doc = ?, sent_at = COALESCE(sent_at, ?) WHERE id = ?").run(sent, now, r.id);
      } else if (now - Number(r.send_started_at) > RESOLVE_AFTER_MS) {
        this.db.prepare("UPDATE bank_slips SET send_state = 'hata', send_error = ?, approved_at = NULL, approved_by = NULL WHERE id = ?")
          .run('Mikro\'da bulunamadı, yazılmamış; yeniden onaylayıp gönderebilirsiniz.', r.id);
      }
    } else if (r.send_state === 'gonderildi' && !doc) {
      this.db.prepare('UPDATE bank_slips SET approved_at = NULL, approved_by = NULL WHERE id = ?').run(r.id); // Mikro'da elle silinmiş
    }
  }

  #slipRow(id) {
    const r = this.db.prepare('SELECT * FROM bank_slips WHERE id = ?').get(id);
    if (!r) throw new PlanningError('Fiş bulunamadı.', 404);
    return r;
  }

  #result(id, extra = {}) {
    const r = this.#slipRow(id);
    return { slip: slipView(r), ...extra, summary: summarize(this.#rows(r.statement_id).map(slipView)) };
  }

  /* -------------------------------------------------------------- elle düzeltme */

  async updateSlip(id, input, { by = null, now = Date.now() } = {}) {
    this.#slipRow(id);
    let account; // undefined: dokunma · null: temizle · {code, name}
    if (input.accountCode !== undefined) {
      const code = trimmed(input.accountCode);
      if (!code) account = null;
      else if (FIXED_ACCOUNTS[code]) account = { code, name: FIXED_ACCOUNTS[code] };
      else {
        let cards = await this.#cards();
        if (!cards.some((c) => c.code === code)) cards = (await this.readMikro()).cards; // yeni acilmis kart olabilir
        const card = cards.find((c) => c.code === code);
        if (!card) throw new PlanningError(`"${code.slice(0, 40)}" kodlu hesap Mikro'da yok.`);
        account = { code, name: card.name };
      }
    }
    if (input.kind !== undefined && !Object.hasOwn(KINDS, input.kind)) throw new PlanningError('Geçersiz fiş türü.');
    const note = input.note === undefined ? undefined : (trimmed(input.note) || null);
    if (note && note.length > 300) throw new PlanningError('Not en fazla 300 karakter olabilir.');

    let alsoFilled = 0;
    const statementId = this.#transaction(() => {
      const r = this.#slipRow(id);
      const next = this.#entered(r, input);
      const values = ['date', 'amount', 'fee', 'tax'].filter((f) => next[f] !== (f === 'date' ? r.date : Number(r[f])));
      const kind = input.kind ?? r.kind;
      const skipped = input.skipped === undefined ? Number(r.skipped) : (input.skipped ? 1 : 0);
      const rematch = kind !== r.kind || values.includes('date') || values.includes('amount');
      const changed = kind !== r.kind || values.length > 0 || skipped !== Number(r.skipped) ||
        (account !== undefined && (account?.code ?? null) !== r.account_code);
      // Sonuçlanmamış ya da Mikro'da duran gönderimde yalnız not değişebilir.
      const lock = isUnresolved(r.send_state) ? UNRESOLVED_TEXT : (r.send_state === 'gonderildi' && r.mikro_state !== 'yok' ? SENT_TEXT : null);
      if (lock && changed) throw new PlanningError(lock, 409, isUnresolved(r.send_state) ? 'slip-unresolved' : 'already-in-mikro');
      if (lock) account = undefined;

      if (values.length > 0) {
        if (!r.bank_values) {
          this.db.prepare('UPDATE bank_slips SET bank_values = ? WHERE id = ?')
            .run(JSON.stringify({ date: r.date, amount: Number(r.amount), fee: Number(r.fee), tax: Number(r.tax) }), id);
        }
        this.db.prepare('UPDATE bank_slips SET date = ?, amount = ?, fee = ?, tax = ? WHERE id = ?').run(next.date, next.amount, next.fee, next.tax, id);
      }
      if (changed) {
        this.db.prepare('UPDATE bank_slips SET approved_at = NULL, approved_by = NULL WHERE id = ?').run(id);
        if (r.send_state === 'hata' || r.send_state === 'gonderildi') this.#clearSend(id);
      }
      if (rematch) {
        r.kind = kind;
        r.mikro_doc = null;
        r.mikro_state = 'bakilmadi';
      }
      if (account !== undefined) {
        r.account_code = account?.code ?? null;
        r.account_name = account?.name ?? null;
        r.account_source = account ? 'elle' : null;
      }
      const doc = r.mikro_doc ? JSON.parse(r.mikro_doc) : null;
      if (doc) r.mikro_state = stateOf(r.account_code, doc);
      this.db.prepare('UPDATE bank_slips SET kind = ?, account_code = ?, account_name = ?, account_source = ?, mikro_doc = ?, mikro_state = ?, skipped = ?, note = ?, updated_at = ?, updated_by = ? WHERE id = ?')
        .run(r.kind, r.account_code, r.account_name, r.account_source, r.mikro_doc, r.mikro_state,
          skipped, note === undefined ? r.note : note, now, by, id);

      if (account && hasPayee(r.kind) && r.name_key) {
        this.#remember(r.name_key, r.kind, account.code, account.name, { by, now });
        const others = this.db.prepare('SELECT id, mikro_doc, mikro_state FROM bank_slips WHERE name_key = ? AND kind = ? AND account_code IS NULL AND id != ?').all(r.name_key, r.kind, id);
        const fill = this.db.prepare("UPDATE bank_slips SET account_code = ?, account_name = ?, account_source = 'hafiza', mikro_state = ? WHERE id = ?");
        for (const o of others) fill.run(account.code, account.name, o.mikro_doc ? stateOf(account.code, JSON.parse(o.mikro_doc)) : o.mikro_state, o.id);
        alsoFilled = others.length;
      }
      return Number(r.statement_id);
    });
    return { slip: slipView(this.#slipRow(id)), alsoFilled, summary: summarize(this.#rows(statementId).map(slipView)) };
  }

  /** Elle girilen tarih/tutar/kesinti; girilmeyen alan olduğu gibi kalır. Tutarın yönü ekstreden gelir. */
  #entered(r, input) {
    const next = { date: r.date, amount: Number(r.amount), fee: Number(r.fee), tax: Number(r.tax) };
    if (input.date !== undefined && input.date !== r.date) {
      const date = String(input.date);
      const bankDate = json(r.bank_values)?.date ?? r.date;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(dayNumber(date)) || shiftKey(date, 0) !== date) throw new PlanningError('Geçersiz tarih.');
      if (Math.abs(dayNumber(date) - dayNumber(bankDate)) > MAX_DATE_SHIFT_DAYS) {
        throw new PlanningError(`Tarih bankadaki tarihten en fazla ${MAX_DATE_SHIFT_DAYS} gün farklı olabilir.`);
      }
      next.date = date;
    }
    if (input.amount !== undefined) {
      const amount = enteredMoney(input.amount, 'Tutar');
      if (amount === 0) throw new PlanningError('Tutar sıfırdan büyük olmalı.');
      next.amount = Math.sign(next.amount || 1) * amount;
    }
    if (input.fee !== undefined) next.fee = 0 - enteredMoney(input.fee, 'Komisyon');
    if (input.tax !== undefined) next.tax = 0 - enteredMoney(input.tax, 'BSMV');
    return next;
  }

  #clearSend(id) {
    this.db.prepare('UPDATE bank_slips SET send_state = NULL, send_error = NULL, send_started_at = NULL, sent_doc = NULL, sent_at = NULL, sent_by = NULL WHERE id = ?').run(id);
  }

  /* -------------------------------------------------------------- onay ve gönderim */

  #assertOpen(r) {
    if (isUnresolved(r.send_state)) throw new PlanningError(UNRESOLVED_TEXT, 409, 'slip-unresolved');
    if (r.send_state === 'gonderildi' && r.mikro_state !== 'yok') throw new PlanningError(SENT_TEXT, 409, 'already-in-mikro');
  }

  /** Yalnız kesilebilir (taslağı hazır) fiş onaylanır. */
  async approve(id, { by = null, now = Date.now() } = {}) {
    this.#assertOpen(this.#slipRow(id));
    const draft = await this.draft(id);
    this.#assertOpen(this.#slipRow(id));
    if (!draft.ready) throw new PlanningError(draft.problems.join(' '), 409, 'slip-not-ready');
    this.#clearSend(id);
    this.db.prepare('UPDATE bank_slips SET approved_at = ?, approved_by = ? WHERE id = ?').run(now, by, id);
    return this.#result(id);
  }

  unapprove(id) {
    const r = this.#slipRow(id);
    if (isUnresolved(r.send_state)) throw new PlanningError(UNRESOLVED_TEXT, 409, 'slip-unresolved');
    this.db.prepare('UPDATE bank_slips SET approved_at = NULL, approved_by = NULL WHERE id = ?').run(id);
    return this.#result(id);
  }

  /** Mikro'da olmayan bütün fişleri onaylar; biri onaylanamazsa diğerleri sürer. Mikro'dan silinenler tek tek onaylanır. */
  async approveAll(statementId, opts) {
    this.#statement(statementId);
    const todo = this.#rows(statementId).map(slipView)
      .filter((s) => !s.skipped && s.mikroState === 'yok' && !s.approved && s.sendState !== 'gonderildi' && !isUnresolved(s.sendState));
    // Mikro kapalıysa her fiş için ayrı ayrı beklenmesin.
    let cardsError = null;
    if (todo.some((s) => hasPayee(s.kind))) {
      try { await this.#cards(); } catch (err) { cardsError = `Mikro okunamadı: ${err.message}`; }
    }
    const approvedIds = [];
    const failed = [];
    for (const slip of todo) {
      if (cardsError && hasPayee(slip.kind)) { failed.push({ id: slip.id, reason: cardsError }); continue; }
      try {
        await this.approve(slip.id, opts);
        approvedIds.push(slip.id);
      } catch (err) {
        if (!(err instanceof PlanningError)) throw err;
        failed.push({ id: slip.id, reason: err.message });
      }
    }
    return { approved: approvedIds.length, approvedIds, failed, summary: summarize(this.#rows(statementId).map(slipView)) };
  }

  /** Onaylı TEK fişi Mikro'ya yazar. */
  async send(id, { by = null, now = null } = {}) {
    if (!this.writeEnabled()) throw new PlanningError('Mikro\'ya yazma bu kurulumda kapalı.', 409, 'mikro-write-disabled');
    if (this.sending !== null) throw new PlanningError('Başka bir fiş gönderiliyor; bitmesini bekleyin.', 409, 'busy');
    this.sending = id;
    try {
      return await this.#send(id, { by, now });
    } finally {
      this.sending = null;
      this.writing = null;
    }
  }

  async #send(id, { by, now }) {
    const statementId = Number(this.#slipRow(id).statement_id);
    const { mikroError } = await this.#compare(statementId, { now: now ?? Date.now() });
    if (mikroError) throw new PlanningError(mikroError, 502, 'mikro-read');
    const draft = await this.draft(id);

    // Buradan yazma isteğine kadar `await` yok: onay ile gönderilen içerik arasına değişiklik giremez.
    const r = this.#slipRow(id);
    const doc = json(r.mikro_doc);
    if (r.mikro_state === 'kesilmis' || r.mikro_state === 'farkli') {
      throw new PlanningError(`Bu fiş Mikro'da zaten kesilmiş (evrak ${doc.seri ? `${doc.seri}-` : ''}${doc.sira}).`, 409, 'already-in-mikro');
    }
    this.#assertOpen(r);
    if (r.approved_at === null) throw new PlanningError(r.send_error ?? 'Fiş onaylı değil; önce onaylayın.', 409, 'not-approved');
    if (!draft.ready) throw new PlanningError(draft.problems.join(' '), 409, 'slip-not-ready');
    const startedAt = now ?? Date.now();
    this.#clearSend(id);
    // Önce kayıt, sonra istek: program yarıda kapanırsa fiş "gönderiliyor" kalır ve karşılaştırma çözer.
    this.db.prepare("UPDATE bank_slips SET send_state = 'gonderiliyor', send_started_at = ? WHERE id = ?").run(startedAt, id);
    this.writing = id;

    let result;
    try {
      result = await sendSlip(this.planning.mikro.client, draft);
    } catch (err) {
      result = { state: 'hata', doc: null, error: err.message }; // hiçbir şey gönderilmedi
    }
    this.#storeSend(id, result, { by, now: startedAt });
    this.writtenAt.set(id, ++this.writes);
    return this.#result(id, { state: result.state, error: result.error });
  }

  #storeSend(id, { state, doc, error }, { by, now }) {
    this.db.prepare('UPDATE bank_slips SET send_state = ?, send_error = ? WHERE id = ?').run(state, error, id);
    if (state !== 'gonderildi') return;
    const r = this.#slipRow(id);
    const { type, seri, sira, guid } = doc;
    const mikroDoc = { id: lineId(doc), guid, type, seri, sira, date: r.date, account: r.account_code, accountName: r.account_name };
    this.db.prepare("UPDATE bank_slips SET sent_doc = ?, sent_at = ?, sent_by = ?, mikro_doc = ?, mikro_state = 'kesilmis' WHERE id = ?")
      .run(JSON.stringify({ type, seri, sira, guid }), now, by, JSON.stringify(mikroDoc), id);
  }

  /** Fişin Mikro'ya yazılacak olan hali (bank-draft.js); burada hiçbir yere gönderilmez. */
  async draft(id) {
    const slipOf = () => {
      const r = this.db.prepare('SELECT * FROM bank_slips WHERE id = ?').get(id);
      if (!r) throw new PlanningError('Fiş bulunamadı.', 404);
      return slipView(r);
    };
    let slip = slipOf();
    let person = false;
    let unknown = null;
    // Cari mi personel mi yalnız havalede ve karttan seçilmiş hesapta gerekir.
    if (hasPayee(slip.kind) && slip.accountCode && !FIXED_ACCOUNTS[slip.accountCode]) {
      try {
        const hits = (await this.#cards()).filter((c) => c.code === slip.accountCode);
        if (hits.length === 0) unknown = 'Hesap Mikro kartlarında bulunamadı.';
        else if (hits.some((c) => c.person !== hits[0].person)) unknown = 'Bu kod hem cari hem personel kartında var; hangisi olduğu belirlenemedi.';
        else person = hits[0].person;
      } catch {
        unknown = 'Mikro okunamadı: hesabın cari mi personel mi olduğu belirlenemedi.';
      }
      slip = slipOf();
    }
    const draft = buildDraft(slip, { person });
    if (!unknown) return draft;
    return { ...draft, ready: false, problems: [...draft.problems, unknown], endpoint: null, lines: [], body: null };
  }

  async accounts(q = '') {
    let cards = [];
    let mikroError = null;
    try { cards = await this.#cards(); } catch (err) { mikroError = `Mikro okunamadı: ${err.message}`; }
    const words = foldTr(q).split(/\s+/).filter(Boolean);
    const fixed = Object.entries(FIXED_ACCOUNTS).map(([code, name]) => ({ code, name }));
    const items = [...fixed, ...cards.filter((c) => !FIXED_ACCOUNTS[c.code])]
      .filter((c) => { const hay = foldTr(`${c.code} ${c.name}`); return words.every((w) => hay.includes(w)); });
    return { items: items.slice(0, 30), mikroError };
  }

  /* -------------------------------------------------------------- liste */

  #statement(id) {
    const r = this.db.prepare('SELECT * FROM bank_statements WHERE id = ?').get(id);
    if (!r) throw new PlanningError('Ekstre yüklemesi bulunamadı.', 404);
    return r;
  }

  #statementView(r, slips) {
    return {
      id: Number(r.id), filename: r.filename, iban: r.iban, accountNo: r.account_no, fromDate: r.from_date, toDate: r.to_date,
      lineCount: Number(r.line_count), gaps: Number(r.gaps), warnings: JSON.parse(r.warnings), createdAt: Number(r.created_at),
      createdBy: r.created_by, checkedAt: r.checked_at === null ? null : Number(r.checked_at), summary: summarize(slips),
    };
  }

  list() {
    return { items: this.db.prepare('SELECT * FROM bank_statements ORDER BY id DESC').all().map((r) => this.#statementView(r, this.#rows(r.id).map(slipView))) };
  }

  get(id) {
    const r = this.#statement(id);
    const slips = this.#rows(id).map(slipView);
    return {
      statement: this.#statementView(r, slips), slips, kinds: Object.entries(KINDS).map(([key, k]) => ({ id: key, label: k.label })),
      writeEnabled: this.writeEnabled(),
    };
  }

  /** Yalnız bu uygulamadaki satırlar silinir; ad → hesap hafızası kalır. */
  remove(id) {
    this.#statement(id);
    if (this.#rows(id).some((r) => isUnresolved(r.send_state))) throw new PlanningError(UNRESOLVED_TEXT, 409, 'slip-unresolved');
    this.#transaction(() => {
      this.db.prepare('DELETE FROM bank_slips WHERE statement_id = ?').run(id);
      this.db.prepare('DELETE FROM bank_statements WHERE id = ?').run(id);
    });
    return { removed: true };
  }
}
