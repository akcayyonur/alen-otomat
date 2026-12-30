/**
 * Kalite kayıtları: GKK rapor numarası takibi (EYS.FR.011), ilk onay raporu / numune takip listesi (EYS.FR.013) ve iş emrinin teknik resim PDF'leri.
 *
 *   GKK        ustalar iş emrinin hammaddesi için GK numarasını buradan bulup iş emrine yazar (iş emrinin ERP hammadde koduyla eşleşenler önerilir);
 *              hammaddenin üretici kalite raporu PDF'i de klasörden eşlenip (`gkk-folder.js`) GK RAPOR NUMARASINA bağlanır, satırın üstüne basınca açılır.
 *              Kalite kontrol ONAYI (EYS.FR.006, dijital, `gkk-tolerance.js`): gelen rapor PDF'i yüklendikten sonra kalite ekibi EYS.TL.001 tolerans
 *              tablosuyla önerilen istenen değer/tolerans alanlarını, bulunan ölçümleri ve parti kontrol sonucunu (kabul/ret/şartlı kabul) girer;
 *              onaylayan adı ve kabul/şartlı kabul durumu GKK listesinde ayrı bir sütunda görünür.
 *   İlk onay   ilk parça yapılıp ölçülünce usta tezgah başında numara alır (İ26-1281); kayıt ürün, GK kodu, iş emri, tarih, operatör ve CNC no'yu taşır,
 *              iş emrinin "ilk onay rapor no" alanı kendiliğinden yazılır
 *   Çizimler   iş emrine yüklenen PDF'ler; formun arka sayfası için tek PDF'te birleştirilir (pdf-merge.js)
 */
import { createHash } from 'node:crypto';
import { PlanningError } from './errors.js';
import { QualityDb } from './quality-db.js';
import { parseGkNo, formatGkNo, compactKey, matchMaterials, compareMaterials, readGkkSheet, parseMaterial } from './gkk.js';
import { BORU_CUBUK, PARTI_SONUC, isApproved, suggestCriteria, criteriaView, normalizeCriteria } from './gkk-tolerance.js';
import { parseApprovalCode, formatApprovalCode, readApprovalSheet } from './first-approval.js';
import { machineNumber } from './calc.js';
import { inspectPdf, mergePdfs, stampFirstPage, PdfError } from '../pdf-merge.js';
import { text, day, number } from './fields.js';
import { foldTr, resolveCustomerCode } from './normalize.js';

/** Bir iş emrine en çok bu kadar çizim; her biri en çok bu kadar bayt. */
export const MAX_DRAWINGS = 8;
export const MAX_DRAWING_BYTES = 20 * 1024 * 1024;
/** Urun seviyesinde: her tur icin en cok bu kadar dosya; etiket (Word) dosyasi en cok bu kadar bayt. */
export const MAX_PRODUCT_FILES = 8;
export const MAX_STICKER_BYTES = 10 * 1024 * 1024;
/** GK rapor numarasi basina en cok bu kadar kalite raporu PDF'i. */
export const MAX_GKK_FILES = 8;
const KIND_LABEL = Object.freeze({ cizim: 'teknik resim', etiket: 'etiket' });

const localMidnight = (ms) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };

export class Quality {
  /** @param {{planning: import('./planning.js').Planning, db: import('node:sqlite').DatabaseSync}} deps */
  constructor({ planning, db }) {
    this.planning = planning;
    this.db = new QualityDb(db);
    /** Birleştirilmiş çizim PDF'i önbelleği: iş emri → {key, buffer, pages} (en çok 16 iş emri). */
    this.mergeCache = new Map();
  }

  /* ================================================================== GKK rapor numaraları */

  /** Sıradaki GK numarası: bu yıl kullanılan en büyük sıra + 1 (ya da elle verilen taban). */
  gkkNext(now = Date.now()) {
    const year = new Date(now).getFullYear();
    const max = this.db.gkkMaxSeq(year);
    const floor = this.db.floor('gkk', year);
    const seq = Math.max(max, floor) + 1;
    return { year, seq, no: formatGkNo(year, seq), floor, max };
  }

  /**
   * Liste + arama. `erpMaterial` (iş emrinin hammadde kodu) ve/veya `stockCode` verilirse `matches` o iş emri için öne çıkan kayıtları
   * (tam / aynı ölçü işlem farklı / dövme ürün) sınıflı verir; ustalar numarayı oradan seçer.
   */
  listGkk({ q = '', erpMaterial = '', stockCode = '', limit = 300, offset = 0 } = {}, { now = Date.now() } = {}) {
    const rows = this.db.gkkSearch(q).sort((a, b) => compareMaterials(a.material, b.material) || b.year - a.year || b.seq - a.seq);
    const sliced = rows.slice(offset, offset + limit);
    // rapor numarasina (klasorden eslenmis) kalite raporu PDF'i var mi: satirin ustune basinca acilan rapor icin (gkk-folder.js)
    const counts = this.db.gkkFileCounts(sliced.map((r) => compactKey(r.reportNo)));
    // kalite kontrol onayi (EYS.FR.006, dijital) durumu: "onayli" kabul/sartli_kabul demektir (isApproved)
    const approvals = this.db.gkkApprovalStatusFor(sliced.map((r) => r.id));
    const items = sliced.map((r) => {
      const ap = approvals.get(r.id) ?? null;
      return {
        ...r, fileCount: counts.get(compactKey(r.reportNo)) ?? 0,
        approval: ap ? { partiSonucu: ap.partiSonucu, onaylayan: ap.onaylayan, approved: isApproved(ap.partiSonucu) } : null,
      };
    });
    let matches = [];
    if (erpMaterial !== '' || stockCode !== '') {
      matches = matchMaterials(this.db.gkkAll(), { erpMaterial: erpMaterial || null, stockCode: stockCode || null })
        .slice(0, 30).map(({ id, kind }) => ({ ...this.db.gkkGet(id), match: kind }));
    }
    return { total: rows.length, count: this.db.gkkCount(), items, matches, next: this.gkkNext(now) };
  }

  /**
   * İş emrine yazılı/yazılacak GKK numarasının listedeki durumu.
   *   known   : numara listede var mı (numara boşsa null)
   *   current : bu hammaddenin listedeki EN YENİ tam eşleşen numarası ("işlem farklı" olanlar önerilmez), yoksa null
   * @param {{reportNo?: string|null, erpMaterial?: string|null, stockCode?: string|null}} q
   */
  gkkCheck({ reportNo = null, erpMaterial = null, stockCode = null }) {
    const items = this.db.gkkAll();
    const hit = matchMaterials(items, { erpMaterial, stockCode }).find((m) => m.kind !== 'islemli');
    const raw = String(reportNo ?? '').trim();
    // kâğıttan "26-176" diye de yazılıyor
    const key = raw === '' ? null : compactKey((parseGkNo(raw) ?? parseGkNo(`GK${raw}`))?.no ?? raw);
    return {
      known: key === null ? null : items.some((g) => compactKey(g.reportNo) === key),
      current: hit ? items.find((g) => g.id === hit.id).reportNo : null,
    };
  }

  #gkkFields(input, { partial = false } = {}) {
    const out = {};
    const has = (k) => Object.hasOwn(input, k);
    if (!partial || has('material')) {
      const material = text(input.material, 'Hammadde cinsi', 80);
      if (!material) throw new PlanningError('Hammadde cinsi gerekli (ör. AA24 X 13 - PB3).');
      out.material = material.replace(/\s+/g, ' ');
    }
    if (has('reportNo') && String(input.reportNo ?? '').trim() !== '') {
      const no = parseGkNo(input.reportNo);
      if (!no) throw new PlanningError('Rapor numarası GK26.396 biçiminde olmalı (GK + yıl 2 hane + nokta + sıra).');
      out.reportNo = no.no; out.year = no.year; out.seq = no.seq;
    }
    if (has('producerDate')) out.producerDate = day(input.producerDate, 'Üretici rapor tarihi');
    if (has('note')) out.note = text(input.note, 'Açıklama', 200);
    if (has('sortNo')) out.sortNo = input.sortNo === null || input.sortNo === '' ? null : Number.isInteger(Number(input.sortNo)) && Number(input.sortNo) > 0 ? Number(input.sortNo) : (() => { throw new PlanningError('Sıra pozitif tam sayı olmalı.'); })();
    return out;
  }

  createGkk(input, { by = null, now = Date.now() } = {}) {
    const f = this.#gkkFields(input);
    if (!f.reportNo) { const nx = this.gkkNext(now); f.reportNo = nx.no; f.year = nx.year; f.seq = nx.seq; }
    if (this.db.gkkFind(compactKey(f.reportNo), compactKey(f.material))) {
      throw new PlanningError(`${f.reportNo} numarası bu hammadde için zaten kayıtlı.`, 409, 'duplicate');
    }
    const id = this.db.gkkInsert(f, { by, now });
    return this.db.gkkGet(id);
  }

  updateGkk(id, input, { by = null, now = Date.now() } = {}) {
    const cur = this.db.gkkGet(Number(id));
    if (!cur) throw new PlanningError('GKK kaydı bulunamadı.', 404);
    const f = this.#gkkFields(input, { partial: true });
    const next = { ...cur, ...f };
    const other = this.db.gkkFind(compactKey(next.reportNo), compactKey(next.material));
    if (other && other.id !== cur.id) throw new PlanningError(`${next.reportNo} numarası bu hammadde için zaten kayıtlı.`, 409, 'duplicate');
    this.db.gkkUpdate(cur.id, next, { by, now });
    return this.db.gkkGet(cur.id);
  }

  deleteGkk(id) {
    if (!this.db.gkkGet(Number(id))) throw new PlanningError('GKK kaydı bulunamadı.', 404);
    this.db.gkkDelete(Number(id));
    return { ok: true };
  }

  /** "En son verilen GK numarası" tabanı (listede kaydı olmayan, kâğıtta verilmiş numaralar için). */
  setGkkSequence(last) {
    const no = parseGkNo(last);
    if (!no) throw new PlanningError('Numara GK26.396 biçiminde olmalı.');
    const max = this.db.gkkMaxSeq(no.year);
    if (no.seq < max) throw new PlanningError(`Bu yıl için ${formatGkNo(no.year, max)} numarasına kadar zaten kayıt var.`, 409);
    this.db.raiseFloor('gkk', no.year, no.seq);
    return this.gkkNext(new Date(no.year, 5, 1).getTime());
  }

  /* ========================================= GKK kalite kontrol ONAYI (EYS.FR.006, dijital) */

  /**
   * Bir GKK kaydının hammaddesi için ÖNERİLEN kriter satırları: önce klasörden ÖĞRENİLMİŞ gerçek tolerans
   * (`gkk_learned_tolerance`, bkz. `gkk-folder.js` "Klasörden kalite raporu eşle…" — artık .xlsx EYS.FR.006
   * dosyalarını da tarar), yoksa EYS.TL.001 tablosundan hesaplanan (yalnız öneri, form HER ZAMAN elle
   * değiştirilebilir). Yeni bir onay formu açılırken ya da "çubuk/boru" seçimi değişince çağrılır.
   */
  suggestGkkApproval(id, boruCubuk = 'cubuk') {
    const g = this.db.gkkGet(Number(id));
    if (!g) throw new PlanningError('GKK kaydı bulunamadı.', 404);
    const bc = BORU_CUBUK.includes(boruCubuk) ? boruCubuk : 'cubuk';
    const shape = parseMaterial(g.material)?.shape ?? null;
    const learned = this.db.gkkLearnedToleranceGet(compactKey(g.material));
    return { shape, criteria: criteriaView(suggestCriteria(g.material, bc, learned), shape), learnedFrom: learned?.sourceFile ?? null };
  }

  /** Bir GKK kaydının kalite kontrol onayı (EYS.FR.006); hiç doldurulmadıysa `approval: null`. */
  getGkkApproval(id) {
    const g = this.db.gkkGet(Number(id));
    if (!g) throw new PlanningError('GKK kaydı bulunamadı.', 404);
    const a = this.db.gkkApprovalGet(Number(id));
    return { gkk: g, approval: a ? this.#gkkApprovalView(g, a) : null };
  }

  #gkkApprovalView(g, a) {
    const shape = parseMaterial(g.material)?.shape ?? null;
    return { ...a, criteria: criteriaView(a.criteria, shape), approved: isApproved(a.partiSonucu) };
  }

  #approvalFields(input) {
    const boruCubuk = String(input.boruCubuk ?? '').trim();
    if (!BORU_CUBUK.includes(boruCubuk)) throw new PlanningError('Çubuk ya da boru seçilmeli.');
    const partiSonucu = String(input.partiSonucu ?? '').trim();
    if (!PARTI_SONUC.includes(partiSonucu)) throw new PlanningError('Parti kontrol sonucu kabul/ret/şartlı kabul olmalı.');
    let criteria;
    try { criteria = normalizeCriteria(input.criteria); } catch (err) { throw new PlanningError(err.message); }
    const onaylayan = text(input.onaylayan, 'Onay (onaylayan)', 60);
    if (isApproved(partiSonucu) && !onaylayan) throw new PlanningError('Parti kontrol sonucu kabul ya da şartlı kabul ise onaylayan adı gerekli.');
    return {
      tedarikciAdi: text(input.tedarikciAdi, 'Tedarikçi adı', 80), urunKodu: text(input.urunKodu, 'Ürün kodu', 40),
      gelenMalzTakipNo: text(input.gelenMalzTakipNo, 'Gelen malz. takip no', 40),
      malzemeMiktari: text(input.malzemeMiktari, 'Malzeme miktarı', 40), istenenMalzemeCinsi: text(input.istenenMalzemeCinsi, 'İstenen malzeme cinsi', 60),
      gelenMalzemeCinsi: text(input.gelenMalzemeCinsi, 'Gelen malzeme cinsi', 60), boruCubuk, criteria,
      ornekMiktari: number(input.ornekMiktari, 'Örnek miktarı', { max: 100000, integer: true }),
      hataliUrunMiktari: number(input.hataliUrunMiktari, 'Hatalı ürün miktarı', { max: 100000, integer: true, allowZero: true }),
      partiSonucu, aciklama: text(input.aciklama, 'Açıklama', 300), kontrolEden: text(input.kontrolEden, 'Kontrol eden', 60), onaylayan,
    };
  }

  /** Onay formunu kaydeder ("Onayla"/"Onayı düzenle" aynı uç; bir GKK kaydının en çok bir onayı olur, üzerine yazılır). */
  saveGkkApproval(id, input, { by = null, now = Date.now() } = {}) {
    const g = this.db.gkkGet(Number(id));
    if (!g) throw new PlanningError('GKK kaydı bulunamadı.', 404);
    const f = this.#approvalFields(input);
    const a = this.db.gkkApprovalUpsert(Number(id), f, { by, now });
    if (isApproved(f.partiSonucu)) this.#stampGkkFiles(g.reportNo);
    return { gkk: g, approval: this.#gkkApprovalView(g, a) };
  }

  /**
   * Onaylanan (kabul/şartlı kabul) bir GKK kaydının YÜKLÜ kalite raporu PDF'lerine "Kontrol edildi" + GK numarasını
   * sayfa 1'in SOL ÜST köşesine damgalar (2026-12-04, kullanıcı isteği: "ilk sayfanın en üst kısmına ... imza
   * gibi ama sol üstte olacak en üst"). Yalnız HENÜZ damgalanmamış dosyalar işlenir (`gkk_files.stamped`) —
   * tekrar "Onayı düzenle" ile kaydetmek dosyayı İKİNCİ KEZ damgalamaz (üst üste binen metin birikmesin).
   * Damgalama BAŞARISIZ olsa bile (bozuk/özel bir PDF) onay kaydı etkilenmez — try/catch ile sessizce atlanır.
   */
  #stampGkkFiles(reportNo) {
    const key = compactKey(reportNo);
    for (const f of this.db.gkkFilesUnstamped(key)) {
      try {
        const orig = this.db.gkkFileGet(f.id);
        if (!orig) continue;
        const stamped = stampFirstPage(orig.data, ['Kontrol edildi', reportNo]);
        const sha = createHash('sha256').update(stamped).digest('hex');
        const pages = inspectPdf(stamped).pages;
        this.db.gkkFileReplaceContent(f.id, { sha, size: stamped.length, pages, data: stamped });
      } catch { /* damgalama başarısız olsa da onay kaydı etkilenmez; dosya bir sonraki onayda yeniden denenir */ }
    }
  }

  /* ========================================= GKK kalite raporu PDF'leri (GK rapor numarasina gore, klasorden) */

  /** Bir GK rapor numarasına (örn. "GK25.093") bağlı kalite raporu dosyaları. Sıfır dolgusuz ("GK25.10") da tolere edilir. */
  listGkkFiles(reportNo) {
    const no = parseGkNo(reportNo);
    return this.db.gkkFiles(compactKey(no ? no.no : reportNo)).map(({ sha, ...f }) => f);
  }

  /** Bir GKK kaydına bağlı (rapor numarasıyla AYNI) kalite raporu dosyaları — satırın üstüne basınca açılır. */
  filesOfGkk(id) {
    const g = this.db.gkkGet(Number(id));
    if (!g) throw new PlanningError('GKK kaydı bulunamadı.', 404);
    return this.listGkkFiles(g.reportNo);
  }

  /**
   * GK rapor numarasına kalite raporu (PDF) ekler. `reportNo` BELİRLİ BİR TESLİMATIN/raporun numarasıdır
   * (hammadde CİNSİ DEĞİL — 2026-11-19 düzeltmesi: önceden hammadde cinsine bağlanıyordu, ama gerçek klasörde
   * aynı hammaddenin FARKLI teslimatları/rapor numaraları FARKLI sertifika PDF'leri taşıyor, dosya adı da zaten
   * GK numarasıyla adlandırılmış). Aynı rapor numarasını paylaşan (birden çok hammaddeye yazılmış) GKK kayıtları
   * AYNI dosyaları görür. Geçerli, şifresiz, sayfası olan PDF olmalı; aynı içerik aynı rapora iki kez eklenmez.
   */
  addGkkFile(reportNo, { name, data, source = 'elle', relPath = null }, { by = null, now = Date.now() } = {}) {
    const no = parseGkNo(reportNo);
    if (!no) throw new PlanningError('Rapor numarası GK26.396 biçiminde olmalı.');
    const key = compactKey(no.no);
    if (!Buffer.isBuffer(data) || data.length === 0) throw new PlanningError('Dosya boş.');
    if (data.length > MAX_DRAWING_BYTES) throw new PlanningError(`PDF çok büyük (en fazla ${Math.round(MAX_DRAWING_BYTES / 1048576)} MB).`, 413);
    const have = this.db.gkkFiles(key);
    if (have.length >= MAX_GKK_FILES) throw new PlanningError(`Bir rapor numarasına en çok ${MAX_GKK_FILES} PDF eklenebilir.`, 409, 'too-many');
    let info;
    try { info = inspectPdf(data); } catch (err) {
      if (err instanceof PdfError) throw new PlanningError(`PDF kabul edilmedi: ${err.message}`, 422, 'bad-pdf');
      throw err;
    }
    const sha = createHash('sha256').update(data).digest('hex');
    if (have.some((d) => d.sha === sha)) throw new PlanningError('Bu PDF zaten ekli.', 409, 'duplicate');
    const clean = (String(name ?? '').split(/[\\/]/).pop() ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 120) || 'kalite-raporu.pdf';
    const id = this.db.addGkkFile(key, { name: clean, sha, size: data.length, pages: info.pages, data, source, relPath }, { by, now });
    return { id, name: clean, size: data.length, pages: info.pages, source };
  }

  /**
   * Doğrudan bir GKK kaydına (id) PDF ekler (elle yükleme, GKK ekranının "Düzenle" penceresinden) — kaydın GÜNCEL
   * rapor numarasını kendisi bulur. `filesOfGkk` gibi (ve `samples.addDrawing`/`measuringDevices.addFile` ile
   * AYNI "ekle, güncel listeyi döndür" desenle) o rapor numarasının TÜM dosyalarını döner.
   */
  addGkkFileToRecord(id, opts, meta) {
    const g = this.db.gkkGet(Number(id));
    if (!g) throw new PlanningError('GKK kaydı bulunamadı.', 404);
    this.addGkkFile(g.reportNo, opts, meta);
    return this.filesOfGkk(id);
  }

  removeGkkFile(id) {
    if (!this.db.deleteGkkFile(Number(id))) throw new PlanningError('Dosya bulunamadı.', 404);
  }

  /** İndirme/görüntüleme için: {name, data}. */
  gkkFileData(id) {
    const f = this.db.gkkFileGet(Number(id));
    if (!f) throw new PlanningError('Dosya bulunamadı.', 404);
    return f;
  }

  /* ============================================================= ilk onay raporu / numune takip */

  approvalNext(now = Date.now()) {
    const year = new Date(now).getFullYear();
    const max = this.db.approvalMaxSeq(year);
    const floor = this.db.floor('ilkonay', year);
    const seq = Math.max(max, floor) + 1;
    return { year, seq, code: formatApprovalCode(year, seq), floor, max };
  }

  listApprovals({ q = '', year = null, limit = 200, offset = 0 } = {}, { now = Date.now() } = {}) {
    // GERCEK HATA (2026-11-18, bu oturumda bulundu): items `#approvalView`'den GECMIYORDU, yani liste ekranindaki
    // ve basilan EYS.FR.013 formundaki "CNC NO" sutunu her satirda HER ZAMAN BOS cikiyordu (machine_id doluydu,
    // yalniz machineNumber() cagrilmiyordu). Duzeltildi: liste de ayrinti/olusturma ile AYNI goruntuyu kullanir.
    const r = this.db.approvalList({ q, year: year || null, limit, offset });
    return { ...r, items: r.items.map((a) => this.#approvalView(a)), next: this.approvalNext(now), years: this.db.approvalYears() };
  }

  /**
   * Yeni ilk onay kodu verir. `woNo` verilirse ürün, GK kodu, tezgah iş emrinden gelir ve iş emrinin "ilk onay rapor no" alanı yazılır
   * (usta tezgah başında bunu yapar). Aynı iş emrine daha önce kod verilmişse 409 `exists` (ürün değişimi vb. için `again: true` ile yeniden alınır).
   * `woNo` yoksa (yönetici, elle) ürün kodu gerekir.
   */
  createApproval(input, { by = null, now = Date.now() } = {}) {
    const woNo = text(input.woNo, 'İş emri no', 20);
    let w = null;
    if (woNo) {
      w = this.planning.db.getWorkOrder(woNo);
      if (!w) throw new PlanningError(`İş emri bulunamadı: ${woNo}`, 404);
      if (w.status === 'iptal') throw new PlanningError('İptal edilmiş iş emri için ilk onay alınamaz.', 409, 'cancelled');
      const existing = this.db.approvalsOfWo(w.no);
      if (existing.length > 0 && input.again !== true) {
        throw new PlanningError(`Bu iş emri için zaten ilk onay kodu verilmiş: ${existing.map((x) => x.code).join(', ')}. Yeni bir kod gerekiyorsa onaylayın.`, 409, 'exists');
      }
    }
    const stockCode = text(input.stockCode, 'Ürün kodu', 40) ?? w?.stockCode ?? null;
    if (!stockCode) throw new PlanningError('Ürün kodu gerekli.');
    const gk = text(input.gkCode, 'GK kodu', 40);
    const gkCode = gk ? (parseGkNo(gk)?.no ?? gk) : (w?.gkkReportNo ? (parseGkNo(w.gkkReportNo)?.no ?? w.gkkReportNo) : null);
    const operator = text(input.person ?? input.operator, 'Operatör', 60);
    const approvedOn = day(input.approvedOn, 'Tarih') ?? localMidnight(now);
    const machineId = text(input.machineId, 'Tezgah', 20) ?? w?.machineId ?? null;
    const nx = this.approvalNext(now);
    const id = this.db.approvalInsert({ code: nx.code, year: nx.year, seq: nx.seq, stockCode, gkCode, woNo: w?.no ?? null, approvedOn, operator, machineId, note: text(input.note, 'Not', 200) }, { by, now });
    if (w) {
      try {
        this.planning.updateWorkOrder(w.no, { firstApprovalNo: nx.code }, { by, now });
      } catch (err) {
        this.db.approvalDelete(id); // iş emri yazılamadıysa numara boşa gitmesin
        throw err;
      }
    }
    return this.#approvalView(this.db.approvalGet(id));
  }

  /**
   * `cncNo` gibi `customerCode` da SAKLANMAZ, her okumada TAZE hesaplanır (kart/kasadaki "GKK rapor no" ve
   * "İlk onay no" alanlarıyla AYNI ilke — bkz. CLAUDE.md §6: donmuş bir anlık görüntü değil, iş emrinin/ürün
   * kartının O ANKİ değeri): iş emri bağlıysa `w.customerCode` (zaten `resolveCustomerCode` ile çözülmüş),
   * yoksa (elle kayıt, ürün kodu var) ürün kartından aynı şekilde çözülür. "İlk onay etiketi" (A5 yapışkan
   * etiket, dashboard/planning-approvals.js `approvalLabelHtml`) bu alanı kullanır.
   */
  #approvalView(a) {
    if (!a) return a;
    const w = a.woNo ? this.planning.db.getWorkOrder(a.woNo) : null;
    const product = !w && a.stockCode ? this.planning.db.getProduct(foldTr(a.stockCode)) : null;
    const customerCode = w ? w.customerCode : product ? resolveCustomerCode(product.customerCode, product.name) : null;
    return { ...a, cncNo: machineNumber(a.machineId), customerCode };
  }

  updateApproval(id, input, { by = null, now = Date.now() } = {}) {
    const cur = this.db.approvalGet(Number(id));
    if (!cur) throw new PlanningError('İlk onay kaydı bulunamadı.', 404);
    const has = (k) => Object.hasOwn(input, k);
    const next = { ...cur };
    if (has('stockCode')) next.stockCode = text(input.stockCode, 'Ürün kodu', 40);
    if (has('gkCode')) { const g = text(input.gkCode, 'GK kodu', 40); next.gkCode = g ? (parseGkNo(g)?.no ?? g) : null; }
    if (has('woNo')) next.woNo = text(input.woNo, 'İş emri no', 20);
    if (has('approvedOn')) next.approvedOn = day(input.approvedOn, 'Tarih');
    if (has('operator')) next.operator = text(input.operator, 'Operatör', 60);
    if (has('machineId')) next.machineId = text(input.machineId, 'Tezgah', 20);
    if (has('note')) next.note = text(input.note, 'Not', 200);
    this.db.approvalUpdate(cur.id, next, { by, now });
    return this.#approvalView(this.db.approvalGet(cur.id));
  }

  deleteApproval(id, { by = null, now = Date.now() } = {}) {
    const cur = this.db.approvalGet(Number(id));
    if (!cur) throw new PlanningError('İlk onay kaydı bulunamadı.', 404);
    this.db.approvalDelete(cur.id);
    // iş emrinde hâlâ bu kod yazılıysa boşalt (bağlantısız numara kalmasın)
    const w = cur.woNo ? this.planning.db.getWorkOrder(cur.woNo) : null;
    if (w && w.firstApprovalNo === cur.code && w.status !== 'iptal') this.planning.updateWorkOrder(w.no, { firstApprovalNo: null }, { by, now });
    return { ok: true };
  }

  setApprovalSequence(last) {
    const c = parseApprovalCode(last);
    if (!c) throw new PlanningError('Kod İ26-1281 biçiminde olmalı.');
    const max = this.db.approvalMaxSeq(c.year);
    if (c.seq < max) throw new PlanningError(`Bu yıl için ${formatApprovalCode(c.year, max)} koduna kadar zaten kayıt var.`, 409);
    this.db.raiseFloor('ilkonay', c.year, c.seq);
    return this.approvalNext(new Date(c.year, 5, 1).getTime());
  }

  /** Bir iş emrine verilmiş ilk onay kayıtları (iş emri ayrıntısında gösterilir). */
  approvalsOfWo(woNo) {
    return this.db.approvalsOfWo(woNo).map((a) => this.#approvalView(a));
  }

  /* ======================================================================== CSV içeri alma */

  /** FR.011 sayfası (GKK rapor numaraları). @returns {object} içeri alma sonucu */
  importGkk(parsed, { warn, now = Date.now(), by = null }) {
    const { records, freeNumbers, skipped } = readGkkSheet(parsed, warn);
    const tally = { added: 0, updated: 0, unchanged: 0 };
    const changes = { added: [], updated: [] }; // ne degisti: en fazla 40'ar kayit (toplamlar tally'de)
    const note = (kind, item) => { if (changes[kind].length < 40) changes[kind].push(item); };
    this.planning.db.tx(() => {
      for (const r of records) {
        const cur = this.db.gkkFind(compactKey(r.reportNo), compactKey(r.material));
        if (!cur) {
          this.db.gkkInsert({ reportNo: r.reportNo, year: r.year, seq: r.seq, material: r.material, producerDate: r.producerDate, note: r.note, sortNo: r.sortNo }, { by, now });
          tally.added += 1;
          note('added', { reportNo: r.reportNo, material: r.material });
          continue;
        }
        // dosyadaki dolu değerler güncellenir; dosyada boş olan mevcut değeri silmez
        const next = { ...cur, producerDate: r.producerDate ?? cur.producerDate, note: r.note ?? cur.note, sortNo: r.sortNo ?? cur.sortNo };
        const changed = next.producerDate !== cur.producerDate || next.note !== cur.note || next.sortNo !== cur.sortNo;
        if (changed) { this.db.gkkUpdate(cur.id, next, { by, now }); tally.updated += 1; note('updated', { reportNo: r.reportNo, material: r.material }); } else tally.unchanged += 1;
      }
    });
    return { totalRows: records.length, skipped, freeNumbers, ...tally, changes, next: this.gkkNext(now) };
  }

  /** FR.013 sayfası (ilk onay listesi). */
  importApprovals(parsed, { warn, now = Date.now(), by = null }) {
    const { records, firstBlank, skipped } = readApprovalSheet(parsed, warn);
    const tally = { added: 0, updated: 0, unchanged: 0 };
    const changes = { added: [], updated: [] };
    const note = (kind, item) => { if (changes[kind].length < 40) changes[kind].push(item); };
    const maxFilled = new Map();
    this.planning.db.tx(() => {
      for (const r of records) {
        maxFilled.set(r.year, Math.max(maxFilled.get(r.year) ?? 0, r.seq));
        const cur = this.db.approvalByCode(r.code);
        if (!cur) { this.db.approvalInsert(r, { by, now }); tally.added += 1; note('added', { code: r.code, stockCode: r.stockCode ?? null }); continue; }
        const next = {
          ...cur, stockCode: r.stockCode ?? cur.stockCode, gkCode: r.gkCode ?? cur.gkCode, woNo: r.woNo ?? cur.woNo, approvedOn: r.approvedOn ?? cur.approvedOn,
          operator: r.operator ?? cur.operator, machineId: r.machineId ?? cur.machineId,
        };
        const same = ['stockCode', 'gkCode', 'woNo', 'approvedOn', 'operator', 'machineId'].every((k) => (next[k] ?? null) === (cur[k] ?? null));
        if (same) tally.unchanged += 1; else { this.db.approvalUpdate(cur.id, next, { by, now }); tally.updated += 1; note('updated', { code: r.code, stockCode: next.stockCode ?? null }); }
      }
      // sıradaki numara: kullanılmış en büyük kod ile önceden basılmış ilk BOŞ kodun bir öncesi
      const years = new Set([...maxFilled.keys(), ...firstBlank.keys()]);
      for (const y of years) this.db.raiseFloor('ilkonay', y, Math.max(maxFilled.get(y) ?? 0, (firstBlank.get(y) ?? 1) - 1));
    });
    return { totalRows: records.length, skipped, ...tally, changes, next: this.approvalNext(now) };
  }

  /* =============================================================== teknik resimler (PDF) */

  listDrawings(woNo) {
    return this.db.drawingsOfWo(woNo).map(({ sha, ...d }) => d);
  }

  /**
   * İş emrine PDF ekler (yalnız yönetici). Geçerli, şifresiz, sayfası olan PDF olmalı; aynı dosya aynı iş emrine ikinci kez eklenmez.
   * @param {string} woNo @param {{name?: string, data: Buffer}} file
   */
  addDrawing(woNo, { name, data }, { by = null, now = Date.now() } = {}) {
    const w = this.planning.db.getWorkOrder(woNo);
    if (!w) throw new PlanningError(`İş emri bulunamadı: ${woNo}`, 404);
    if (w.status === 'iptal') throw new PlanningError('İptal edilmiş iş emrine çizim eklenemez.', 409, 'cancelled');
    if (!Buffer.isBuffer(data) || data.length === 0) throw new PlanningError('Dosya boş.');
    if (data.length > MAX_DRAWING_BYTES) throw new PlanningError(`PDF çok büyük (en fazla ${Math.round(MAX_DRAWING_BYTES / 1048576)} MB).`, 413);
    const have = this.db.drawingsOfWo(w.no);
    if (have.length >= MAX_DRAWINGS) throw new PlanningError(`Bir iş emrine en çok ${MAX_DRAWINGS} PDF eklenebilir.`, 409, 'too-many');
    let info;
    try { info = inspectPdf(data); } catch (err) {
      if (err instanceof PdfError) throw new PlanningError(`PDF kabul edilmedi: ${err.message}`, 422, 'bad-pdf');
      throw err;
    }
    const sha = createHash('sha256').update(data).digest('hex');
    if (have.some((d) => d.sha === sha)) throw new PlanningError('Bu PDF zaten ekli.', 409, 'duplicate');
    const clean = (String(name ?? '').split(/[\\/]/).pop() ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 120) || `${w.stockCode}-resim.pdf`;
    this.db.addDrawing(w.no, { name: clean, sha, size: data.length, pages: info.pages, data }, { by, now });
    this.planning.db.addWorkOrderEvent(w.no, 'cizim-eklendi', `${clean} (${info.pages} sayfa, ${Math.round(data.length / 1024)} KB)`, { by, now });
    return this.listDrawings(w.no);
  }

  deleteDrawing(woNo, id, { by = null, now = Date.now() } = {}) {
    const d = this.db.drawingGet(Number(id));
    if (!d || d.woNo !== woNo) throw new PlanningError('Çizim bulunamadı.', 404);
    this.db.deleteDrawing(d.id);
    this.planning.db.addWorkOrderEvent(woNo, 'cizim-silindi', d.name, { by, now });
    return this.listDrawings(woNo);
  }

  /**
   * Yeni iş emrine çizimleri bağlar (dosya kopyalanmaz): ürünün KENDİ teknik resimleri (ürün kartı / klasörden eşlenen) varsa onlar, yoksa aynı ürünün
   * en son çizimli iş emrinin çizimleri.
   */
  inheritDrawings(newNo, codeKey, { by = null, now = Date.now() } = {}) {
    const own = this.db.productFiles(codeKey, 'cizim').map(({ name, sha }) => ({ name, sha }));
    for (const d of own.length > 0 ? own : this.db.drawingsOfLatestOrderOf(codeKey, newNo)) this.db.linkDrawing(newNo, d, { by, now });
  }

  /* ===================================================== urun dosyalari (teknik resim PDF + etiket Word) */

  /** Ürün kartındaki AKTİF (güncel) dosyalar (içerik olmadan). @returns {{id: number, kind: string, name: string, size: number, pages: number, source: string, addedAt: number}[]} */
  listProductFiles(codeKey) {
    return this.db.productFiles(codeKey).map(({ sha, ...f }) => f);
  }

  /**
   * Ürünün ARŞİVLENMİŞ (bir önceki revizyon) dosyaları — klasörden güncellenirken SİLİNMEYİP buraya taşınan
   * tek nesil geçmiş (2026-12-09, kullanıcı isteği: "yeni resmi yükleyince eskiyi silmesin, bir öncekine de
   * bakabilsinler"). @param {string} codeKey @param {'cizim'|'etiket'|null} [kind]
   */
  listArchivedProductFiles(codeKey, kind = null) {
    return this.db.archivedProductFiles(codeKey, kind).map(({ sha, ...f }) => f);
  }

  /**
   * Bir dosyayı SİLMEDEN "önceki revizyon" yapar (içerik/indirme ucu aynı kalır, yalnız aktif listeden/dosya
   * sayısından düşer). Aynı ürün+tür için en fazla 1 nesil arşiv tutulur: çağıran, YENİ arşivlemeden önce
   * `purgeArchivedProductFiles` ile eskisini temizlemeli (bkz. doc-folder.js#match).
   */
  archiveProductFile(id, { now = Date.now() } = {}) {
    if (!this.db.archiveProductFile(Number(id), now)) throw new PlanningError('Dosya bulunamadı.', 404);
  }

  /** Bir ürün+türün ÖNCEDEN arşivlenmiş dosyasını/dosyalarını TAMAMEN siler (yalnız 1 nesil geçmiş tutmak için). */
  purgeArchivedProductFiles(codeKey, kind) {
    for (const f of this.db.archivedProductFiles(codeKey, kind)) this.removeProductFile(f.id);
  }

  /**
   * Ürüne teknik resim (PDF) ya da etiket (Word .docx / .doc ya da PDF) ekler. Teknik resim PDF'i geçerli ve şifresiz olmalı; etiket dosyası ZIP (.docx), OLE (.doc) ya da PDF imzalı olmalı.
   * Aynı içerik aynı ürüne iki kez eklenmez. @param {string} codeKey @param {'cizim'|'etiket'} kind
   * @param {{name: string, data: Buffer, source?: 'klasor'|'elle', relPath?: string|null}} file
   */
  addProductFile(codeKey, kind, { name, data, source = 'elle', relPath = null }, { by = null, now = Date.now() } = {}) {
    if (kind !== 'cizim' && kind !== 'etiket') throw new PlanningError('Dosya türü cizim ya da etiket olmalı.');
    if (!this.planning.db.getProduct(codeKey)) throw new PlanningError('Ürün kartı bulunamadı.', 404);
    if (!Buffer.isBuffer(data) || data.length === 0) throw new PlanningError('Dosya boş.');
    const have = this.db.productFiles(codeKey, kind);
    if (have.length >= MAX_PRODUCT_FILES) throw new PlanningError(`Bir ürüne en çok ${MAX_PRODUCT_FILES} ${KIND_LABEL[kind]} dosyası eklenebilir.`, 409, 'too-many');
    let pages = 0;
    if (kind === 'cizim') {
      if (data.length > MAX_DRAWING_BYTES) throw new PlanningError(`PDF çok büyük (en fazla ${Math.round(MAX_DRAWING_BYTES / 1048576)} MB).`, 413);
      try { pages = inspectPdf(data).pages; } catch (err) {
        if (err instanceof PdfError) throw new PlanningError(`PDF kabul edilmedi: ${err.message}`, 422, 'bad-pdf');
        throw err;
      }
    } else {
      if (data.length > MAX_STICKER_BYTES) throw new PlanningError(`Etiket dosyası çok büyük (en fazla ${Math.round(MAX_STICKER_BYTES / 1048576)} MB).`, 413);
      const zip = data[0] === 0x50 && data[1] === 0x4b; // .docx
      const ole = data[0] === 0xd0 && data[1] === 0xcf && data[2] === 0x11 && data[3] === 0xe0; // .doc
      const pdf = data.subarray(0, 5).toString('latin1') === '%PDF-';
      if (!zip && !ole && !pdf) throw new PlanningError('Etiket dosyası bir Word belgesi (.docx / .doc) ya da PDF değil.', 422, 'bad-doc');
    }
    const sha = createHash('sha256').update(data).digest('hex');
    if (have.some((d) => d.sha === sha)) throw new PlanningError('Bu dosya bu ürüne zaten ekli.', 409, 'duplicate');
    const clean = (String(name ?? '').split(/[\\/]/).pop() ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 120) || (kind === 'cizim' ? 'resim.pdf' : 'etiket.docx');
    const id = this.db.addProductFile(codeKey, kind, { name: clean, sha, size: data.length, pages, data, source, relPath }, { by, now });
    return { id, kind, name: clean, size: data.length, pages, source };
  }

  removeProductFile(id) {
    if (!this.db.deleteProductFile(Number(id))) throw new PlanningError('Dosya bulunamadı.', 404);
  }

  /** İndirme için: {name, kind, data}. */
  productFileData(id) {
    const f = this.db.productFileGet(Number(id));
    if (!f) throw new PlanningError('Dosya bulunamadı.', 404);
    return f;
  }

  /**
   * Ürüne yeni bağlanan teknik resimleri, aynı ürünün HENÜZ BİTMEMİŞ (planlandı / üretimde) ve resimsiz iş emirlerine de bağlar (form açılınca arka sayfada çıksın).
   * @returns {number} resim bağlanan iş emri sayısı
   */
  applyProductDrawingsToOpenOrders(codeKey, { by = null, now = Date.now() } = {}) {
    const files = this.db.productFiles(codeKey, 'cizim');
    if (files.length === 0) return 0;
    const orders = this.db.openOrdersWithoutDrawings(codeKey);
    for (const no of orders) {
      for (const f of files) this.db.linkDrawing(no, { name: f.name, sha: f.sha }, { by, now });
      this.planning.db.addWorkOrderEvent(no, 'cizim-eklendi', `${files.length} teknik resim ürün kartından bağlandı`, { by, now });
    }
    return orders.length;
  }

  /**
   * İş emrinin tüm çizimleri TEK PDF'te (formun arka sayfası). Çizim yoksa null. Birleştirme pahalı olabildiği için dosya kümesine göre önbelleğe alınır.
   * @returns {{buffer: Buffer, pages: number, count: number}|null}
   */
  mergedDrawings(woNo) {
    const list = this.db.drawingsOfWo(woNo);
    if (list.length === 0) return null;
    const key = list.map((d) => d.sha).join('+');
    const hit = this.mergeCache.get(woNo);
    if (hit?.key === key) return hit.value;
    const buffers = this.db.drawingBuffersOfWo(woNo);
    let buffer;
    try { buffer = mergePdfs(buffers); } catch (err) {
      if (err instanceof PdfError) throw new PlanningError(`Çizimler birleştirilemedi: ${err.message}`, 422, 'merge-failed');
      throw err;
    }
    const value = { buffer, pages: list.reduce((s, d) => s + d.pages, 0), count: list.length };
    this.mergeCache.delete(woNo);
    this.mergeCache.set(woNo, { key, value });
    if (this.mergeCache.size > 16) this.mergeCache.delete(this.mergeCache.keys().next().value);
    return value;
  }
}
