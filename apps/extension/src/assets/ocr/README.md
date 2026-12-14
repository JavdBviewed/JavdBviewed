# 站内识别用的本地 OCR 资源

识图页「站内识别」在本机把图上的文字读出来找番号，全程不联网。资源都在这个目录里，
运行期只走 `chrome.runtime.getURL()`，不会去 CDN 拉任何东西。

| 文件 | 来源 | 说明 |
|------|------|------|
| `worker.min.js` | npm `tesseract.js@7` 的 `dist/worker.min.js` | OCR 跑在 Worker 里，不阻塞界面 |
| `tesseract-core-lstm.wasm.js` | npm `tesseract.js-core@7` 的同名文件（LSTM 版） | wasm 内嵌，不需要再带 `.wasm` |
| `lang/eng.traineddata.gz` | tessdata_fast 的 `eng.traineddata` 压成 gz | 只认拉丁字母番号，够用且最小 |

前两个文件是构建时从依赖复制出来的（`pnpm ocr:assets`，`pnpm build:extension` 会先自动跑一遍），
不入库；`lang/eng.traineddata.gz` 入库，保证离线也能构建。

许可证：`tesseract.js` / `tesseract.js-core` 为 Apache-2.0，`tessdata_fast` 的语言包同属 Apache-2.0。
