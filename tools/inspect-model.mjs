// 사용법: node tools/inspect-model.mjs [모델 폴더(build의 --model-root와 같음, 기본 models)]
// 각 모델 ONNX의 입력·출력 이름을 찍는다.
import path from 'node:path';
import * as ort from 'onnxruntime-node';
import { MODELS } from '../src/models.js';
const root = path.resolve(process.argv[2] || 'models');
for (const spec of Object.values(MODELS)) {
  const s = await ort.InferenceSession.create(path.join(root, spec.repo, spec.onnx));
  console.log(spec.repo, 'in:', s.inputNames, 'out:', s.outputNames);
}
