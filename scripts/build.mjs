#!/usr/bin/env node
// 사용법: node scripts/build.mjs --content <문서 폴더> --out <포털 폴더> --models e5,gemma --model-root <모델 폴더> [--config 설정.json] [--title 제목]
//         [--originals copy|none] [--originals-base <원본이 있는 곳의 URL>]
//         [--questions <예상 질문 캐시.json> [--qgen-model <모델> --qgen-url <주소> --qgen-api ollama|openai --qgen-only 경로접두어,…]]
// 결과 폴더는 서버 없이 index.html 더블클릭(file://)으로 연다.
// 원본 파일: PDF는 쪽별 본문을 뽑아 검색하고, 같은 이름의 md/txt가 있으면 그 본문을 쓰고 원본(PDF·Word·엑셀 등)은 링크만 건다.
//           원본은 포털의 files/ 아래로 복사한다(--originals none이면 복사·링크 안 함, --originals-base를 주면 복사 없이 그 주소로 링크).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import * as ort from 'onnxruntime-node';
import { Tokenizer } from '@huggingface/tokenizers';
import { MODELS } from '../src/models.js';
import { createEmbedder } from '../src/embed.js';
import { chunkMarkdown, normalizeDoc, embedText } from '../src/chunk.js';
import { attachQuestions } from '../src/questions.js';
import { organize } from '../src/organize.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith('--') ? [...a, [v.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : true]] : a), []));
const contentDir = path.resolve(args.content || 'content');
const outDir = path.resolve(args.out || 'out');
const modelRoot = path.resolve(args['model-root'] || 'models');
const modelIds = String(args.models || 'none').split(',').filter((m) => m && m !== 'none');
const PART = 8 * 1024 * 1024; // 원본 8MB씩 base64 스크립트로 나눈다
const TEXT_EXT = /\.(md|markdown|txt)$/i;
const ORIG_EXT = /\.(pdf|docx?|xlsx?|xlsm|pptx?|hwpx?|odt|ods|odp|rtf)$/i;
const originalsMode = args['originals-base'] ? 'base' : String(args.originals || 'copy');
const encodePath = (rel) => rel.split('/').map(encodeURIComponent).join('/');

const log = (...a) => console.log('[build]', ...a);
const js = (s) => JSON.stringify(s);

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name.startsWith('.')) return []; // 점으로 시작하는 파일·폴더는 건너뜀(.git, .source.txt 등)
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return walk(p);
    return TEXT_EXT.test(e.name) || ORIG_EXT.test(e.name) ? [p] : [];
  });
}

function writeParts(dirRel, key, bytes) {
  const n = Math.ceil(bytes.length / PART);
  const files = [];
  for (let i = 0; i < n; i++) {
    const rel = `${dirRel}/${key}.${i}.js`;
    const b64 = Buffer.from(bytes.subarray(i * PART, (i + 1) * PART)).toString('base64');
    fs.mkdirSync(path.join(outDir, dirRel), { recursive: true });
    fs.writeFileSync(path.join(outDir, rel), `LDS_PART(${js(key)},${i},${js(b64)});\n`);
    files.push(rel);
  }
  return { files, bytes: bytes.length };
}

// 0) 준비
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(path.join(outDir, 'assets'), { recursive: true });
fs.mkdirSync(path.join(outDir, 'data'), { recursive: true });
execFileSync(process.execPath, [path.join(ROOT, 'node_modules/esbuild/bin/esbuild'), path.join(ROOT, 'src/runtime-entry.js'), '--bundle', '--format=iife', '--global-name=LDS', '--platform=browser', '--target=es2022', '--minify', '--define:import.meta.url=__LDS_BASE_URL', `--outfile=${path.join(outDir, 'assets/runtime.js')}`], { stdio: 'inherit' });
for (const f of fs.readdirSync(path.join(ROOT, 'viewer'))) {
  const dst = f === 'index.html' ? path.join(outDir, f) : path.join(outDir, 'assets', f);
  fs.copyFileSync(path.join(ROOT, 'viewer', f), dst);
}

// 1) 문서 읽기·청크
const configPath = path.resolve(args.config || path.join(contentDir, 'ldsearch.config.json'));
const config = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, 'utf8')) : {};
const docs = [];
const chunks = [];
const relOf = (f) => path.relative(contentDir, f).split(path.sep).join('/');
const stem = (rel) => path.posix.basename(rel).replace(/\.[^.]+$/, '');
const files = walk(contentDir).map(relOf).sort();
const originals = files.filter((f) => ORIG_EXT.test(f));
const origSet = new Set(originals);
const linked = new Set();
const inputs = []; // { rel, norm, orig(원본 상대 경로) | url(외부 주소) }
for (const rel of files.filter((f) => TEXT_EXT.test(f))) {
  const raw = fs.readFileSync(path.join(contentDir, rel), 'utf8');
  // .txt는 첫 줄이 짧으면 제목으로 본다(마크다운 제목 표시가 없을 때)
  const firstLine = /\.txt$/i.test(rel) ? raw.replace(/^\uFEFF/, '').split(/\r?\n|\f/).find((l) => l.trim())?.trim() : null;
  const norm = normalizeDoc(raw, firstLine && firstLine.length <= 80 ? firstLine : stem(rel));
  let orig = null, url = null;
  if (norm.source) {
    if (/^[a-z][\w+.-]*:\/\//i.test(norm.source)) url = encodeURI(norm.source);
    else {
      const r = path.posix.normalize(path.posix.join(path.posix.dirname(rel), norm.source.replace(/\\/g, '/')));
      if (origSet.has(r)) orig = r;
      else log(`warn: ${rel}: source "${norm.source}"를 문서 폴더 안에서 찾지 못함(링크 없이 진행)`);
    }
  }
  if (!orig && !url) {
    // 같은 이름 짝: 가이드.md ↔ 가이드.pdf, 가이드.pdf.md ↔ 가이드.pdf
    const noExt = rel.replace(/\.[^./]+$/, '');
    orig = origSet.has(noExt) ? noExt : originals.find((o) => o.replace(/\.[^./]+$/, '') === noExt) || null;
  }
  if (orig) linked.add(orig);
  inputs.push({ rel, norm, orig, url });
}
// 짝이 없는 PDF는 쪽별 본문을 뽑는다.
const unpairedPdf = originals.filter((o) => /\.pdf$/i.test(o) && !linked.has(o));
if (unpairedPdf.length) {
  const { pdfToMarkdown } = await import('../src/pdftext.js');
  for (const rel of unpairedPdf) {
    const t = performance.now();
    try {
      const r = await pdfToMarkdown(fs.readFileSync(path.join(contentDir, rel)), { fallbackTitle: stem(rel) });
      if (r.chars < 20) { log(`warn: ${rel}: 글자를 거의 뽑지 못함(스캔 이미지 PDF로 보임, 건너뜀)`); continue; }
      inputs.push({ rel, norm: normalizeDoc(r.markdown, stem(rel)), orig: rel });
      log(`pdf: ${rel} ${r.numPages}쪽, ${r.chars}자, ${((performance.now() - t) / 1000).toFixed(1)}s`);
    } catch (e) {
      log(`warn: ${rel}: PDF를 읽지 못함(${e.message}), 건너뜀`);
    }
  }
}
const textless = originals.filter((o) => !linked.has(o) && !/\.pdf$/i.test(o));
if (textless.length) log(`warn: 본문을 뽑을 수 없는 원본 ${textless.length}개는 같은 이름의 .md/.txt를 옆에 두면 검색됨: ${textless.slice(0, 5).join(', ')}${textless.length > 5 ? ' …' : ''}`);

let copied = 0, copiedBytes = 0;
for (const { rel, norm, orig, url } of inputs.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))) {
  const docId = docs.length;
  const d = { id: docId, path: rel, title: norm.title, text: norm.text };
  if (norm.pages.length) d.pg = norm.pages;
  if (url && originalsMode !== 'none') d.src = url;
  else if (orig && originalsMode === 'base') d.src = String(args['originals-base']).replace(/\/?$/, '/') + encodePath(orig);
  else if (orig && originalsMode === 'copy') {
    const dst = path.join(outDir, 'files', ...orig.split('/'));
    if (!fs.existsSync(dst)) { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(path.join(contentDir, orig), dst); copied++; copiedBytes += fs.statSync(dst).size; }
    d.src = `files/${encodePath(orig)}`;
  }
  docs.push(d);
  for (const c of chunkMarkdown(norm.text)) chunks.push({ id: chunks.length, doc: docId, heading: c.heading, text: c.text, s: c.start, e: c.end });
}
log(`docs=${docs.length} chunks=${chunks.length} pdf=${unpairedPdf.length} linked=${docs.filter((d) => d.src).length} paged=${docs.filter((d) => d.pg).length}${copied ? ` copied=${copied} (${(copiedBytes / 1e6).toFixed(1)}MB)` : ''}`);
let organized = null;

// 1.5) 예상 질문: 캐시에 있으면 붙이고, --qgen-model이 있으면 없는 조각만 LLM으로 만든다(키는 환경 변수 LDS_QGEN_KEY).
if (args.questions) {
  const gen = args['qgen-model'] ? { model: String(args['qgen-model']), url: String(args['qgen-url'] || 'http://127.0.0.1:11434'), api: String(args['qgen-api'] || 'ollama'), key: process.env.LDS_QGEN_KEY || null } : null;
  const only = args['qgen-only'] ? String(args['qgen-only']).split(',').map((s) => s.trim()).filter(Boolean) : null;
  const r = await attachQuestions({ docs, chunks, cachePath: path.resolve(String(args.questions)), gen, only, log });
  log(`questions: ${r.attached}/${chunks.length}조각에 예상 질문 붙임${gen ? ` (이번에 생성 ${r.generated}, 실패 ${r.failed})` : ''}`);
}

// 2) 모델별: 문서 벡터 미리 계산 + 모델 파일을 스크립트로 포장
const manifest = { builtAt: new Date().toISOString(), models: {}, wasm: null };
for (const id of modelIds) {
  const spec = MODELS[id];
  if (!spec) throw new Error(`unknown model ${id}`);
  const dir = path.join(modelRoot, spec.repo);
  const tokenizerJson = JSON.parse(fs.readFileSync(path.join(dir, 'tokenizer.json'), 'utf8'));
  const tokenizerConfig = JSON.parse(fs.readFileSync(path.join(dir, 'tokenizer_config.json'), 'utf8'));
  const emb = await createEmbedder({ ort, Tokenizer, spec, onnx: path.join(dir, spec.onnx), tokenizerJson, tokenizerConfig, executionProviders: ['cpu'] });
  const t0 = performance.now();
  const mat = new Float32Array(chunks.length * spec.dim);
  let truncated = 0;
  for (const c of chunks) {
    const doc = docs[c.doc];
    const r = await emb.embedDoc(embedText(doc.title, c), doc.title);
    mat.set(r.vector, c.id * spec.dim);
    if (r.truncated) truncated++;
    if (c.id % 200 === 0) log(`${id} ${c.id}/${chunks.length}`);
  }
  const ms = performance.now() - t0;
  log(`${id}: embedded ${chunks.length} chunks in ${(ms / 1000).toFixed(1)}s (${(ms / chunks.length).toFixed(1)}ms/chunk, truncated=${truncated})`);
  if (!organized) {
    // 첫 번째 모델의 벡터로 주제 자동 분류·내 분류·관련 문서를 미리 계산한다.
    const t1 = performance.now();
    organized = { model: id, ...(await organize({ docs, chunks, vectors: mat, dim: spec.dim, topics: config.topics, categories: config.categories || [], embedText: async (t) => (await emb.embedQuery(t)).vector })) };
    log(`${id}: organized ${docs.length} docs into ${organized.topics.length} topics${organized.categories ? ` + ${organized.categories.list.length} categories` : ''} in ${((performance.now() - t1) / 1000).toFixed(1)}s`);
  }
  const vec = writeParts(`data/vectors`, id, new Uint8Array(mat.buffer));
  fs.mkdirSync(path.join(outDir, 'models', id), { recursive: true });
  fs.writeFileSync(path.join(outDir, 'models', id, 'tokenizer.js'), `LDS_JSON(${js(id + ':tokenizer')},${js({ tokenizerJson, tokenizerConfig })});\n`);
  const onnx = writeParts(`models/${id}`, `${id}.onnx`, fs.readFileSync(path.join(dir, spec.onnx)));
  const external = spec.external ? writeParts(`models/${id}`, `${id}.external`, fs.readFileSync(path.join(dir, spec.external))) : null;
  manifest.models[id] = { label: spec.label, dim: spec.dim, count: chunks.length, vectors: vec, tokenizer: `models/${id}/tokenizer.js`, onnx, external, docEmbedMsPerChunk: +(ms / chunks.length).toFixed(1) };
}
fs.writeFileSync(path.join(outDir, 'data/docs.js'), `window.LDS_DATA=${js({ title: args.title || config.title || '문서 검색', synonyms: config.synonyms || [], placeholder: config.placeholder || '', benchQueries: config.benchQueries || [], organize: organized, docs, chunks: chunks.map(({ text, ...c }) => c) })};\n`);
if (modelIds.length) manifest.wasm = writeParts('assets', 'ort-wasm', fs.readFileSync(path.join(ROOT, 'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm')));
fs.writeFileSync(path.join(outDir, 'data/manifest.js'), `window.LDS_MANIFEST=${js(manifest)};\n`);

const size = (p) => fs.statSync(p).isDirectory() ? fs.readdirSync(p).reduce((s, f) => s + size(path.join(p, f)), 0) : fs.statSync(p).size;
log(`out=${outDir} total=${(size(outDir) / 1e6).toFixed(1)}MB`);
for (const d of ['assets', 'data', 'models', 'files']) if (fs.existsSync(path.join(outDir, d))) log(`  ${d}: ${(size(path.join(outDir, d)) / 1e6).toFixed(1)}MB`);
