// 빌드 전용(Node): PDF에서 쪽별 본문을 뽑아 쪽 표시(<!-- page: N -->)가 들어간 마크다운으로 만든다.
// 글자 크기가 본문보다 큰 짧은 줄은 제목(##, ###)으로, 쪽마다 되풀이되는 머리글·바닥글·쪽 번호는 걷어 낸다.
import path from 'node:path';
import { createRequire } from 'node:module';

// pdf.js는 그림 그리기용 선택 패키지(@napi-rs/canvas)가 없으면 경고를 찍는다. 글자만 뽑으므로 그 경고는 숨긴다.
let pdfjs = null;
async function loadPdfjs() {
  if (pdfjs) return pdfjs;
  const warn = console.warn;
  console.warn = (...a) => { if (!/@napi-rs\/canvas|Cannot polyfill/.test(String(a[0]))) warn(...a); };
  try { pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs'); } finally { console.warn = warn; }
  return pdfjs;
}

const require = createRequire(import.meta.url);
const PDFJS = path.dirname(require.resolve('pdfjs-dist/package.json'));
const dirUrl = (p) => path.join(PDFJS, p).split(path.sep).join('/') + '/';

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 0; };

// textContent 항목 → 줄 [{ text, size, y, x, mono }]  mono = 줄 폭의 80% 이상이 고정폭 글꼴(코드·명령어 줄)
function toLines(items, styles = {}) {
  const lines = [];
  let cur = null;
  for (const it of items) {
    if (!('str' in it)) continue;
    const size = Math.hypot(it.transform[2], it.transform[3]) || it.height || 0;
    const x = it.transform[4], y = it.transform[5];
    const sameLine = cur && Math.abs(y - cur.y) <= Math.max(size, cur.size) * 0.5 && !cur.eol;
    if (!sameLine) {
      if (cur && cur.text.trim()) lines.push(cur);
      cur = { text: '', size: 0, y, x, end: x, eol: false, chars: 0, total: 0, monoChars: 0 };
    }
    if (it.str) {
      const gap = x - cur.end;
      if (cur.text && gap > size * 0.2 && !/\s$/.test(cur.text) && !/^\s/.test(it.str)) cur.text += ' ';
      cur.text += it.str;
      // 줄의 대표 글자 크기 = 그 줄에서 가장 긴 항목의 크기
      if (it.str.length > cur.chars) { cur.size = size; cur.chars = it.str.length; }
      cur.end = x + (it.width || 0);
      cur.total += it.width || 0;
      if (styles[it.fontName]?.fontFamily === 'monospace') cur.monoChars += it.width || 0;
    }
    if (it.hasEOL) cur.eol = true;
  }
  if (cur && cur.text.trim()) lines.push(cur);
  for (const l of lines) { l.text = l.text.replace(/\s+/g, ' ').trim(); l.mono = l.total > 0 && l.monoChars >= l.total * 0.8; }
  return lines.filter((l) => l.text);
}

const pageNumberLike = (t) => /^[-–—\s]*(?:p\.?\s*)?\d{1,4}(?:\s*\/\s*\d{1,4})?[-–—\s]*$/i.test(t) || /^\d{1,4}\s*쪽$/.test(t);
const shape = (t) => t.replace(/\d+/g, '#');

export async function pdfToMarkdown(bytes, { fallbackTitle = '' } = {}) {
  const { getDocument } = await loadPdfjs();
  const task = getDocument({
    data: new Uint8Array(bytes),
    cMapUrl: dirUrl('cmaps'),
    cMapPacked: true,
    standardFontDataUrl: dirUrl('standard_fonts'),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  });
  const pdf = await task.promise;
  try {
    const meta = await pdf.getMetadata().catch(() => null);
    const pages = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const tc = await page.getTextContent();
      pages.push(toLines(tc.items, tc.styles));
      page.cleanup();
    }
    // 쪽마다 위·아래 2줄 안에서 되풀이되는 줄(숫자만 다른 것 포함)은 머리글·바닥글로 본다.
    const edge = (ls) => [...ls.slice(0, 2), ...ls.slice(-2)];
    const counts = new Map();
    for (const ls of pages) for (const s of new Set(edge(ls).map((l) => shape(l.text)))) counts.set(s, (counts.get(s) || 0) + 1);
    const repeated = new Set(pages.length >= 3 ? [...counts].filter(([, n]) => n >= Math.max(3, pages.length * 0.6)).map(([s]) => s) : []);
    const body = pages.map((ls) => ls.filter((l, i) => {
      const atEdge = i < 2 || i >= ls.length - 2;
      return !(atEdge && (repeated.has(shape(l.text)) || pageNumberLike(l.text)));
    }));
    const plain = body.flat().filter((l) => !l.mono);
    const bodySize = median(plain.map((l) => l.size).filter(Boolean)) || 10;
    // 보통 줄 간격(본문 크기 줄끼리 이웃한 기준선 거리의 중앙값). 이보다 확실히 넓으면 문단이 바뀐 것으로 본다.
    const gaps = [];
    for (const ls of body) for (let i = 1; i < ls.length; i++) {
      const g = ls[i - 1].y - ls[i].y; // PDF 좌표는 아래로 갈수록 y가 작다
      if (g > 0 && Math.abs(ls[i].size - bodySize) < bodySize * 0.1 && Math.abs(ls[i - 1].size - bodySize) < bodySize * 0.1) gaps.push(g);
    }
    const lineGap = median(gaps) || bodySize * 1.4;
    const metaTitle = String(meta?.info?.Title || '').trim();
    const title = metaTitle && !/^(untitled|제목 없음|microsoft word - )/i.test(metaTitle) && !/\.(docx?|pdf|hwpx?)$/i.test(metaTitle) ? metaTitle : fallbackTitle;
    const md = [];
    let charCount = 0, titleSkipped = false;
    body.forEach((ls, pi) => {
      md.push(`<!-- page: ${pi + 1} -->`);
      let prev = null, inCode = false;
      for (const l of ls) {
        charCount += l.text.length;
        if (l.mono) {
          if (!inCode) { md.push('', '```'); inCode = true; }
          md.push(l.text);
          prev = { ...l, heading: false };
          continue;
        }
        if (inCode) { md.push('```', ''); inCode = false; prev = null; }
        const ratio = l.size / bodySize;
        const heading = l.text.length <= 80 && !/[.。:]$/.test(l.text) ? (ratio >= 1.6 ? '## ' : ratio >= 1.15 ? '### ' : '') : '';
        const gap = prev ? prev.y - l.y : 0;
        const newPara = !prev || heading || prev.heading || gap > lineGap * 1.35 || gap < 0 || Math.abs(l.size - prev.size) > bodySize * 0.1;
        if (heading && !titleSkipped && l.text === title) { titleSkipped = true; prev = { ...l, heading: true }; continue; } // 문서 제목(# 제목)과 같은 첫 제목 줄은 겹치므로 뺀다
        if (heading) md.push('', heading + l.text, '');
        else if (newPara) md.push('', l.text);
        else md[md.length - 1] += ' ' + l.text; // 한 문단 안의 줄바꿈은 띄어쓰기로 잇는다(Word·한글 PDF는 어절 단위로 줄을 바꿈)
        prev = { ...l, heading: !!heading };
      }
      if (inCode) md.push('```');
      md.push('');
    });
    return { markdown: `# ${title}\n\n${md.join('\n')}`, title, numPages: pdf.numPages, chars: charCount };
  } finally {
    await task.destroy();
  }
}
