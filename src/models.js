// 지원 임베딩 모델 명세. 파일 경로는 Hugging Face 저장소 구조 기준.
export const MODELS = {
  e5: {
    id: 'e5',
    label: 'multilingual-e5-small (int8)',
    repo: 'Xenova/multilingual-e5-small',
    onnx: 'onnx/model_quantized.onnx',
    external: null,
    dim: 384,
    maxTokens: 512,
    pooling: 'mean',
    queryText: (q) => `query: ${q}`,
    docText: (text) => `passage: ${text}`,
  },
  gemma: {
    id: 'gemma',
    label: 'EmbeddingGemma 300M (q4)',
    repo: 'onnx-community/embeddinggemma-300m-ONNX',
    onnx: 'onnx/model_q4.onnx',
    external: 'onnx/model_q4.onnx_data',
    dim: 768,
    maxTokens: 1024,
    pooling: 'sentence_embedding',
    queryText: (q) => `task: search result | query: ${q}`,
    docText: (text, title) => `title: ${title || 'none'} | text: ${text}`,
  },
};
