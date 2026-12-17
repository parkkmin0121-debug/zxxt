import "server-only";

/**
 * 서버 로그 기록 (민감 정보 자동 가림).
 * 가리는 것: JWT·Bearer 토큰, API/서비스 키 형태 문자열, 서명 URL 의 token 값, data: 이미지(사진 내용),
 * 이메일 주소, 환경변수에 들어 있는 실제 키 값. 긴 문자열은 잘라서 남긴다.
 * 사진 주소·신체 치수는 애초에 로그에 넣지 않는다 (호출하는 쪽 규칙).
 */
const SECRET_ENV = ["SUPABASE_SERVICE_ROLE_KEY", "FASHN_API_KEY", "CRON_SECRET"];

export function redact(input: string): string {
  let s = input;
  for (const name of SECRET_ENV) {
    const v = process.env[name];
    if (v && v.length >= 8) s = s.split(v).join(`[${name}]`);
  }
  return s
    .replace(/data:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi, "[data-url]")
    .replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[jwt]")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(/([?&](?:token|apikey|key|signature|X-Amz-Signature)=)[^&\s"']+/gi, "$1[redacted]")
    .replace(/\b(sk|pk|rk|fa)[-_][A-Za-z0-9_-]{12,}\b/g, "[key]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]");
}

function clip(v: unknown, depth = 0): unknown {
  if (typeof v === "string") return redact(v.length > 500 ? v.slice(0, 500) + "…" : v);
  if (v instanceof Error) return { name: v.name, message: redact(v.message.slice(0, 300)) };
  if (Array.isArray(v)) return depth > 3 ? "[…]" : v.slice(0, 20).map((x) => clip(x, depth + 1));
  if (v && typeof v === "object") {
    if (depth > 3) return "[…]";
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      out[k] = /token|secret|password|authorization|apikey|cookie/i.test(k) ? "[redacted]" : clip(x, depth + 1);
    }
    return out;
  }
  return v;
}

export function logEvent(level: "info" | "warn" | "error", tag: string, data: Record<string, unknown> = {}) {
  const line = JSON.stringify({ level, tag, at: new Date().toISOString(), ...(clip(data) as object) });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}
