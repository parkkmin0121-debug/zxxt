import { NextResponse } from "next/server";
import { requireOps } from "@/lib/server/ops-auth";
import { getSupabaseAdmin } from "@/lib/server/supabase-admin";
import { opsReport, runReconcile, runRecovery } from "@/lib/server/reconcile";
import { logEvent } from "@/lib/server/log";
import { withLease } from "@/lib/server/lease";

/** 미정산 AI 작업 자동 대사 + 전달 못 한 결과 복구 + 이상 징후 보고 (Vercel Cron 이 GET 으로 호출) */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

async function handle(req: Request) {
  const started = Date.now();
  const denied = requireOps(req);
  if (denied) return denied;
  const sb = getSupabaseAdmin();
  const key = process.env.FASHN_API_KEY;
  if (!sb || !key) return NextResponse.json({ ok: false, code: "NOT_CONFIGURED", message: "Supabase service role 또는 FASHN 키가 없습니다." }, { status: 503 });
  try {
    // 같은 작업이 동시에 두 번 돌지 않게 (복구 결과 중복 저장 방지는 DB 에서도 따로 보장)
    const r = await withLease(sb, "reconcile", 330, async () => {
      // 함수 제한(300초) 안에서: 대사는 150초, 복구는 270초까지만 새 항목 시작 (남은 항목은 다음 실행 때)
      const reconcile = await runReconcile(sb, key, 20, started + 150_000);
      const recovery = await runRecovery(sb, key, 10, started + 270_000);
      const report = await opsReport(sb);
      return { reconcile, recovery, alerts: report.alerts };
    });
    if (!r.ran) return NextResponse.json({ ok: true, skipped: "already_running" });
    return NextResponse.json({ ok: true, ...r.value });
  } catch (e) {
    logEvent("error", "OPS_RECONCILE_FAILED", { error: e as Error });
    return NextResponse.json({ ok: false, code: "OPS_FAILED", message: "대사 작업 중 오류가 발생했습니다. 서버 로그를 확인하세요." }, { status: 500 });
  }
}
export const GET = handle;
export const POST = handle;
