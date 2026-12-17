import { NextResponse } from "next/server";
import { getSupabaseServer } from "@/lib/supabase/server";
import { getSupabaseAdmin } from "@/lib/server/supabase-admin";
import { SUPABASE_URL, isSupabaseConfigured } from "@/lib/config";
import { ImageError, normalizeImageInput } from "@/lib/server/image-check";
import { FashnError, MIN_SUBMIT_MS, tryOnOnce, type FashnCategory } from "@/lib/server/fashn";
import { QUOTA_MESSAGE, UNAVAILABLE_MESSAGE, aiAvailability, clientIp, demoAcquire, demoRelease } from "@/lib/server/ai-guard";
import { logEvent } from "@/lib/server/log";
import { storeAiResult } from "@/lib/server/result-store";
import { createHash } from "node:crypto";

/**
 * AI 이미지 가상 피팅 (FASHN Try-On v1.6)
 *
 * 보호 순서: 사용 가능 여부 → 로그인 → 요청 크기 → 입력 검증(형식·용량·해상도·조합)
 *           → 사용량 예약(DB, 원자적) → FASHN 호출 → 결과 기록(성공/실패)
 * 실패한 호출은 한도에서 차감되지 않는다 (FASHN 도 실패 시 크레딧 미차감).
 * 결과는 AI 가 만든 예상 이미지이며 실제 측정된 핏이 아니다.
 */
export const runtime = "nodejs";
export const maxDuration = 120;

const MAX_BODY_BYTES = 14 * 1024 * 1024; // 이미지 3~4장(각 ≤4MB, base64) 여유

/*
 * 실행 시간 예산 (요청이 들어온 순간부터)
 *   전체 한도 HARD = maxDuration(120초) - 2초 여유
 *   AI 단계 마감 = 시작 + min(AI_TIMEOUT_MS, HARD - 정리 몫 20초)  ← 새 옷을 보내거나 상태를 조회하는 마지막 시각
 *   정리 몫 20초 = 완료된 결과 다운로드 추가 5초 + 결과 저장 + 최종 정산(재시도 포함)
 *   각 단계 시작 전 남은 시간을 확인해 부족하면 보내지 않음(비용 없음). 이미 보낸 작업은 시간 초과여도 '실패'가 아니라 '모름'
 */
const HARD_LIMIT_MS = maxDuration * 1000 - 2_000;
const FINALIZE_RESERVE_MS = 20_000;
const AI_BUDGET_MS = Math.min(Number(process.env.AI_TIMEOUT_MS) || 100_000, HARD_LIMIT_MS - FINALIZE_RESERVE_MS);
// 새 옷을 보내려면 남아 있어야 하는 시간 (짧은 테스트 예산에서는 예산의 1/3)
const MIN_STEP_MS = Math.min(MIN_SUBMIT_MS, Math.floor(AI_BUDGET_MS / 3));
const BUCKETS = ["user-photos", "clothing-images"];

type GarmentIn = { image?: unknown; category?: unknown; photoType?: unknown };
const CATS: FashnCategory[] = ["tops", "bottoms", "one-pieces"];

function fail(status: number, code: string, message: string, extra?: Record<string, unknown>) {
  return NextResponse.json({ ok: false, code, message, ...extra }, { status });
}

/** 남은 사용량 조회 */
export async function GET() {
  const avail = aiAvailability();
  if (!avail.available) return NextResponse.json({ ok: true, available: false, reason: avail.reason, message: UNAVAILABLE_MESSAGE[avail.reason!] });
  if (!isSupabaseConfigured) return NextResponse.json({ ok: true, available: true, demo: true });
  const sb = await getSupabaseServer();
  const { data } = (await sb?.auth.getUser()) ?? { data: { user: null } };
  if (!sb || !data.user) return NextResponse.json({ ok: true, available: false, reason: "login_required", message: "로그인하면 AI 피팅을 사용할 수 있어요." });
  const { data: quota, error } = await sb.rpc("get_ai_quota");
  if (error) return fail(500, "QUOTA_ERROR", "사용량을 확인하지 못했습니다. (DB 마이그레이션 0002 적용 여부 확인)");
  return NextResponse.json({ ok: true, available: true, quota });
}

export async function POST(req: Request) {
  const requestStart = Date.now();
  const hardDeadline = requestStart + HARD_LIMIT_MS;
  // 1) 사용 가능 여부 (키 없음 / 긴급 차단 / 데모 차단)
  const avail = aiAvailability();
  if (!avail.available) return fail(503, `AI_${avail.reason!.toUpperCase()}`, UNAVAILABLE_MESSAGE[avail.reason!]);
  const key = process.env.FASHN_API_KEY!;

  // 2) 로그인 (실서비스 모드)
  //    사용자 확인은 쿠키 세션으로 Supabase Auth 서버에 물어서(getUser) 한다 — 위조된 쿠키는 여기서 걸러짐
  const userClient = isSupabaseConfigured ? await getSupabaseServer() : null;
  let userId: string | null = null;
  if (isSupabaseConfigured) {
    const { data } = (await userClient?.auth.getUser()) ?? { data: { user: null } };
    if (!data.user) return fail(401, "UNAUTHORIZED", "로그인이 필요합니다.");
    userId = data.user.id;
  }
  //    사용량 예약·정산은 서버 전용 service_role 클라이언트로만 (사용자는 이 RPC 를 호출할 권한이 없음)
  const sb = isSupabaseConfigured ? getSupabaseAdmin() : null;
  if (isSupabaseConfigured && !sb) return fail(503, "AI_SERVER_MISCONFIGURED", UNAVAILABLE_MESSAGE.server_misconfigured);

  // 3) 요청 크기
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) return fail(413, "TOO_LARGE", "요청 용량이 너무 큽니다.");
  let raw: string;
  try {
    raw = await req.text();
  } catch {
    return fail(400, "BAD_REQUEST", "요청을 읽지 못했습니다.");
  }
  if (raw.length > MAX_BODY_BYTES) return fail(413, "TOO_LARGE", "요청 용량이 너무 큽니다.");
  let body: { modelImage?: unknown; garments?: GarmentIn[]; items?: unknown };
  try {
    body = JSON.parse(raw);
  } catch {
    return fail(400, "BAD_REQUEST", "요청 형식이 올바르지 않습니다.");
  }

  // 4) 조합 검증
  const garments = Array.isArray(body.garments) ? body.garments : [];
  if (garments.length < 1 || garments.length > 3) return fail(400, "BAD_REQUEST", "한 번에 1~3벌까지 입힐 수 있어요.");
  const cats = garments.map((g) => g.category);
  if (cats.some((c) => !CATS.includes(c as FashnCategory))) return fail(400, "BAD_REQUEST", "옷 종류가 올바르지 않습니다.");
  const count = (c: string) => cats.filter((x) => x === c).length;
  if (count("bottoms") > 1 || count("one-pieces") > 1) return fail(400, "BAD_COMBINATION", "하의·원피스는 한 벌씩만 입힐 수 있어요.");
  if (count("one-pieces") && count("bottoms")) return fail(400, "BAD_COMBINATION", "원피스와 하의는 함께 입힐 수 없어요.");
  if (count("tops") > 2) return fail(400, "BAD_COMBINATION", "상의는 이너 1벌 + 아우터 1벌까지 가능해요.");

  // 4-1) 멱등 키: 같은 요청이 다시 와도(응답 유실 후 재전송, 더블 클릭) 한 번만 예약·과금
  //      실서비스(Supabase) 모드에서는 필수 — 없으면 재전송 시 이중 과금을 막을 방법이 없으므로 거부
  const idem = req.headers.get("idempotency-key");
  if (idem === null && isSupabaseConfigured) return fail(428, "IDEMPOTENCY_KEY_REQUIRED", "요청 식별자가 없어요. 페이지를 새로고침한 뒤 다시 시도해 주세요. (사용 횟수는 차감되지 않았어요)");
  if (idem !== null && !/^[A-Za-z0-9_-]{8,64}$/.test(idem)) return fail(400, "BAD_REQUEST", "요청 식별자가 올바르지 않습니다.");
  // 4-2) 결과 복구 때 기록에 남길 옷 정보 (선택, 짧은 문자열만)
  const meta = sanitizeItems(body.items, garments.length);
  if (meta === false) return fail(400, "BAD_REQUEST", "옷 정보 형식이 올바르지 않습니다.");

  // 5) 이미지 검증 → data URL 로 통일
  const storage = userId ? { supabaseUrl: SUPABASE_URL, userId, buckets: BUCKETS } : undefined;
  let modelImage: string;
  let garmentImages: string[];
  try {
    modelImage = await normalizeImageInput(body.modelImage, "전신 사진", storage);
    garmentImages = await Promise.all(garments.map((g, i) => normalizeImageInput(g.image, `옷 이미지 ${i + 1}`, storage)));
  } catch (e) {
    if (e instanceof ImageError) return fail(422, "BAD_IMAGE", e.message);
    throw e;
  }

  // 5-1) 요청 지문: 같은 키로 '다른' 사진·옷을 보내면 이전 결과를 돌려주지 않고 거부하기 위해
  const reqHash = requestHash(modelImage, garmentImages, garments);

  // 6) 사용량 예약
  const units = garments.length;
  const ip = clientIp(req);
  let usage: { id: string; token: string } | null = null;
  if (sb) {
    let data: unknown, error: { message: string } | null;
    try {
      ({ data, error } = await sb.rpc("consume_ai_quota", { p_user: userId, p_units: units, p_idem: idem, p_meta: meta, p_req_hash: reqHash }));
    } catch (e) {
      error = { message: (e as Error).message };
    }
    if (error) {
      logEvent("error", "QUOTA_RPC_FAILED", { error: error.message });
      return fail(503, "QUOTA_ERROR", "사용량을 확인하지 못했습니다. 잠시 후 다시 시도해 주세요. (사용 횟수는 차감되지 않았어요)");
    }
    const q = data as { ok: boolean; reason?: string; usage_id?: string; token?: string; duplicate?: boolean; status?: string; units_charged?: number; delivered_steps?: number };
    if (!q.ok && q.reason === "idempotency_mismatch") {
      return fail(422, "IDEMPOTENCY_MISMATCH", "이전 요청과 사진·옷이 달라요. 새로 시도하려면 다시 눌러 주세요. (사용 횟수는 차감되지 않았어요)");
    }
    if (!q.ok && q.reason === "account_deleting") return fail(409, "ACCOUNT_DELETING", QUOTA_MESSAGE.account_deleting);
    if (!q.ok && q.duplicate) {
      // 이미 처리한 요청: 다시 실행하지 않고 그때의 결과 상태만 알려 줌 (재과금 없음, FASHN 재호출 없음)
      //  서버가 저장한 결과가 있으면 그 기록 ID 를 함께 → 응답을 잃었어도 기록에서 바로 찾을 수 있음
      const saved = await savedResultFor(sb, idem!, userId!);
      return fail(409, q.reason === "in_progress" ? "DUPLICATE_IN_PROGRESS" : "DUPLICATE_REQUEST",
        q.reason === "in_progress"
          ? "같은 요청이 아직 처리 중이에요. 잠시 후 피팅 기록을 확인해 주세요."
          : "이미 처리된 요청이에요. 다시 과금하지 않았어요. 결과는 피팅 기록에서 확인할 수 있어요.",
        { previous: { status: q.status, charged: q.units_charged, delivered: q.delivered_steps }, savedResultId: saved });
    }
    if (!q.ok) return fail(429, `QUOTA_${(q.reason ?? "denied").toUpperCase()}`, QUOTA_MESSAGE[q.reason ?? ""] ?? "지금은 AI 피팅을 사용할 수 없어요.");
    usage = { id: q.usage_id!, token: q.token! };
  } else {
    const r = demoAcquire(ip, units);
    if (!r.ok) return fail(429, "DEMO_LIMIT", r.message);
  }

  // 7) FASHN 호출 (하의 → 상의 → 아우터 순서는 클라이언트가 정렬해 보냄, 이전 결과를 다음 입력으로)
  //    단계마다 결과를 DB 에 바로 기록 → 최종 정산이 실패해도 무엇이 과금됐는지 복구 가능
  const deadline = requestStart + AI_BUDGET_MS; // 이미지 검증·예약에 쓴 시간도 포함
  const ledger = new Ledger(sb, usage, userId, hardDeadline);
  let current = modelImage;
  let lastImage: string | null = null; // 마지막으로 '성공해서 받은' 결과
  let applied = 0; // 결과 이미지까지 받은 벌 수
  let charged = 0; // 비용이 확실히 발생한 벌 수
  let unknown = 0; // 비용 발생 여부를 모르는 벌 수
  let credits = 0;
  let failure: { step: number; code: string; message: string } | null = null;

  for (let i = 0; i < garments.length; i++) {
    const step = i + 1;
    const g = garments[i];
    const photoType = g.photoType === "flat-lay" || g.photoType === "model" ? g.photoType : "auto";
    try {
      const out = await tryOnOnce(key, { modelImage: current, garmentImage: garmentImages[i], category: g.category as FashnCategory, photoType }, deadline,
        (jobId) => ledger.step(step, jobId, "submitted"), { minSubmitMs: MIN_STEP_MS });
      await ledger.step(step, out.jobId, "completed", out.credits);
      current = out.image;
      lastImage = out.image;
      applied = step;
      charged += 1;
      credits += out.credits;
    } catch (e) {
      const fe = e instanceof FashnError ? e : new FashnError("알 수 없는 오류가 발생했어요.", "FAILED", "unknown");
      if (fe.charge === "yes") { charged += 1; credits += fe.credits; }
      if (fe.charge === "unknown") unknown += 1;
      await ledger.step(step, fe.jobId ?? `none-${step}`, fe.charge === "yes" ? "completed" : fe.charge === "unknown" ? "unknown" : "failed", fe.credits || undefined);
      failure = { step, code: fe.code, message: fe.message };
      break; // 이후 옷은 이전 결과가 있어야 하므로 진행하지 않음 (비용 없음)
    }
  }

  // 8) 정산: 예약(units) 중 실제 비용(charged) + 모름(unknown) 만 사용량으로 남기고 나머지는 돌려준다
  const status: Settlement = unknown > 0 ? "unsettled" : !failure ? "succeeded" : charged === 0 ? "failed" : charged === units ? "succeeded" : "partial";
  const errNote = failure ? `${failure.code}@${failure.step}: ${failure.message}` : null;
  // 8-0) 결과를 서버가 먼저 저장 (실서비스 모드) — 정산 뒤 응답이 끊겨도(브라우저 종료·새로고침) 결과가 기록에 남는다
  //      저장이 확인된 단계 수만 '전달됨'으로 정산 → 저장 못 했으면 자동 복구 대상이 됨
  let savedResultId: string | null = null;
  let delivered = 0;
  if (sb && usage && lastImage && userId) {
    const st = await storeAiResult(sb, { usageId: usage.id, userId, dataUrl: lastImage, steps: applied, source: "request" }, { deadline: hardDeadline - 6_000 });
    if (st.ok) { savedResultId = st.resultId; delivered = applied; }
    else logEvent("warn", "AI_RESULT_SERVER_SAVE_FAILED", { usageId: usage.id, ambiguous: st.ambiguous, reason: st.reason });
  }
  if (sb && usage) {
    const settled = await ledger.finish(status, charged, unknown, credits, errNote, delivered);
    if (!settled) {
      // DB 정산 실패: 행은 pending 으로 남고 5분 뒤 'unsettled'(환불 없음) → 자동 대사가 FASHN 상태로 확인
      logEvent("error", "AI_SETTLEMENT_FAILED", { usageId: usage.id, status, units, charged, unknown, credits, jobs: ledger.jobs, error: errNote });
    }
  } else {
    demoRelease(ip, units, charged + unknown);
  }

  const used = charged + unknown;
  // resultStore: saved=서버 저장 완료 / pending=서버 저장 지연(자동 복구가 다시 저장) / client=데모(브라우저가 저장)
  const resultStore = sb ? (savedResultId ? "saved" : "pending") : "client";
  const base = { savedResultId, resultStore, provider: "fashn", model: "tryon-v1.6", units, applied, charged, unknownCharge: unknown, used, creditsUsed: credits,
    disclaimer: "AI가 생성한 예상 이미지입니다. 실제 사이즈·핏을 측정한 결과가 아닙니다." };

  if (!failure) return NextResponse.json({ ok: true, partial: false, image: current, ...base });

  logEvent("warn", "AI_STEP_FAILED", { code: failure.code, step: failure.step, units, charged, unknown });
  const usageNote = used === 0
    ? "사용 횟수는 차감되지 않았어요."
    : `${used}회가 사용 횟수에 반영됐어요${unknown ? " (결과 확인 중인 작업 포함 — 확인 후 조정될 수 있어요)" : ""}.`;

  if (lastImage) {
    // 부분 결과: 앞의 옷까지 입힌 이미지는 비용을 냈으므로 돌려준다
    return NextResponse.json({
      ok: true, partial: true, image: lastImage, ...base,
      message: `${failure.step}번째 옷에서 실패해 ${applied}벌까지만 입힌 결과예요: ${failure.message} ${usageNote}`,
    });
  }
  return fail(failure.code === "TIMEOUT" ? 504 : 502, `AI_${failure.code}`, `AI 피팅에 실패했어요 (${failure.step}/${units}번째 옷): ${failure.message} ${usageNote}`,
    { ...base, refunded: units - used });
}

type Settlement = "succeeded" | "partial" | "failed" | "unsettled";
type SB = ReturnType<typeof getSupabaseAdmin>;

/** 사용량 장부: 단계 기록과 최종 정산을 재시도와 함께 처리 */
class Ledger {
  jobs: { step: number; jobId: string; outcome: string; credits?: number }[] = [];
  constructor(private sb: SB, private usage: { id: string; token: string } | null, private userId: string | null, private hardDeadline = Number.POSITIVE_INFINITY) {}

  private async rpc(fn: string, args: Record<string, unknown>, tries = 3): Promise<boolean> {
    if (!this.sb || !this.usage) return true;
    for (let t = 0; t < tries; t++) {
      try {
        const { data, error } = await this.sb.rpc(fn, args);
        if (!error && data === true) return true;
        if (error && !/fetch|network|timeout|ECONN|503|502/i.test(error.message)) {
          logEvent("error", "AI_LEDGER_RPC_REJECTED", { fn, error: error.message });
          return false; // 재시도해도 같은 결과(검증 오류)
        }
        if (!error && data !== true) return false;
      } catch {
        /* 네트워크 오류 → 재시도 */
      }
      const pause = 300 * 2 ** t;
      if (Date.now() + pause > this.hardDeadline) break; // 함수 제한 시간 안에서만 재시도 (넘으면 pending → 자동 대사)
      await new Promise((r) => setTimeout(r, pause));
    }
    return false;
  }

  async step(step: number, jobId: string, outcome: "submitted" | "completed" | "failed" | "unknown", credits?: number) {
    this.jobs = [...this.jobs.filter((j) => j.step !== step), { step, jobId, outcome, credits }];
    const ok = await this.rpc("record_ai_step", { p_id: this.usage?.id, p_user: this.userId, p_token: this.usage?.token, p_step: step, p_job_id: jobId, p_outcome: outcome, p_credits: credits ?? null });
    if (!ok) logEvent("error", "AI_STEP_RECORD_FAILED", { usageId: this.usage?.id, step, jobId, outcome });
  }

  finish(status: Settlement, charged: number, unknown: number, credits: number, error: string | null, delivered: number) {
    return this.rpc("finish_ai_usage", {
      p_id: this.usage?.id, p_user: this.userId, p_token: this.usage?.token, p_status: status,
      p_units_charged: charged, p_unknown_units: unknown, p_credits: credits || null, p_error: error, p_delivered: delivered,
      // 서버가 알고 있는 확정 단계 결과 → 단계 기록이 일시 오류로 빠졌으면 DB 가 채움 (0011, 확정된 DB 기록은 바꾸지 않음)
      p_jobs: this.jobs.filter((j) => j.outcome !== "submitted").map((j) => ({ step: j.step, job_id: j.jobId, outcome: j.outcome, credits: j.credits ?? null })),
    });
  }
}

/** 요청 지문 = 사진·옷 이미지 내용 + 종류 + 사진 유형의 SHA-256 (이미지 자체는 저장하지 않음) */
function requestHash(model: string, garmentImgs: string[], garments: GarmentIn[]) {
  const h = (s: string) => createHash("sha256").update(s).digest("hex");
  const norm = { m: h(model), g: garmentImgs.map((img, i) => [h(img), String(garments[i].category), garments[i].photoType === "flat-lay" || garments[i].photoType === "model" ? garments[i].photoType : "auto"]) };
  return h(JSON.stringify(norm));
}

/** 같은 멱등 키로 이미 서버에 저장된 결과 기록 ID (없거나 확인 실패면 null) */
async function savedResultFor(sb: NonNullable<SB>, idem: string, userId: string): Promise<string | null> {
  try {
    const { data, error } = await sb.rpc("system_ai_result_by_key", { p_user: userId, p_idem: idem });
    return error ? null : ((data as string | null) ?? null);
  } catch {
    return null;
  }
}

/** 옷 정보(복구 기록용) 검사: 최대 벌 수만큼, 짧은 문자열만. 형식이 틀리면 false */
function sanitizeItems(v: unknown, max: number): { itemId: string; color: string; size: string; category: string }[] | null | false {
  if (v === undefined || v === null) return null;
  if (!Array.isArray(v) || v.length > max) return false;
  const ok = (x: unknown, n: number) => typeof x === "string" && x.length <= n && /^[\w#.\- ]*$/.test(x);
  const out = [];
  for (const it of v) {
    const o = it as Record<string, unknown>;
    if (!o || !ok(o.itemId, 64) || !ok(o.color ?? "", 16) || !ok(o.size ?? "", 16) || !ok(o.category ?? "", 16)) return false;
    out.push({ itemId: o.itemId as string, color: (o.color as string) ?? "", size: (o.size as string) ?? "", category: (o.category as string) ?? "" });
  }
  return out;
}
