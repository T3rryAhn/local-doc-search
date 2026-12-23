// 마크다운을 제목 경로 단위로 나누고, 긴 구간은 문단 경계에서 다시 자른다.
export function docTitle(text, fallback) {
  const m = text.match(/^#\s+(.+)$/m);
  return (m ? m[1] : fallback).trim();
}

// 반환: [{ heading, text, start, end }] — start·end는 원문(text) 안의 글자 위치. text === 원문.slice(start, end)
export function chunkMarkdown(text, { maxChars = 700 } = {}) {
  const lines = text.split('\n');
  const at = [];
  let pos = 0;
  for (const l of lines) { at.push(pos); pos += l.length + 1; }
  const path = [];
  const sections = []; // { heading, from, to } 줄 번호(to 제외)
  let from = 0, inCode = false;
  const flush = (to) => { if (lines.slice(from, to).join('').trim()) sections.push({ heading: path.filter(Boolean).join(' > '), from, to }); };
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) inCode = !inCode;
    const h = !inCode && line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (!h) return;
    flush(i);
    const level = h[1].length;
    path.length = level - 1;
    path[level - 1] = h[2];
    from = i + 1;
  });
  flush(lines.length);

  const chunks = [];
  const emit = (heading, a, b) => {
    while (a < b && !lines[a].trim()) a++;
    while (b > a && !lines[b - 1].trim()) b--;
    if (a >= b) return;
    const start = at[a], end = at[b - 1] + lines[b - 1].length;
    chunks.push({ heading, text: text.slice(start, end), start, end });
  };
  const size = (a, b) => at[b - 1] + lines[b - 1].length - at[a];
  for (const sec of sections) {
    // 빈 줄로 나뉜 문단(줄 범위) 목록
    const paras = [];
    let p0 = null;
    for (let i = sec.from; i < sec.to; i++) {
      if (lines[i].trim()) { if (p0 == null) p0 = i; }
      else if (p0 != null) { paras.push([p0, i]); p0 = null; }
    }
    if (p0 != null) paras.push([p0, sec.to]);
    let ca = null, cb = null;
    const push = () => { if (ca != null) emit(sec.heading, ca, cb); ca = cb = null; };
    for (const [a, b] of paras) {
      if (size(a, b) > maxChars) {
        push();
        let la = a;
        for (let i = a; i < b; i++) if (i > la && size(la, i + 1) > maxChars) { emit(sec.heading, la, i); la = i; }
        emit(sec.heading, la, b);
        continue;
      }
      if (ca != null && size(ca, b) > maxChars) push();
      if (ca == null) ca = a;
      cb = b;
    }
    push();
  }
  return chunks;
}

// 쪽 표시: <!-- page: 12 --> · <!-- page 12 --> · <!-- 쪽: 12 --> (그 자리부터 12쪽), 또는 pdftotext의 쪽 구분 문자 \f(다음 쪽 시작).
const PAGE_MARK = /<!--\s*(?:page|쪽)\s*:?\s*(\d+)\s*-->/gi;
const pick = (fm, keys) => { for (const k of keys) { const m = fm.match(new RegExp(`^${k}:\\s*(.+)$`, 'm')); if (m) return m[1].trim().replace(/^["']|["']$/g, ''); } return null; };

// 정적 사이트 생성기(Hugo·Jekyll 등) 원본 md 정리: 머리말(front matter)에서 제목·원본 경로를 뽑고, 주석·숏코드를 걷어 낸다.
// 반환: { title, text, pages: [[글자 위치, 쪽 번호], ...] (쪽 표시가 없으면 빈 배열), source: 머리말의 source/원본 값 또는 null }
export function normalizeDoc(raw, fallbackTitle) {
  let text = String(raw).replace(/\r\n?/g, '\n');
  let fmTitle = null, source = null;
  const fm = text.match(/^---\n([\s\S]*?)\n---\n/);
  if (fm) {
    fmTitle = pick(fm[1], ['title', '제목']);
    source = pick(fm[1], ['source', '원본']);
    text = text.slice(fm[0].length);
  }
  // 쪽 표시는 주석을 지우기 전에 표지 문자(\u0001쪽\u0002)로 바꿔 두고, 마지막에 글자 위치로 옮긴다.
  let ff = 0;
  if (text.includes('\f')) text = text.replace(/\f/g, () => `\u0001${++ff + 1}\u0002`).replace(/^/, '\u00011\u0002');
  text = text
    .replace(PAGE_MARK, (_, n) => `\u0001${+n}\u0002`)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^(#{1,6}\s+.*?)\s*\{#[^}]+\}\s*$/gm, '$1')
    .replace(/\{\{[<%]\s*[\w-]+[^}]*?\btext="([^"]*)"[^}]*?[%>]\}\}/g, '$1')
    .replace(/\{\{[<%]\s*\/?[\w-]+[^}]*?[%>]\}\}/g, '');
  let pages = [];
  ({ text, pages } = takeMarks(text));
  const title = fmTitle || docTitle(text, fallbackTitle);
  if (fmTitle && !/^#\s/m.test(text)) {
    const head = `# ${fmTitle}\n\n`;
    text = head + text;
    pages = pages.map(([at, p]) => [at + head.length, p]);
  }
  return { title, text, pages, source };
}

// 표지 문자를 빼면서 쪽 시작 위치를 기록하고, 빈 줄 3개 이상은 2개로, 앞뒤 공백은 걷어 낸다
// (표지가 없으면 .replace(/\n{3,}/g, '\n\n').trim()과 같은 결과).
function takeMarks(src) {
  let out = '', nl = 0, started = false, pendingPage = null;
  const pages = [];
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\u0001') {
      const j = src.indexOf('\u0002', i);
      pendingPage = +src.slice(i + 1, j);
      i = j;
      continue;
    }
    if (!started) { if (/\s/.test(ch)) continue; started = true; }
    if (ch === '\n') { if (++nl > 2) continue; } else nl = 0;
    if (pendingPage != null && !/\s/.test(ch)) {
      if (pages.length && pages[pages.length - 1][0] === out.length) pages[pages.length - 1][1] = pendingPage;
      else pages.push([out.length, pendingPage]);
      pendingPage = null;
    }
    out += ch;
  }
  const trimmed = out.trimEnd();
  return { text: trimmed, pages: pages.filter(([at]) => at < trimmed.length) };
}

// 쪽 시작 목록에서 글자 위치가 속한 쪽 번호(없으면 null)
export function pageAt(pages, at) {
  if (!pages?.length || at < pages[0][0]) return null;
  let lo = 0, hi = pages.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (pages[mid][0] <= at) lo = mid; else hi = mid - 1; }
  return pages[lo][1];
}

// 임베딩에 넣는 조각 글: 제목, 소제목, (있으면) 예상 질문, 본문. 빌드(Node)와 브라우저가 같은 함수를 쓴다.
export function embedText(title, c) {
  return [title, c.heading, c.qs?.length ? c.qs.join('\n') : null, c.text].filter(Boolean).join('\n');
}
