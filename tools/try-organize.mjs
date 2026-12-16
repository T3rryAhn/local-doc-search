// 빌드된 포털의 데이터로 분류 결과를 빠르게 확인한다(재빌드 없이). 사용법: node tools/try-organize.mjs <포털> <모델> [topics]
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { organize } from '../src/organize.js';
const [portal, model = 'e5', topics] = process.argv.slice(2);
const ctx = { window: {}, parts: {}, LDS_PART(k, i, b) { (ctx.parts[k] ||= [])[i] = b; } };
vm.createContext(ctx);
for (const f of ['data/docs.js', 'data/manifest.js']) vm.runInContext(fs.readFileSync(path.join(portal, f), 'utf8'), ctx);
const man = ctx.window.LDS_MANIFEST.models[model];
for (const f of man.vectors.files) vm.runInContext(fs.readFileSync(path.join(portal, f), 'utf8'), ctx);
const buf = Buffer.concat(ctx.parts[model].map((b) => Buffer.from(b, 'base64')));
const vectors = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
const { docs, chunks } = ctx.window.LDS_DATA;
const t = performance.now();
const o = await organize({ docs, chunks, vectors, dim: man.dim, topics: topics ? +topics : undefined });
console.log(`k=${o.k} in ${(performance.now() - t).toFixed(0)}ms`);
for (const tp of o.topics) console.log(`[${tp.docs.length}] ${tp.terms.join(' · ')}  | 대표: ${docs[tp.rep].title}  | 예: ${tp.docs.slice(1, 4).map((d) => docs[d].title).join(', ')}`);
for (const d of [0, 50, 150, 300].filter((d) => d < docs.length)) console.log(`관련 ${docs[d].title} -> ${o.related[d].map(([j, s]) => `${docs[j].title}(${s})`).join(', ')}`);
