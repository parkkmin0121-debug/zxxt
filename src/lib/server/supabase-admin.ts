import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { SUPABASE_ANON_KEY, SUPABASE_URL, isSupabaseConfigured } from "@/lib/config";

/**
 * 서버 전용 Supabase 클라이언트 (service_role 키).
 * - AI 사용량 예약·단계 기록·정산(consume_ai_quota / record_ai_step / finish_ai_usage)은
 *   이 클라이언트로만 호출한다. 사용자는 이 함수들을 직접 호출할 권한이 없다 (0007 마이그레이션).
 * - service_role 은 RLS 를 무시하므로 여기서는 '사용자 ID 를 서버가 Auth 로 확인한 값'만 넘긴다.
 * - 키 이름에 NEXT_PUBLIC_ 을 붙이면 브라우저로 노출되므로 절대 붙이지 않는다.
 */
let admin: SupabaseClient | null = null;

export function serviceRoleKey() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  // anon 키를 잘못 넣은 경우도 '설정 안 됨'으로 취급 (권한이 없어 예약이 모두 실패하므로)
  if (!key || key === SUPABASE_ANON_KEY) return "";
  return key;
}

export function getSupabaseAdmin(): SupabaseClient | null {
  if (!isSupabaseConfigured) return null;
  const key = serviceRoleKey();
  if (!key) return null;
  if (!admin) {
    admin = createClient(SUPABASE_URL, key, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
  }
  return admin;
}
