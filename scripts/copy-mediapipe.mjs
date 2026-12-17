// MediaPipe WASM 파일을 public/ 으로 복사 (외부 CDN 없이 우리 서버에서 제공)
import fs from "node:fs";
import path from "node:path";
const src = path.join("node_modules", "@mediapipe", "tasks-vision", "wasm");
const dst = path.join("public", "mediapipe", "wasm");
if (!fs.existsSync(src)) {
  console.warn("[copy-mediapipe] @mediapipe/tasks-vision 가 없어 건너뜀");
  process.exit(0);
}
fs.mkdirSync(dst, { recursive: true });
for (const f of fs.readdirSync(src)) fs.copyFileSync(path.join(src, f), path.join(dst, f));
console.log("[copy-mediapipe] wasm →", dst);
