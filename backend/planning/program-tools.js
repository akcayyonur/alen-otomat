/**
 * Bir NC programındaki `T` (takım/uç yuvası) kodlarını kanal bazında çıkarır (saf; dosya/veritabanı erişimi yok).
 * Takım-uç-pens eşleme ekranı için (tool-setup.js). İçerik YORUMLANMAZ: yalnız `T` sözcükleri sayılır.
 *
 * Gerçek dosyalarda görülen (4.166 program, 2026-12-24): `T` + 1, 2 ya da 4 hane, satır başında ya da boşluktan
 * sonra; ardından boşluk, satır sonu, `G`, `M`, `;` ya da `.` gelebiliyor. Yorum `//…` ve `(…)`. Kanallar `$1`/`$2`.
 * Kod OLDUĞU GİBİ tutulur ("T0136" ile "T136" ayrı): fiziksel yuva anlamını usta bilir (kullanıcı kararı).
 * `M98` alt programlarının içine girilmez.
 */
const CHANNEL = /^\s*\$\s*(\d+)/;
/** Harf, '_' ya da '#' ardından gelen T bir takım kodu değildir (ör. "GOTO10", "#T1"). */
const TOOL = /(?<![A-Za-z_#])T(\d{1,4})(?!\d)/g;

/** Satırı koda ve yorumlara ayırır. @returns {{code: string, comments: string[]}} */
export function splitComments(line) {
  const comments = [];
  let code = String(line);
  const slash = code.indexOf('//');
  if (slash >= 0) {
    const c = code.slice(slash + 2).trim();
    if (c) comments.push(c);
    code = code.slice(0, slash);
  }
  code = code.replace(/\(([^)]*)\)/g, (_, c) => {
    if (c.trim()) comments.push(c.trim());
    return ' ';
  });
  return { code, comments };
}

export const programLines = (text) => String(text ?? '').split(/\r\n?|\n/);

/**
 * @returns {{channels: {channel: string, tools: {code: string, lines: number[], comments: string[]}[]}[], signature: string}}
 * `channel`: '' = `$` satırından önce ya da kanalsız program. `lines`: 1 tabanlı satır numaraları.
 * `signature`: kanal + T kümesi (sıradan bağımsız); aynı imzalı kopyalar TEK eşleme paylaşır.
 */
export function parseProgramTools(text) {
  const channels = new Map();
  let channel = '';
  programLines(text).forEach((raw, i) => {
    const ch = CHANNEL.exec(raw);
    if (ch) channel = ch[1];
    const { code, comments } = splitComments(raw);
    for (const m of code.matchAll(TOOL)) {
      if (!channels.has(channel)) channels.set(channel, new Map());
      const tools = channels.get(channel);
      const key = `T${m[1]}`;
      if (!tools.has(key)) tools.set(key, { code: key, lines: [], comments: [] });
      const t = tools.get(key);
      if (!t.lines.includes(i + 1)) t.lines.push(i + 1);
      for (const c of comments) if (!t.comments.includes(c)) t.comments.push(c);
    }
  });
  const list = [...channels.entries()]
    .sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))
    .map(([c, tools]) => ({ channel: c, tools: [...tools.values()] }));
  const signature = list.map((c) => `${c.channel}:${c.tools.map((t) => t.code).sort().join(',')}`).join('|');
  return { channels: list, signature };
}
