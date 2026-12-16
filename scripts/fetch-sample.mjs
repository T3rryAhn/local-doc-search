#!/usr/bin/env node
// 공개 샘플 받기: 쿠버네티스 공식 문서 한국어판(CC BY 4.0) 일부.
// 사용법: node scripts/fetch-sample.mjs <받을 폴더> [폴더1,폴더2,...]
// 출처: https://github.com/kubernetes/website (content/ko/docs), © The Kubernetes Authors, CC BY 4.0
import fs from 'node:fs';
import path from 'node:path';

const out = path.resolve(process.argv[2] || 'samples/k8s-ko');
const dirs = (process.argv[3] || 'concepts,tasks,setup,tutorials').split(',');
const REPO = 'kubernetes/website';
const api = async (p) => {
  const r = await fetch(`https://api.github.com/repos/${REPO}/${p}`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'local-doc-search-sample-fetch' } });
  if (!r.ok) throw new Error(`GitHub API ${r.status} ${p}`);
  return r.json();
};

const commit = (await api('commits/main')).sha;
const listing = await api(`contents/content/ko/docs?ref=${commit}`);
const files = [];
for (const d of dirs) {
  const entry = listing.find((x) => x.type === 'dir' && x.name === d);
  if (!entry) throw new Error(`no such folder: ${d}`);
  const tree = await api(`git/trees/${entry.sha}?recursive=1`);
  for (const t of tree.tree) if (t.type === 'blob' && t.path.endsWith('.md')) files.push(`${d}/${t.path}`);
}
console.log(`commit ${commit.slice(0, 10)} · ${files.length} files`);

let done = 0;
const queue = [...files];
await Promise.all(Array.from({ length: 8 }, async () => {
  while (queue.length) {
    const f = queue.shift();
    const r = await fetch(`https://raw.githubusercontent.com/${REPO}/${commit}/content/ko/docs/${f}`);
    if (!r.ok) throw new Error(`download ${r.status} ${f}`);
    const dst = path.join(out, f);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, Buffer.from(await r.arrayBuffer()));
    if (++done % 50 === 0) console.log(`${done}/${files.length}`);
  }
}));
fs.writeFileSync(path.join(out, '.source.txt'), `Kubernetes documentation (Korean), content/ko/docs/{${dirs.join(',')}}\nhttps://github.com/${REPO}/tree/${commit}/content/ko/docs\n© The Kubernetes Authors. Licensed under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/)\nFetched ${new Date().toISOString()}\n`);
console.log(`saved ${done} files -> ${out}`);
