#!/usr/bin/env node
// 헤드리스 Edge로 포털을 file://로 열어 화면을 PNG로 저장한다.
// 사용법: node tools/shot.mjs <포털 폴더> <out.png> "<쿼리스트링 예: q=검색어&model=e5&open=1>"
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [portal, outPng, query = '', exe = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'] = process.argv.slice(2);
const port = 9800 + Math.floor(Math.random() * 100);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lds-shot-'));
const browser = spawn(exe, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--window-size=1500,900', '--force-device-scale-factor=1', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let target;
for (let i = 0; i < 50 && !target; i++) { await sleep(200); try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page'); } catch {} }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0; const pending = new Map(); const errors = [];
ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description); if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value ?? a.description).join(' ')); });
const send = (method, params = {}) => new Promise((r) => { const id = ++seq; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
const evaluate = async (e) => (await send('Runtime.evaluate', { expression: e, returnByValue: true })).result?.result?.value;
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: `${pathToFileURL(path.resolve(portal, 'index.html')).href}${query ? '?' + query : ''}` });
const t0 = Date.now();
while (Date.now() - t0 < 120000 && (await evaluate('document.documentElement.dataset.ready')) !== '1') await sleep(300);
if (process.env.UPLOAD) {
  const doc = await send('DOM.getDocument');
  const node = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: '#fileIn' });
  await send('DOM.setFileInputFiles', { nodeId: node.result.nodeId, files: process.env.UPLOAD.split(';') });
  const t1 = Date.now();
  while (Date.now() - t1 < 120000 && !/완료|추가\(/.test(await evaluate("document.querySelector('#status').textContent")) ) await sleep(300);
  while (Date.now() - t1 < 120000 && /임베딩 중|시작/.test(await evaluate("document.querySelector('#status').textContent"))) await sleep(300);
  if (process.env.UPLOAD_Q) { await evaluate(`document.querySelector('#q').value=${JSON.stringify(process.env.UPLOAD_Q)}; document.querySelector('#searchForm').requestSubmit(); 1`); await sleep(1500); await evaluate("document.querySelector('#results .hit')?.click(); 1"); }
}
await sleep(400);
const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(outPng, Buffer.from(shot.result.data, 'base64'));
if (process.env.EVAL) console.log('EVAL:', JSON.stringify(await evaluate(process.env.EVAL), null, 1));
console.log(JSON.stringify({ saved: outPng, status: await evaluate("document.querySelector('#status').textContent"), errors }, null, 2));
ws.close(); browser.kill(); await sleep(400);
try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
