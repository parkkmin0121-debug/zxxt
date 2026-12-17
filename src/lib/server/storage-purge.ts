import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logEvent } from "./log";

export const USER_BUCKETS = ["user-photos", "clothing-images", "fitting-results", "clothing-models"] as const;
const PAGE = 100;
/** 탐색 한계 — 넘으면 '조용히 성공'하지 않고 오류를 던진다 */
export const LIMITS = { maxDepth: 32, maxFiles: 200_000, maxPagesPerFolder: 2_000 };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class StorageCleanupError extends Error {
  constructor(message: string, public bucket: string, public remaining = 0) {
    super(message);
    this.name = "StorageCleanupError";
  }
}

type Entry = { name: string; id: string | null; created_at?: string | null; updated_at?: string | null };
export type FileRef = { path: string; touchedAt: number | null };

/** 한 폴더의 항목 전부 (페이지 단위로 끝까지). 페이지 한계에 닿으면 오류 */
type Beat = (() => Promise<void>) | undefined;

async function listAll(sb: SupabaseClient, bucket: string, prefix: string, beat?: Beat): Promise<Entry[]> {
  const out: Entry[] = [];
  for (let page = 0; ; page++) {
    await beat?.();
    if (page >= LIMITS.maxPagesPerFolder) throw new StorageCleanupError(`폴더 항목이 너무 많아 끝까지 확인하지 못했어요 (${prefix})`, bucket);
    const { data, error } = await sb.storage.from(bucket).list(prefix, { limit: PAGE, offset: page * PAGE, sortBy: { column: "name", order: "asc" } });
    if (error) throw new StorageCleanupError(`목록 조회 실패: ${error.message}`, bucket);
    out.push(...((data ?? []) as Entry[]));
    if (!data || data.length < PAGE) return out;
  }
}

/**
 * 폴더 아래 모든 파일 (깊이 제한 없이 끝까지, 너비 우선).
 * 깊이·파일 수 한계를 넘으면 오류 — 일부만 보고 '다 지웠다'고 판단하는 일을 막는다.
 */
export async function listFilesDeep(sb: SupabaseClient, bucket: string, root: string, beat?: Beat): Promise<FileRef[]> {
  const files: FileRef[] = [];
  const queue: { prefix: string; depth: number }[] = [{ prefix: root, depth: 0 }];
  while (queue.length) {
    const { prefix, depth } = queue.shift()!;
    for (const e of await listAll(sb, bucket, prefix, beat)) {
      const p = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.id === null) {
        if (depth + 1 > LIMITS.maxDepth) throw new StorageCleanupError(`폴더가 너무 깊어 끝까지 확인하지 못했어요 (${LIMITS.maxDepth}단계 초과)`, bucket);
        queue.push({ prefix: p, depth: depth + 1 });
      } else {
        const t = Math.max(Date.parse(e.updated_at ?? "") || 0, Date.parse(e.created_at ?? "") || 0);
        files.push({ path: p, touchedAt: t || null });
        if (files.length > LIMITS.maxFiles) throw new StorageCleanupError(`파일이 너무 많아 끝까지 확인하지 못했어요 (${LIMITS.maxFiles}개 초과)`, bucket);
      }
    }
  }
  return files;
}

async function removeChunked(sb: SupabaseClient, bucket: string, paths: string[], beat?: Beat) {
  for (let i = 0; i < paths.length; i += PAGE) {
    await beat?.(); // 삭제 작업: 지우기 전마다 작업 소유권(임대)·시간 예산 확인
    const { error } = await sb.storage.from(bucket).remove(paths.slice(i, i + PAGE));
    if (error) throw new StorageCleanupError(`파일 삭제 실패: ${error.message}`, bucket);
  }
}

/**
 * 사용자의 모든 Storage 파일 삭제 → 잠시 뒤 다시 전체 탐색해 남은 파일 0개 확인.
 * 삭제 직전에 시작된 업로드가 늦게 끝나는 경우를 위해 최대 3회 반복. 그래도 남으면 오류.
 * 하나라도 실패하면 예외 → 호출한 쪽은 DB·계정 삭제를 진행하지 않는다.
 * heartbeat: 목록 한 페이지·삭제 한 묶음마다 호출 (삭제 작업의 임대 갱신·시간 예산 확인. 여기서 던진 예외는 그대로 전달)
 */
export async function purgeUserStorage(sb: SupabaseClient, userId: string, opts: { settleMs?: number; heartbeat?: () => Promise<void> } = {}) {
  if (!UUID_RE.test(userId)) throw new StorageCleanupError("잘못된 사용자 ID", "-");
  const removed: Record<string, number> = {};
  for (const bucket of USER_BUCKETS) {
    let total = 0;
    for (let round = 0; ; round++) {
      const files = await listFilesDeep(sb, bucket, userId, opts.heartbeat);
      if (!files.length) break;
      if (round >= 3) throw new StorageCleanupError("삭제 후에도 파일이 계속 남아 있어요.", bucket, files.length);
      await removeChunked(sb, bucket, files.map((f) => f.path), opts.heartbeat);
      total += files.length;
      await new Promise((r) => setTimeout(r, opts.settleMs ?? 300));
    }
    removed[bucket] = total;
  }
  return removed;
}

/**
 * 고아 파일 정리 + 결과 파일 누락 확인.
 *  - 지우는 것: DB 가 참조하지 않고(진행 중·미정산·복구 대기 결과 경로도 '참조'로 취급) minAgeHours 보다 오래된 파일,
 *    탈퇴한 사용자의 폴더
 *  - 나이는 업로드·덮어쓰기 중 늦은 시각 기준 (덮어쓴 직후 파일을 지우지 않도록)
 *  - 참조되는데 실제 파일이 없으면 missing 으로 보고
 */
export async function sweepOrphans(sb: SupabaseClient, opts: { dryRun: boolean; minAgeHours: number }) {
  const summary: Record<string, { scanned: number; orphaned: number; removed: number; deletedUsers: number }> = {};
  const existing: Record<string, Set<string>> = {};
  const cutoff = Date.now() - opts.minAgeHours * 3600_000;
  for (const bucket of USER_BUCKETS) {
    const s = { scanned: 0, orphaned: 0, removed: 0, deletedUsers: 0 };
    const { data: refs, error } = await sb.rpc("system_referenced_paths", { p_bucket: bucket });
    if (error) throw new StorageCleanupError(`참조 목록 조회 실패: ${error.message}`, bucket);
    const referenced = new Set<string>((refs as string[] | null) ?? []);
    const seen = new Set<string>();
    const folders = (await listAll(sb, bucket, "")).filter((e) => e.id === null && UUID_RE.test(e.name));
    for (const f of folders) {
      const files = await listFilesDeep(sb, bucket, f.name);
      files.forEach((x) => seen.add(x.path));
      s.scanned += files.length;
      const { data: exists, error: e2 } = await sb.rpc("system_user_exists", { p_user: f.name });
      if (e2) throw new StorageCleanupError(`사용자 확인 실패: ${e2.message}`, bucket);
      const orphans = exists
        ? files.filter((x) => !referenced.has(x.path) && (x.touchedAt === null ? false : x.touchedAt < cutoff))
        : files;
      if (!exists && files.length) s.deletedUsers += 1;
      s.orphaned += orphans.length;
      if (!opts.dryRun && orphans.length) {
        await removeChunked(sb, bucket, orphans.map((x) => x.path));
        s.removed += orphans.length;
      }
    }
    existing[bucket] = seen;
    summary[bucket] = s;
  }
  logEvent("info", "STORAGE_SWEEP", { dryRun: opts.dryRun, summary });
  return { summary, existing };
}
