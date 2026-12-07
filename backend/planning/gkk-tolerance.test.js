/**
 * GKK kalite kontrol ONAYI (EYS.FR.006, dijital) SAF yardımcıları: EYS.TL.001 tolerans tablosu, kriter önerisi,
 * ölçü değerlendirmesi, kriter tablosu doğrulaması. Gerçek kullanıcının verdiği 3 örnek rapora göre (YUV18-PB2
 * çubuk, AA24-PB3 çubuk, 8 KÖŞE 46x27-602N boru) kalibre edilmiştir.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sizeBracket, suggestTolerance, outerLabel, criteriaName, criteriaKind, suggestCriteria, evaluateFound,
  normalizeCriteria, criteriaView, isApproved, CRITERIA_COUNT, parseToleransText, parseGkkReportSheet,
} from './gkk-tolerance.js';

test('sizeBracket: EYS.TL.001 ölçü aralıkları', () => {
  assert.equal(sizeBracket(6), null, '6 dahil değil (>6)');
  assert.equal(sizeBracket(6.1), 'kucuk');
  assert.equal(sizeBracket(30), 'kucuk');
  assert.equal(sizeBracket(30.1), 'buyuk');
  assert.equal(sizeBracket(120), 'buyuk');
  assert.equal(sizeBracket(120.1), null, 'aralık dışı');
  assert.equal(sizeBracket(NaN), null);
});

test('suggestTolerance: EYS.TL.001 çizelgesi — gerçek örnek raporlarla uyumlu', () => {
  // YUV18-PB2 (yuvarlak, çubuk, 18mm, kucuk): gerçek raporda ±0,2 kullanılmıştı.
  assert.deepEqual(suggestTolerance('YUV', 18, 'cubuk'), { outer: { lower: -0.2, upper: 0.2 }, inner: null });
  // AA24-PB3 (altıköşe, çubuk, 24mm, kucuk): gerçek raporda "+0 -0,2" kullanılmıştı.
  assert.deepEqual(suggestTolerance('AA', 24, 'cubuk'), { outer: { lower: -0.2, upper: 0 }, inner: null });
  // 8 KÖŞE 46x27-602N (sekizköşe, boru, dış 46mm buyuk): gerçek raporun İÇ ÇAP toleransı (±0,3) tabloyla TAM örtüştü
  // (dış tolerans o raporda tedarikçiye özel ±0,5'ti — talimatın kendi istisnası, bu yüzden burada SUGGEST edilen
  // "+0 -0,3" ile karşılaştırılmaz; yalnız tablo değerinin kendisi doğrulanır).
  assert.deepEqual(suggestTolerance('SK', 46, 'boru'), { outer: { lower: -0.3, upper: 0 }, inner: { lower: -0.3, upper: 0.3 } });
  // Yuvarlak boru, büyük aralık: dış ±0,3, iç ±0,3 (ikisi de simetrik).
  assert.deepEqual(suggestTolerance('YUV', 46, 'boru'), { outer: { lower: -0.3, upper: 0.3 }, inner: { lower: -0.3, upper: 0.3 } });
  // Aralık dışı ölçü: dış öneri yok.
  assert.equal(suggestTolerance('YUV', 150, 'cubuk').outer, null);
});

test('outerLabel / criteriaName / criteriaKind: satır 1 artık HER ŞEKİLDE "Dış Çap Ölçüsü" (2026-12-04 düzeltmesi)', () => {
  assert.equal(outerLabel('YUV'), 'Dış Çap Ölçüsü');
  assert.equal(outerLabel('AA'), 'Dış Çap Ölçüsü');
  assert.equal(outerLabel('SK'), 'Dış Çap Ölçüsü');
  assert.equal(outerLabel(null), 'Dış Çap Ölçüsü', 'şekil tanınmasa da sabit');
  assert.equal(criteriaName(1, 'YUV'), 'Dış Çap Ölçüsü');
  assert.equal(criteriaName(1, 'AA'), 'Dış Çap Ölçüsü');
  assert.equal(criteriaName(2, null), 'İç Çap');
  assert.equal(criteriaName(5, 'YUV'), 'Sertifika Kontrolü');
  assert.deepEqual([1, 2, 3, 4, 5].map(criteriaKind), ['olcu', 'olcu', 'nitel', 'nitel', 'nitel']);
});

test('suggestCriteria: hammadde cinsinden 5 sabit satır, yalnız 1-2 dolu', () => {
  const cubuk = suggestCriteria('YUV18 - PB2', 'cubuk');
  assert.equal(cubuk.length, CRITERIA_COUNT);
  assert.deepEqual(cubuk[0], { no: 1, nominal: 18, toleransAlt: -0.2, toleransUst: 0.2 });
  assert.deepEqual(cubuk[1], { no: 2, nominal: null, toleransAlt: null, toleransUst: null }, 'çubukta iç çap yok');
  for (const r of cubuk.slice(2)) assert.deepEqual(r, { no: r.no, nominal: null, toleransAlt: null, toleransUst: null });

  const boru = suggestCriteria('8 KÖŞE 46 X 27 - 602N', 'boru');
  assert.deepEqual(boru[0], { no: 1, nominal: 46, toleransAlt: -0.3, toleransUst: 0 });
  assert.deepEqual(boru[1], { no: 2, nominal: 27, toleransAlt: -0.3, toleransUst: 0.3 }, 'boruda iç çap = ikinci ölçü');

  // tanınmayan hammadde metni (ör. dövme ürün satırı): hiçbir satır doldurulmaz, patlamaz
  const bilinmeyen = suggestCriteria('ST014.013 - 900000185', 'cubuk');
  assert.deepEqual(bilinmeyen[0], { no: 1, nominal: null, toleransAlt: null, toleransUst: null });
});

test('evaluateFound: EN DÜŞÜK/EN YÜKSEK ikisi de aralıkta mı', () => {
  assert.equal(evaluateFound(18, -0.2, 0.2, 17.88, 17.9), 'ok', 'gerçek YUV18 örneği: 17,88-17,90 aralıkta');
  assert.equal(evaluateFound(18, -0.2, 0.2, 17.7, 17.9), 'dusuk');
  assert.equal(evaluateFound(18, -0.2, 0.2, 17.95, 18.3), 'yuksek');
  assert.equal(evaluateFound(null, -0.2, 0.2, 17.9, 17.9), null, 'nominal yoksa (N/A satır) değerlendirilemez');
  assert.equal(evaluateFound(18, -0.2, 0.2, null, null), null, 'hiç ölçüm girilmemiş');
  assert.equal(evaluateFound(18, -0.2, 0.2, 17.9, null), 'ok', 'yalnız bir uç girilmiş, o aralıkta');
});

test('normalizeCriteria: doğru 5 satırı kabul eder, ölçü/mantık hatalarını reddeder', () => {
  const rows = [1, 2, 3, 4, 5].map((no) => ({ no, nominal: no <= 2 ? 10 : null, toleransAlt: no <= 2 ? -0.2 : null, toleransUst: no <= 2 ? 0.2 : null, bulunanMin: no <= 2 ? 9.9 : null, bulunanMax: no <= 2 ? 10.1 : null, manuelSonuc: no > 2 ? 'ok' : null, olcumCihazi: 'Kumpas', aciklama: '' }));
  const out = normalizeCriteria(rows);
  assert.equal(out.length, 5);
  assert.equal(out[0].nominal, 10);
  assert.equal(out[2].bulunanMin, null, 'nitel satırda bulunan alanları yok sayılır');
  assert.equal(out[2].manuelSonuc, 'ok');

  assert.throws(() => normalizeCriteria([{ no: 1 }]), /5 satır olmalı/);
  assert.throws(() => normalizeCriteria(rows.map((r) => (r.no === 1 ? { ...r, toleransAlt: 1, toleransUst: 0 } : r))), /alt tolerans üst toleranstan büyük olamaz/);
  assert.throws(() => normalizeCriteria(rows.map((r) => (r.no === 1 ? { ...r, bulunanMin: 20, bulunanMax: 5 } : r))), /en düşük en yüksekten büyük olamaz/);
  assert.throws(() => normalizeCriteria(rows.map((r) => (r.no === 1 ? { ...r, nominal: 'abc' } : r))), /sayı olmalı/);
  assert.equal(normalizeCriteria(rows.map((r) => (r.no === 3 ? { ...r, manuelSonuc: 'bosver' } : r)))[2].manuelSonuc, null, 'geçersiz manuel sonuç sessizce null');
});

test('criteriaView: ad/tür/sonuç eklenir, veritabanında saklanmaz (her okumada şekle göre TAZE)', () => {
  const rows = [
    { no: 1, nominal: 18, toleransAlt: -0.2, toleransUst: 0.2, bulunanMin: 17.9, bulunanMax: 17.95, manuelSonuc: null, olcumCihazi: 'Kumpas', aciklama: null },
    { no: 2, nominal: null, toleransAlt: null, toleransUst: null, bulunanMin: null, bulunanMax: null, manuelSonuc: null, olcumCihazi: null, aciklama: null },
    { no: 3, nominal: null, toleransAlt: null, toleransUst: null, bulunanMin: null, bulunanMax: null, manuelSonuc: 'ok', olcumCihazi: null, aciklama: null },
    { no: 4, nominal: null, toleransAlt: null, toleransUst: null, bulunanMin: null, bulunanMax: null, manuelSonuc: null, olcumCihazi: null, aciklama: null },
    { no: 5, nominal: null, toleransAlt: null, toleransUst: null, bulunanMin: null, bulunanMax: null, manuelSonuc: null, olcumCihazi: null, aciklama: null },
  ];
  const v = criteriaView(rows, 'YUV');
  assert.equal(v[0].name, 'Dış Çap Ölçüsü');
  assert.equal(v[0].kind, 'olcu');
  assert.equal(v[0].sonuc, 'ok');
  assert.equal(v[1].sonuc, null, 'N/A satır');
  assert.equal(v[2].sonuc, 'ok', 'nitel satır: manuelSonuc aynen yansır');
  const vAA = criteriaView(rows, 'AA');
  assert.equal(vAA[0].name, 'Dış Çap Ölçüsü', 'şekil değişse de ad artık sabit');
});

test('isApproved: kabul ya da şartlı kabul onaylı sayılır, ret sayılmaz', () => {
  assert.equal(isApproved('kabul'), true);
  assert.equal(isApproved('sartli_kabul'), true);
  assert.equal(isApproved('ret'), false);
  assert.equal(isApproved(null), false);
});

test('parseToleransText: gerçek EYS.FR.006 dosyalarında görülen biçimler', () => {
  assert.deepEqual(parseToleransText('±0,2'), { lower: -0.2, upper: 0.2 }, 'simetrik');
  assert.deepEqual(parseToleransText('± 0.5'), { lower: -0.5, upper: 0.5 }, 'nokta ondalık + boşluklu');
  assert.deepEqual(parseToleransText('+0  -0,3'), { lower: -0.3, upper: 0 }, 'tek yönlü, boşluklu, sıra +/-');
  assert.deepEqual(parseToleransText('-0,3 +0'), { lower: -0.3, upper: 0 }, 'sıra -/+ aynı sonucu verir');
  assert.deepEqual(parseToleransText('+0-0,3'), { lower: -0.3, upper: 0 }, 'bitişik (boşluksuz)');
  assert.deepEqual(parseToleransText(''), { lower: null, upper: null }, 'boş → tolerans girilmemiş');
  assert.deepEqual(parseToleransText('--'), { lower: null, upper: null }, 'kâğıt formun "boş" işareti');
  assert.deepEqual(parseToleransText('bilinmeyen'), { lower: null, upper: null }, 'tanınmayan biçim → tahmin edilmez');
});

test('parseGkkReportSheet: KONTROL KRİTERLERİ tablosundan 1. ve 2. satırın gerçek değeri çıkarılır', () => {
  const rows = [
    ['GİRİŞ KALİTE KONTROL RAPORU'],
    [],
    ['KONTROL KRİTERLERİ'],
    ['NO', 'KRİTER', '', 'İSTENEN DEĞER', 'İSTENEN TOLERANS', 'EN DÜŞÜK', 'EN YÜKSEK', 'CİHAZ', 'SONUÇ', 'AÇIKLAMA'],
    ['1', 'Dış Çap Ölçüsü', '', '18', '±0,5', '17,6', '17,9', 'Kumpas', 'OK', ''],
    ['2', 'İç Çap', '', '', '--', '', '', '', '', ''],
  ];
  const out = parseGkkReportSheet(rows);
  assert.deepEqual(out, { outer: { nominal: 18, lower: -0.5, upper: 0.5 }, inner: null }, 'tedarikçiye özel ±0,5 — talimat tablosundaki +0/-0,3 DEĞİL; iç çap tamamen boş → null');
  assert.equal(parseGkkReportSheet([['başka bir form']]), null, 'çapa satırı yoksa null');
  assert.equal(parseGkkReportSheet(null), null, 'geçersiz girdi patlamaz');
});

test('suggestCriteria: klasörden öğrenilmiş tolerans, EYS.TL.001 tablosundan ÖNCELİKLİDİR (nominal dokunulmaz)', () => {
  // EYS.TL.001 tablosu YUV18-cubuk için ±0,2 öneriyordu; öğrenilmiş gerçek tolerans ±0,5 ise form bunu gösterir.
  const learned = { outer: { lower: -0.5, upper: 0.5 }, inner: null };
  const rows = suggestCriteria('YUV18 - PB2', 'cubuk', learned);
  assert.deepEqual(rows[0], { no: 1, nominal: 18, toleransAlt: -0.5, toleransUst: 0.5 }, 'nominal (18) hammadde metninden, tolerans öğrenilenden');
  // ogrenilmis veri YOKSA (null) davranis eskisi gibi: tablo degeri kullanilir.
  assert.deepEqual(suggestCriteria('YUV18 - PB2', 'cubuk', null)[0], { no: 1, nominal: 18, toleransAlt: -0.2, toleransUst: 0.2 });
  // ogrenilmis inner, yalniz boru secilince uygulanir (cubukta hic kullanilmaz, cubuga has kural bozulmaz).
  const learnedBoth = { outer: { lower: -0.5, upper: 0.5 }, inner: { lower: -0.4, upper: 0.4 } };
  const boru = suggestCriteria('8 KÖŞE 46 X 27 - 602N', 'boru', learnedBoth);
  assert.deepEqual([boru[0].toleransAlt, boru[0].toleransUst, boru[1].toleransAlt, boru[1].toleransUst], [-0.5, 0.5, -0.4, 0.4]);
  const cubukSameLearned = suggestCriteria('8 KÖŞE 46 X 27 - 602N', 'cubuk', learnedBoth);
  assert.deepEqual([cubukSameLearned[1].nominal, cubukSameLearned[1].toleransAlt, cubukSameLearned[1].toleransUst], [null, null, null], 'çubukta iç çap öğrenilmiş olsa da hiç uygulanmaz');
});
