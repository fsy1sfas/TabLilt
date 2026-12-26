# Third-party notices

TabLilt's own source code is licensed under the MIT License. Dependencies, models and trademarks belong to their respective authors. The distribution includes license texts under `licenses/` in the extension folder.

| Component | Purpose | License and source |
| --- | --- | --- |
| Zipformer bilingual (standard) | On-device Mandarin and English dictation | [Apache 2.0 · csukuangfj / k2-fsa](https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20) |
| Zipformer Chinese 14M (lite) | On-device Mandarin dictation | [Apache 2.0 · csukuangfj / k2-fsa](https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-zh-14M-2023-02-23) |
| Silero VAD | Voice activity detection | [MIT · Silero Team](https://github.com/snakers4/silero-vad) |
| ONNX Runtime Web | Local WebAssembly inference | [MIT · Microsoft](https://github.com/microsoft/onnxruntime) and [third-party notices](licenses/ONNX-notices.txt) |
| jose | OpenID Connect token verification | [MIT · Filip Skokan](https://github.com/panva/jose) |
| Lucide | Interface icons | [ISC · Lucide Icons and Contributors](https://lucide.dev/license) |
| pinyin-pro | Local homophone and bookmark matching | [MIT · zh-lx](https://github.com/zh-lx/pinyin-pro) |

The selected voice models are distributed unmodified, with shorter filenames for local use. Sources, exact revisions, sizes and SHA-256 digests are in `scripts/assets.lock.json`. The release includes a copy of the selected asset entries. The build uses the original quantized encoder and joiner with the original full-precision decoder.

OpenAI, ChatGPT, Codex, Microsoft Edge, Chrome, Bilibili and the services in the site list are mentioned for interoperability. This project is independent and is not endorsed by those services. Users authorize their own account with OpenAI. A source-code license does not grant access to a subscription, waive service rules, or convey rights to any webpage data.

Build-only dependencies are pinned in the npm lockfile. Test browser profiles, synthetic speech, validation recordings and recorded browsing data are excluded from the source and release bundles.
