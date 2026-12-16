// 임베딩으로 문서를 정리한다: 문서 벡터, 주제 자동 분류(k-means), 주제 이름(c-TF-IDF), 내 분류(설명문과 비교), 관련 문서.
// LLM 없이 벡터 계산만 한다. Node(빌드)와 브라우저(추가한 파일) 양쪽에서 쓴다.

// 조각 벡터 평균 → 문서 벡터(정규화)
export function docVectors(chunks, vectors, dim, docCount) {
  const out = new Float32Array(docCount * dim);
  const n = new Uint32Array(docCount);
  for (const c of chunks) {
    if ((c.id + 1) * dim > vectors.length) continue;
    const o = c.doc * dim, v = c.id * dim;
    for (let j = 0; j < dim; j++) out[o + j] += vectors[v + j];
    n[c.doc]++;
  }
  for (let d = 0; d < docCount; d++) normalizeAt(out, d * dim, dim);
  return out;
}

// 평균을 빼고 다시 정규화: 임베딩이 한쪽으로 몰려 있어(코사인 0.9대) 묶음이 잘 안 갈리는 것을 보정한다.
export function centered(vecs, count, dim) {
  const mean = new Float32Array(dim);
  for (let i = 0; i < count; i++) for (let j = 0; j < dim; j++) mean[j] += vecs[i * dim + j] / count;
  const out = new Float32Array(vecs.length);
  for (let i = 0; i < count; i++) { for (let j = 0; j < dim; j++) out[i * dim + j] = vecs[i * dim + j] - mean[j]; normalizeAt(out, i * dim, dim); }
  return { vecs: out, mean };
}

export function normalizeAt(a, o, dim) {
  let s = 0;
  for (let j = 0; j < dim; j++) s += a[o + j] * a[o + j];
  s = Math.sqrt(s) || 1;
  for (let j = 0; j < dim; j++) a[o + j] /= s;
}

const dotAt = (a, ao, b, bo, dim) => { let s = 0; for (let j = 0; j < dim; j++) s += a[ao + j] * b[bo + j]; return s; };

function rng(seed) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// 구면 k-means(코사인). 같은 입력이면 항상 같은 결과(시드 고정).
export function kmeans(vecs, count, dim, k, { iters = 40, restarts = 4, seed = 42 } = {}) {
  let best = null;
  for (let r = 0; r < restarts; r++) {
    const rand = rng(seed + r * 7919);
    const cent = new Float32Array(k * dim);
    // k-means++ 초기화
    let first = Math.floor(rand() * count);
    cent.set(vecs.subarray(first * dim, first * dim + dim), 0);
    const dist = new Float64Array(count).fill(Infinity);
    for (let c = 1; c < k; c++) {
      let sum = 0;
      for (let i = 0; i < count; i++) {
        const d = 1 - dotAt(vecs, i * dim, cent, (c - 1) * dim, dim);
        if (d < dist[i]) dist[i] = d;
        sum += dist[i] * dist[i];
      }
      let x = rand() * sum, pick = count - 1;
      for (let i = 0; i < count; i++) { x -= dist[i] * dist[i]; if (x <= 0) { pick = i; break; } }
      cent.set(vecs.subarray(pick * dim, pick * dim + dim), c * dim);
    }
    const assign = new Int32Array(count).fill(-1);
    let score = 0;
    for (let it = 0; it < iters; it++) {
      let changed = 0;
      score = 0;
      for (let i = 0; i < count; i++) {
        let bc = 0, bs = -Infinity;
        for (let c = 0; c < k; c++) { const s = dotAt(vecs, i * dim, cent, c * dim, dim); if (s > bs) { bs = s; bc = c; } }
        if (assign[i] !== bc) { assign[i] = bc; changed++; }
        score += bs;
      }
      cent.fill(0);
      const sizes = new Uint32Array(k);
      for (let i = 0; i < count; i++) { const c = assign[i]; sizes[c]++; for (let j = 0; j < dim; j++) cent[c * dim + j] += vecs[i * dim + j]; }
      for (let c = 0; c < k; c++) {
        if (!sizes[c]) { const p = Math.floor(rand() * count); cent.set(vecs.subarray(p * dim, p * dim + dim), c * dim); continue; }
        normalizeAt(cent, c * dim, dim);
      }
      if (!changed) break;
    }
    if (!best || score > best.score) best = { assign: Array.from(assign), centroids: cent, score };
  }
  return best;
}

export function nearest(vec, vo, mat, count, dim) {
  let bi = -1, bs = -Infinity;
  for (let i = 0; i < count; i++) { const s = dotAt(vec, vo, mat, i * dim, dim); if (s > bs) { bs = s; bi = i; } }
  return { index: bi, score: bs };
}

// 문서마다 가장 가까운 문서 topN
export function relatedDocs(vecs, count, dim, topN = 5) {
  const out = [];
  for (let i = 0; i < count; i++) out.push(relatedOf(vecs, i * dim, vecs, count, dim, topN, i));
  return out;
}
export function relatedOf(vec, vo, mat, count, dim, topN = 5, self = -1) {
  const best = [];
  for (let j = 0; j < count; j++) {
    if (j === self) continue;
    const s = dotAt(vec, vo, mat, j * dim, dim);
    if (best.length < topN || s > best[best.length - 1][1]) {
      best.push([j, +s.toFixed(3)]);
      best.sort((a, b) => b[1] - a[1]);
      if (best.length > topN) best.pop();
    }
  }
  return best;
}

// ---------- 주제 이름: c-TF-IDF (BERTopic 방식) ----------
const PARTICLE = /(으로부터|에서부터|으로서|으로써|에서는|에게서|이라고|이라는|이라면|으로는|에서의|으로의|하려면|하는지|되는지|한다면|합니다|됩니다|입니다|에서|에게|까지|부터|으로|처럼|보다|이며|이고|이나|이다|한다|된다|하는|하고|하여|해야|하면|되는|되며|에는|와의|과의|에도|을|를|은|는|이|가|에|로|의|와|과|도|만|나)$/;
const STOP_KO = new Set('다음 경우 사용 사용할 사용하는 있다 있는 있음 없는 없다 수 것 위해 위한 대한 대해 통해 예제 예시 문서 참고 설명 방법 같은 모든 하나 때문 가능 필요 다른 또는 그리고 이러한 해당 이런 그런 여기 이제 먼저 이후 이전 각각 기본 기본적 정보 내용 항목 관련 다음과 아래 위의 아래의 페이지 섹션 자세한 자세히 경우에는 경우에 특정 이상 이하 여러 일부 직접 자동 확인 지정 사용자 이름 값을 값은 값이'.split(' '));
const STOP_EN = new Set('the and for with that this from are not you your can will use using used which when then than into also each only more must should may has have its it is be as of to in on or an by at if any all one two yaml json http https www com io org html md name names value values type true false none null default example examples see note docs doc kubectl'.split(' '));

export function labelTerms(text) {
  const out = [];
  for (const m of String(text).matchAll(/[A-Za-z][A-Za-z0-9_.\-]{2,}/g)) {
    const w = m[0].replace(/[.\-_]+$/, '');
    if (w.length >= 3 && !STOP_EN.has(w.toLowerCase()) && !/^[0-9a-f]{4,}$/i.test(w) && (w.match(/\d/g) || []).length / w.length < 0.3) out.push(w);
  }
  for (const m of String(text).matchAll(/[가-힣]{2,}/g)) {
    let w = m[0];
    for (let k = 0; k < 2; k++) w = w.replace(PARTICLE, '');
    if (w.length >= 2 && !STOP_KO.has(w) && !STOP_KO.has(m[0])) out.push(w);
  }
  return out;
}

// groups: 문서 id 배열의 배열. docs: [{title,text}]. 반환: 묶음마다 상위 단어 배열.
export function clusterLabels(groups, docs, topN = 3) {
  const tf = groups.map(() => new Map());
  const total = new Map();
  const display = new Map();
  let words = 0;
  groups.forEach((ids, g) => {
    for (const d of ids) {
      const doc = docs[d];
      const add = (t, w) => {
        const key = t.toLowerCase();
        if (!display.has(key) || /[A-Z]/.test(t)) display.set(key, t);
        tf[g].set(key, (tf[g].get(key) || 0) + w);
        total.set(key, (total.get(key) || 0) + w);
        words += w;
      };
      for (const t of labelTerms(doc.title)) add(t, 3);
      for (const t of labelTerms(doc.text.slice(0, 4000))) add(t, 1);
    }
  });
  const avg = words / Math.max(1, groups.length);
  return tf.map((m) => [...m.entries()]
    .map(([t, f]) => [t, f * Math.log(1 + avg / total.get(t))])
    .sort((a, b) => b[1] - a[1])
    .slice(0, topN)
    .map(([t]) => display.get(t)));
}

// ---------- 한 번에 ----------
// embedText: 분류 설명문을 임베딩하는 함수(질의 형식). categories가 없으면 생략.
export async function organize({ docs, chunks, vectors, dim, topics, categories = [], embedText, minTopic = 3 }) {
  const count = docs.length;
  const raw = docVectors(chunks, vectors, dim, count);
  const { vecs, mean } = centered(raw, count, dim);
  const k = Math.max(2, Math.min(count, topics || Math.round(Math.min(30, Math.max(4, Math.sqrt(count / 2))))));
  const km = kmeans(vecs, count, dim, k);
  // 너무 작은 묶음(minTopic 미만)은 가장 가까운 큰 묶음으로 합친다.
  const size = new Array(k).fill(0);
  km.assign.forEach((c) => size[c]++);
  const big = [...Array(k).keys()].filter((c) => size[c] >= minTopic);
  if (big.length) {
    for (let i = 0; i < count; i++) {
      if (size[km.assign[i]] >= minTopic) continue;
      let bc = big[0], bs = -Infinity;
      for (const c of big) { const s = dotAt(vecs, i * dim, km.centroids, c * dim, dim); if (s > bs) { bs = s; bc = c; } }
      km.assign[i] = bc;
    }
  }
  const groups = Array.from({ length: k }, () => []);
  km.assign.forEach((c, i) => groups[c].push(i));
  const labels = clusterLabels(groups, docs);
  const topicList = groups.map((ids, c) => {
    const scored = ids.map((d) => [d, dotAt(vecs, d * dim, km.centroids, c * dim, dim)]).sort((a, b) => b[1] - a[1]);
    return { id: c, terms: labels[c], rep: scored[0]?.[0] ?? null, docs: scored.map(([d]) => d) };
  }).filter((t) => t.docs.length).sort((a, b) => b.docs.length - a.docs.length);

  let cats = null;
  if (categories.length && embedText) {
    const cv = new Float32Array(categories.length * dim);
    for (let i = 0; i < categories.length; i++) cv.set(await embedText(`${categories[i].name}: ${categories[i].desc || ''}`), i * dim);
    const assign = [];
    for (let d = 0; d < count; d++) assign.push(nearest(raw, d * dim, cv, categories.length, dim).index);
    cats = { list: categories.map((c, i) => ({ name: c.name, desc: c.desc || '', docs: assign.map((a, d) => (a === i ? d : -1)).filter((d) => d >= 0) })), vectors: Array.from(cv, (x) => +x.toFixed(5)) };
  }
  const round = (a) => Array.from(a, (x) => +x.toFixed(5));
  return {
    k,
    topics: topicList,
    docTopic: km.assign,
    centroids: round(km.centroids),
    mean: round(mean),
    related: relatedDocs(vecs, count, dim, 5),
    categories: cats,
  };
}
