import { NextResponse } from "next/server";
import { requireOps } from "@/lib/server/ops-auth";
import { getSupabaseAdmin } from "@/lib/server/supabase-admin";
import { sweepOrphans } from "@/lib/server/storage-purge";
import { logEvent } from "@/lib/server/log";
import { withLease } from "@/lib/server/lease";
import { resumeStuckDeletions } from "@/lib/server/account-deletion";
import { fileExists } from "@/lib/server/result-store";
import type { SupabaseClient } from "@supabase/supabase-js";

/** DB 가 참조하는 AI 결과 파일이 없으면 → 복구 재예약 + 경보 (dryRun 이면 보고만) */
async function checkResultFiles(sb: SupabaseClient, existing: Set<string>, dryRun: boolean) {
  const out = { checked: 0, missing: 0, rearmed: 0 };
  const { data, error } = await sb.rpc("system_ai_results_for_check", { p_days: 7 });
  if (error) throw new Error(`결과 점검 조회 실패: ${error.message}`);
  for (const r of (data ?? []) as { usage_id: string; path: string }[]) {
    out.checked++;
    if (existing.has(r.path)) continue;
    if ((await fileExists(sb, "fitting-results", r.path)) !== false) continue; // 목록 이후에 올라온 파일 / 확인 불가 → 건드리지 않음
    out.missing++;
    logEvent("warn", "RESULT_FILE_MISSING", { usageId: r.usage_id });
    if (!dryRun) {
      const { data: ok } = await sb.rpc("system_rearm_recovery", { p_id: r.usage_id, p_note: "result file missing" });
      if (ok) out.rearmed++;
    }
  }
  return out;
}

/**
 * 운영 점검: 멈춘 삭제 이어서 끝내기 → Storage 고아 파일 정리(DB 가 참조하지 않는 24시간 넘은 파일, 탈퇴한 사용자 폴더)
 *          → AI 결과 파일 누락 점검(없으면 복구 재예약) → 오래된 탈퇴 기록 정리
 * ?dryRun=1 이면 지우지 않고 개수만 보고
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

async function handle(req: Request) {
  const started = Date.now();
  const denied = requireOps(req);
  if (denied) return denied;
  const sb = getSupabaseAdmin();
  if (!sb) return NextResponse.json({ ok: false, code: "NOT_CONFIGURED" }, { status: 503 });
  const url = new URL(req.url);
  const dryRun = url.searchParams.get("dryRun") === "1";
  const hours = Math.max(1, Math.min(Number(url.searchParams.get("minAgeHours") ?? 24) || 24, 24 * 30));
  try {
    const r = await withLease(sb, "maintenance", 330, async () => {
      // 1) 서버 중단 등으로 멈춘 계정·데이터 삭제 이어서 끝내기
      const deletions = dryRun ? null : await resumeStuckDeletions(sb, started + 150_000); // 함수 제한(300초) 안에서 정리·점검 시간도 남김
      // 2) 고아 파일 정리 (참조 중인 파일·진행 중 결과 경로는 보호)
      const { summary, existing } = await sweepOrphans(sb, { dryRun, minAgeHours: hours });
      // 3) 결과 파일 무결성: DB 에 기록된 AI 결과 파일이 실제로 있는지
      const integrity = await checkResultFiles(sb, existing["fitting-results"], dryRun);
      // 4) 오래된 탈퇴 묘비 정리
      const tombstones = dryRun ? 0 : (await sb.rpc("system_cleanup_deletion_tombstones", { p_days: 7 })).data ?? 0;
      return { summary, deletions, integrity, tombstones };
    });
    if (!r.ran) return NextResponse.json({ ok: true, skipped: "already_running" });
    return NextResponse.json({ ok: true, dryRun, minAgeHours: hours, ...r.value });
  } catch (e) {
    logEvent("error", "OPS_MAINTENANCE_FAILED", { error: e as Error });
    return NextResponse.json({ ok: false, code: "OPS_FAILED", message: "파일 정리 중 오류가 발생했습니다." }, { status: 500 });
  }
}
export const GET = handle;
export const POST = handle;
