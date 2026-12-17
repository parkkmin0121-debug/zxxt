// 단위 테스트용 TypeScript 불러오기 훅 (새 의존성 없음, Node 22 의 --experimental-transform-types 사용)
//  - "server-only" → 빈 모듈 (서버 전용 표시만 하는 패키지)
//  - "@/..." → 앱의 src 폴더,  확장자 없는 상대 경로 → .ts / .tsx
import { existsSync } from "node:fs"; import { fileURLToPath, pathToFileURL } from "node:url"; import path from "node:path";
const APP = process.env.ZXXT_APP_DIR;
export async function resolve(spec, ctx, next) {
  if (spec === "server-only") return { url: "data:text/javascript,export {}", shortCircuit: true };
  let s = spec;
  if (s.startsWith("@/")) s = pathToFileURL(path.join(APP, "src", s.slice(2))).href;
  else if ((s.startsWith("./") || s.startsWith("../")) && /\.tsx?(\?|$)/.test(ctx.parentURL ?? "")) s = new URL(s, ctx.parentURL).href;
  if (s.startsWith("file:")) {
    const u = new URL(s); const f = fileURLToPath(u);
    if (!path.extname(f)) for (const ext of [".ts", ".tsx", "/index.ts"]) if (existsSync(f + ext)) return { url: pathToFileURL(f + ext).href + u.search, shortCircuit: true, format: "module-typescript" };
  }
  return next(s, ctx);
}
