// 서버 없이 file://에서 동작하는 문서 검색 화면.
(() => {
  'use strict';
  const { MiniSearch, tokenize, expandQuery, rrf, topK, createEmbedder, MODELS, chunkMarkdown, normalizeDoc, pageAt, ort, Tokenizer, docVectors, normalizeAt, relatedOf } = window.LDS;
  const DATA = window.LDS_DATA;
  const MAN = window.LDS_MANIFEST || { models: {} };
  const params = new URLSearchParams(location.search);
  const ORG = DATA.organize || null;
  const topicById = new Map((ORG?.topics || []).map((t) => [t.id, t]));
  const topicName = (id) => topicById.get(id)?.terms.join(' · ') || '';
  const $ = (s) => document.querySelector(s);
  const state = { docs: DATA.docs, chunks: DATA.chunks, ms: null, embedder: null, modelId: null, vectors: null, dim: 0, embeddedCount: 0, wasmBytes: null, timings: {}, last: null, view: params.get('view') || 'folder', upOrg: new Map() };

  // ---------- file://에서 데이터 읽기: fetch 대신 <script> 주입 ----------
  const parts = {};
  const jsons = {};
  window.LDS_PART = (key, i, b64) => { (parts[key] ||= [])[i] = b64; };
  window.LDS_JSON = (key, obj) => { jsons[key] = obj; };
  const loadScript = (src) => new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => { s.remove(); resolve(); };
    s.onerror = () => { s.remove(); reject(new Error(`스크립트를 읽지 못함: ${src}`)); };
    document.head.appendChild(s);
  });
  const b64ToBytes = (b64) => {
    if (Uint8Array.fromBase64) return Uint8Array.fromBase64(b64);
    const bin = atob(b64);
    const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  };
  async function loadBinary(key, info, label) {
    const out = new Uint8Array(info.bytes);
    let off = 0, loadMs = 0, decodeMs = 0, done = 0;
    // 조각 스크립트를 한꺼번에 요청해 브라우저가 병렬로 읽고 파싱하게 둔다(순서는 디코드에서 맞춤).
    const t0 = performance.now();
    const loads = info.files.map((f) => loadScript(f).then(() => setStatus(`${label} 읽는 중… ${++done}/${info.files.length}`)));
    for (let i = 0; i < info.files.length; i++) {
      await loads[i];
      loadMs = performance.now() - t0;
      const t = performance.now();
      const u = b64ToBytes(parts[key][i]);
      parts[key][i] = null;
      out.set(u, off);
      off += u.length;
      decodeMs += performance.now() - t;
    }
    delete parts[key];
    return { bytes: out, loadMs, decodeMs };
  }

  // ---------- 화면 도우미 ----------
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const setStatus = (msg) => { $('#status').textContent = msg; };
  const ms = (v) => (v == null ? '-' : v >= 1000 ? `${(v / 1000).toFixed(2)}초` : `${Math.round(v)}ms`);

  // ---------- 원본 파일·쪽 ----------
  const kindOf = (d) => (d.src?.split(/[?#]/)[0].match(/\.([a-z0-9]+)$/i)?.[1] || '').toUpperCase();
  const pageRange = (d, c) => {
    const a = pageAt(d.pg, c.s), b = pageAt(d.pg, Math.max(c.s, c.e - 1));
    return a == null ? '' : b == null || a === b ? `${a}쪽` : `${a}~${b}쪽`;
  };
  // PDF는 #page=N으로 그 쪽을 연다(브라우저 내장 PDF 뷰어). 다른 형식은 파일만 연다.
  const origHref = (d, p) => esc(d.src + (p && kindOf(d) === 'PDF' ? `#page=${p}` : ''));
  const origLink = (d, p, label, cls = 'orig') => `<a class="${cls}" href="${origHref(d, p)}" target="_blank" rel="noopener" title="새 탭에서 원본 열기">${label}</a>`;

  // 마크다운 → HTML. 블록마다 원문 글자 위치(data-s, data-e)를 달아 검색 조각과 정확히 맞춘다.
  function renderMd(md) {
    const inline = (x) => esc(x)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a title="$2">$1</a>');
    const lines = md.split('\n');
    const at = [];
    let pos = 0;
    for (const l of lines) { at.push(pos); pos += l.length + 1; }
    const span = (a, b) => ` data-s="${at[a]}" data-e="${at[b] + lines[b].length}"`;
    const html = [];
    let para = null, list = null, code = null;
    const flushPara = () => { if (para) html.push(`<p${span(para.a, para.b)}>${inline(para.items.join(' '))}</p>`); para = null; };
    const flushList = () => { if (list) html.push(`<${list.tag}${span(list.a, list.b)}>${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`); list = null; };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*(```|~~~)/.test(line)) {
        if (code) { html.push(`<pre${span(code.a, i)}><code>${esc(code.items.join('\n'))}</code></pre>`); code = null; }
        else { flushPara(); flushList(); code = { a: i, items: [] }; }
        continue;
      }
      if (code) { code.items.push(line); continue; }
      const h = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
      if (h) { flushPara(); flushList(); html.push(`<h${h[1].length}${span(i, i)} data-heading="${esc(h[2])}">${inline(h[2])}</h${h[1].length}>`); continue; }
      if (/^\s*\|/.test(line)) {
        flushPara(); flushList();
        const a = i;
        const rows = [];
        while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(lines[i++]);
        i--;
        const cells = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
        const body = rows.filter((r) => !/^\s*\|?\s*:?-{2,}/.test(r));
        const [head, ...rest] = body;
        html.push(`<div class="tbl"${span(a, i)}><table><thead><tr>${cells(head).map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rest.map((r) => `<tr>${cells(r).map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
        continue;
      }
      const li = line.match(/^\s*([-*+]|\d+\.)\s+(.*)$/);
      if (li) {
        flushPara();
        const tag = /\d/.test(li[1]) ? 'ol' : 'ul';
        if (!list || list.tag !== tag) { flushList(); list = { tag, items: [], a: i, b: i }; }
        list.items.push(li[2]);
        list.b = i;
        continue;
      }
      if (/^\s*>/.test(line)) { flushPara(); flushList(); html.push(`<blockquote${span(i, i)}>${inline(line.replace(/^\s*>\s?/, ''))}</blockquote>`); continue; }
      if (!line.trim()) { flushPara(); flushList(); continue; }
      if (list && /^\s{2,}\S/.test(line)) { list.items[list.items.length - 1] += ' ' + line.trim(); list.b = i; continue; }
      flushList();
      if (!para) para = { a: i, b: i, items: [] };
      para.items.push(line.trim());
      para.b = i;
    }
    if (code) html.push(`<pre${span(code.a, lines.length - 1)}><code>${esc(code.items.join('\n'))}</code></pre>`);
    flushPara(); flushList();
    return html.join('\n');
  }

  // 요소 안의 글자에서 단어를 <mark>로 감싼다(HTML 구조는 건드리지 않음).
  function markWords(el, words) {
    if (!words.length) return;
    const re = new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi');
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const n of nodes) {
      if (!re.test(n.nodeValue)) continue;
      re.lastIndex = 0;
      const frag = document.createDocumentFragment();
      let last = 0;
      n.nodeValue.replace(re, (m, off) => { frag.append(n.nodeValue.slice(last, off)); const mk = document.createElement('mark'); mk.textContent = m; frag.append(mk); last = off + m.length; return m; });
      frag.append(n.nodeValue.slice(last));
      n.replaceWith(frag);
    }
  }

  function highlight(text, q) {
    const words = [...new Set((q.toLowerCase().match(/[a-z0-9_.\-]{2,}|[가-힣]{2,}/g) || []))].sort((a, b) => b.length - a.length);
    let out = esc(text);
    for (const w of words) out = out.replace(new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), (m) => `<mark>${m}</mark>`);
    return out;
  }

  function snippet(text, n = 220) {
    const t = text.replace(/^\s*(```|~~~).*$/gm, '').replace(/\*\*|__|`/g, '').replace(/^\s*[>|]\s?/gm, '').replace(/\n{2,}/g, '\n').trim();
    return t.length > n ? t.slice(0, n) + '…' : t;
  }

  // ---------- 키워드 색인 ----------
  function chunkDoc(c) { return { id: c.id, title: state.docs[c.doc].title, heading: c.heading, text: c.text }; }
  function buildKeyword() {
    const t = performance.now();
    state.ms = new MiniSearch({
      fields: ['title', 'heading', 'text'],
      storeFields: [],
      tokenize,
      processTerm: (term) => term,
      searchOptions: { boost: { title: 3, heading: 2 }, combineWith: 'OR', tokenize, processTerm: (term) => term, prefix: (term) => /^[a-z0-9_.\-]{4,}$/.test(term) },
    });
    state.ms.addAll(state.chunks.map(chunkDoc));
    state.timings.keywordIndexMs = performance.now() - t;
  }

  // ---------- 모델 ----------
  async function loadModel(id) {
    const m = MAN.models[id];
    const T = { model: m.label };
    const t0 = performance.now();
    if (!state.wasmBytes) {
      const r = await loadBinary('ort-wasm', MAN.wasm, '실행 엔진(WASM)');
      state.wasmBytes = r.bytes;
      T.wasmLoadMs = r.loadMs; T.wasmDecodeMs = r.decodeMs;
    }
    ort.env.wasm.wasmBinary = state.wasmBytes;
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    let t = performance.now();
    await loadScript(m.tokenizer);
    const tk = jsons[`${id}:tokenizer`];
    T.tokenizerLoadMs = performance.now() - t;
    const onnx = await loadBinary(`${id}.onnx`, m.onnx, '모델');
    T.modelLoadMs = onnx.loadMs; T.modelDecodeMs = onnx.decodeMs;
    let ext = null;
    if (m.external) {
      ext = await loadBinary(`${id}.external`, m.external, '모델 가중치');
      T.modelLoadMs += ext.loadMs; T.modelDecodeMs += ext.decodeMs;
    }
    const vec = await loadBinary(id, m.vectors, '문서 벡터');
    T.vectorLoadMs = vec.loadMs + vec.decodeMs;
    setStatus('모델 초기화 중…');
    t = performance.now();
    const embedder = await createEmbedder({ ort, Tokenizer, spec: MODELS[id], onnx: onnx.bytes, external: ext?.bytes || null, tokenizerJson: tk.tokenizerJson, tokenizerConfig: tk.tokenizerConfig, executionProviders: ['wasm'] });
    T.sessionMs = performance.now() - t;
    delete jsons[`${id}:tokenizer`];
    t = performance.now();
    await embedder.embedQuery('워밍업');
    T.warmupMs = performance.now() - t;
    T.totalMs = performance.now() - t0;
    state.embedder = embedder;
    state.modelId = id;
    state.dim = m.dim;
    state.vectors = new Float32Array(vec.bytes.buffer, vec.bytes.byteOffset, vec.bytes.byteLength / 4);
    state.embeddedCount = m.count;
    state.timings.load = T;
    await embedPending();
    return T;
  }

  async function embedPending() {
    if (!state.embedder) return;
    const todo = state.chunks.length - state.embeddedCount;
    if (todo <= 0) return;
    const grown = new Float32Array(state.chunks.length * state.dim);
    grown.set(state.vectors.subarray(0, state.embeddedCount * state.dim));
    const t0 = performance.now();
    for (let i = state.embeddedCount; i < state.chunks.length; i++) {
      const c = state.chunks[i];
      const d = state.docs[c.doc];
      const r = await state.embedder.embedDoc([d.title, c.heading, c.text].filter(Boolean).join('\n'), d.title);
      grown.set(r.vector, i * state.dim);
      if ((i - state.embeddedCount) % 5 === 0) { setStatus(`추가한 문서 임베딩 중… ${i - state.embeddedCount + 1}/${todo}`); await new Promise((r) => setTimeout(r)); }
    }
    state.timings.uploadEmbed = { chunks: todo, totalMs: performance.now() - t0, perChunkMs: (performance.now() - t0) / todo };
    state.vectors = grown;
    state.embeddedCount = state.chunks.length;
    organizeUploaded();
  }

  // ---------- 검색 ----------
  async function search(q, mode) {
    const t0 = performance.now();
    const kwHits = state.ms.search(expandQuery(q, DATA.synonyms)).slice(0, 50);
    const kw = kwHits.map((r) => r.id);
    const t1 = performance.now();
    let vec = [], vecScore = new Map(), embedMs = 0;
    const useVec = state.embedder && mode !== 'keyword';
    if (useVec) {
      const te = performance.now();
      const r = await state.embedder.embedQuery(q);
      embedMs = performance.now() - te;
      const top = topK(state.vectors.subarray(0, state.embeddedCount * state.dim), state.dim, r.vector, 50);
      vec = top.map((x) => x.index);
      top.forEach((x) => vecScore.set(x.index, x.score));
    }
    const ranked = !useVec ? kw : mode === 'semantic' ? vec : rrf([kw, vec]).map((x) => x.id);
    // 문서 단위로 묶기: 문서마다 가장 높은 조각 하나만 보이고, 나머지는 「같은 문서 n곳」으로 센다.
    const ids = [], more = new Map(), seen = new Map();
    for (const id of ranked) {
      const doc = state.chunks[id].doc;
      if (seen.has(doc)) { more.set(seen.get(doc), (more.get(seen.get(doc)) || 0) + 1); continue; }
      seen.set(doc, id);
      ids.push(id);
    }
    const kwSet = new Set(kw.slice(0, 20)), vecSet = new Set(vec.slice(0, 20));
    return { q, mode: useVec ? mode : 'keyword', ids: ids.slice(0, 20), more, kwSet, vecSet, vecScore, timing: { keywordMs: t1 - t0, embedMs, totalMs: performance.now() - t0 } };
  }

  function renderResults(res) {
    state.last = res;
    const el = $('#results');
    if (!res.ids.length) { el.innerHTML = `<div class="empty">「${esc(res.q)}」 결과가 없습니다.</div>`; return; }
    el.innerHTML = `<div class="meta">${res.ids.length}건 · ${{ hybrid: '섞어서', keyword: '키워드', semantic: '의미' }[res.mode]} · ${ms(res.timing.totalMs)}${res.timing.embedMs ? ` (질문 임베딩 ${ms(res.timing.embedMs)})` : ''}</div>` +
      res.ids.map((id) => {
        const c = state.chunks[id];
        const d = state.docs[c.doc];
        const badges = `${res.kwSet.has(id) ? '<span class="b kw">키워드</span>' : ''}${res.vecSet.has(id) ? `<span class="b vec">의미 ${res.vecScore.get(id)?.toFixed(2) ?? ''}</span>` : ''}`;
        const pg = pageRange(d, c);
        return `<button class="hit" data-id="${id}"><div class="h-title">${esc(d.title)}${badges}</div><div class="h-path">${esc(d.path)}${c.heading ? ' › ' + esc(c.heading) : ''}${pg ? ` <span class="pg">${pg}</span>` : ''}${res.more.get(id) ? ` <span class="more">같은 문서 ${res.more.get(id)}곳 더</span>` : ''}</div><div class="h-snip">${highlight(snippet(c.text), res.q)}</div></button>`;
      }).join('');
  }

  function openDoc(docId, chunk, q) {
    const d = state.docs[docId];
    state.openDocId = docId;
    const r = $('#reader');
    const info = docOrg(docId);
    const chips = [];
    if (info.topic != null) chips.push(`<button class="chip topic" data-view="topic" title="자동 분류된 주제">주제: ${esc(topicName(info.topic))}</button>`);
    if (info.category != null) chips.push(`<button class="chip cat" data-view="category" title="내가 정한 분류">분류: ${esc(ORG.categories.list[info.category].name)}</button>`);
    const rel = info.related?.length ? `<div class="related"><span>관련 문서</span>${info.related.map(([j]) => `<a href="#" data-doc="${j}">${esc(state.docs[j].title)}</a>`).join('')}</div>` : '';
    const hitPage = chunk ? pageAt(d.pg, chunk.s) : null;
    const kind = kindOf(d);
    const orig = !d.src ? '' : hitPage != null && kind === 'PDF'
      ? `<span class="origs">${origLink(d, hitPage, `원본 ${hitPage}쪽 열기 ↗`)}${origLink(d, null, '처음부터', 'orig sub')}</span>`
      : `<span class="origs">${origLink(d, null, `원본 열기${kind ? ` (${kind})` : ''} ↗`)}</span>`;
    r.innerHTML = `<div class="doc-head"><span class="doc-path">${esc(d.path)}</span>${orig}</div>${chips.length ? `<div class="chips">${chips.join('')}</div>` : ''}${rel}` + renderMd(d.text);
    r.scrollTop = 0;
    // 쪽이 시작되는 블록 앞에 쪽 표시(원본이 PDF면 그 쪽으로 가는 링크)
    if (d.pg?.length) {
      const blocks = [...r.querySelectorAll('[data-s]')];
      const at = new Map();
      for (const [off, p] of d.pg) {
        const el = blocks.find((b) => +b.dataset.e > off);
        if (el) at.set(el, [...(at.get(el) || []), p]);
      }
      for (const [el, ps] of at) {
        const m = document.createElement('div');
        m.className = 'pgmark';
        m.innerHTML = ps.map((p) => (d.src && kind === 'PDF' ? origLink(d, p, `${p}쪽`, '') : `${p}쪽`)).join(' · ');
        el.before(m);
      }
    }
    document.querySelectorAll('#tree a').forEach((a) => { a.classList.toggle('on', +a.dataset.doc === docId); if (+a.dataset.doc === docId) a.closest('details').open = true; });
    if (chunk) {
      // 조각의 글자 범위와 겹치는 블록만 표시하고 그 자리로 이동
      const parts = [...r.querySelectorAll('[data-s]')].filter((el) => +el.dataset.s < chunk.e && +el.dataset.e > chunk.s && !el.dataset.heading);
      parts.forEach((el, i) => { el.classList.add('hit-part'); if (i === 0) el.classList.add('hit-first'); if (i === parts.length - 1) el.classList.add('hit-last'); });
      // 검색한 부분 바로 위에 표시 줄(쪽 번호, 원본이 있으면 그 쪽을 여는 링크)
      if (parts.length) {
        const pg = pageRange(d, chunk);
        const label = document.createElement('div');
        label.className = 'hit-label';
        label.innerHTML = `<span>검색한 부분${pg ? ` · ${pg}` : ''}</span>${d.src ? origLink(d, hitPage, hitPage != null && kind === 'PDF' ? `원본 ${hitPage}쪽 열기 ↗` : '원본 열기 ↗', 'orig-inline') : ''}`;
        parts[0].before(label);
      }
      if (q) {
        const words = [...new Set(q.toLowerCase().match(/[a-z0-9_.\-]{2,}|[\uac00-\ud7a3]{2,}/g) || [])];
        parts.forEach((el) => markWords(el, words));
      }
      const target = parts[0] || [...r.querySelectorAll('[data-heading]')].find((x) => x.dataset.heading === chunk.heading?.split(' > ').pop());
      if (target) target.scrollIntoView({ block: 'center' });
    }
  }

  // 문서의 주제·내 분류·관련 문서(빌드 때 계산, 추가한 파일은 브라우저에서 계산)
  function docOrg(docId) {
    if (!ORG) return {};
    if (docId < ORG.docTopic.length) {
      const category = ORG.categories ? ORG.categories.list.findIndex((c) => c.docs.includes(docId)) : -1;
      return { topic: ORG.docTopic[docId], category: category >= 0 ? category : null, related: ORG.related[docId] };
    }
    return state.upOrg.get(docId) || {};
  }

  function renderTree() {
    const views = [['folder', '폴더']];
    if (ORG) views.push(['topic', '주제']);
    if (ORG?.categories) views.push(['category', '내 분류']);
    if (!views.some(([v]) => v === state.view)) state.view = 'folder';
    const bar = views.length > 1 ? `<div class="treebar">${views.map(([v, label]) => `<button type="button" data-view="${v}" class="${v === state.view ? 'on' : ''}">${label}</button>`).join('')}</div>` : '';
    const groups = [];
    const link = (d) => `<a href="#" data-doc="${d.id}">${esc(d.title)}${d.uploaded ? ' <small>추가</small>' : ''}${d.src && kindOf(d) ? ` <small class="kind">${kindOf(d)}</small>` : ''}</a>`;
    const uploaded = state.docs.filter((d) => d.uploaded);
    if (state.view === 'topic') {
      for (const t of ORG.topics) {
        const list = t.docs.map((i) => state.docs[i]).concat(uploaded.filter((d) => state.upOrg.get(d.id)?.topic === t.id));
        groups.push([t.terms.join(' · '), list, `대표 문서: ${state.docs[t.rep]?.title || ''}`]);
      }
      const rest = uploaded.filter((d) => state.upOrg.get(d.id)?.topic == null);
      if (rest.length) groups.push(['추가한 파일(분류 전: AI 검색을 켜면 분류)', rest]);
    } else if (state.view === 'category') {
      ORG.categories.list.forEach((c, i) => groups.push([c.name, c.docs.map((d) => state.docs[d]).concat(uploaded.filter((d) => state.upOrg.get(d.id)?.category === i)), c.desc]));
      const rest = uploaded.filter((d) => state.upOrg.get(d.id)?.category == null);
      if (rest.length) groups.push(['추가한 파일(분류 전)', rest]);
    } else {
      const m = new Map();
      state.docs.forEach((d) => {
        const g = d.uploaded ? '추가한 파일' : d.path.includes('/') ? d.path.split('/').slice(0, -1).join(' / ') : '(최상위)';
        if (!m.has(g)) m.set(g, []);
        m.get(g).push(d);
      });
      groups.push(...m.entries());
    }
    const open = state.view === 'folder' || groups.length <= 8;
    const cur = state.openDocId;
    $('#tree').innerHTML = bar + groups.map(([g, list, tip]) => `<details${open ? ' open' : ''}><summary${tip ? ` title="${esc(tip)}"` : ''}>${esc(g)} <small>${list.length}</small></summary>${list.map(link).join('')}</details>`).join('');
    if (cur != null) document.querySelectorAll('#tree a').forEach((a) => { if (+a.dataset.doc === cur) { a.classList.add('on'); a.closest('details').open = true; } });
  }

  // 추가한 파일을 기존 주제·내 분류에 넣고 관련 문서를 찾는다(모델이 분류에 쓴 모델과 같을 때).
  function organizeUploaded() {
    if (!ORG || !state.embedder || state.modelId !== ORG.model) return;
    const n = state.docs.length, dim = state.dim;
    const raw = docVectors(state.chunks, state.vectors, dim, n);
    const cen = new Float32Array(raw.length);
    for (let d = 0; d < n; d++) { for (let j = 0; j < dim; j++) cen[d * dim + j] = raw[d * dim + j] - ORG.mean[j]; normalizeAt(cen, d * dim, dim); }
    const dot = (a, ao, b, bo) => { let x = 0; for (let j = 0; j < dim; j++) x += a[ao + j] * b[bo + j]; return x; };
    const cats = ORG.categories ? Float32Array.from(ORG.categories.vectors) : null;
    for (const d of state.docs) {
      if (!d.uploaded) continue;
      let topic = null, best = -Infinity;
      for (const t of ORG.topics) { const x = dot(cen, d.id * dim, ORG.centroids, t.id * dim); if (x > best) { best = x; topic = t.id; } }
      let category = null;
      if (cats) { let bc = -Infinity; for (let c = 0; c < ORG.categories.list.length; c++) { const x = dot(raw, d.id * dim, cats, c * dim); if (x > bc) { bc = x; category = c; } } }
      state.upOrg.set(d.id, { topic, category, related: relatedOf(cen, d.id * dim, cen, n, dim, 5, d.id) });
    }
    renderTree();
  }

  // ---------- 파일 추가 ----------
  async function addFiles(files) {
    let added = 0;
    const newChunks = [];
    for (const f of files) {
      if (!/\.(md|markdown|txt)$/i.test(f.name)) continue;
      const { title, text, pages } = normalizeDoc(await f.text(), f.name.replace(/\.\w+$/, ''));
      const docId = state.docs.length;
      state.docs.push({ id: docId, path: f.webkitRelativePath || f.name, title, text, uploaded: true, ...(pages.length ? { pg: pages } : {}) });
      for (const c of chunkMarkdown(text)) {
        const chunk = { id: state.chunks.length, doc: docId, heading: c.heading, text: c.text, s: c.start, e: c.end };
        state.chunks.push(chunk);
        newChunks.push(chunk);
      }
      added++;
    }
    state.ms.addAll(newChunks.map(chunkDoc));
    renderTree();
    setStatus(`파일 ${added}개 추가(조각 ${newChunks.length}개). 키워드 검색에 바로 반영됨${state.embedder ? ', 의미 검색용 임베딩 시작' : ''}.`);
    if (state.embedder) { await embedPending(); setStatus(`추가한 문서 임베딩 완료: ${state.timings.uploadEmbed.chunks}개, 조각당 ${ms(state.timings.uploadEmbed.perChunkMs)}`); }
  }

  // ---------- 측정 모드 (?bench=e5) ----------
  async function bench(id) {
    const env = { userAgent: navigator.userAgent, cores: navigator.hardwareConcurrency, crossOriginIsolated: self.crossOriginIsolated, fromBase64: !!Uint8Array.fromBase64, protocol: location.protocol };
    const out = { env, docs: state.docs.length, chunks: state.chunks.length, keywordIndexMs: state.timings.keywordIndexMs };
    try {
      out.load = await loadModel(id);
      const queries = (DATA.benchQueries?.length ? DATA.benchQueries : ['설치 순서', '설정 파일은 어디에 있어?', 'how do I change the timeout?']).map((x) => (typeof x === 'string' ? { q: x } : x));
      const rankOf = (ids, expect) => { const i = ids.findIndex((id) => expect.some((e) => state.docs[state.chunks[id].doc].path.includes(e))); return i < 0 ? null : i + 1; };
      out.queries = [];
      const score = { keyword: { h1: 0, h5: 0 }, semantic: { h1: 0, h5: 0 }, hybrid: { h1: 0, h5: 0 } };
      let graded = 0;
      for (const { q, expect } of queries) {
        const times = [];
        const row = { q };
        for (const mode of ['keyword', 'semantic', 'hybrid']) {
          const res = await search(q, mode);
          if (mode === 'semantic') { times.push(res.timing.embedMs); for (let k = 0; k < 2; k++) times.push((await search(q, mode)).timing.embedMs); }
          if (expect) { const r = rankOf(res.ids, expect); row[mode] = r; if (r === 1) score[mode].h1++; if (r && r <= 5) score[mode].h5++; }
          if (mode === 'hybrid') row.top1 = res.ids.length ? `${state.docs[state.chunks[res.ids[0]].doc].path} › ${state.chunks[res.ids[0]].heading}` : null;
        }
        if (expect) graded++;
        times.sort((a, b) => a - b);
        row.embedMedianMs = +times[1].toFixed(1);
        out.queries.push(row);
      }
      if (graded) out.quality = Object.fromEntries(Object.entries(score).map(([m, v]) => [m, `hit@1 ${v.h1}/${graded}, hit@5 ${v.h5}/${graded}`]));
      // Node(빌드)에서 만든 벡터와 브라우저에서 만든 벡터가 같은지 확인
      const c = state.chunks[0], d = state.docs[c.doc];
      const r = await state.embedder.embedDoc([d.title, c.heading, c.text].filter(Boolean).join('\n'), d.title);
      let dot = 0;
      for (let j = 0; j < state.dim; j++) dot += r.vector[j] * state.vectors[j];
      out.nodeVsBrowserCosine = +dot.toFixed(5);
      if (performance.memory) out.jsHeapMB = Math.round(performance.memory.usedJSHeapSize / 1048576);
    } catch (e) {
      out.error = String(e && e.stack || e);
    }
    window.__LDS_BENCH = out;
    document.title = 'BENCH_DONE';
  }

  // ---------- 시작 ----------
  function init() {
    for (const c of state.chunks) if (c.text == null) c.text = state.docs[c.doc].text.slice(c.s, c.e);
    document.title = DATA.title;
    if (DATA.placeholder) $('#q').placeholder = DATA.placeholder;
    $('#brand').textContent = DATA.title;
    buildKeyword();
    renderTree();
    const ids = Object.keys(MAN.models);
    $('#modelSel').innerHTML = ids.length ? ids.map((id) => `<option value="${id}">${esc(MAN.models[id].label)}</option>`).join('') : '<option>모델 없음</option>';
    if (!ids.length) { $('#modelSel').disabled = true; $('#modelBtn').disabled = true; }
    setStatus(`문서 ${state.docs.length}개 · 조각 ${state.chunks.length}개 · 키워드 색인 ${ms(state.timings.keywordIndexMs)} · ${ids.length ? 'AI 검색은 「AI 검색 켜기」로 켭니다' : 'AI 모델 없이 키워드 검색만'}`);

    const run = async () => {
      const q = $('#q').value.trim();
      if (!q) return;
      const mode = document.querySelector('input[name=mode]:checked').value;
      renderResults(await search(q, mode));
    };
    $('#searchForm').addEventListener('submit', (e) => { e.preventDefault(); run(); });
    let timer;
    $('#q').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { if (!state.embedder) run(); }, 200); });
    document.querySelectorAll('input[name=mode]').forEach((r) => r.addEventListener('change', run));
    $('#results').addEventListener('click', (e) => {
      const b = e.target.closest('.hit');
      if (!b) return;
      document.querySelectorAll('.hit.on').forEach((x) => x.classList.remove('on'));
      b.classList.add('on');
      const c = state.chunks[+b.dataset.id];
      openDoc(c.doc, c, state.last?.q);
    });
    $('#tree').addEventListener('click', (e) => {
      const v = e.target.closest('.treebar button');
      if (v) { state.view = v.dataset.view; renderTree(); return; }
      const a = e.target.closest('a[data-doc]');
      if (!a) return;
      e.preventDefault();
      openDoc(+a.dataset.doc);
    });
    $('#reader').addEventListener('click', (e) => {
      const a = e.target.closest('.related a[data-doc]');
      if (a) { e.preventDefault(); openDoc(+a.dataset.doc); return; }
      const c = e.target.closest('.chip[data-view]');
      if (c) { state.view = c.dataset.view; renderTree(); document.querySelector('#tree a.on')?.scrollIntoView({ block: 'center' }); }
    });
    $('#modelBtn').addEventListener('click', async () => {
      const id = $('#modelSel').value;
      $('#modelBtn').disabled = true;
      try {
        const T = await loadModel(id);
        setStatus(`AI 검색 켜짐: ${T.model} · 준비 ${ms(T.totalMs)} (모델 읽기 ${ms(T.modelLoadMs)}, 변환 ${ms(T.modelDecodeMs)}, 초기화 ${ms(T.sessionMs)})`);
        $('#modelBtn').textContent = 'AI 검색 켜짐';
        run();
      } catch (e) {
        console.error(e);
        setStatus(`AI 모델을 켜지 못했습니다: ${e.message}`);
        $('#modelBtn').disabled = false;
      }
    });
    $('#fileIn').addEventListener('change', (e) => addFiles([...e.target.files]));
    $('#perfBtn').addEventListener('click', () => { $('#perfText').textContent = JSON.stringify(state.timings, (k, v) => (typeof v === 'number' ? Math.round(v * 10) / 10 : v), 2); $('#perf').showModal(); });

    if (params.get('bench')) { bench(params.get('bench')); return; }
    // 바로가기 링크: index.html?q=검색어&model=e5&open=1
    (async () => {
      if (params.get('model') && MAN.models[params.get('model')]) { $('#modelSel').value = params.get('model'); $('#modelBtn').click(); while (!state.embedder && $('#modelBtn').disabled) await new Promise((r) => setTimeout(r, 100)); }
      if (params.get('q')) { $('#q').value = params.get('q'); await run(); if (params.get('open')) $('#results .hit')?.click(); }
      document.documentElement.dataset.ready = '1';
    })();
  }
  init();
})();
