/**
 * Planlama > Banka fişleri: Akbank TL hesap ekstresinden (.xlsx) muhasebe fişlerini HAZIRLAR ve Mikro'da
 * zaten kesilmiş olanlarla karşılaştırır. Mikro'dan YALNIZ OKUNUR (`client.sqlQuery` ile SELECT);
 * bu modülde Mikro'ya yazan hiçbir yol yoktur (kullanıcı kararı).
 * Tutarlar kuruş (tam sayı); okunamayan değer null.
 */
import { PlanningError } from './errors.js';
import { readXlsx, XlsxError } from './xlsx-read.js';
import { foldTr, headerKey } from './normalize.js';
import { buildDraft, BANK_ACCOUNT, FIXED_ACCOUNTS } from './bank-draft.js';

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

/* ============================================================================== ekstre okuma */

/** "-14.553,60 TL" ya da sayı hücresi "-14553.6" → kuruş; okunamazsa null. */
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

/** Cari hareket satırlarından "bizim bankadan giren/çıkan" fiş satırları. */
function mikroLines(rows) {
  const docs = new Map();
  for (const r of rows) {
    const row = {
      type: Number(r.tip), seri: trimmed(r.seri), sira: Number(r.sira), satir: Number(r.satir), yon: Number(r.yon), cins: Number(r.cins),
      kod: trimmed(r.kod), banka: trimmed(r.banka), amount: Math.round(Number(r.tutar) * 100), date: trimmed(r.tarih).slice(0, 10),
    };
    const key = `${row.type}|${row.seri}|${row.sira}`;
    if (!docs.has(key)) docs.set(key, []);
    docs.get(key).push(row);
  }
  const out = [];
  const add = (row, direction, account) => out.push({
    id: `${row.type}|${row.seri}|${row.sira}|${row.satir}`, type: row.type, seri: row.seri, sira: row.sira, satir: row.satir,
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

const slipView = (r) => ({
  id: Number(r.id), at: r.at, date: r.date, kind: r.kind, kindLabel: KINDS[r.kind].label,
  amount: Number(r.amount), fee: Number(r.fee), tax: Number(r.tax), description: r.description, name: r.name,
  accountCode: r.account_code, accountName: r.account_name, accountSource: r.account_source, guessCode: r.guess_code,
  candidates: JSON.parse(r.candidates), mikroDoc: r.mikro_doc ? JSON.parse(r.mikro_doc) : null, mikroState: r.mikro_state,
  skipped: Number(r.skipped) === 1, note: r.note,
});

function summarize(slips) {
  const s = { total: slips.length, needAccount: 0, inMikro: 0, different: 0, notInMikro: 0, unchecked: 0, skipped: 0, guessRight: 0, guessWrong: 0, guessEmpty: 0 };
  for (const slip of slips) {
    if (slip.mikroDoc?.account) {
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
  /** @param {{planning: import('./planning.js').Planning}} deps */
  constructor({ planning }) {
    this.planning = planning;
    this.db = planning.db.db; // ayni sqlite baglantisi
    this.db.exec(SCHEMA);
    this.cardCache = null;
  }

  /* -------------------------------------------------------------- Mikro (yalnız okuma) */

  /**
   * Bu modülün Mikro'ya dokunduğu TEK yer: yalnız SELECT. Tarih verilmezse yalnız kartlar okunur.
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
      'cha_kod kod, cha_kasa_hizkod banka, cha_meblag tutar, CONVERT(varchar(10),cha_tarihi,120) tarih ' +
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
    const fee = Number(owner.fee) || slip.fee;
    const tax = Number(owner.tax) || slip.tax;
    if (fee === Number(owner.fee) && tax === Number(owner.tax)) return;
    for (const k of slip.lineKeys.slice(1)) this.db.prepare('DELETE FROM bank_slips WHERE slip_key = ?').run(k);
    const keys = [...new Set([...JSON.parse(owner.line_keys), ...slip.lineKeys])];
    this.db.prepare('UPDATE bank_slips SET fee = ?, tax = ?, line_keys = ? WHERE id = ?').run(fee, tax, JSON.stringify(keys), owner.id);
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
    let data;
    try {
      data = await this.readMikro(statement.from_date, statement.to_date);
    } catch (err) {
      return { mikroError: `Mikro okunamadı: ${err.message}` };
    }
    this.#statement(statementId); // okuma surerken silinmis olabilir
    this.#transaction(() => {
      this.#matchNames(statementId, data.cards, { initial });
      this.#matchDocs(statementId, data, { now });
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
  #matchDocs(statementId, { cards, lines }, { now }) {
    const taken = new Set(this.db.prepare('SELECT mikro_doc FROM bank_slips WHERE statement_id != ? AND mikro_doc IS NOT NULL').all(statementId)
      .map((r) => JSON.parse(r.mikro_doc).id));
    const free = lines.filter((l) => !taken.has(l.id));
    const rows = this.#rows(statementId);
    const pairs = [];
    for (const r of rows) {
      const type = KINDS[r.kind].type;
      for (const l of free) {
        if (l.direction !== Math.sign(Number(r.amount)) || l.amount !== Math.abs(Number(r.amount)) || (type !== null && l.type !== type)) continue;
        const distance = Math.abs(dayNumber(l.date) - dayNumber(r.date));
        if (distance <= WINDOW_DAYS) pairs.push({ r, l, distance, mismatch: r.account_code && r.account_code !== l.account ? 1 : 0 });
      }
    }
    pairs.sort((a, b) => a.distance - b.distance || a.mismatch - b.mismatch || Number(a.r.skipped) - Number(b.r.skipped) ||
      a.r.at.localeCompare(b.r.at) || a.l.sira - b.l.sira || a.l.satir - b.l.satir);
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
      const doc = l ? { id: l.id, type: l.type, seri: l.seri, sira: l.sira, date: l.date, account: l.account, accountName: l.account ? this.#accountName(l.account, cards) : null } : null;
      this.db.prepare('UPDATE bank_slips SET mikro_doc = ?, mikro_state = ? WHERE id = ?')
        .run(doc ? JSON.stringify(doc) : null, doc ? stateOf(r.account_code, doc) : 'yok', r.id);
    }
  }

  /* -------------------------------------------------------------- elle düzeltme */

  async updateSlip(id, input, { by = null, now = Date.now() } = {}) {
    const slipRow = () => {
      const r = this.db.prepare('SELECT * FROM bank_slips WHERE id = ?').get(id);
      if (!r) throw new PlanningError('Fiş bulunamadı.', 404);
      return r;
    };
    slipRow();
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
      const r = slipRow();
      if (input.kind !== undefined && input.kind !== r.kind) {
        r.kind = input.kind;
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
          input.skipped === undefined ? r.skipped : (input.skipped ? 1 : 0), note === undefined ? r.note : note, now, by, id);

      if (account && hasPayee(r.kind) && r.name_key) {
        this.#remember(r.name_key, r.kind, account.code, account.name, { by, now });
        const others = this.db.prepare('SELECT id, mikro_doc, mikro_state FROM bank_slips WHERE name_key = ? AND kind = ? AND account_code IS NULL AND id != ?').all(r.name_key, r.kind, id);
        const fill = this.db.prepare("UPDATE bank_slips SET account_code = ?, account_name = ?, account_source = 'hafiza', mikro_state = ? WHERE id = ?");
        for (const o of others) fill.run(account.code, account.name, o.mikro_doc ? stateOf(account.code, JSON.parse(o.mikro_doc)) : o.mikro_state, o.id);
        alsoFilled = others.length;
      }
      return Number(r.statement_id);
    });
    return { slip: slipView(slipRow()), alsoFilled, summary: summarize(this.#rows(statementId).map(slipView)) };
  }

  /** Fişin Mikro'ya yazılacak olan hali: yalnız gösterim (bank-draft.js), hiçbir yere gönderilmez. */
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
    return { statement: this.#statementView(r, slips), slips, kinds: Object.entries(KINDS).map(([key, k]) => ({ id: key, label: k.label })) };
  }

  /** Yalnız bu uygulamadaki satırlar silinir; ad → hesap hafızası kalır. */
  remove(id) {
    this.#statement(id);
    this.#transaction(() => {
      this.db.prepare('DELETE FROM bank_slips WHERE statement_id = ?').run(id);
      this.db.prepare('DELETE FROM bank_statements WHERE id = ?').run(id);
    });
    return { removed: true };
  }
}
