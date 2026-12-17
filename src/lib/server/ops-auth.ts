import "server-only";
import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";

/**
 * 운영(관리) API 인증. 공개 관리자 화면은 만들지 않고, 비밀값을 아는 호출자(Vercel Cron 등)만 허용한다.
 *  - CRON_SECRET 이 없거나 32자 미만이면 운영 API 전체를 닫는다 (안전한 쪽으로 차단)
 *  - Authorization: Bearer <CRON_SECRET> 만 허용, 시간 차 공격을 피하려고 고정 시간 비교
 *  - 사용자 로그인 쿠키·Supabase 토큰으로는 절대 통과하지 않는다
 */
export function requireOps(req: Request): NextResponse | null {
  const secret = process.env.CRON_SECRET ?? "";
  if (secret.length < 32) {
    return NextResponse.json({ ok: false, code: "OPS_NOT_CONFIGURED", message: "운영 API 가 설정되지 않았습니다." }, { status: 503 });
  }
  const header = req.headers.get("authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7) : "";
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return NextResponse.json({ ok: false, code: "UNAUTHORIZED" }, { status: 401 });
  }
  return null;
}
