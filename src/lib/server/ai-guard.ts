import "server-only";
import net from "node:net";
import { isSupabaseConfigured } from "@/lib/config";
import { serviceRoleKey } from "./supabase-admin";

/**
 * AI 피팅 사용 가능 여부와 데모 모드 보호 장치 (서버 전용).
 *
 * 환경변수
 *  FASHN_API_KEY         필수. 없으면 AI 피팅 꺼짐
 *  SUPABASE_SERVICE_ROLE_KEY  실서비스 모드 필수. 없으면 사용량 예약을 할 수 없으므로 AI 피팅 꺼짐 (안전한 쪽으로 차단)
 *  AI_FITTING_ENABLED    'false' 로 두면 전체 차단 (긴급 스위치)
 *  DEMO_AI_ENABLED       데모 모드(Supabase 미연결)에서 유료 API 를 허용할지. 기본 false = 차단
 *  DEMO_AI_DAILY_LIMIT   데모 허용 시 서버 전체 하루 최대 호출 수 (기본 20)
 *  DEMO_AI_PER_IP_DAILY  데모 허용 시 IP 당 하루 최대 (기본 3)
 *  DEMO_AI_UNKNOWN_IP_DAILY  IP 를 확인할 수 없는 요청 '전체'가 함께 쓰는 하루 최대 (기본 = DEMO_AI_PER_IP_DAILY)
 *  DEMO_AI_ACCEPT_PER_INSTANCE_LIMITS  Vercel(서버리스)에서 데모 AI 를 켜려면 'true' 필요.
 *                        데모 제한은 메모리에 세므로 인스턴스마다 따로 계산됨 → 실제 최대 = 한도 × 동시 인스턴스 수
 *  TRUSTED_PROXY         클라이언트 IP 를 어디서 읽을지: vercel | header | none
 *                        기본: Vercel 이면 vercel(Vercel 이 x-forwarded-for 를 덮어써 위조 불가), 아니면 none(헤더 불신)
 *  TRUSTED_IP_HEADER     TRUSTED_PROXY=header 일 때, 앞단 프록시가 '항상 덮어쓰는' 헤더 이름 (예: x-real-ip)
 */

export type AiUnavailableReason = "no_key" | "disabled" | "demo_blocked" | "demo_instance_limits" | "server_misconfigured";

export function aiAvailability(): { available: boolean; reason: AiUnavailableReason | null } {
  if (!process.env.FASHN_API_KEY) return { available: false, reason: "no_key" };
  if (process.env.AI_FITTING_ENABLED === "false") return { available: false, reason: "disabled" };
  if (!isSupabaseConfigured && process.env.DEMO_AI_ENABLED !== "true") return { available: false, reason: "demo_blocked" };
  // 서버리스(여러 인스턴스)에서는 메모리 제한이 인스턴스마다 따로 → 운영자가 이 한계를 명시적으로 받아들여야 켜짐
  if (!isSupabaseConfigured && process.env.VERCEL && process.env.DEMO_AI_ACCEPT_PER_INSTANCE_LIMITS !== "true") return { available: false, reason: "demo_instance_limits" };
  if (isSupabaseConfigured && !serviceRoleKey()) return { available: false, reason: "server_misconfigured" };
  return { available: true, reason: null };
}

export const UNAVAILABLE_MESSAGE: Record<AiUnavailableReason, string> = {
  no_key: "AI 피팅 엔진이 아직 연결되지 않았습니다. 관리자가 서버에 FASHN_API_KEY 를 설정해야 합니다.",
  disabled: "AI 피팅이 관리자에 의해 잠시 중단되었습니다.",
  server_misconfigured: "AI 피팅 사용량 관리 설정이 완료되지 않아 잠시 꺼져 있어요. 관리자가 서버에 SUPABASE_SERVICE_ROLE_KEY 를 설정해야 합니다.",
  demo_instance_limits: "데모 AI 사용량 제한이 서버 인스턴스마다 따로 계산돼 비용 보호가 완전하지 않아 꺼져 있어요. 회원 서버(Supabase)를 연결하면 사용할 수 있어요.",
  demo_blocked: "데모 모드에서는 비용 보호를 위해 AI 피팅(유료)이 꺼져 있습니다. 회원 서버를 연결하고 로그인하면 사용할 수 있어요.",
};

/* ── 데모 모드 전용 메모리 제한 ──
 * 한계: 서버 인스턴스(프로세스)마다 따로 센다. 서버리스에서 인스턴스가 N개면 실제 최대는 한도 × N,
 *       재시작하면 0 부터 다시 센다. 그래서 Vercel 에서는 운영자 동의(DEMO_AI_ACCEPT_PER_INSTANCE_LIMITS) 없이는 꺼 둔다.
 *       정확한 전역 제한이 필요하면 실서비스 모드(Supabase DB 에서 원자적으로 예약)를 쓴다.
 *       Redis 같은 공유 저장소는 추가 인프라가 필요해 선택 사항으로 남겨 둠 (README 참고)
 */
const demo = { day: "", total: 0, perIp: new Map<string, number>(), inFlight: new Set<string>() };

function kstDay() {
  return new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
}

export function demoAcquire(ip: string, units: number): { ok: true } | { ok: false; message: string } {
  const today = kstDay();
  if (demo.day !== today) {
    demo.day = today;
    demo.total = 0;
    demo.perIp.clear();
  }
  const globalLimit = Number(process.env.DEMO_AI_DAILY_LIMIT ?? 20);
  const perIp = Number(process.env.DEMO_AI_PER_IP_DAILY ?? 3);
  // IP 를 모르는 요청은 모두 한 묶음('unknown')으로 세서 함께 제한 (헤더를 바꿔 가며 한도 우회 불가)
  const ipLimit = ip === UNKNOWN_IP ? Number(process.env.DEMO_AI_UNKNOWN_IP_DAILY || perIp) : perIp;
  if (demo.inFlight.has(ip)) return { ok: false, message: "이전 AI 피팅이 아직 진행 중이에요. 끝난 뒤 다시 시도해 주세요." };
  const used = demo.perIp.get(ip) ?? 0;
  if (used + units > ipLimit) return { ok: false, message: `데모 체험은 하루 ${ipLimit}회까지예요.` };
  if (demo.total + units > globalLimit) return { ok: false, message: "오늘 데모 체험 한도가 모두 소진되었어요." };
  demo.perIp.set(ip, used + units);
  demo.total += units;
  demo.inFlight.add(ip);
  return { ok: true };
}

/** reserved 중 실제로 비용이 났거나(또는 모르는) used 만 남기고 나머지를 돌려준다 */
export function demoRelease(ip: string, reserved: number, used: number) {
  demo.inFlight.delete(ip);
  const refund = Math.max(0, reserved - used);
  if (refund) {
    demo.perIp.set(ip, Math.max(0, (demo.perIp.get(ip) ?? 0) - refund));
    demo.total = Math.max(0, demo.total - refund);
  }
}

export const UNKNOWN_IP = "unknown";

/** 허용 형식의 IP 인지 확인하고 제한용 키로 정규화. IPv6 는 /64 단위로 묶음 (한 사용자가 주소를 바꿔 가며 우회 방지) */
function ipKey(v: string | null | undefined): string | null {
  const ip = (v ?? "").trim();
  if (!ip || ip.length > 64) return null;
  const kind = net.isIP(ip);
  if (kind === 4) return ip;
  if (kind === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
    if (mapped) return mapped[1];
    const full = expandV6(ip);
    return full ? `${full.slice(0, 4).join(":")}::/64` : null;
  }
  return null;
}
function expandV6(ip: string): string[] | null {
  const [head, tail = ""] = ip.toLowerCase().split("::");
  if (ip.split("::").length > 2) return null;
  const h = head ? head.split(":") : [], t = tail ? tail.split(":") : [];
  const fill = ip.includes("::") ? 8 - h.length - t.length : 0;
  const parts = [...h, ...Array(Math.max(0, fill)).fill("0"), ...t];
  return parts.length === 8 ? parts.map((p) => p.padStart(4, "0")) : null;
}

/**
 * 데모 제한에 쓸 클라이언트 IP. 신뢰할 수 있는 프록시가 '덮어쓴' 값만 사용하고, 확인할 수 없으면 UNKNOWN_IP.
 *  - vercel: Vercel 은 x-forwarded-for 를 덮어써 클라이언트가 보낸 값을 전달하지 않음(공식 문서) → 첫 값 사용
 *  - header: TRUSTED_IP_HEADER 로 지정한 헤더 하나만 (쉼표로 여러 값이면 위조 가능성이 있어 거부)
 *  - none  : 어떤 헤더도 믿지 않음 → 모두 UNKNOWN_IP (함께 제한)
 */
export function clientIp(req: Request, env: Record<string, string | undefined> = process.env): string {
  const mode = env.TRUSTED_PROXY?.trim() || (env.VERCEL ? "vercel" : "none");
  if (mode === "vercel") {
    return ipKey(req.headers.get("x-forwarded-for")?.split(",")[0]) ?? ipKey(req.headers.get("x-real-ip")) ?? UNKNOWN_IP;
  }
  if (mode === "header") {
    const name = env.TRUSTED_IP_HEADER?.trim().toLowerCase();
    const v = name ? req.headers.get(name) : null;
    if (!v || v.includes(",")) return UNKNOWN_IP;
    return ipKey(v) ?? UNKNOWN_IP;
  }
  return UNKNOWN_IP;
}

export const QUOTA_MESSAGE: Record<string, string> = {
  unauthenticated: "로그인이 필요합니다.",
  disabled: "AI 피팅이 관리자에 의해 잠시 중단되었습니다.",
  in_progress: "이전 AI 피팅이 아직 진행 중이에요. 끝난 뒤 다시 시도해 주세요.",
  user_daily: "오늘 사용할 수 있는 AI 피팅 횟수를 모두 썼어요. 내일(한국 시간 0시) 다시 충전됩니다.",
  user_monthly: "이번 달 AI 피팅 횟수를 모두 썼어요.",
  free_trial_used: "무료 체험 횟수를 모두 사용했어요. 지금은 추가 이용(유료) 기능이 준비되지 않았어요. 지금까지의 결과는 '내 결과'에서 볼 수 있어요.",
  global_daily: "오늘 서비스 전체 AI 피팅 한도에 도달했어요. 내일 다시 시도해 주세요.",
  bad_units: "한 번에 1~3벌까지 입힐 수 있어요.",
  provider_down: "AI 엔진에 장애가 이어지고 있어 잠시 요청을 받지 않아요. 몇 분 뒤 다시 시도해 주세요. (사용 횟수는 차감되지 않았어요)",
  global_monthly: "이번 달 서비스 전체 AI 피팅 한도에 도달했어요.",
  bad_idempotency_key: "요청 식별자가 올바르지 않습니다.",
  bad_meta: "옷 정보 형식이 올바르지 않습니다.",
  idempotency_mismatch: "이전 요청과 사진·옷이 달라요. 새로 시도하려면 다시 눌러 주세요.",
  bad_request_hash: "요청 형식이 올바르지 않습니다.",
  account_deleting: "계정·데이터 삭제가 진행 중이라 지금은 사용할 수 없어요.",
  too_many_failures: "오늘 실패한 시도가 너무 많아 AI 피팅이 잠시 막혔어요. 사진·옷 이미지를 바꿔 내일 다시 시도해 주세요.",
};
