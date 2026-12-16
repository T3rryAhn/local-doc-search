#!/usr/bin/env node
// 헤드리스 Edge/Chrome으로 포털을 file://로 열어 ?bench=<모델> 측정값을 받아 온다. 브라우저 플래그로 보안을 풀지 않는다.
// 사용법: node tools/bench.mjs <포털 폴더> <모델 id> [브라우저 exe 경로]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [portal, model = 'e5', exe = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'] = process.argv.slice(2);
if (!portal) { console.error('usage: node tools/bench.mjs <portal> <model> [browser]'); process.exit(2); }
const port = 9300 + Math.floor(Math.random() * 500);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lds-bench-'));
const browser = spawn(exe, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let target;
for (let i = 0; i < 50 && !target; i++) {
  await sleep(200);
  try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page'); } catch {}
}
if (!target) { browser.kill(); throw new Error('browser did not start'); }

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0;
const pending = new Map();
const logs = [];
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Runtime.consoleAPICalled') logs.push(`[console.${m.params.type}] ${m.params.args.map((a) => a.value ?? a.description).join(' ')}`);
  if (m.method === 'Runtime.exceptionThrown') logs.push(`[exception] ${m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text}`);
  if (m.method === 'Log.entryAdded') logs.push(`[log.${m.params.entry.level}] ${m.params.entry.text} ${m.params.entry.url || ''}`);
});
const send = (method, params = {}) => new Promise((r) => { const id = ++seq; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
const evaluate = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true })).result?.result?.value;

await send('Runtime.enable');
await send('Log.enable');
const url = `${pathToFileURL(path.resolve(portal, 'index.html')).href}?bench=${model}`;
const t0 = Date.now();
await send('Page.navigate', { url });
let done = false;
while (Date.now() - t0 < 10 * 60 * 1000) {
  await sleep(500);
  if ((await evaluate('document.title')) === 'BENCH_DONE') { done = true; break; }
}
const result = done ? JSON.parse(await evaluate('JSON.stringify(window.__LDS_BENCH)')) : { error: 'timeout', status: await evaluate("document.querySelector('#status')?.textContent") };
result.wallMs = Date.now() - t0;
result.url = url;
console.log(JSON.stringify(result, (k, v) => (typeof v === 'number' ? Math.round(v * 10) / 10 : v), 2));
if (logs.length) console.log('--- browser logs ---\n' + logs.slice(0, 40).join('\n'));
ws.close();
browser.kill();
await sleep(500);
try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
