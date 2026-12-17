import { fixture } from "./lib/paths.mjs";
import fs from "node:fs";
const BASE = "http://localhost:3000";
const b64 = (f, mime) => `data:${mime};base64,${fs.readFileSync(fixture(f)).toString("base64")}`;
const person = b64("person.jpg", "image/jpeg"), garment = b64("garment.webp", "image/webp");
const tiny = b64("tiny.png", "image/png"), gif = b64("g.gif", "image/jpeg"), fake = "data:image/jpeg;base64," + Buffer.from("hello not an image".repeat(40)).toString("base64");
const session = (tok) => "sb-localhost-auth-token=base64-" + Buffer.from(JSON.stringify({ access_token: tok, refresh_token: "r", token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: "x", aud: "authenticated" } })).toString("base64url");
const mode = (m) => fetch("http://localhost:4010/__mode", { method: "POST", body: JSON.stringify({ mode: m }) });
// 0009 부터 실서비스 모드는 멱등 키 필수 → 매 요청 새 키 (키 없는 경우는 별도 테스트)
const newKey = () => "k" + Math.random().toString(36).slice(2) + Date.now().toString(36);
async function call(body, tok, method = "POST", { noKey = false, headers = {} } = {}) {
  const r = await fetch(BASE + "/api/fitting", { method, headers: { "content-type": "application/json", ...headers, ...(tok ? { cookie: session(tok) } : {}), ...(process.argv[2] === "sb" && !noKey ? { "idempotency-key": newKey() } : {}) }, body: method === "POST" ? JSON.stringify(body) : undefined });
  const text = await r.text(); let j; try { j = JSON.parse(text); } catch { j = { raw: text.slice(0, 120) }; }
  if (text.includes("test-key")) throw new Error("API KEY LEAKED");
  return { s: r.status, code: j.code, msg: j.message, q: j.quota, ok: j.ok, units: j.units };
}
const g1 = [{ image: garment, category: "tops", photoType: "flat-lay" }];
const results = [];
const t = async (name, p, expect) => { const r = await p; const pass = expect(r); results.push([pass ? "PASS" : "FAIL", name, JSON.stringify(r)]); };
const SB = process.argv[2] === "sb";
await mode("ok");
if (SB) {
  // 테스트 조건을 명시적으로 설정 (예전엔 SQL 테스트가 남긴 값에 의존): 하루 5회
  { const pg = (await import("pg")).default; const db = new pg.Client({ host: "localhost", port: 54329, user: "postgres", password: "pw", database: "t" }); await db.connect(); await db.query("update app_limits set per_user_daily = 5"); await db.end(); }
  // ── Supabase REST 로 RPC 를 직접 호출해 보기 (실제 DB 권한으로 판정) ──
  const rest = async (fn, args, tok) => { const r = await fetch(`http://localhost:4020/rest/v1/rpc/${fn}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tok}` }, body: JSON.stringify(args) }); return { s: r.status, body: (await r.text()).slice(0, 90) }; };
  const U = "11111111-1111-1111-1111-111111111111";
  await t("사용자가 REST 로 예약 RPC 직접 호출 → 거부", rest("consume_ai_quota", { p_user: U, p_units: 1 }, "tokA"), (r) => r.s === 401 && /permission denied/.test(r.body));
  await t("사용자가 옛 예약 RPC(p_units 만) 호출 → 없음", rest("consume_ai_quota", { p_units: 1 }, "tokA"), (r) => r.s >= 400);
  await t("사용자가 정산 RPC 직접 호출 → 거부", rest("finish_ai_usage", { p_id: U, p_user: U, p_token: "x", p_status: "failed", p_units_charged: 0 }, "tokA"), (r) => r.s === 401);
  await t("사용자가 단계 기록 RPC 직접 호출 → 거부", rest("record_ai_step", { p_id: U, p_user: U, p_token: "x", p_step: 1, p_job_id: "j", p_outcome: "completed" }, "tokA"), (r) => r.s === 401);
  await t("사용자가 관리자 정산 호출 → 거부", rest("admin_resolve_ai_usage", { p_id: U, p_status: "failed", p_units_charged: 0, p_note: "hack attempt" }, "tokA"), (r) => r.s === 401);
  await t("익명이 사용량 조회 → 거부", rest("get_ai_quota", {}, "anon"), (r) => r.s === 401);
  await t("사용자 본인 사용량 조회 → 허용", rest("get_ai_quota", {}, "tokA"), (r) => r.s === 200);
  await t("비로그인 차단", call({ modelImage: person, garments: g1 }), (r) => r.s === 401);
  await t("가짜 토큰 차단", call({ modelImage: person, garments: g1 }, "forged"), (r) => r.s === 401);
  await t("정상 1벌", call({ modelImage: person, garments: g1 }, "tokA"), (r) => r.s === 200 && r.ok);
  await t("(0009) 실서비스 모드 멱등 키 없음 → 428 거부, 차감 없음", call({ modelImage: person, garments: g1 }, "tokA", "POST", { noKey: true }), (r) => r.s === 428 && r.code === "IDEMPOTENCY_KEY_REQUIRED");
  await t("외부 URL 거부", call({ modelImage: "https://evil.example.com/a.jpg", garments: g1 }, "tokA"), (r) => r.s === 422);
  await t("타인 폴더 서명URL 거부", call({ modelImage: "http://localhost:4020/storage/v1/object/sign/user-photos/22222222-2222-2222-2222-222222222222/p.jpg?token=x", garments: g1 }, "tokA"), (r) => r.s === 422 && /본인/.test(r.msg));
  await t("저해상도 거부", call({ modelImage: tiny, garments: g1 }, "tokA"), (r) => r.s === 422);
  await t("위장 파일 거부", call({ modelImage: fake, garments: g1 }, "tokA"), (r) => r.s === 422);
  await t("GIF(형식 위장) 거부", call({ modelImage: gif, garments: g1 }, "tokA"), (r) => r.s === 422);
  await t("원피스+하의 조합 거부", call({ modelImage: person, garments: [{ image: garment, category: "one-pieces" }, { image: garment, category: "bottoms" }] }, "tokA"), (r) => r.s === 400);
  await t("4벌 거부", call({ modelImage: person, garments: Array(4).fill(g1[0]) }, "tokA"), (r) => r.s === 400);
  await mode("fail2");
  await t("2번째 옷 실패 → 부분 결과, 1회만 차감", call({ modelImage: person, garments: [{ image: garment, category: "bottoms" }, { image: garment, category: "tops" }] }, "tokA"), (r) => r.s === 200 && r.ok);
  await mode("ok");
  await t("남은 횟수 (5-1-1=3)", call(null, "tokA", "GET"), (r) => r.q?.daily_remaining === 3);
  await t("2벌 조합 성공 → 남은 1", call({ modelImage: person, garments: [{ image: garment, category: "bottoms" }, { image: garment, category: "tops" }] }, "tokA"), (r) => r.s === 200 && r.units === 2);
  await t("일일 한도 초과 차단", call({ modelImage: person, garments: [g1[0], { image: garment, category: "bottoms" }] }, "tokA"), (r) => r.s === 429 && r.code === "QUOTA_USER_DAILY");
  const [a, b] = await Promise.all([call({ modelImage: person, garments: g1 }, "tokB"), call({ modelImage: person, garments: g1 }, "tokB")]);
  results.push([[a.s, b.s].sort().join() === "200,429" ? "PASS" : "FAIL", "동시 요청 1건만 허용", JSON.stringify([a, b])]);
  // ── 무료 체험(평생) 한도 (0012) ── 사용자 C 에게 1회만 허용
  const sql = async (q) => { const pg = (await import("pg")).default; const db = new pg.Client({ host: "localhost", port: 54329, user: "postgres", password: "pw", database: "t" }); await db.connect(); await db.query(q); await db.end(); };
  await sql("update app_limits set per_user_free_total = 1");
  await t("무료 체험: 남은 횟수 조회 1", call(null, "tokC", "GET"), (r) => r.q?.free_limit === 1 && r.q?.free_remaining === 1);
  await t("무료 체험: 1회 성공", call({ modelImage: person, garments: g1 }, "tokC"), (r) => r.s === 200 && r.ok);
  await t("무료 체험: 소진 후 차단 + 안내", call({ modelImage: person, garments: g1 }, "tokC"), (r) => r.s === 429 && r.code === "QUOTA_FREE_TRIAL_USED" && /무료 체험/.test(r.msg));
  await t("무료 체험: 조회 남은 0", call(null, "tokC", "GET"), (r) => r.q?.free_remaining === 0);
  await sql("update app_limits set per_user_free_total = null");
} else {
  const blocked = process.argv[2] === "demo-blocked";
  if (blocked) {
    await t("데모 모드 유료 호출 기본 차단", call({ modelImage: person, garments: g1 }), (r) => r.s === 503 && r.code === "AI_DEMO_BLOCKED");
  } else {
    await t("데모 허용 시 1회", call({ modelImage: person, garments: g1 }), (r) => r.s === 200);
    await t("데모 외부 URL 거부", call({ modelImage: "https://x.example/a.jpg", garments: g1 }), (r) => r.s === 422);
    await t("데모 2회", call({ modelImage: person, garments: g1 }), (r) => r.s === 200);
    await t("데모 IP 한도(2벌 요청)", call({ modelImage: person, garments: [g1[0], { image: garment, category: "bottoms" }] }), (r) => r.s === 429);
    await mode("credits");
    await t("크레딧 부족 오류 안내", call({ modelImage: person, garments: g1 }), (r) => r.s === 502 && /크레딧/.test(r.msg));
    await mode("fail1");
    await t("데모: 생성 실패는 IP 한도 반환 (다음 1회 가능)", call({ modelImage: person, garments: g1 }), (r) => r.s === 502);
    await mode("ok");
    await t("데모: 반환된 1회로 성공", call({ modelImage: person, garments: g1 }), (r) => r.s === 200);
    await t("데모: 이제 한도 소진", call({ modelImage: person, garments: g1 }), (r) => r.s === 429);
    // 신뢰할 프록시가 없는 환경(기본)에서는 IP 헤더를 믿지 않음 → 헤더를 바꿔도 같은 묶음으로 제한
    await t("데모: 위조 x-forwarded-for 로 한도 우회 불가", call({ modelImage: person, garments: g1 }, null, "POST", { headers: { "x-forwarded-for": "203.0.113.77" } }), (r) => r.s === 429);
    await t("데모: 위조 x-real-ip 로 한도 우회 불가", call({ modelImage: person, garments: g1 }, null, "POST", { headers: { "x-real-ip": "198.51.100.77" } }), (r) => r.s === 429);
  }
}
for (const r of results) console.log(r.join(" | "));
console.log("FASHN calls:", JSON.stringify(await (await fetch("http://localhost:4010/__log")).json()));
