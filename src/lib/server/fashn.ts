import "server-only";
import { ImageError, OUTPUT_LIMITS, decodeBase64Strict, mimeFromContentType, parseDataUrl, validateOutputBuffer } from "./image-check";
import { DownloadError, UnsafeUrlError, safeDownload } from "./safe-fetch";

/**
 * FASHN Try-On v1.6 호출 (서버 전용). 키는 이 파일 밖으로 나가지 않는다.
 *
 * 비용 판단(charge)
 *  - "no"      : FASHN 이 작업을 받지 않았거나(요청 거부) 작업이 'failed' 로 끝남 → FASHN 은 실패 작업에 크레딧을 차감하지 않음
 *  - "yes"     : 작업이 'completed' (결과 다운로드에 실패해도 비용은 이미 발생)
 *  - "unknown" : 작업이 접수된 뒤 우리 쪽 시간 초과·네트워크 오류로 결과를 모름 → 나중에 대사(reconciliation) 필요
 */

// FASHN_API_BASE 는 자동 테스트(가짜 서버)용. 실서비스에서는 설정하지 않는다.
const BASE = process.env.FASHN_API_BASE || "https://api.fashn.ai/v1";
const OUTPUT_MAX_BYTES = OUTPUT_LIMITS.maxBytes; // 15MB (입력 4MB 와 별도)

/** 시간 예산 — 새 단계를 '보내기' 전에 이만큼은 남아 있어야 함 (FASHN 생성은 보통 수십 초) */
export const MIN_SUBMIT_MS = 15_000;
/** 완료된 결과를 내려받을 때는 마감 뒤로 이만큼 더 허용 (정산·저장 몫은 별도로 남겨 둠) */
export const DOWNLOAD_GRACE_MS = 5_000;
const left = (deadline: number) => deadline - Date.now();

export type FashnCategory = "tops" | "bottoms" | "one-pieces" | "auto";
export type Charge = "no" | "yes" | "unknown";
export type FashnCode = "TIMEOUT" | "REJECTED" | "FAILED" | "NETWORK" | "AUTH" | "RATE" | "CREDITS" | "OUTPUT";

export class FashnError extends Error {
  constructor(
    message: string,
    public code: FashnCode,
    public charge: Charge = "no",
    public jobId: string | null = null,
    public credits = 0,
  ) {
    super(message);
    this.name = "FashnError";
  }
}

const KNOWN: Record<string, string> = {
  ImageLoadError: "이미지를 읽지 못했어요. 다른 사진으로 시도해 주세요.",
  ContentModerationError: "이미지가 안전 정책에 걸려 생성되지 않았어요.",
  PoseError: "사진에서 사람의 자세를 찾지 못했어요. 정면 전신 사진을 사용해 주세요.",
  InputValidationError: "입력 이미지가 조건에 맞지 않아요.",
  PipelineError: "AI 엔진 내부 오류가 발생했어요. 잠시 후 다시 시도해 주세요.",
  ThirdPartyError: "AI 엔진의 외부 처리 단계에서 오류가 발생했어요.",
};

/** stage: 'submit' 이면 요청이 접수됐는지 알 수 없으므로 시간 초과 시 비용 '모름' 으로 본다 */
async function fetchWithTimeout(url: string, init: RequestInit, ms: number, onTimeout: { charge: Charge; jobId: string | null }) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw new FashnError("AI 엔진 응답이 너무 늦어요.", "TIMEOUT", onTimeout.charge, onTimeout.jobId);
    // 연결 자체가 안 된 경우(주소 못 찾음·연결 거부) = 요청이 전달되지 않음 → 비용 없음
    // 그 밖의 끊김(연결 리셋·응답 도중 끊김) = 요청이 도착했을 수 있음 → 접수 단계라도 '모름'
    const code = String((e as { cause?: { code?: string } }).cause?.code ?? "");
    const neverSent = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH"].includes(code);
    throw new FashnError("AI 엔진에 연결하지 못했어요.", "NETWORK", onTimeout.jobId ? "unknown" : neverSent ? "no" : onTimeout.charge === "yes" ? "yes" : "unknown", onTimeout.jobId);
  } finally {
    clearTimeout(t);
  }
}

export interface TryOnResult {
  image: string;
  credits: number;
  jobId: string;
}

export async function tryOnOnce(
  key: string,
  input: { modelImage: string; garmentImage: string; category: FashnCategory; photoType: "flat-lay" | "model" | "auto" },
  deadline: number,
  onSubmitted?: (jobId: string) => void | Promise<void>,
  opts: { minSubmitMs?: number } = {},
): Promise<TryOnResult> {
  const headers = { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
  // 단계 시작 전 남은 시간 확인: 부족하면 보내지 않음 (아무것도 전송 안 했으므로 비용 없음)
  if (left(deadline) < (opts.minSubmitMs ?? MIN_SUBMIT_MS)) throw new FashnError("남은 처리 시간이 부족해 이 옷은 진행하지 않았어요.", "TIMEOUT", "no");
  const run = await fetchWithTimeout(`${BASE}/run`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model_name: "tryon-v1.6",
      inputs: {
        model_image: input.modelImage,
        garment_image: input.garmentImage,
        category: input.category,
        garment_photo_type: input.photoType,
        mode: "balanced",
        output_format: "jpeg",
        return_base64: true,
        moderation_level: "conservative",
      },
    }),
  }, Math.min(20_000, left(deadline)), { charge: "unknown", jobId: null }); // 전송 후 응답 대기 중 시간 초과 → 접수됐을 수도 있음

  const runJson = (await run.json().catch(() => ({}))) as { id?: string; error?: { name?: string; message?: string } | string | null };
  if (run.status === 401 || run.status === 403) throw new FashnError("AI 엔진 인증에 실패했어요 (API 키 확인 필요).", "AUTH");
  if (run.status === 429) throw new FashnError("AI 엔진 요청이 몰리고 있어요. 잠시 후 다시 시도해 주세요.", "RATE");
  if (run.status === 402) throw new FashnError("AI 엔진 크레딧이 부족해요 (관리자 확인 필요).", "CREDITS");
  if (run.status >= 500) {
    // 서버 오류: 접수됐는지 알 수 없음 (일부 게이트웨이 오류는 처리 후에 날 수 있음)
    throw new FashnError("AI 엔진에 일시적인 오류가 있어요. 잠시 후 다시 시도해 주세요.", "NETWORK", "unknown");
  }
  if (!run.ok) {
    const err = typeof runJson.error === "string" ? { message: runJson.error } : runJson.error;
    throw new FashnError((err?.name && KNOWN[err.name]) || err?.message || `요청이 거부되었어요 (HTTP ${run.status}).`, "REJECTED");
  }
  if (typeof runJson.id !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(runJson.id)) {
    // 성공 응답인데 작업 ID 가 없거나 이상함 → 접수됐을 수도 있으나 확인할 방법이 없음 → '모름'
    throw new FashnError("AI 엔진 응답이 올바르지 않아요.", "FAILED", "unknown");
  }
  const jobId = runJson.id;
  await onSubmitted?.(jobId);

  let wait = 1500;
  while (Date.now() + wait < deadline) {
    await new Promise((r) => setTimeout(r, wait));
    wait = Math.min(wait + 500, 4000);
    // 상태 조회도 전체 마감을 넘기지 않게 (이미 접수된 작업 → 시간 초과여도 '실패'가 아니라 '모름')
    const st = await fetchWithTimeout(`${BASE}/status/${encodeURIComponent(jobId)}`, { headers }, Math.max(1_000, Math.min(10_000, left(deadline))), { charge: "unknown", jobId });
    const j = (await st.json().catch(() => ({}))) as { status?: string; output?: string[]; error?: { name?: string; message?: string } | null };
    if (j.status === "completed" && !(Array.isArray(j.output) && typeof j.output[0] === "string" && j.output[0])) {
      // 완료라는데 결과가 비어 있음 → 비용은 발생, 나중에 상태 조회로 결과 복구 시도
      throw new FashnError("결과 이미지가 비어 있어요.", "OUTPUT", "yes", jobId, Number(st.headers.get("x-fashn-credits-used") ?? 0) || 1);
    }
    if (j.status === "completed" && j.output?.[0]) {
      const credits = Number(st.headers.get("x-fashn-credits-used") ?? 0) || 1;
      try {
        return { image: await toDataUrl(j.output[0], jobId, { deadline: deadline + DOWNLOAD_GRACE_MS }), credits, jobId };
      } catch (e) {
        // 생성은 끝났으므로 비용은 이미 발생
        const fe = e instanceof FashnError ? e : new FashnError("결과 이미지를 내려받지 못했어요.", "OUTPUT");
        throw new FashnError(fe.message, "OUTPUT", "yes", jobId, credits);
      }
    }
    if (j.status === "failed") {
      throw new FashnError((j.error?.name && KNOWN[j.error.name]) || j.error?.message || "생성에 실패했어요.", "FAILED", "no", jobId);
    }
  }
  throw new FashnError("시간 초과 — AI 엔진이 제한 시간 안에 끝내지 못했어요.", "TIMEOUT", "unknown", jobId);
}

/**
 * FASHN 결과 → 검증된 data URL.
 *  - data URL / 접두어 없는 Base64: 엄격히 해독 → 결과 전용 기준(15MB 등)으로 형식·구조·해상도 검증
 *  - https 주소: 허용 목록·DNS·연결 고정·리다이렉트 금지·크기·시간 제한을 지키는 safeDownload 로만 받음.
 *    Content-Type 과 실제 형식이 같아야 함. 일시 오류만 최대 tries 번 (마감 안에서) 다시 시도
 *  생성은 이미 끝났으므로 실패해도 비용은 '발생(yes)' → 자동 복구가 다시 시도할 수 있음
 */
export async function toDataUrl(out: string, jobId: string, opts: { deadline?: number; tries?: number } = {}): Promise<string> {
  const deadline = opts.deadline ?? Date.now() + 45_000;
  const tries = opts.tries ?? 3;
  const asOutput = (buf: Buffer, declared?: ReturnType<typeof mimeFromContentType>) => {
    if (declared === "other") throw new FashnError("결과 파일 형식이 올바르지 않아요.", "OUTPUT", "yes", jobId);
    try {
      const { mime } = validateOutputBuffer(buf, "결과 이미지", declared ?? undefined);
      return `data:${mime};base64,${buf.toString("base64")}`;
    } catch (e) {
      if (e instanceof ImageError) throw new FashnError("결과 이미지가 올바르지 않아요.", "OUTPUT", "yes", jobId);
      throw e;
    }
  };
  if (typeof out !== "string" || !out) throw new FashnError("결과 형식이 올바르지 않아요.", "OUTPUT", "yes", jobId);

  if (out.startsWith("data:")) {
    try {
      const { declared, buf } = parseDataUrl(out, OUTPUT_MAX_BYTES, "결과 이미지", true);
      return asOutput(buf, declared);
    } catch (e) {
      if (e instanceof FashnError) throw e;
      throw new FashnError("결과 이미지가 올바르지 않아요.", "OUTPUT", "yes", jobId);
    }
  }

  if (/^[a-z][a-z0-9+.-]*:/i.test(out)) {
    // 주소 형식: https + 허용 목록만 (http·다른 스킴·내부 주소는 safeDownload 가 거부)
    let lastErr = "결과 이미지를 내려받지 못했어요.";
    for (let t = 0; t < tries; t++) {
      if (left(deadline) <= 0) { lastErr = "시간이 부족해 결과 이미지를 받지 못했어요."; break; }
      try {
        const { buf, contentType } = await safeDownload(out, { maxBytes: OUTPUT_MAX_BYTES, deadline });
        return asOutput(buf, mimeFromContentType(contentType));
      } catch (e) {
        if (e instanceof FashnError) throw e;
        if (e instanceof UnsafeUrlError) throw new FashnError("허용되지 않은 결과 주소예요.", "OUTPUT", "yes", jobId); // 다시 시도해도 같음
        if (e instanceof DownloadError) {
          if (e.reason === "too_large") throw new FashnError("결과 이미지가 너무 커요.", "OUTPUT", "yes", jobId);
          if (e.reason === "redirect") throw new FashnError("결과 주소가 다른 곳으로 이동시켜 받지 않았어요.", "OUTPUT", "yes", jobId);
          lastErr = e.message;
          if (e.reason === "http" && (e.status === 404 || e.status === 410)) break;
          if (e.reason === "timeout") break;
        } else lastErr = "결과 이미지를 내려받지 못했어요.";
      }
      const pause = 500 * 2 ** t;
      if (t < tries - 1 && left(deadline) > pause + 1_000) await new Promise((r) => setTimeout(r, pause));
      else if (t < tries - 1) break;
    }
    throw new FashnError(lastErr, "OUTPUT", "yes", jobId);
  }

  // 접두어 없는 Base64 (형식은 실제 파일로 판별)
  try {
    return asOutput(decodeBase64Strict(out, OUTPUT_MAX_BYTES, "결과 이미지"));
  } catch (e) {
    if (e instanceof FashnError) throw e;
    throw new FashnError("결과 형식이 올바르지 않아요.", "OUTPUT", "yes", jobId);
  }
}

export type JobState =
  | { state: "completed"; output: string | null; credits: number }
  | { state: "failed"; reason: string }
  | { state: "processing" }
  | { state: "unknown"; reason: string };

/**
 * 대사용 작업 상태 조회. 확실한 경우만 completed/failed 를 돌려주고,
 * 연결 실패·이상한 응답·404(작업을 못 찾음)는 모두 'unknown' (= 자동 정산하지 않음)
 */
export async function getJobStatus(key: string, jobId: string): Promise<JobState> {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(jobId)) return { state: "unknown", reason: "invalid job id" };
  let res: Response;
  try {
    res = await fetchWithTimeout(`${BASE}/status/${encodeURIComponent(jobId)}`, { headers: { Authorization: `Bearer ${key}` } }, 10_000, { charge: "unknown", jobId });
  } catch {
    return { state: "unknown", reason: "network" };
  }
  if (!res.ok) return { state: "unknown", reason: `http ${res.status}` };
  const j = (await res.json().catch(() => null)) as { status?: unknown; output?: unknown; error?: { name?: string; message?: string } | null } | null;
  if (!j || typeof j.status !== "string") return { state: "unknown", reason: "malformed response" };
  if (j.status === "completed") {
    const out = Array.isArray(j.output) && typeof j.output[0] === "string" && j.output[0] ? (j.output[0] as string) : null;
    return { state: "completed", output: out, credits: Number(res.headers.get("x-fashn-credits-used") ?? 0) || 1 };
  }
  if (j.status === "failed") return { state: "failed", reason: j.error?.name ?? "failed" };
  if (["starting", "in_queue", "processing", "queued"].includes(j.status)) return { state: "processing" };
  return { state: "unknown", reason: `status ${j.status}` };
}
