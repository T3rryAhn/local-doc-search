# local-doc-search (가칭)

> Serverless, install-free document search that runs from `file://`.
> Double-click `index.html` → keyword + semantic (embedding) search over your own docs, on a plain office PC with no GPU, no server, no installer.

서버도, 설치 프로그램도, GPU도 없이 **폴더 하나를 복사해서 `index.html`을 더블클릭**하면 내 문서를 키워드와 의미(AI 임베딩)로 검색합니다. 인터넷이 막힌 폐쇄망 PC를 염두에 두고 만들었습니다.

## 무엇이 되나
- **키워드 검색**: 영문·식별자(`a.b.c`, `snake_case`)는 통째로 + 조각, 한글은 2글자 단위. 동의어 사전으로 질의 확장.
- **의미 검색**: 브라우저(WASM, CPU 1스레드)에서 질문만 임베딩하고, 문서 벡터는 빌드 때 미리 계산.
- **섞어서(하이브리드)**: 두 결과를 순위 융합(RRF).
- **내 파일 추가**: `.md`/`.txt`를 화면에서 추가하면 바로 키워드 검색, 모델이 켜져 있으면 브라우저에서 임베딩.
- **검색한 부분 정확히 보기**: 결과는 문서 단위로 묶고, 누르면 문서 전체를 열되 **검색된 조각의 글자 범위만** 표시하고 그 자리로 이동. 조각은 원문 글자 위치(시작~끝)로만 저장해 본문을 두 번 담지 않음.
- **원본 파일 링크(PDF는 쪽까지)**: PDF를 문서 폴더에 넣으면 빌드 때 쪽별 본문을 뽑아 검색하고, 결과에 「3~4쪽」, 본문 보기에 쪽 구분선과 「원본 3쪽 열기」(`원본.pdf#page=3`, 브라우저 내장 PDF 뷰어)를 붙임. Word·엑셀 등은 같은 이름의 `.md`/`.txt`를 옆에 두면 그 본문으로 검색하고 원본은 링크.
- **예상 질문(선택, 빌드 때 LLM)**: 조각마다 「그 용어를 모르는 사람이 칠 법한 질문」을 로컬 또는 자체 서버의 LLM으로 만들어 키워드 색인과 임베딩에 같이 넣음. 포털에는 LLM이 들어가지 않음.
- **자동 정리(LLM 없이 임베딩만)**: 빌드 때 문서를 주제별로 자동 분류(k-means, 주제 이름은 c-TF-IDF 단어 3개), 설정에 적은 **내 분류**(이름+설명)에 문서를 배정, 문서마다 **관련 문서 5개**. 화면에서 추가한 파일도 AI 검색을 켜면 같은 방식으로 분류·연결.

![쿠버네티스 한국어 문서 샘플 검색 화면](docs/screenshot-k8s-ko.png)

## 어떻게 `file://`에서 도나
브라우저는 `file://`에서 `fetch()`, ES 모듈, Worker를 막습니다. 그래서:

| 막히는 것 | 우회 |
|---|---|
| `fetch()`로 모델·데이터 읽기 | 모든 데이터를 `<script>`로 읽는 `.js`로 포장(바이너리는 8MB씩 base64) |
| ES 모듈(`type="module"`) | 런타임을 esbuild로 IIFE 하나(`window.LDS`)로 번들 |
| ONNX Runtime의 WASM 파일 로드 | `ort.env.wasm.wasmBinary`에 바이트를 직접 넣음 |
| 멀티스레드 WASM(SharedArrayBuffer) | `numThreads = 1`로 단일 스레드 |
| 모델 조각 순차 로드가 느림 | 조각 스크립트를 한꺼번에 주입해 병렬 파싱(11.3초 → 1.3초) |

## 빌드
```bash
npm install
node scripts/build.mjs \
  --content examples/content \
  --config examples/ldsearch.config.json \
  --model-root path/to/models \
  --models e5 \
  --out out/example
# out/example/index.html 을 더블클릭
```
Windows PowerShell에서는 한 줄로:
```powershell
node scripts/build.mjs --content examples/content --config examples/ldsearch.config.json --model-root C:\path\to\models --models e5 --out out\example
```
- `--model-root`: Hugging Face 모델을 받아 둔 폴더
- `--models`: `e5` | `gemma` | `e5,gemma` | `none`
모델 폴더 구조는 Hugging Face 저장소와 같습니다(`<model-root>/Xenova/multilingual-e5-small/...`).

| id | 모델 | 포털 크기(모델분) | 라이선스 |
|---|---|---|---|
| `e5` | `Xenova/multilingual-e5-small` int8 | 약 170MB | MIT |
| `gemma` | `onnx-community/embeddinggemma-300m-ONNX` q4 | 약 280MB | Gemma Terms of Use |

`none`이면 모델 없이 키워드 검색만 하는 수 MB짜리 포털이 됩니다.

## 원본 파일과 쪽 번호
문서 폴더에 원본을 함께 두면 빌드가 짝을 지어 포털의 `files/`로 복사하고 링크를 겁니다.

| 문서 폴더에 있는 것 | 검색에 쓰는 본문 | 원본 링크 | 쪽 번호 |
|---|---|---|---|
| `가이드.pdf`만 | PDF에서 뽑은 본문(pdf.js, 빌드 때만) | `가이드.pdf` | 쪽마다 |
| `가이드.pdf` + `가이드.md`(또는 `가이드.pdf.md`) | md 본문 | `가이드.pdf` | md 안의 쪽 표시대로 |
| `점검표.xlsx` + `점검표.md` | md 본문 | `점검표.xlsx`(파일만 열림) | md 안의 쪽 표시대로 |
| 머리말에 `source: ../원본/설계서.docx` 가 있는 md | md 본문 | 그 파일 | md 안의 쪽 표시대로 |
| 머리말에 `source: https://…` | md 본문 | 그 주소(복사 안 함) | md 안의 쪽 표시대로 |
| 짝 없는 Word·엑셀·한글 파일 | 없음(빌드 로그에 경고) | - | - |

- **쪽 표시**: 본문 안의 `<!-- page: 12 -->`(또는 `<!-- 쪽: 12 -->`)는 그 자리부터 12쪽, pdftotext가 넣는 쪽 구분 문자(`\f`)는 다음 쪽 시작으로 읽습니다. 다른 도구로 뽑은 텍스트도 쪽 표시만 있으면 쪽 번호가 붙습니다.
- **PDF 본문 추출**: 글자가 본문보다 큰 짧은 줄은 제목으로, 고정폭 글꼴 줄은 코드 블록으로, 쪽마다 되풀이되는 머리글·바닥글·쪽 번호는 걷어 냅니다. 스캔 이미지 PDF(글자 없음)는 건너뜁니다(OCR 없음).
- **옵션**: `--originals none`(복사·링크 안 함), `--originals-base <주소>`(복사 없이 공유 폴더 등 그 주소 아래 같은 상대 경로로 링크).
- `#page=N`은 헤드리스 Edge 158에서 `file://`로 확인했습니다(포털의 링크를 누르면 새 탭에서 내장 PDF 뷰어가 3쪽을 염). Word·엑셀은 쪽으로 바로 갈 방법이 없어 파일만 엽니다.

![원본 링크 화면: 결과의 쪽 번호, 검색한 부분 위 「원본 3쪽 열기」](docs/screenshot-original-link.png)

시험 자료는 쿠버네티스 문서 몇 개를 `node tools/make-sample-pdf.mjs <in.md> <out.pdf> ...`로 인쇄한 PDF입니다(머리글·쪽 번호 바닥글 포함, 한글은 Word·한글처럼 어절 단위 줄바꿈).

## 예상 질문 (선택)
현장 사람의 말(「서버가 멈췄는지 주기적으로 확인」)과 문서의 용어(「활성 프로브」)가 다르면 키워드도 임베딩도 놓치기 쉽습니다. 빌드할 때 LLM으로 조각마다 예상 질문 5개를 만들어 그 차이를 메웁니다.

```bash
node scripts/build.mjs --content docs --out out/portal --models e5 --model-root path/to/models \
  --questions questions.json \
  --qgen-model gemma4:e4b-it-q4_K_M --qgen-url http://127.0.0.1:11434
```
- `--questions`: 질문 캐시 파일. 조각 내용의 해시로 저장해 다시 빌드하면 바뀐 조각만 새로 만듭니다. `--qgen-model` 없이 주면 캐시에 있는 것만 붙입니다(LLM 없는 PC에서 다시 빌드할 때).
- `--qgen-api ollama`(기본, 생각 모드 끔) 또는 `openai`(`/v1/chat/completions` 호환 서버). 키가 필요하면 환경 변수 `LDS_QGEN_KEY`.
- `--qgen-only 경로접두어,…`: 일부 폴더만 생성.
- 생성은 몇 조각마다 저장되므로 중간에 멈춰도 이어서 돌리면 됩니다.
- 질문은 키워드 색인의 `qs` 필드(가중치 1.5)와 임베딩 입력(제목·소제목·질문·본문)에 들어가고, 화면에 본문처럼 보이지는 않습니다.
- 개발 노트북(CPU)에서 gemma4 e4b q4로 조각당 약 16초입니다. 문서가 많으면 GPU가 있는 곳(자체 LLM 서버 등)에서 만들어 캐시 파일만 가져오는 편이 낫습니다.

## 설정 파일 (`--config`)
```json
{
  "title": "포털 제목",
  "placeholder": "검색창 안내 문구",
  "synonyms": [["타임아웃", "timeout", "제한시간"]],
  "topics": 14,
  "categories": [{ "name": "문제 해결", "desc": "디버깅, 오류 원인 찾기, 장애 대응" }],
  "benchQueries": [{ "q": "질문", "expect": ["정답 문서 경로 일부"] }]
}
```
`topics`를 빼면 문서 수에 맞춰 자동(√(문서 수/2), 4~30). `categories`의 설명문은 질의처럼 임베딩해서 가장 가까운 분류에 문서를 넣습니다.

## 공개 샘플로 해 보기
쿠버네티스 공식 문서 한국어판 일부(concepts·tasks·setup·tutorials, md 372개)를 받아 씁니다. 저장소에는 넣지 않습니다.
```bash
node scripts/fetch-sample.mjs samples/k8s-ko
node scripts/build.mjs --content samples/k8s-ko --config examples/k8s-ko.config.json \
  --model-root <모델 폴더> --models e5 --out out/k8s-ko
```
샘플 문서 출처: [kubernetes/website](https://github.com/kubernetes/website) `content/ko/docs`, © The Kubernetes Authors, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). 원문에서 Hugo 머리말·숏코드·주석을 걷어 내고 조각으로 나눠 씁니다.

## 측정 (개발 노트북, 헤드리스 Edge 158, `file://`)
쿠버네티스 한국어 샘플: 문서 372개 / 조각 약 5,100개. 개발 노트북 CPU는 Intel Core 7 240H(GPU 안 씀)이고, 사무용 PC에서는 더 느릴 수 있습니다(미측정).

| | e5-small | EmbeddingGemma |
|---|---|---|
| 포털 크기 | 201MB (문서·분류 데이터 14.9MB) | 311MB (모델 266MB) |
| 키워드 색인 만들기(열 때) | 0.8~1.0초 | 0.8~1.0초 |
| AI 검색 켜기(모델 병렬 로드) | 1.3~2.1초 | 2.5~6.0초 |
| 복사 직후·오랜만의 첫 실행 | 12~37초 (백신 검사·디스크 캐시 추정, 미확인) | 최대 55초 (같은 이유 추정) |
| 질문 1개 임베딩 | 13~22ms | 0.23~0.28초, 다른 시각에는 1.1~1.7초 (아래 참고) |
| 문서 조각 임베딩(빌드, Node) | 18~39ms/조각, 전체 1.5~3.3분 (실행마다 차이) | 다른 문서 묶음(907조각)에서는 282ms/조각, 이 샘플은 약 3.6초/조각·5시간 (아래 참고) |
| 문서 조각 임베딩(브라우저에서 파일 추가) | 56ms/조각 | 미측정 |
| JS 힙 | 약 700MB | 약 760~950MB |
| Node 벡터 vs 브라우저 벡터 | 코사인 1.0 | 코사인 1.0 |

Gemma 속도가 측정 시각마다 크게 달랐습니다. 같은 포털·같은 Edge인데 질문 1개가 낮에는 0.27초, 밤에는 1.1~1.7초였고, 빌드도 다른 문서 묶음 907조각에서는 282ms/조각이었는데 이 샘플에서는 평균 3.6초/조각이었습니다. 같은 시각에 e5는 정상 속도(13~17ms)였습니다. 남은 프로세스는 없었고 원인은 확인하지 못했습니다(하이브리드 CPU에서 백그라운드 프로세스가 효율 코어로 밀렸을 가능성 등 추정만). 현장 PC에서 브라우저를 앞에 띄운 상태로 다시 재야 합니다.

### 검색 정확도 (질문 10개, `examples/k8s-ko.config.json`)
정답 문서를 미리 정해 두고, 결과를 문서 단위로 묶은 뒤 상위에 들어오는지 셉니다. 정답 목록을 좁게 잡아서, 1순위가 사실상 맞는데도 틀린 걸로 세는 경우가 있습니다(예: 「특정 노드에만 파드가 뜨게」 → 「특정 노드에서만 파드 실행하기」). 질문 수가 적어 참고용입니다.

| 방식 | e5-small hit@1 | e5-small hit@5 | Gemma hit@1 | Gemma hit@5 |
|---|---|---|---|---|
| 키워드 | 3/10 | 8/10 | 3/10 | 8/10 |
| 의미 | 2/10 | 7/10 | 6/10 | 10/10 |
| 섞어서 | 2/10 | 8/10 | 7/10 | 9/10 |

Gemma는 뜻으로 찾기(의미)가 e5보다 확실히 낫습니다. 대신 모델이 크고 느립니다. 그래서 기본은 e5로 두고, 검색 품질이 더 중요하고 PC 사양이 받쳐 주면 Gemma를 고르는 쪽을 권합니다(`--models e5,gemma`로 둘 다 넣고 화면에서 고를 수 있음). 이 Gemma 포털은 글자 위치(s/e) 변경 전 코드로 빌드한 것이라 조각 수가 5,121개로 조금 다릅니다.

측정 도구: `node tools/bench.mjs <포털> <모델>` (헤드리스 Edge로 `?bench=<모델>`을 열어 결과 수집, 브라우저 보안 플래그는 끄지 않음), 화면 캡처: `node tools/shot.mjs`.

## 구조
```
src/        임베딩(Node·브라우저 공용), 청크(글자 위치·쪽 표시), 키워드 토크나이저, 자동 정리(organize), PDF 본문 추출(pdftext, 빌드 전용), 예상 질문 생성(questions, 빌드 전용), 런타임 엔트리
scripts/    build.mjs — 문서 → 포털 폴더, fetch-sample.mjs — 공개 샘플 받기
viewer/     index.html, app.js, style.css (포털 화면)
tools/      bench.mjs, shot.mjs, try-organize.mjs, inspect-model.mjs, make-sample-pdf.mjs
examples/   공개 예시 문서·설정, 쿠버네티스 샘플 설정(동의어·채점 질문)
```

## 남은 일
- Word·엑셀·한글 본문 직접 뽑기(지금은 같은 이름의 md/txt가 필요), 스캔 PDF OCR
- PDF 안에서 검색한 줄까지 칠하기(지금은 쪽까지만 이동, 포털에 pdf.js를 넣어야 함)
- 실제 업무 문서 PDF(표·2단 편집·머리글 변형)로 추출 품질 확인
- 주제 이름 품질(섞인 묶음은 단어 3개가 대표성이 약함), 빌드 때 로컬 LLM으로 주제 개요·요약 페이지 만들기(선택, 근거 조각 링크 필수)
- 추가한 파일 유지(IndexedDB), 포털에서 바로 다시 내보내기
- 모델 로드 메모리 줄이기, 벡터 int8 저장, 키워드 색인 미리 만들기(열 때 0.8~1.5초)
- 사무용 PC 실측, 더 큰 검색 품질 평가 세트
