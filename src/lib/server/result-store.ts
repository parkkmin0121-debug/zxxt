import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logEvent } from "./log";
import { OUTPUT_LIMITS, parseDataUrl, validateOutputBuffer } from "./image-check";

/**
 * AI 결과를 서버가 사용자 비공개 폴더 + 피팅 기록에 저장 (요청 처리·결과 복구 공통).
 *
 * 무결성 규칙
 *  - 경로는 사용 기록마다 하나로 고정: <사용자>/ai-<사용 기록>.jpg → 재시도해도 파일이 늘지 않음(덮어쓰기)
 *  - DB 기록은 사용 기록당 1건(유일 인덱스) → 몇 번 불러도 결과 레코드 중복 없음
 *  - DB 응답이 끊겨 기록 여부를 모르면 '상태 조회'로 확인. 끝내 모르면 실패로 보고하되
 *    **업로드한 파일은 절대 지우지 않는다** (이미 기록됐을 수 있으므로). 정해진 경로라 다음 시도가 같은 파일을 쓰고,
 *    정리 작업은 이 경로를 보호한다(system_referenced_paths)
 */
export const resultPath = (userId: string, usageId: string) => `${userId}/ai-${usageId}.jpg`;

export type StoreOutcome =
  | { ok: true; resultId: string; path: string; confirmedBy: "write" | "status" }
  | { ok: false; ambiguous: boolean; reason: string };

export async function storeAiResult(
  sb: SupabaseClient,
  a: { usageId: string; userId: string; dataUrl: string; steps: number; source: "request" | "recovery" },
  opts: { deadline?: number } = {},
): Promise<StoreOutcome> {
  const deadline = opts.deadline ?? Number.POSITIVE_INFINITY;
  // FASHN 결과 전용 기준(15MB 등)으로 다시 검증: 엄격한 Base64, 선언 형식 = 실제 형식, 파일 구조·해상도
  let buf: Buffer, mime: string;
  try {
    const p = parseDataUrl(a.dataUrl, OUTPUT_LIMITS.maxBytes, "결과 이미지");
    buf = p.buf;
    mime = validateOutputBuffer(buf, "결과 이미지", p.declared).mime;
  } catch {
    return { ok: false, ambiguous: false, reason: "bad image" };
  }
  const path = resultPath(a.userId, a.usageId);
  const up = await sb.storage.from("fitting-results").upload(path, buf, { contentType: mime, upsert: true }).catch((e) => ({ error: e as Error }));
  if ("error" in up && up.error) return { ok: false, ambiguous: false, reason: `upload: ${up.error.message}` };

  // DB 기록
  let writeErr: string | null = null;
  try {
    const { data, error } = await sb.rpc("system_store_ai_result", { p_id: a.usageId, p_path: path, p_steps: a.steps, p_source: a.source });
    if (!error && (data as { ok: boolean })?.ok) return { ok: true, resultId: (data as { result_id: string }).result_id, path, confirmedBy: "write" };
    writeErr = error?.message ?? (data as { reason?: string })?.reason ?? "unknown";
    // 검증 오류(경로·단계 등)는 재시도해도 같으므로 확정 실패
    if (error && /bad path|bad steps|not found|no_user/.test(error.message)) return { ok: false, ambiguous: false, reason: writeErr };
  } catch (e) {
    writeErr = (e as Error).message; // 연결 끊김 등 — 커밋됐을 수도 있음
  }

  // 기록 여부 확인 (응답 유실 대비)
  for (let t = 0; t < 3; t++) {
    try {
      const { data, error } = await sb.rpc("system_ai_result_status", { p_id: a.usageId });
      if (!error && data) {
        const st = data as { result_id: string | null; path: string | null; steps: number };
        if (st.result_id && st.path === path && st.steps >= a.steps) {
          logEvent("warn", "RESULT_STORE_CONFIRMED_BY_STATUS", { usageId: a.usageId, writeErr });
          return { ok: true, resultId: st.result_id, path, confirmedBy: "status" };
        }
        return { ok: false, ambiguous: false, reason: `not recorded: ${writeErr}` };
      }
    } catch {
      /* 다시 시도 */
    }
    const pause = 300 * 2 ** t;
    if (Date.now() + pause > deadline) break; // 시간이 없으면 '모름'으로 (파일 보존, 자동 복구가 확인)
    await new Promise((r) => setTimeout(r, pause));
  }
  logEvent("error", "RESULT_STORE_AMBIGUOUS", { usageId: a.usageId, writeErr });
  return { ok: false, ambiguous: true, reason: `unknown: ${writeErr}` };
}

/** 파일이 실제로 있는지 (폴더 목록으로 확인) */
export async function fileExists(sb: SupabaseClient, bucket: string, path: string): Promise<boolean | null> {
  const i = path.lastIndexOf("/");
  const { data, error } = await sb.storage.from(bucket).list(path.slice(0, i), { limit: 100, search: path.slice(i + 1) });
  if (error) return null;
  return (data ?? []).some((e) => e.name === path.slice(i + 1));
}
