// 키워드 검색용 토크나이저: 영문·식별자(점·밑줄 포함)는 통째로 + 조각, 한글은 2글자씩(bigram).
export function tokenize(text) {
  const out = [];
  const lower = String(text).toLowerCase();
  for (const m of lower.matchAll(/[a-z0-9][a-z0-9_.\-]*[a-z0-9]|[a-z0-9]/g)) {
    out.push(m[0]);
    if (/[._\-]/.test(m[0])) for (const p of m[0].split(/[._\-]+/)) if (p) out.push(p);
  }
  for (const m of lower.matchAll(/[가-힣]+/g)) {
    const w = m[0];
    if (w.length === 1) out.push(w);
    else for (let i = 0; i < w.length - 1; i++) out.push(w.slice(i, i + 2));
  }
  return out;
}

// 동의어 묶음으로 질의를 넓힌다. groups: [["타임아웃","timeout","제한시간"], ...]
export function expandQuery(q, groups = []) {
  const lower = q.toLowerCase();
  const extra = [];
  for (const g of groups) if (g.some((w) => lower.includes(String(w).toLowerCase()))) extra.push(...g);
  return extra.length ? `${q} ${extra.join(' ')}` : q;
}

// 순위 융합(Reciprocal Rank Fusion)
export function rrf(lists, k = 60) {
  const score = new Map();
  for (const list of lists) list.forEach((id, rank) => score.set(id, (score.get(id) || 0) + 1 / (k + rank + 1)));
  return [...score.entries()].sort((a, b) => b[1] - a[1]).map(([id, s]) => ({ id, score: s }));
}
