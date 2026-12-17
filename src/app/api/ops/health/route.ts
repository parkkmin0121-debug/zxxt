import { NextResponse } from "next/server";
import { requireOps } from "@/lib/server/ops-auth";
import { getSupabaseAdmin } from "@/lib/server/supabase-admin";
import { opsReport } from "@/lib/server/reconcile";
import { logEvent } from "@/lib/server/log";

/** 운영 상태 보고 (사용량·실패율·FASHN 장애·미정산 적체·멈춘 작업·사용량 급증) */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const denied = requireOps(req);
  if (denied) return denied;
  const sb = getSupabaseAdmin();
  if (!sb) return NextResponse.json({ ok: false, code: "NOT_CONFIGURED" }, { status: 503 });
  try {
    return NextResponse.json({ ok: true, report: await opsReport(sb) });
  } catch (e) {
    logEvent("error", "OPS_HEALTH_FAILED", { error: e as Error });
    return NextResponse.json({ ok: false, code: "OPS_FAILED" }, { status: 500 });
  }
}
