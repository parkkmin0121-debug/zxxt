import "server-only";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * 운영 작업 동시 실행 방지 (DB 임대). Cron 재시도·수동 실행이 겹쳐도 한 번에 하나만 돈다.
 * 서버가 도중에 죽으면 ttl 이 지난 뒤 다른 실행이 넘겨받는다.
 */
export async function withLease<T>(sb: SupabaseClient, name: string, ttlSeconds: number, fn: () => Promise<T>): Promise<{ ran: true; value: T } | { ran: false }> {
  const holder = randomUUID();
  const { data, error } = await sb.rpc("system_acquire_lease", { p_name: name, p_holder: holder, p_ttl_seconds: ttlSeconds });
  if (error) throw new Error(`lease: ${error.message}`);
  if (!data) return { ran: false };
  try {
    return { ran: true, value: await fn() };
  } finally {
    await sb.rpc("system_release_lease", { p_name: name, p_holder: holder }).then(() => {}, () => {});
  }
}
