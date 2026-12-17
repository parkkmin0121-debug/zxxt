import { NextResponse } from "next/server";
import { getSupabaseServer } from "@/lib/supabase/server";
import { getSupabaseAdmin } from "@/lib/server/supabase-admin";
import { beginDeletion, runAccountDeletion } from "@/lib/server/account-deletion";
import { logEvent } from "@/lib/server/log";

/**
 * 내 데이터 전체 삭제 / 회원 탈퇴 (서버에서 한 번에 처리)
 *  순서: ① 로그인 확인 → ② '삭제 중' 표시(새 업로드·변경 차단) → ③ Storage 파일 전부 삭제 + 남은 파일 0개 확인
 *        → ④ DB 삭제 또는 계정 삭제 → ⑤ 완료 표시 (탈퇴는 묘비 기록으로 남아, 옛 로그인 토큰으로 올리는 파일도 막음)
 *  중간에 서버가 죽으면 '삭제 중'이 남고, 운영 점검(maintenance)이 이어서 끝낸다.
 *  ②에서 하나라도 실패하면 ③을 하지 않는다 → 계정·데이터는 그대로 남아 다시 시도 가능
 *  (파일만 남고 계정이 사라지는 일, 즉 주인 없는 신체 사진이 남는 일을 막음)
 *  데이터 삭제(계정 유지) 때 AI 사용 기록은 한도 우회 방지를 위해 남긴다. 탈퇴하면 함께 삭제.
 */
export const runtime = "nodejs";
export const maxDuration = 120;
const BUDGET_MS = 90_000; // maxDuration(120초)보다 30초 짧게: 임대 해제·응답까지 시간 확보

export async function POST(req: Request) {
  const started = Date.now();
  const userClient = await getSupabaseServer();
  const admin = getSupabaseAdmin();
  if (!userClient || !admin) return NextResponse.json({ ok: false, code: "NOT_CONFIGURED", message: "회원 서버가 설정되지 않았습니다." }, { status: 503 });
  const { data } = await userClient.auth.getUser();
  if (!data.user) return NextResponse.json({ ok: false, code: "UNAUTHORIZED", message: "로그인이 필요합니다." }, { status: 401 });
  const userId = data.user.id;

  let body: { scope?: unknown; confirm?: unknown };
  try {
    const raw = await req.text();
    if (raw.length > 1000) throw new Error("too large");
    body = JSON.parse(raw || "{}");
  } catch {
    return NextResponse.json({ ok: false, code: "BAD_REQUEST", message: "요청 형식이 올바르지 않습니다." }, { status: 400 });
  }
  const scope = body.scope === "account" ? "account" : body.scope === "data" ? "data" : null;
  if (!scope || body.confirm !== true) return NextResponse.json({ ok: false, code: "BAD_REQUEST", message: "삭제 범위 확인이 필요합니다." }, { status: 400 });

  // ① '삭제 중' 표시 + 이 작업의 소유권(임대) 획득 — 이 순간부터 새 업로드·데이터 변경이 DB/Storage 정책에서 막힌다
  //    삭제 범위는 DB 가 돌려준 값만 사용 (중단된 탈퇴를 이어받는 경우 데이터 삭제 요청이어도 탈퇴로 끝까지 진행)
  const begin = await beginDeletion(admin, userId, scope);
  if (begin.kind === "busy") {
    return NextResponse.json({ ok: false, code: "DELETE_IN_PROGRESS", message: "이미 삭제가 진행 중이에요. 잠시 후 확인해 주세요." }, { status: 409 });
  }
  if (begin.kind === "completed" || begin.kind === "no_user") {
    return NextResponse.json({ ok: false, code: "ACCOUNT_DELETED", message: "이미 탈퇴가 완료된 계정이에요." }, { status: 410 });
  }
  if (begin.kind === "error") {
    logEvent("error", "ACCOUNT_DELETE_BEGIN_FAILED", { userId, error: begin.message });
    return NextResponse.json({ ok: false, code: "DELETE_FAILED", message: "삭제를 시작하지 못했어요. 잠시 후 다시 시도해 주세요." }, { status: 500 });
  }
  if (begin.scope !== scope) logEvent("warn", "ACCOUNT_DELETE_SCOPE_WIDENED", { userId, requested: scope, actual: begin.scope });

  // 함수 제한 시간(maxDuration)보다 넉넉히 짧은 예산 — 넘으면 임대를 풀고 202 로 '계속 진행 중' 안내
  const result = await runAccountDeletion(admin, userId, begin.scope, begin.owner, { deadline: started + BUDGET_MS });
  const actual = begin.scope;
  if (result.ok) return NextResponse.json({ ok: true, scope: actual, requestedScope: scope });
  if (result.stage === "continuing" || result.stage === "finish") {
    return NextResponse.json({ ok: false, code: "DELETE_CONTINUING", scope: actual,
      message: actual === "account" ? "탈퇴 처리가 오래 걸려 이어서 진행 중이에요. 잠시 뒤 자동으로 끝나며 다시 눌러도 됩니다." : "삭제가 오래 걸려 이어서 진행 중이에요. 잠시 뒤 다시 눌러 주세요." }, { status: 202 });
  }
  if (result.stage === "lease_lost") {
    return NextResponse.json({ ok: false, code: "DELETE_IN_PROGRESS", scope: actual, message: "다른 작업이 이어서 삭제를 처리하고 있어요. 잠시 후 확인해 주세요." }, { status: 409 });
  }
  return NextResponse.json({
    ok: false, code: result.stage === "storage" ? "STORAGE_DELETE_FAILED" : "DELETE_FAILED", scope: actual,
    message: result.stage === "storage"
      ? "사진 파일을 지우는 중 문제가 생겨 삭제를 멈췄어요. 계정과 데이터는 그대로이니 잠시 후 다시 시도해 주세요."
      : "삭제 중 문제가 생겼어요. 잠시 후 다시 시도해 주세요.",
  }, { status: 500 });
}
