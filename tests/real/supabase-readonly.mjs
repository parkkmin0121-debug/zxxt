// 실제 Supabase 프로젝트 읽기 전용 권한 확인 (선택) — 데이터를 만들거나 바꾸지 않음
//  필요: REAL_SUPABASE_URL, REAL_SUPABASE_ANON_KEY (공개 anon 키. service_role 키는 절대 넣지 말 것)
//  확인: 로그인하지 않은 사용자가 서버 전용 함수(정산·삭제·운영)를 실행할 수 없는지, 비공개 버킷 목록을 볼 수 없는지
const URL_ = process.env.REAL_SUPABASE_URL, KEY = process.env.REAL_SUPABASE_ANON_KEY;
if (!URL_ || !KEY) { console.log("BLOCKED | REAL_SUPABASE_URL·REAL_SUPABASE_ANON_KEY 미설정"); process.exit(2); }
if (/service_role/.test(Buffer.from((KEY.split(".")[1] ?? ""), "base64").toString())) { console.log("FAIL | service_role 키가 들어왔어요. anon 키만 사용하세요."); process.exit(1); }
const h = { apikey: KEY, authorization: `Bearer ${KEY}`, "content-type": "application/json" };
const zero = "00000000-0000-0000-0000-000000000000";
const fns = {
  consume_ai_quota: { p_user: zero, p_units: 1 }, finish_ai_usage: { p_id: zero, p_user: zero, p_token: "x", p_status: "failed", p_units_charged: 0 },
  record_ai_step: { p_id: zero, p_user: zero, p_token: "x", p_step: 1, p_job_id: "x", p_outcome: "failed" },
  system_begin_account_deletion: { p_user: zero, p_scope: "data", p_owner: zero }, system_purge_user_data: { p_user: zero },
  system_user_exists: { p_user: zero }, system_referenced_paths: { p_bucket: "user-photos" }, system_store_ai_result: { p_id: zero, p_path: "x", p_steps: 1, p_source: "request" },
};
let fail = 0;
for (const [fn, body] of Object.entries(fns)) {
  const r = await fetch(`${URL_}/rest/v1/rpc/${fn}`, { method: "POST", headers: h, body: JSON.stringify(body) });
  const denied = r.status === 401 || r.status === 403 || r.status === 404;
  if (!denied) fail++;
  console.log(`${denied ? "PASS" : "FAIL"} | 익명 사용자 ${fn} 실행 차단 (HTTP ${r.status})`);
}
for (const b of ["user-photos", "clothing-images", "fitting-results", "clothing-models"]) {
  const r = await fetch(`${URL_}/storage/v1/object/list/${b}`, { method: "POST", headers: h, body: JSON.stringify({ prefix: "", limit: 1 }) });
  const j = await r.json().catch(() => null);
  const ok = !r.ok || (Array.isArray(j) && j.length === 0);
  if (!ok) fail++;
  console.log(`${ok ? "PASS" : "FAIL"} | 익명 사용자가 비공개 버킷 ${b} 목록을 볼 수 없음 (HTTP ${r.status})`);
}
process.exit(fail ? 1 : 0);
