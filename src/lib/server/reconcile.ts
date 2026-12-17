import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getJobStatus, toDataUrl } from "./fashn";
import { fileExists, resultPath, storeAiResult } from "./result-store";
import { logEvent } from "./log";

/**
 * 자동 대사 + 결과 복구 (운영 API 에서 주기적으로 실행)
 *
 * 대사: unsettled 작업의 '결과 모름' 단계를 FASHN 에 직접 물어본다.
 *   - FASHN 이 completed/failed 라고 '확인'해 준 것만 DB 함수(system_reconcile_ai_usage)에 넘긴다
 *   - 처리 중·연결 실패·이상한 응답·작업 ID 없음 → 아무것도 바꾸지 않음 (시도 횟수만 쌓이고, 한도를 넘으면 관리자 검토)
 *   → 비용 발생 여부를 모르는 작업을 무료/성공으로 바꾸는 경로가 없다
 * 복구: 과금됐지만 사용자에게 전달 못 한 결과를 FASHN 에서 다시 받아 사용자의 비공개 폴더에 저장하고 피팅 기록에 추가
 */

type Job = { step: number; job_id: string; outcome: string };
type Candidate = { id: string; units: number; jobs: Job[]; attempts: number };

/**
 * deadline: 이 시각 이후에는 새 후보를 시작하지 않음 (함수 제한 시간 안에서 끝내기 위해).
 * 시작하지 못한 후보는 'deferred' — 아무것도 바꾸지 않고(시도 횟수도 그대로) 다음 실행 때 처리
 */
export async function runReconcile(sb: SupabaseClient, key: string, limit = 20, deadline = Number.POSITIVE_INFINITY) {
  const result = { checked: 0, resolved: 0, stillUnknown: 0, toAdmin: 0, errors: 0, deferred: 0 };
  const { data, error } = await sb.rpc("system_reconcile_candidates", { p_limit: limit });
  if (error) throw new Error(`대사 후보 조회 실패: ${error.message}`);
  for (const c of (data ?? []) as Candidate[]) {
    // 한 후보의 작업 조회(최대 3개 × 10초)가 끝날 시간이 없으면 시작하지 않음
    if (Date.now() + 35_000 > deadline) { result.deferred++; continue; }
    result.checked++;
    const updates: { step: number; job_id: string; outcome: "completed" | "failed"; credits?: number }[] = [];
    for (const j of c.jobs ?? []) {
      if (!["unknown", "submitted"].includes(j.outcome) || !j.job_id || j.job_id.startsWith("none-")) continue;
      const st = await getJobStatus(key, j.job_id);
      if (st.state === "completed") updates.push({ step: j.step, job_id: j.job_id, outcome: "completed", credits: st.credits });
      else if (st.state === "failed") updates.push({ step: j.step, job_id: j.job_id, outcome: "failed" });
      // processing / unknown → 손대지 않음
    }
    const { data: r, error: e2 } = await sb.rpc("system_reconcile_ai_usage", { p_id: c.id, p_updates: updates, p_note: "FASHN 작업 상태 조회로 자동 정산" });
    if (e2) { result.errors++; logEvent("error", "RECONCILE_RPC_FAILED", { usageId: c.id, error: e2.message }); continue; }
    const rr = r as { resolved: boolean; needs_admin?: boolean; status?: string; reason?: string };
    if (rr.resolved) { result.resolved++; logEvent("info", "RECONCILED", { usageId: c.id, status: rr.status }); }
    else if (rr.needs_admin) { result.toAdmin++; logEvent("warn", "RECONCILE_NEEDS_ADMIN", { usageId: c.id, reason: rr.reason }); }
    else result.stillUnknown++;
  }
  return result;
}

type Recovery = { id: string; user_id: string; job_id: string; attempts: number; step: number | null };

/**
 * 결과 복구 — 응답 유실에 안전하게
 *  1) 이미 기록돼 있는지 먼저 확인 (이전 실행이 DB 커밋 후 응답만 잃은 경우) → 있으면 '복구 완료'만 확정
 *  2) FASHN 에서 결과를 받아 정해진 경로(<사용자>/ai-<사용 기록>.jpg)에 덮어쓰기 저장 + DB 기록 (사용 기록당 1건)
 *  3) DB 응답이 끊기면 상태 조회로 기록 여부 확인. 모르면 '나중에 재시도'로만 두고 시도 횟수도 올리지 않음
 *  4) 어떤 경우에도 업로드한 파일을 지우지 않는다 — DB 가 이미 참조하고 있을 수 있으므로.
 *     (정해진 경로라 다음 시도가 같은 파일을 덮어쓰고, 정리 작업은 이 경로를 보호한다)
 */
export async function runRecovery(sb: SupabaseClient, key: string, limit = 10, deadline = Number.POSITIVE_INFINITY) {
  const result = { checked: 0, recovered: 0, alreadyStored: 0, retryLater: 0, gaveUp: 0, ambiguous: 0, deferred: 0 };
  const { data, error } = await sb.rpc("system_recovery_candidates_v2", { p_limit: limit });
  if (error) throw new Error(`복구 후보 조회 실패: ${error.message}`);
  for (const c of (data ?? []) as Recovery[]) {
    // 상태 조회 + 다운로드(최대 45초) + 저장이 끝날 시간이 없으면 시작하지 않음 (시도 횟수 증가 없음)
    if (Date.now() + 60_000 > deadline) { result.deferred++; continue; }
    result.checked++;
    const steps = Math.max(1, c.step ?? 1);
    const path = resultPath(c.user_id, c.id);
    try {
      // 1) 이미 기록 + 파일 있음 → 다시 받지 않고 상태만 확정
      const { data: st0 } = await sb.rpc("system_ai_result_status", { p_id: c.id });
      const s0 = st0 as { result_id: string | null; path: string | null; steps: number } | null;
      if (s0?.result_id && s0.path === path && s0.steps >= steps && (await fileExists(sb, "fitting-results", path)) === true) {
        const { data: r, error: e } = await sb.rpc("system_store_ai_result", { p_id: c.id, p_path: path, p_steps: Math.min(steps, s0.steps), p_source: "recovery" });
        if (!e && (r as { ok: boolean })?.ok) { result.alreadyStored++; logEvent("info", "RESULT_ALREADY_STORED", { usageId: c.id }); continue; }
      }
      // 2) FASHN 에서 다시 받기
      const st = await getJobStatus(key, c.job_id);
      if (st.state !== "completed" || !st.output) throw new Error(st.state === "completed" ? "output missing" : `job ${st.state}`);
      const dataUrl = await toDataUrl(st.output, c.job_id, { deadline: Math.min(deadline, Date.now() + 45_000) });
      const out = await storeAiResult(sb, { usageId: c.id, userId: c.user_id, dataUrl, steps, source: "recovery" });
      if (out.ok) { result.recovered++; logEvent("info", "RESULT_RECOVERED", { usageId: c.id, confirmedBy: out.confirmedBy }); continue; }
      if (out.ambiguous) { result.ambiguous++; result.retryLater++; continue; } // 횟수 증가 없이 다음 실행 때
      throw new Error(out.reason);
    } catch (e) {
      // 확정 실패만 시도 횟수 증가. 이 호출이 실패해도 상태는 pending 그대로 → 다음 실행 때 재시도
      const { data: r } = await sb.rpc("system_store_recovered_result", { p_id: c.id, p_ok: false, p_note: (e as Error).message.slice(0, 200) }).then((x) => x, () => ({ data: null }));
      const state = (r as { state?: string } | null)?.state;
      if (state === "failed") { result.gaveUp++; logEvent("warn", "RECOVERY_GAVE_UP", { usageId: c.id }); }
      else result.retryLater++;
    }
  }
  return result;
}

export async function opsReport(sb: SupabaseClient) {
  const { data, error } = await sb.rpc("system_ops_report");
  if (error) throw new Error(`운영 보고 조회 실패: ${error.message}`);
  const report = data as { alerts: string[] };
  if (report.alerts?.length) logEvent("warn", "AI_OPS_ALERT", { alerts: report.alerts, report });
  return report;
}
