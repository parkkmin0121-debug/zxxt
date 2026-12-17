// 보안·정산 통합 테스트 (실서비스 모드 서버 + 가짜 Supabase + 가짜 FASHN)
//  - FASHN 결과 주소 SSRF·형식 위조 → 서버가 내려받지 않거나 거부, 비용은 '발생'(생성 완료)으로 정산, 파일·기록 없음
//  - 실행 시간 예산: 남은 시간이 부족하면 다음 옷을 보내지 않음 (FASHN 호출·과금 없음)
//  - 단계 기록 유실 → 정산 때 채움(0011), 결과 복구 예약
// 실행: bash run-sb.sh security-api-test.mjs
import fs from "node:fs"; import pg from "pg";
import { fixture, SERVER_LOG } from "./lib/paths.mjs";
const db = new pg.Pool({ host: "localhost", port: 54329, user: "postgres", password: "pw", database: "t" });
db.on("error", () => {});
const BASE = "http://localhost:3000", SB = "http://localhost:4020", FA = "http://localhost:4010";
const SECRET = process.env.TEST_CRON_SECRET;
const A = "11111111-1111-1111-1111-111111111111";
const person = "data:image/jpeg;base64," + fs.readFileSync(fixture("person.jpg")).toString("base64");
const garment = "data:image/webp;base64," + fs.readFileSync(fixture("garment.webp")).toString("base64");
const cookie = "sb-localhost-auth-token=base64-" + Buffer.from(JSON.stringify({ access_token: "tokA", refresh_token: "r", token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: "x" } })).toString("base64url");
const q = async (sql, p = []) => (await db.query(sql, p)).rows;
const post = async (url, o) => (await fetch(url, { method: "POST", body: JSON.stringify(o ?? {}) })).json();
const mode = (m) => post(FA + "/__mode", { mode: m });
const flog = async () => (await fetch(FA + "/__log")).json();
const key = () => "k" + Math.random().toString(36).slice(2) + Date.now().toString(36);
async function fit(garments) {
  const t0 = Date.now();
  const r = await fetch(BASE + "/api/fitting", { method: "POST", headers: { "content-type": "application/json", cookie, "idempotency-key": key() }, body: JSON.stringify({ modelImage: person, garments }) });
  const j = await r.json(); delete j.image; return { s: r.status, ms: Date.now() - t0, ...j };
}
const reconcile = async () => (await fetch(BASE + "/api/ops/reconcile", { headers: { authorization: `Bearer ${SECRET}` } })).json();
const usage = async () => (await q("select id, status, units_charged, unknown_units, delivered_steps, jobs, recovery from ai_usage where user_id=$1 order by created_at desc limit 1", [A]))[0];
const results = async () => (await q("select count(*)::int c from fitting_results where user_id=$1", [A]))[0].c;
const files = async () => (await (await fetch(SB + "/__store")).json()).filter((k) => k.startsWith(`fitting-results/${A}/`)).length;
async function reset() {
  await q("delete from ai_usage; delete from fitting_sessions; update app_limits set per_user_daily=100, per_user_monthly=1000, global_daily=1000, global_monthly=9000, per_user_daily_failed=100, circuit_open_until=null, circuit_min_failures=100");
  await post(SB + "/__clear_store"); await post(SB + "/__reset_ctl");
}
const out = []; let fails = 0;
const T = (n, pass, d) => { if (!pass) fails++; out.push(`${pass ? "PASS" : "FAIL"} | ${n} | ${JSON.stringify(d).slice(0, 300)}`); console.log(out.at(-1)); };
const one = [{ image: garment, category: "tops", photoType: "flat-lay" }];

// ═════ 1. 결과 주소 SSRF·형식 위조 ═════
const cases = [
  ["out-http", "http 결과 주소", true], ["out-private", "내부 IP(169.254.169.254) 결과 주소", true], ["out-ipv6", "IPv6 루프백 결과 주소", true],
  ["out-evil", "허용 안 된 도메인", true], ["out-userinfo", "사용자정보(@)로 위장한 주소", true], ["out-redirect", "허용 호스트의 리다이렉트", false],
  ["out-spoof", "Content-Type 위조(png 라고 하고 jpeg)", false], ["out-big", "15MB 넘는 결과", false], ["b64-bad", "잘못된 Base64 결과", true], ["b64-mismatch", "형식이 다른 Base64 결과", true],
];
for (const [m, label, noFetch] of cases) {
  await reset(); await mode(m);
  const r = await fit(one);
  const u = await usage(); const lg = await flog();
  const fetched = (lg.dl?.urls ?? []).filter((x) => !x.startsWith("/out/") && !x.startsWith("/gone/"));
  const ok = r.s === 502 && r.code === "AI_OUTPUT" && u.status === "succeeded" && u.units_charged === 1 && u.delivered_steps === 0
    && u.recovery?.state === "pending" && (await results()) === 0 && (await files()) === 0
    && (noFetch ? fetched.length === 0 : !fetched.includes("/ok/redirected.jpg"));
  T(`S1. ${label} → 내려받지 않거나 거부, 생성 비용은 '발생'으로 정산·복구 대기, 결과 파일·기록 없음`, ok, { s: r.s, code: r.code, status: u.status, charged: u.units_charged, rec: u.recovery?.state, fetched });
}
// 복구 재실행도 같은 규칙: 위험한 주소는 다시 받지 않고, 저장하지 않음
await reset(); await mode("out-private");
await fit(one);
const rc = await reconcile();
const u1 = await usage();
T("S2. 복구 작업도 내부 주소를 받지 않음 → 저장 없음, 시도 횟수만 증가", rc.recovery?.recovered === 0 && u1.recovery?.state === "pending" && Number(u1.recovery?.attempts) === 1 && (await results()) === 0 && (await files()) === 0, { rec: rc.recovery, recovery: u1.recovery });
// 허용 호스트의 정상 https 결과는 그대로 동작 (기존 기능 유지)
await reset(); await mode("out-ok");
let r = await fit(one);
T("S3. 허용 호스트의 정상 https 결과 → 성공, 서버 저장 1건", r.s === 200 && r.resultStore === "saved" && (await results()) === 1 && (await files()) === 1, { s: r.s, store: r.resultStore });
// 결과 다운로드 시간 초과 → 마감 안에서 끝남, 비용 '발생' + 복구 대기
await reset(); await mode("out-slow");
r = await fit(one);
const u2 = await usage();
T("S4. 결과 다운로드가 응답하지 않음 → 마감(9초 + 여유 5초) 안에서 끊고 정산, 복구 대기", r.s === 502 && r.code === "AI_OUTPUT" && r.ms < 25_000 && u2.units_charged === 1 && u2.recovery?.state === "pending", { s: r.s, ms: r.ms, charged: u2.units_charged });

// ═════ 2. 실행 시간 예산 ═════
await reset(); await mode("ok");
r = await fit([{ image: garment, category: "bottoms" }, { image: garment, category: "tops" }, { image: garment, category: "tops" }]);
const u3 = await usage(); const lg3 = await flog();
const step3 = (u3.jobs ?? []).find((j) => j.step === 3);
T("S5. 남은 시간이 부족하면 3번째 옷은 보내지 않음 → FASHN 2회, 과금 2, 3번째는 '비용 없음'", r.s === 200 && r.partial === true && lg3.log.length === 2 && u3.units_charged === 2 && u3.unknown_units === 0 && u3.status === "partial" && step3?.outcome === "failed" && /^none-3$/.test(step3?.job_id ?? ""), { s: r.s, runs: lg3.log.length, charged: u3.units_charged, status: u3.status, step3 });
T("S6. 응답은 함수 제한 시간(120초) 안에서", r.ms < 30_000, { ms: r.ms });

// ═════ 3. 단계 기록 유실 → 정산과 일치 (0011) ═════
await reset(); await mode("ok");
await post(SB + "/__ctl", { dropRpc: "record_ai_step", dropRpcSkip: 1, dropRpcTimes: 3 }); // '접수'는 기록, '완료' 기록 3번 시도 모두 끊김
r = await fit(one);
const u4 = await usage(); const j4 = (u4.jobs ?? []).find((j) => j.step === 1);
T("S7. '완료' 단계 기록 유실 → 최종 정산 때 채워져 기록과 과금이 일치", r.s === 200 && u4.units_charged === 1 && j4?.outcome === "completed" && j4?.backfilled === true, { s: r.s, job: j4, charged: u4.units_charged });
await reset(); await mode("gone");
await post(SB + "/__ctl", { dropRpc: "record_ai_step", dropRpcSkip: 1, dropRpcTimes: 3 });
r = await fit(one);
const u5 = await usage(); const j5 = (u5.jobs ?? []).find((j) => j.step === 1);
T("S8. 완료 후 다운로드 실패 + 완료 기록 유실 → 그래도 결과 복구가 그 작업으로 예약됨", r.s === 502 && u5.units_charged === 1 && u5.recovery?.state === "pending" && u5.recovery?.job_id === j5?.job_id && j5?.backfilled === true, { s: r.s, job: j5, rec: u5.recovery });

const logs = fs.readFileSync(SERVER_LOG, "utf8");
T("로그에 키·토큰·이미지 데이터 노출 없음", !/test-key|service-key|tokA|Bearer|base64,/.test(logs), {});
console.log(`\n${out.length - fails}/${out.length} PASS`);
await db.end();
process.exit(fails ? 1 : 0);
