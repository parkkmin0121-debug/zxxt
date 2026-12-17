import "server-only";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { StorageCleanupError, purgeUserStorage } from "./storage-purge";
import { logEvent } from "./log";

/**
 * 계정·데이터 삭제 작업 (요청 처리와 '중단된 삭제 이어서 끝내기'가 함께 사용)
 *
 * 소유권(임대) 규칙 — 0010_deletion_ownership.sql
 *  - 시작할 때 이 작업만의 토큰(owner)을 만들고 DB 에 '진행 중 + 임대 만료 시각'을 기록한다
 *  - 목록 한 페이지·삭제 한 묶음마다, 그리고 계정 삭제·DB 삭제·완료 표시 직전에 임대를 갱신한다.
 *    갱신이 거부되면(다른 작업이 이어받음) 즉시 멈추고 완료·실패 표시도 하지 않는다
 *  - 시간 예산(Vercel 함수 제한 시간보다 짧게)을 넘기면 임대를 스스로 풀고 멈춘다 → 사용자 재시도나
 *    운영 점검이 곧바로 이어받는다. 함수가 강제 종료되면 임대 만료(TTL) 뒤 이어받는다
 *  - 삭제 범위는 DB 가 돌려준 값만 사용한다 (진행 중이던 탈퇴는 데이터 삭제 요청으로 줄어들지 않음)
 */
export type DeletionScope = "data" | "account";
export const LEASE_TTL_SECONDS = 90;
const RENEW_EVERY_MS = 15_000;

class LeaseLostError extends Error { constructor() { super("deletion lease lost"); this.name = "LeaseLostError"; } }
class BudgetExceededError extends Error { constructor() { super("time budget exceeded"); this.name = "BudgetExceededError"; } }

export type BeginResult =
  | { kind: "started"; scope: DeletionScope; owner: string; resumed: boolean }
  | { kind: "busy" } | { kind: "completed" } | { kind: "no_user" } | { kind: "error"; message: string };

/** 삭제 시작(또는 중단된 작업 이어받기). DB 응답이 없거나 예상 밖이면 'error' → 삭제를 진행하지 않는다 */
export async function beginDeletion(admin: SupabaseClient, userId: string, requested: DeletionScope): Promise<BeginResult> {
  const owner = randomUUID();
  let data: unknown, error: { message: string } | null;
  try {
    ({ data, error } = await admin.rpc("system_begin_account_deletion", { p_user: userId, p_scope: requested, p_owner: owner, p_ttl_seconds: LEASE_TTL_SECONDS }));
  } catch (e) {
    return { kind: "error", message: (e as Error).message };
  }
  if (error) return { kind: "error", message: error.message };
  const b = data as { ok?: unknown; reason?: unknown; scope?: unknown; owner?: unknown; resumed?: unknown } | null;
  if (!b || typeof b !== "object") return { kind: "error", message: "empty begin response" };
  if (b.ok === false) {
    if (b.reason === "in_progress") return { kind: "busy" };
    if (b.reason === "completed") return { kind: "completed" };
    if (b.reason === "no_user") return { kind: "no_user" };
    return { kind: "error", message: `unexpected reason: ${String(b.reason)}` };
  }
  if (b.ok !== true || (b.scope !== "data" && b.scope !== "account") || b.owner !== owner) {
    return { kind: "error", message: "unexpected begin response" };
  }
  return { kind: "started", scope: b.scope, owner, resumed: b.resumed === true };
}

export type RunResult =
  | { ok: true; scope: DeletionScope }
  | { ok: false; stage: "storage" | "db" | "auth" | "finish" | "lease_lost" | "continuing"; scope: DeletionScope };

export async function runAccountDeletion(admin: SupabaseClient, userId: string, scope: DeletionScope, owner: string, opts: { deadline: number }): Promise<RunResult> {
  let lastRenew = Date.now();
  // 임대 갱신 + 시간 예산 확인. force: 되돌릴 수 없는 단계 직전에는 간격과 관계없이 갱신
  const guard = async (force = false) => {
    if (Date.now() > opts.deadline) throw new BudgetExceededError();
    if (!force && Date.now() - lastRenew < RENEW_EVERY_MS) return;
    const { data, error } = await admin.rpc("system_renew_account_deletion", { p_user: userId, p_owner: owner, p_ttl_seconds: LEASE_TTL_SECONDS });
    if (error) throw new Error(`lease: ${error.message}`);
    if (data !== true) throw new LeaseLostError();
    lastRenew = Date.now();
  };
  let stage: "storage" | "db" | "auth" = "storage";
  try {
    const removed = await purgeUserStorage(admin, userId, { heartbeat: () => guard() });
    if (scope === "data") {
      stage = "db";
      await guard(true);
      const { data: rows, error } = await admin.rpc("system_purge_user_data", { p_user: userId });
      if (error) throw new Error(`db: ${error.message}`);
      stage = "storage";
      await purgeUserStorage(admin, userId, { settleMs: 0, heartbeat: () => guard() }); // 잠금 직전에 시작된 업로드 확인
      logEvent("info", "USER_DATA_PURGED", { userId, removed, rows });
    } else {
      stage = "auth";
      await guard(true);
      const { data: exists, error: e0 } = await admin.rpc("system_user_exists", { p_user: userId });
      if (e0) throw new Error(`auth: ${e0.message}`);
      if (exists) {
        const { error } = await admin.auth.admin.deleteUser(userId);
        if (error && !/not.?found/i.test(error.message)) throw new Error(`auth: ${error.message}`);
      }
      // 실제로 지워졌는지 다시 확인 (완료 표시와 Auth 상태가 어긋나지 않게)
      const { data: still, error: e1 } = await admin.rpc("system_user_exists", { p_user: userId });
      if (e1 || still !== false) throw new Error(`auth: user still exists or unknown (${e1?.message ?? "exists"})`);
      stage = "storage";
      await purgeUserStorage(admin, userId, { settleMs: 0, heartbeat: () => guard() });
      logEvent("info", "ACCOUNT_DELETED", { userId, removed });
    }
    await guard(true);
    const { data: fin, error: fe } = await admin.rpc("system_finish_account_deletion", { p_user: userId, p_owner: owner, p_ok: true, p_error: null });
    const f = fin as { ok?: boolean; status?: string; reason?: string } | null;
    const expected = scope === "account" ? "completed" : "cleared";
    if (fe || f?.ok !== true || f.status !== expected) {
      // 완료 표시가 안 됨: 진행 중으로 남아 있으니 임대를 풀어 곧 다시 이어받게 (파일·계정은 이미 정리됨)
      logEvent("error", "ACCOUNT_DELETE_FINISH_FAILED", { userId, scope, error: fe?.message ?? f?.reason ?? "unexpected" });
      await admin.rpc("system_yield_account_deletion", { p_user: userId, p_owner: owner }).then(() => {}, () => {});
      return { ok: false, stage: "finish", scope };
    }
    return { ok: true, scope };
  } catch (e) {
    if (e instanceof LeaseLostError) {
      // 다른 작업이 이어받음 → 그 작업의 상태를 건드리지 않는다
      logEvent("warn", "ACCOUNT_DELETE_LEASE_LOST", { userId, scope });
      return { ok: false, stage: "lease_lost", scope };
    }
    if (e instanceof BudgetExceededError) {
      // 시간 예산 소진 → 진행 중 상태는 유지(업로드 계속 차단), 임대만 풀어 다음 실행이 바로 이어받게
      await admin.rpc("system_yield_account_deletion", { p_user: userId, p_owner: owner }).then(() => {}, () => {});
      logEvent("info", "ACCOUNT_DELETE_CONTINUING", { userId, scope });
      return { ok: false, stage: "continuing", scope };
    }
    const st = e instanceof StorageCleanupError ? "storage" : stage;
    logEvent("error", "ACCOUNT_DELETE_FAILED", { userId, scope, stage: st, error: e as Error });
    await admin.rpc("system_finish_account_deletion", { p_user: userId, p_owner: owner, p_ok: false, p_error: (e as Error).message.slice(0, 200) }).then(() => {}, () => {});
    return { ok: false, stage: st, scope };
  }
}

/** 임대가 끝난(서버 중단 등) 삭제 이어서 끝내기 — 운영 점검에서 호출 */
export async function resumeStuckDeletions(admin: SupabaseClient, deadline: number) {
  const out = { found: 0, finished: 0, failed: 0, busy: 0, continuing: 0 };
  const { data, error } = await admin.rpc("system_stuck_account_deletions", { p_older_minutes: 0 });
  if (error) throw new Error(`멈춘 삭제 조회 실패: ${error.message}`);
  for (const d of (data ?? []) as { user_id: string; scope: DeletionScope }[]) {
    out.found++;
    if (Date.now() > deadline) { out.continuing++; continue; }
    const b = await beginDeletion(admin, d.user_id, d.scope);
    if (b.kind !== "started") { out.busy++; continue; } // 그 사이 다른 작업이 이어받았거나 이미 끝남
    const r = await runAccountDeletion(admin, d.user_id, b.scope, b.owner, { deadline });
    if (r.ok) out.finished++;
    else if (r.stage === "continuing" || r.stage === "lease_lost") out.continuing++;
    else out.failed++;
  }
  return out;
}
