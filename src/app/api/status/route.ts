import { NextResponse } from "next/server";
import { isSupabaseConfigured } from "@/lib/config";
import { aiAvailability, UNAVAILABLE_MESSAGE } from "@/lib/server/ai-guard";

/** 어떤 외부 서비스가 연결됐는지 true/false 와 이유만 알려준다 (키 값은 절대 내보내지 않음) */
export const dynamic = "force-dynamic";

export function GET() {
  const ai = aiAvailability();
  return NextResponse.json({
    supabase: isSupabaseConfigured,
    aiFitting: ai.available,
    aiReason: ai.reason,
    aiMessage: ai.reason ? UNAVAILABLE_MESSAGE[ai.reason] : null,
    aiProvider: ai.available ? "FASHN Try-On v1.6" : null,
    // 데모 모드(회원 서버 없이)에서 AI 를 켠 경우의 하루 체험 횟수 (IP 기준, 서버 메모리)
    demoDailyPerIp: ai.available && !isSupabaseConfigured ? Number(process.env.DEMO_AI_PER_IP_DAILY ?? 3) : null,
  });
}
