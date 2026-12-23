// 빌드 전용: 조각마다 「현장 사람이 칠 법한 예상 질문」을 로컬 또는 자체 서버의 LLM으로 만들어 캐시에 쌓는다.
// 포털에는 LLM이 들어가지 않는다. 만든 질문은 키워드 색인과 임베딩 입력에 같이 들어간다.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const PROMPT_VERSION = 1;
const keyOf = (title, c) => crypto.createHash('sha1').update(`${title}\n${c.heading || ''}\n${c.text}`).digest('hex').slice(0, 20);

export function buildPrompt(title, c, n = 5) {
  return `다음은 기술 문서의 한 부분이다. 현장 엔지니어가 이 부분을 찾으려고 검색창에 칠 법한 질문을 한국어로 ${n}개 써라.
- 문서에 나온 용어를 그대로 쓰지 말고, 그 용어를 모르는 사람의 평소 말투로 쓴다(예: 「타임아웃」 대신 「응답이 너무 늦으면 끊기」).
- 이 부분에 실제로 답이 있는 질문만 쓴다.
- 한 줄에 하나, 번호·설명 없이 질문만.

문서 제목: ${title}
${c.heading ? `소제목: ${c.heading}\n` : ''}부분:
${c.text.slice(0, 2500)}`;
}

// api: 'ollama'(기본, /api/chat, 생각 모드 끔) | 'openai'(/v1/chat/completions 호환 서버, 자체 LLM 게이트웨이 등)
async function ask({ url, api, model, key }, prompt) {
  const base = url.replace(/\/+$/, '');
  if (api === 'openai') {
    const r = await fetch(`${base}/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify({ model, temperature: 0.3, max_tokens: 300, messages: [{ role: 'user', content: prompt }] }) });
    if (!r.ok) throw new Error(`HTTP ${r.status} ${await r.text()}`);
    return (await r.json()).choices?.[0]?.message?.content || '';
  }
  const r = await fetch(`${base}/api/chat`, { method: 'POST', body: JSON.stringify({ model, think: false, stream: false, options: { temperature: 0.3, num_predict: 300 }, messages: [{ role: 'user', content: prompt }] }) });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${await r.text()}`);
  return (await r.json()).message?.content || '';
}

export function parseQuestions(text, n = 5) {
  return String(text).replace(/<think>[\s\S]*?<\/think>/g, '').split('\n')
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').replace(/^["'「]|["'」]$/g, '').trim())
    .filter((l) => l.length >= 4 && l.length <= 120).slice(0, n);
}

// docs/chunks에 c.qs를 채운다. gen이 없으면 캐시에 있는 것만 붙인다.
// only: 경로 접두어 목록(이것으로 시작하는 문서만 생성). 캐시는 몇 조각마다 저장해 중단돼도 이어 간다.
export async function attachQuestions({ docs, chunks, cachePath, gen = null, only = null, log = console.log }) {
  const cache = fs.existsSync(cachePath) ? JSON.parse(fs.readFileSync(cachePath, 'utf8')) : { version: PROMPT_VERSION, entries: {} };
  const save = () => { fs.mkdirSync(path.dirname(cachePath), { recursive: true }); fs.writeFileSync(cachePath, JSON.stringify(cache)); };
  const want = (c) => !only || only.some((p) => docs[c.doc].path.startsWith(p));
  const todo = gen ? chunks.filter((c) => want(c) && !cache.entries[keyOf(docs[c.doc].title, c)]) : [];
  if (todo.length) log(`questions: ${todo.length}조각 생성 시작 (${gen.model} @ ${gen.url})`);
  const t0 = performance.now();
  let done = 0, failed = 0;
  for (const c of todo) {
    const title = docs[c.doc].title;
    try {
      const qs = parseQuestions(await ask(gen, buildPrompt(title, c)));
      if (qs.length) cache.entries[keyOf(title, c)] = { q: qs, model: gen.model, v: PROMPT_VERSION };
      else failed++;
    } catch (e) { failed++; log(`warn: questions ${docs[c.doc].path} › ${c.heading}: ${e.message}`); }
    done++;
    if (done % 10 === 0 || done === todo.length) {
      save();
      const per = (performance.now() - t0) / done;
      log(`questions: ${done}/${todo.length} (${(per / 1000).toFixed(1)}s/조각, 남은 시간 약 ${Math.round(((todo.length - done) * per) / 60000)}분, 실패 ${failed})`);
    }
  }
  let attached = 0;
  for (const c of chunks) { const e = cache.entries[keyOf(docs[c.doc].title, c)]; if (e) { c.qs = e.q; attached++; } }
  if (todo.length) save();
  return { attached, generated: done - failed, failed };
}
