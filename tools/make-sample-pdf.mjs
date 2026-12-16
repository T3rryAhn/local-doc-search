#!/usr/bin/env node
// 시험용 PDF 만들기: md 문서를 간단한 HTML로 바꿔 헤드리스 Edge로 인쇄한다(머리글 = 문서 제목, 바닥글 = 쪽 번호).
// 사용법: node tools/make-sample-pdf.mjs <입력.md> <출력.pdf> [<입력.md> <출력.pdf> ...]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { normalizeDoc } from '../src/chunk.js';

const pairs = process.argv.slice(2);
if (!pairs.length || pairs.length % 2) { console.error('usage: node tools/make-sample-pdf.mjs <in.md> <out.pdf> [...]'); process.exit(2); }
const exe = process.env.BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const inline = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
function mdToHtml(md) {
  const out = [];
  const lines = md.split('\n');
  let para = [], list = null, code = null;
  const flush = () => { if (para.length) out.push(`<p>${inline(para.join(' '))}</p>`); para = []; if (list) out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`); list = null; };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*(```|~~~)/.test(l)) { if (code) { out.push(`<pre>${esc(code.join('\n'))}</pre>`); code = null; } else { flush(); code = []; } continue; }
    if (code) { code.push(l); continue; }
    const h = l.match(/^(#{1,6})\s+(.*)$/);
    if (h) { flush(); out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); continue; }
    if (/^\s*\|/.test(l)) {
      flush();
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(lines[i++]);
      i--;
      const cells = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => inline(c.trim()));
      const body = rows.filter((r) => !/^\s*\|?\s*:?-{2,}/.test(r));
      out.push(`<table>${body.map((r, k) => `<tr>${cells(r).map((c) => (k ? `<td>${c}</td>` : `<th>${c}</th>`)).join('')}</tr>`).join('')}</table>`);
      continue;
    }
    const li = l.match(/^\s*([-*+]|\d+\.)\s+(.*)$/);
    if (li) { if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para = []; } const tag = /\d/.test(li[1]) ? 'ol' : 'ul'; if (!list || list.tag !== tag) { if (list) flush(); list = { tag, items: [] }; } list.items.push(li[2]); continue; }
    if (!l.trim()) { flush(); continue; }
    if (list && /^\s{2,}\S/.test(l)) { list.items[list.items.length - 1] += ' ' + l.trim(); continue; }
    if (list) flush();
    para.push(l.trim());
  }
  if (code) out.push(`<pre>${esc(code.join('\n'))}</pre>`);
  flush();
  return out.join('\n');
}

const port = 9700 + Math.floor(Math.random() * 100);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lds-pdf-'));
const browser = spawn(exe, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let target;
for (let i = 0; i < 50 && !target; i++) { await sleep(200); try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page'); } catch {} }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0; const pending = new Map();
ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const send = (method, params = {}) => new Promise((r) => { const id = ++seq; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });

for (let k = 0; k < pairs.length; k += 2) {
  const [src, dst] = [path.resolve(pairs[k]), path.resolve(pairs[k + 1])];
  const { title, text } = normalizeDoc(fs.readFileSync(src, 'utf8'), path.basename(src, '.md'));
  const html = `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title><style>
    body{font-family:'Malgun Gothic',sans-serif;font-size:10.5pt;line-height:1.6;color:#222;word-break:keep-all}
    h1{font-size:20pt;margin:0 0 12pt} h2{font-size:15pt;margin:16pt 0 6pt} h3{font-size:12.5pt;margin:12pt 0 4pt}
    pre{font:9pt Consolas,monospace;background:#f4f4f4;padding:6pt;white-space:pre-wrap} code{font-family:Consolas,monospace}
    table{border-collapse:collapse;font-size:9.5pt} td,th{border:1px solid #bbb;padding:2pt 5pt}</style>${mdToHtml(text)}`;
  const tmp = path.join(profile, `doc${k}.html`);
  fs.writeFileSync(tmp, html);
  await send('Page.navigate', { url: pathToFileURL(tmp).href });
  await sleep(800);
  const r = await send('Page.printToPDF', {
    printBackground: true, displayHeaderFooter: true, paperWidth: 8.27, paperHeight: 11.69, marginTop: 0.8, marginBottom: 0.8, marginLeft: 0.7, marginRight: 0.7,
    headerTemplate: `<div style="font-size:8px;width:100%;text-align:right;padding-right:0.7in;color:#888">${esc(title)} · 예시 가이드</div>`,
    footerTemplate: '<div style="font-size:8px;width:100%;text-align:center;color:#888">- <span class="pageNumber"></span> -</div>',
  });
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, Buffer.from(r.result.data, 'base64'));
  console.log(`${dst} ${(fs.statSync(dst).size / 1024).toFixed(0)}KB`);
}
ws.close(); browser.kill(); await sleep(400);
try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
