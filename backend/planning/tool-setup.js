/**
 * TAKIM-UÇ-PENS EŞLEME (Planlama > Üretim, docs/takim-uc-pens-esleme-plani.md): şirket hafızası — bir programda
 * hangi `T` yuvasına hangi takım ve uç takılır, hangi pens kullanılır, nasıl bağlanır.
 *
 * Programlar PROGRAM KÜTÜPHANESİ'nden gelir (kütüphane kodu import edilmez, server.js `libraryIndex`/`libraryCopies`
 * bağlar). Takım/uç/pens "Takım ve Pens Takip" listesinden (tool_items) seçilir; buradan yeni kayıt açılmaz.
 *
 * VARYANT: aynı adlı kopyalardan (tezgah başına kütüphaneler) T kümesi aynı olanlar TEK eşleme paylaşır; farklı
 * olanlar ayrı varyanttır. Varyant kaydı imzayla (kanal + T kümesi) bulunur; program düzenlenip imza değişirse
 * aynı kopyayı taşıyan sahipsiz kayıt devralınır (eşlemeler kaybolmaz). Eşleme anahtarı (varyant, kanal, T kodu):
 * satır numarası değil. GET hiçbir şey yazmaz; devralma ilk kayıtta kalıcılaşır.
 * AYRILAN KOPYA (ortak kayıt öteki grupta kalır): eşlemeleri oradan alır ve her satır `inheritedFrom` ("kontrol
 * edin") işaretiyle gösterilir; usta "Doğru" deyince ya da satırı değiştirince işaret kalkar.
 */
import { PlanningError } from './errors.js';
import { text } from './fields.js';
import { foldTr } from './normalize.js';
import { programKey, stockCodeFromProgramName } from './program-map.js';
import { parseProgramTools } from './program-tools.js';
import { SAMPLE_CUSTOMER_GROUPS } from './sample-customer-groups.js';
import { isInsert, isPens, itemLabel, itemName } from './tool-inventory.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tool_setup_variants (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  program_key TEXT    NOT NULL,
  signature   TEXT    NOT NULL,
  copies      TEXT    NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tool_setup_variants ON tool_setup_variants (program_key);
CREATE TABLE IF NOT EXISTS tool_setup_tools (
  variant_id   INTEGER NOT NULL,
  channel      TEXT    NOT NULL,
  code         TEXT    NOT NULL,
  holder_id    INTEGER,
  holder_label TEXT,
  insert_id    INTEGER,
  insert_label TEXT,
  note         TEXT,
  person       TEXT,
  updated_at   INTEGER NOT NULL,
  updated_by   TEXT,
  inherited_from TEXT,
  PRIMARY KEY (variant_id, channel, code)
);
CREATE TABLE IF NOT EXISTS tool_setup_pens (
  program_key TEXT    NOT NULL,
  slot        INTEGER NOT NULL,
  item_id     INTEGER NOT NULL,
  label       TEXT    NOT NULL,
  person      TEXT,
  created_at  INTEGER NOT NULL,
  created_by  TEXT,
  PRIMARY KEY (program_key, slot, item_id)
);
CREATE TABLE IF NOT EXISTS tool_setup_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  program_key TEXT    NOT NULL,
  at          INTEGER NOT NULL,
  by_user     TEXT,
  person      TEXT,
  what        TEXT    NOT NULL,
  before_text TEXT,
  after_text  TEXT
);
CREATE INDEX IF NOT EXISTS idx_tool_setup_log ON tool_setup_log (program_key, id);
`;

/** Pens yuvası sayısı: ARIX'te bir, CNC-09'da (kayar otomat, aynı anda iki pens) iki. */
export const PENS_SLOTS = 2;
const TWO_PENS_LIBRARY = 'cnc-09';
const HISTORY_LIMIT = 50;

const copyId = (c) => `${c.library}|${c.customer}|${c.name}`.toLowerCase();
const libraryLabel = (library) => (library.toLowerCase() === 'ortak' ? 'Ortak' : library);
/** Geçmişte "eski → yeni" metni. */
const setupText = (s) => (s ? [s.holderLabel ? `takım: ${s.holderLabel}` : null, s.insertLabel ? `uç: ${s.insertLabel}` : null, s.note ? `not: ${s.note}` : null].filter(Boolean).join(' · ') : '') || null;

export class ToolSetups {
  /** @param {{planning: import('./planning.js').Planning}} deps */
  constructor({ planning }) {
    this.planning = planning;
    this.db = planning.db.db; // ayni sqlite baglantisi
    this.db.exec(SCHEMA);
    if (!this.db.prepare('PRAGMA table_info(tool_setup_tools)').all().some((c) => c.name === 'inherited_from')) {
      this.db.exec('ALTER TABLE tool_setup_tools ADD COLUMN inherited_from TEXT');
    }
  }

  /* -------------------------------------------------------------- liste */

  /** Kütüphanedeki programlar (ada göre tekil) + ürün bağlantısı + kaç eşleme girildiği. */
  list() {
    const programs = new Map();
    for (const c of this.planning.libraryIndex()) {
      const key = programKey(c.name);
      if (!programs.has(key)) programs.set(key, { key, program: c.name, libraries: new Set(), copies: 0 });
      const p = programs.get(key);
      p.libraries.add(libraryLabel(c.library));
      p.copies += 1;
    }
    const count = (sql) => new Map(this.db.prepare(sql).all().map((r) => [r.k, Number(r.n)]));
    const tools = count('SELECT v.program_key AS k, COUNT(DISTINCT t.channel || t.code) AS n FROM tool_setup_tools t JOIN tool_setup_variants v ON v.id = t.variant_id GROUP BY v.program_key');
    const pens = count('SELECT program_key AS k, COUNT(*) AS n FROM tool_setup_pens GROUP BY program_key');
    const map = this.planning.db.getProgramMap();
    const out = [...programs.values()].map((p) => ({
      program: p.program,
      ...this.#product(p.program, map),
      libraries: [...p.libraries].sort((a, b) => a.localeCompare(b, 'tr')),
      copies: p.copies,
      tools: tools.get(p.key) ?? 0,
      pens: pens.get(p.key) ?? 0,
    }));
    out.sort((a, b) => (a.stockCode ?? a.program).localeCompare(b.stockCode ?? b.program, 'tr') || a.program.localeCompare(b.program, 'tr'));
    return { programs: out, customerGroups: SAMPLE_CUSTOMER_GROUPS };
  }

  /** Ürün bağlantısı: önce program eşlemesi, yoksa ad ("SR004-016" → SR004.016). */
  #product(name, map = this.planning.db.getProgramMap()) {
    const mapped = map.get(programKey(name));
    if (mapped) return { stockCode: mapped.stockCode, productName: mapped.productName ?? null };
    const code = stockCodeFromProgramName(name);
    if (!code) return { stockCode: null, productName: null };
    const p = this.planning.db.getProduct(foldTr(code));
    return { stockCode: p?.stockCode ?? code, productName: p?.name ?? null };
  }

  /**
   * Seçim araması (bu ekranın KENDİ yetkisinden geçer). `kind`: 'holder' (takım: pens ve uç hariç) | 'insert'
   * (uç: pens hariç; seçili takıma bağlı olanlar, sonra "Takım Ucu" kategorisi önde) | 'pens'.
   */
  items({ kind, q = '', holderId = null, limit = 40 } = {}) {
    if (!['holder', 'insert', 'pens'].includes(kind)) throw new PlanningError('Geçersiz seçim türü.');
    const words = foldTr(q).split(/\s+/).filter(Boolean);
    const linked = new Set(holderId == null ? [] : this.db.prepare('SELECT insert_id FROM tool_links WHERE holder_id = ?').all(Number(holderId)).map((r) => Number(r.insert_id)));
    const rank = (r) => (kind !== 'insert' ? 0 : linked.has(Number(r.id)) ? 0 : isInsert(r) ? 1 : 2);
    const found = this.db.prepare('SELECT * FROM tool_items ORDER BY category, name').all()
      .filter((r) => (kind === 'pens' ? isPens(r) : !isPens(r) && (kind !== 'holder' || !isInsert(r))))
      .filter((r) => words.every((w) => r.search_key.includes(w)))
      .sort((a, b) => rank(a) - rank(b));
    return {
      total: found.length,
      items: found.slice(0, limit).map((r) => ({ id: Number(r.id), category: r.category, label: itemName(r), linked: linked.has(Number(r.id)) })),
    };
  }

  /* -------------------------------------------------------------- program + varyantlar */

  /** Bu programın (ada göre) kütüphanedeki kopyaları, T imzasına göre gruplanmış ve kayıtlı varyantlara bağlanmış. */
  #load(name) {
    const key = programKey(name);
    if (!key) throw new PlanningError('Program adı gerekli.');
    const names = [...new Set(this.planning.libraryIndex().filter((c) => programKey(c.name) === key).map((c) => c.name))];
    const copies = names.length ? this.planning.libraryCopies(names) : [];
    if (copies.length === 0) throw new PlanningError('Bu program kütüphanede yok.', 404);

    const groups = new Map();
    for (const c of copies) {
      const parsed = parseProgramTools(c.text);
      if (!groups.has(parsed.signature)) groups.set(parsed.signature, { signature: parsed.signature, parsed, copies: [] });
      groups.get(parsed.signature).copies.push(c);
    }
    const stored = this.db.prepare('SELECT * FROM tool_setup_variants WHERE program_key = ? ORDER BY id').all(key)
      .map((r) => ({ id: Number(r.id), signature: r.signature, copies: new Set(JSON.parse(r.copies)) }));
    const claimed = new Set();
    const claim = (g, v) => { g.recordId = v.id; claimed.add(v.id); };
    for (const g of groups.values()) {
      const exact = stored.find((v) => v.signature === g.signature && !claimed.has(v.id));
      if (exact) claim(g, exact);
    }
    // Program duzenlenmis (imza degismis): ayni kopyayi tasiyan sahipsiz kayit devralinir.
    for (const g of groups.values()) {
      if (g.recordId) continue;
      const overlap = (v) => g.copies.filter((c) => v.copies.has(copyId(c))).length;
      const byOverlap = stored.filter((v) => overlap(v) > 0).sort((a, b) => overlap(b) - overlap(a) || b.id - a.id);
      const best = byOverlap.find((v) => !claimed.has(v.id));
      if (best) claim(g, best);
      else g.inheritId = byOverlap[0]?.id; // kayit baska grupta kaldi: kopya ondan ayrildi
    }
    const labelled = this.#labelled([...groups.values()]);
    for (const g of labelled) if (g.inheritId) g.inheritFrom = labelled.find((x) => x.recordId === g.inheritId).label;
    return { key, name: copies[0].name, groups: labelled };
  }

  /** Sekme adı: kopyaların durduğu kütüphaneler ("CNC-03, CNC-04"); iki varyant aynı adı alırsa klasör de yazılır. */
  #labelled(groups) {
    const libs = (g) => [...new Set(g.copies.map((c) => libraryLabel(c.library)))].sort((a, b) => a.localeCompare(b, 'tr')).join(', ');
    const counts = new Map();
    for (const g of groups) counts.set(libs(g), (counts.get(libs(g)) ?? 0) + 1);
    for (const g of groups) {
      g.label = counts.get(libs(g)) > 1
        ? [...new Set(g.copies.map((c) => `${libraryLabel(c.library)}${c.customer ? `/${c.customer}` : ''}`))].join(', ')
        : libs(g);
    }
    return groups.sort((a, b) => a.label.localeCompare(b.label, 'tr', { numeric: true }));
  }

  #rows(variantId) {
    if (!variantId) return new Map();
    return new Map(this.db.prepare('SELECT * FROM tool_setup_tools WHERE variant_id = ?').all(variantId).map((r) => [`${r.channel}\u0000${r.code}`, r]));
  }

  /** Grubun eşleme satırları; henüz yazılmamış ayrılan kopyada kaynak kaydın satırları, işaretli. */
  #rowsOf(g) {
    const rows = this.#rows(g.recordId ?? g.inheritId);
    if (!g.recordId && g.inheritId) for (const r of rows.values()) r.inherited_from = g.inheritFrom;
    return rows;
  }

  /** Ayrılan kopyaların devraldığı satırları kalıcılaştırır: kaynak kayıt değişmeden ÖNCE, ilk yazmada. */
  #materialize(loaded, now) {
    for (const g of loaded.groups) if (!g.recordId && g.inheritId) this.#record(loaded.key, g, now);
  }

  /** Kayıtlı satır -> ekran biçimi. Listeden silinmiş takım/uç, eşlendiği andaki adıyla ve `missing` ile gösterilir. */
  #setup(r) {
    if (!r) return null;
    const part = (id, label) => {
      if (id == null) return null;
      const item = this.db.prepare('SELECT * FROM tool_items WHERE id = ?').get(id);
      return item ? { id: Number(id), label: itemLabel(item), missing: false } : { id: Number(id), label, missing: true };
    };
    return {
      holder: part(r.holder_id, r.holder_label), insert: part(r.insert_id, r.insert_label), note: r.note,
      person: r.person, updatedAt: Number(r.updated_at), updatedBy: r.updated_by, inheritedFrom: r.inherited_from ?? null,
    };
  }

  /** Program sayfası. */
  get(name) {
    const { key, name: program, groups } = this.#load(name);
    const variants = groups.map((g) => {
      const rows = this.#rowsOf(g);
      const channels = g.parsed.channels.map((c) => ({
        channel: c.channel,
        tools: c.tools.map((t) => {
          const k = `${c.channel}\u0000${t.code}`;
          const row = rows.get(k);
          rows.delete(k);
          return { ...t, setup: this.#setup(row) };
        }),
      }));
      const rep = [...g.copies].sort((a, b) => b.createdAt - a.createdAt)[0];
      return {
        key: g.signature,
        label: g.label,
        copies: g.copies.map((c) => ({ library: libraryLabel(c.library), customer: c.customer, versionNo: c.versionNo })),
        channels,
        // Programdan kaldirilmis T kodlarinin eski eslemeleri: sessizce kaybolmasin.
        orphans: [...rows.values()].map((r) => ({ channel: r.channel, code: r.code, setup: this.#setup(r) })),
        text: rep.text,
      };
    });
    const pensRows = this.db.prepare('SELECT * FROM tool_setup_pens WHERE program_key = ? ORDER BY slot, created_at').all(key);
    const pens = Array.from({ length: PENS_SLOTS }, (_, i) => ({
      slot: i + 1,
      items: pensRows.filter((r) => Number(r.slot) === i + 1).map((r) => {
        const item = this.db.prepare('SELECT * FROM tool_items WHERE id = ?').get(r.item_id);
        return { id: Number(r.item_id), label: item ? itemLabel(item) : r.label, missing: !item };
      }),
    }));
    const twoPens = pens[1].items.length > 0 || groups.some((g) => g.copies.some((c) => c.library.toLowerCase() === TWO_PENS_LIBRARY));
    const history = this.db.prepare('SELECT * FROM tool_setup_log WHERE program_key = ? ORDER BY id DESC LIMIT ?').all(key, HISTORY_LIMIT)
      .map((r) => ({ at: Number(r.at), by: r.by_user, person: r.person, what: r.what, before: r.before_text, after: r.after_text }));
    return { program, ...this.#product(program), variants, pens, twoPens, history };
  }

  /**
   * Tezgah başı "Ayar bilgisi" (yalnız okur): program adıyla ya da ürün koduyla. `preferred`: bu tezgahın KENDİ
   * kütüphanesindeki kopyanın varyantı (yoksa 'Ortak', o da yoksa ilk); `machineCopy`: tezgahın kopyası var mı.
   * Ürün koduna birden çok (ya da hiç) program uyuyorsa `{choices}` döner.
   */
  forMachine({ machineId = '', program = '', stockCode = '' } = {}) {
    let name = String(program).trim();
    if (!name) {
      const key = foldTr(stockCode);
      if (!key) throw new PlanningError('Program adı ya da ürün kodu gerekli.');
      const found = this.list().programs.filter((p) => p.stockCode && foldTr(p.stockCode) === key);
      if (found.length !== 1) {
        return { stockCode, choices: found.map((p) => ({ program: p.program, libraries: p.libraries, tools: p.tools, pens: p.pens })) };
      }
      name = found[0].program;
    }
    // Program metni ve gecmis BILEREK verilmez: bu uc Tezgah basi yetkisiyle acilir, program kutuphanesi yetkisi degil.
    const { history, variants: full, ...detail } = this.get(name);
    const variants = full.map(({ text: _source, ...v }) => v);
    const lib = String(machineId).toLowerCase();
    const has = (v, library) => v.copies.some((c) => c.library.toLowerCase() === library);
    const own = variants.find((v) => has(v, lib));
    const preferred = own ?? variants.find((v) => has(v, 'ortak')) ?? variants[0];
    return { ...detail, variants, preferred: preferred.key, machineCopy: Boolean(own) };
  }

  /* -------------------------------------------------------------- yazma */

  #variantOf(loaded, variant) {
    const g = loaded.groups.find((x) => x.signature === variant);
    if (!g) throw new PlanningError('Program bu arada değişmiş; sayfayı yenileyin.', 409);
    return g;
  }

  /** Varyant kaydını açar ya da güncel imza/kopyalarla tazeler. */
  #record(key, g, now) {
    const copies = JSON.stringify(g.copies.map(copyId));
    if (g.recordId) {
      this.db.prepare('UPDATE tool_setup_variants SET signature = ?, copies = ? WHERE id = ?').run(g.signature, copies, g.recordId);
      return g.recordId;
    }
    g.recordId = Number(this.db.prepare('INSERT INTO tool_setup_variants (program_key, signature, copies, created_at) VALUES (?,?,?,?)')
      .run(key, g.signature, copies, now).lastInsertRowid);
    if (g.inheritId) {
      this.db.prepare(
        `INSERT INTO tool_setup_tools (variant_id, channel, code, holder_id, holder_label, insert_id, insert_label, note, person, updated_at, updated_by, inherited_from)
         SELECT ?, channel, code, holder_id, holder_label, insert_id, insert_label, note, person, updated_at, updated_by, ?
           FROM tool_setup_tools WHERE variant_id = ?`,
      ).run(g.recordId, g.inheritFrom, g.inheritId);
    }
    return g.recordId;
  }

  #log(key, what, before, after, { by, person, now }) {
    this.db.prepare('INSERT INTO tool_setup_log (program_key, at, by_user, person, what, before_text, after_text) VALUES (?,?,?,?,?,?,?)')
      .run(key, now, by, person, what, before, after);
  }

  #item(id, label) {
    const item = this.db.prepare('SELECT * FROM tool_items WHERE id = ?').get(Number(id));
    if (!item) throw new PlanningError(`${label} listede bulunamadı; önce "Takım ve Pens Takip"e ekleyin.`, 404);
    return item;
  }

  #tx(fn) {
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

  /**
   * Bir T kodunun takım/uç/not eşlemesini yazar. Yalnız GÖNDERİLEN alanlar değişir; takım değişir ya da
   * boşaltılırsa (uç takıma bağlıdır) uç da boşalır. Üçü de boşsa eşleme kaldırılır. `confirm`: devralınan satır
   * "doğru" denip değiştirilmeden onaylanır.
   * @param {string} name
   * @param {{variant: string, channel?: string, code: string, holderId?: number|null, insertId?: number|null, note?: string, person?: string, confirm?: boolean}} input
   */
  saveTool(name, input = {}, { by = null, now = Date.now() } = {}) {
    const loaded = this.#load(name);
    const g = this.#variantOf(loaded, input.variant);
    const channel = String(input.channel ?? '');
    const code = String(input.code ?? '');
    if (!g.parsed.channels.some((c) => c.channel === channel && c.tools.some((t) => t.code === code))) {
      throw new PlanningError(`Programda ${code || 'bu T kodu'} yok.`, 404);
    }
    const person = text(input.person, 'İsim', 60);
    const has = (k) => Object.hasOwn(input, k);

    this.#tx(() => {
      const cur = this.#rowsOf(g).get(`${channel}\u0000${code}`);
      const next = {
        holderId: cur?.holder_id ?? null, holderLabel: cur?.holder_label ?? null,
        insertId: cur?.insert_id ?? null, insertLabel: cur?.insert_label ?? null, note: cur?.note ?? null,
      };
      if (has('holderId')) {
        const item = input.holderId == null ? null : this.#item(input.holderId, 'Takım');
        if (item && (isPens(item) || isInsert(item))) throw new PlanningError('Takım alanına uç ya da pens seçilemez.');
        if ((item ? Number(item.id) : null) !== next.holderId) { next.insertId = null; next.insertLabel = null; }
        next.holderId = item ? Number(item.id) : null;
        next.holderLabel = item ? itemLabel(item) : null;
      }
      if (has('insertId')) {
        const item = input.insertId == null ? null : this.#item(input.insertId, 'Uç');
        if (item && isPens(item)) throw new PlanningError('Uç alanına pens seçilemez.');
        if (item && next.holderId == null) throw new PlanningError('Önce takımı seçin: uç takıma bağlıdır.');
        next.insertId = item ? Number(item.id) : null;
        next.insertLabel = item ? itemLabel(item) : null;
      }
      if (has('note')) next.note = text(input.note, 'Not', 300);

      const before = setupText(cur && { holderLabel: cur.holder_label, insertLabel: cur.insert_label, note: cur.note });
      const after = setupText(next);
      const unchanged = before === after && (cur?.holder_id ?? null) === next.holderId && (cur?.insert_id ?? null) === next.insertId;
      const confirmed = input.confirm === true && cur?.inherited_from != null;
      if (unchanged && !confirmed) return;

      this.#materialize(loaded, now);
      const variantId = this.#record(loaded.key, g, now); // yalniz gercekten yazilacaksa
      if (next.holderId == null && next.insertId == null && !next.note) {
        this.db.prepare('DELETE FROM tool_setup_tools WHERE variant_id = ? AND channel = ? AND code = ?').run(variantId, channel, code);
        // Bos kayit kalmasin: imzasi tam uydugu icin, ayni kopyanin DOLU kaydinin onune gecerdi.
        // Ayni kopyayi tasiyan baska kayit varsa bos kayit KALIR: yoksa temizlenen esleme oradan geri devralinirdi.
        const shared = this.db.prepare('SELECT copies FROM tool_setup_variants WHERE program_key = ? AND id <> ?').all(loaded.key, variantId)
          .some((v) => JSON.parse(v.copies).some((c) => g.copies.some((own) => copyId(own) === c)));
        if (!shared) this.db.prepare('DELETE FROM tool_setup_variants WHERE id = ? AND NOT EXISTS (SELECT 1 FROM tool_setup_tools WHERE variant_id = ?)').run(variantId, variantId);
      } else {
        this.db.prepare(
          `INSERT INTO tool_setup_tools (variant_id, channel, code, holder_id, holder_label, insert_id, insert_label, note, person, updated_at, updated_by)
           VALUES (?,?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT (variant_id, channel, code) DO UPDATE SET holder_id = excluded.holder_id, holder_label = excluded.holder_label,
             insert_id = excluded.insert_id, insert_label = excluded.insert_label, note = excluded.note,
             person = excluded.person, updated_at = excluded.updated_at, updated_by = excluded.updated_by, inherited_from = NULL`,
        ).run(variantId, channel, code, next.holderId, next.holderLabel, next.insertId, next.insertLabel, next.note, person, now, by);
      }
      if (next.holderId != null && next.insertId != null) this.planning.toolInventory.link(next.holderId, next.insertId, { by, now });
      this.#log(loaded.key, [g.label, channel ? `$${channel}` : null, code].filter(Boolean).join(' · '), before, unchanged ? `${after} (kontrol edildi)` : after, { by, person, now });
    });
    return this.get(name);
  }

  /** Bir varyantın eşlemelerini diğerine kopyalar: yalnız hedefte aynı kanal+T olan ve BOŞ olanlar dolar. */
  copy(name, { from, to, person: rawPerson } = {}, { by = null, now = Date.now() } = {}) {
    const loaded = this.#load(name);
    const source = this.#variantOf(loaded, from);
    const target = this.#variantOf(loaded, to);
    if (source === target) throw new PlanningError('Kaynak ve hedef aynı varyant.');
    const person = text(rawPerson, 'İsim', 60);
    const sourceRows = this.#rowsOf(source);
    let copied = 0;
    let skipped = 0;
    this.#tx(() => {
      this.#materialize(loaded, now);
      const targetRows = this.#rowsOf(target);
      let variantId = target.recordId;
      for (const c of target.parsed.channels) {
        for (const t of c.tools) {
          const k = `${c.channel}\u0000${t.code}`;
          const r = sourceRows.get(k);
          if (!r) continue;
          if (targetRows.has(k)) { skipped += 1; continue; }
          variantId ??= this.#record(loaded.key, target, now);
          this.db.prepare(
            `INSERT INTO tool_setup_tools (variant_id, channel, code, holder_id, holder_label, insert_id, insert_label, note, person, updated_at, updated_by)
             VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
          ).run(variantId, r.channel, r.code, r.holder_id, r.holder_label, r.insert_id, r.insert_label, r.note, person, now, by);
          copied += 1;
        }
      }
      if (copied > 0) this.#log(loaded.key, `${target.label}: ${copied} eşleme kopyalandı`, null, `kaynak: ${source.label}`, { by, person, now });
    });
    return { copied, skipped, detail: this.get(name) };
  }

  /* -------------------------------------------------------------- pens (program duzeyinde) */

  #slot(value) {
    const slot = Number(value);
    if (!Number.isInteger(slot) || slot < 1 || slot > PENS_SLOTS) throw new PlanningError('Geçersiz pens yuvası.');
    return slot;
  }

  /** Bir yuvaya pens alternatifi ekler (birden çok olabilir, biri takılır). */
  addPens(name, { slot: rawSlot, itemId, person: rawPerson } = {}, { by = null, now = Date.now() } = {}) {
    const loaded = this.#load(name);
    const slot = this.#slot(rawSlot);
    const item = this.#item(itemId, 'Pens');
    if (!isPens(item)) throw new PlanningError('Pens yuvasına yalnız pens seçilebilir.');
    const person = text(rawPerson, 'İsim', 60);
    this.#tx(() => {
      const added = this.db.prepare('INSERT OR IGNORE INTO tool_setup_pens (program_key, slot, item_id, label, person, created_at, created_by) VALUES (?,?,?,?,?,?,?)')
        .run(loaded.key, slot, Number(item.id), itemLabel(item), person, now, by);
      if (Number(added.changes) > 0) this.#log(loaded.key, `Pens ${slot}. yuva`, null, itemLabel(item), { by, person, now });
    });
    return this.get(name);
  }

  removePens(name, { slot: rawSlot, itemId, person: rawPerson } = {}, { by = null, now = Date.now() } = {}) {
    const loaded = this.#load(name);
    const slot = this.#slot(rawSlot);
    const person = text(rawPerson, 'İsim', 60);
    const r = this.db.prepare('SELECT * FROM tool_setup_pens WHERE program_key = ? AND slot = ? AND item_id = ?').get(loaded.key, slot, Number(itemId));
    if (!r) throw new PlanningError('Bu pens eşlemesi bulunamadı.', 404);
    this.#tx(() => {
      this.db.prepare('DELETE FROM tool_setup_pens WHERE program_key = ? AND slot = ? AND item_id = ?').run(loaded.key, slot, Number(itemId));
      this.#log(loaded.key, `Pens ${slot}. yuva`, r.label, null, { by, person, now });
    });
    return this.get(name);
  }
}
