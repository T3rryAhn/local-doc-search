// Node(onnxruntime-node)와 브라우저(onnxruntime-web) 양쪽에서 같은 코드로 임베딩한다.
export async function createEmbedder({ ort, Tokenizer, spec, onnx, external = null, tokenizerJson, tokenizerConfig, executionProviders }) {
  const tokenizer = new Tokenizer(tokenizerJson, tokenizerConfig);
  const options = { executionProviders, graphOptimizationLevel: 'all' };
  if (external) options.externalData = [{ path: spec.external.split('/').pop(), data: external }];
  const session = await ort.InferenceSession.create(onnx, options);
  const needsTokenType = session.inputNames.includes('token_type_ids');

  async function embed(text) {
    const enc = tokenizer.encode(text);
    let ids = enc.ids;
    const truncated = ids.length > spec.maxTokens;
    if (truncated) ids = ids.slice(0, spec.maxTokens);
    const n = ids.length;
    const tensor = (arr) => new ort.Tensor('int64', BigInt64Array.from(arr, (x) => BigInt(x)), [1, n]);
    const feeds = { input_ids: tensor(ids), attention_mask: tensor(new Array(n).fill(1)) };
    if (needsTokenType) feeds.token_type_ids = tensor(new Array(n).fill(0));
    const out = await session.run(feeds);
    let v;
    if (spec.pooling === 'sentence_embedding' && out.sentence_embedding) {
      v = Float32Array.from(out.sentence_embedding.data);
    } else {
      const h = out.last_hidden_state.data;
      const d = out.last_hidden_state.dims[2];
      v = new Float32Array(d);
      for (let t = 0; t < n; t++) for (let j = 0; j < d; j++) v[j] += h[t * d + j];
      for (let j = 0; j < d; j++) v[j] /= n;
    }
    let norm = 0;
    for (let j = 0; j < v.length; j++) norm += v[j] * v[j];
    norm = Math.sqrt(norm) || 1;
    for (let j = 0; j < v.length; j++) v[j] /= norm;
    for (const k in out) out[k].dispose?.();
    return { vector: v, tokens: n, truncated };
  }

  return {
    spec,
    tokenizer,
    embedQuery: (q) => embed(spec.queryText(q)),
    embedDoc: (text, title) => embed(spec.docText(text, title)),
  };
}

// 정규화된 벡터 행렬(Float32Array, count x dim)에서 내적 상위 k개.
export function topK(matrix, dim, query, k = 50) {
  const count = matrix.length / dim;
  const scores = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    let s = 0;
    const o = i * dim;
    for (let j = 0; j < dim; j++) s += matrix[o + j] * query[j];
    scores[i] = s;
  }
  const idx = Array.from({ length: count }, (_, i) => i);
  idx.sort((a, b) => scores[b] - scores[a]);
  return idx.slice(0, k).map((i) => ({ index: i, score: scores[i] }));
}
