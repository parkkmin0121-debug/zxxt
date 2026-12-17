// 운영 안정성 통합 테스트 (실서비스 모드 서버 + 가짜 Supabase(실제 Postgres) + 가짜 FASHN)
// 각 테스트는 '성공 여부'뿐 아니라 실패 뒤 DB 행·사용량·파일이 어떻게 남는지까지 확인한다.
import { APP_DIR, SHOTS_DIR, SERVER_LOG, CERT, KEY, PG_DIR, fixture, sbServerEnv } from "./lib/paths.mjs";
import path from "node:path"; import os from "node:os";
import fs from "node:fs"; import pg from "pg";
const db = new pg.Pool({ host: "localhost", port: 54329, user: "postgres", password: "pw", database: "t" });
const BASE = "http://localhost:3000", SB = "http://localhost:4020", FA = "http://localhost:4010";
const SECRET = process.env.TEST_CRON_SECRET;
const A = "11111111-1111-1111-1111-111111111111", B = "22222222-2222-2222-2222-222222222222", C = "33333333-3333-3333-3333-333333333333";
const person = "data:image/jpeg;base64," + fs.readFileSync(fixture("person.jpg")).toString("base64");
const garment = "data:image/webp;base64," + fs.readFileSync(fixture("garment.webp")).toString("base64");
const cookieFor = (tok) => "sb-localhost-auth-token=base64-" + Buffer.from(JSON.stringify({ access_token: tok, refresh_token: "r", token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: "x" } })).toString("base64url");
const mode = (m, reset = true) => fetch(FA + "/__mode", { method: "POST", body: JSON.stringify({ mode: m, reset }) });
const fashnLog = async () => (await (await fetch(FA + "/__log")).json());
const ctl = async (o) => (await fetch(SB + "/__ctl", { method: "POST", body: JSON.stringify(o ?? {}) })).json();
const storeKeys = async () => (await (await fetch(SB + "/__store")).json());
const seed = (bucket, path, ageHours = 0) => fetch(SB + "/__seed_file", { method: "POST", body: JSON.stringify({ bucket, path, ageHours }) });
const q = async (sql, p = []) => (await db.query(sql, p)).rows;
const responses = [];
async function fit(tok, body, idem) {
  const h = { "content-type": "application/json", cookie: cookieFor(tok) }; h["idempotency-key"] = idem ?? ("k" + Math.random().toString(36).slice(2) + Date.now().toString(36)); // 0009: 실서비스 모드 키 필수
  const r = await fetch(BASE + "/api/fitting", { method: "POST", headers: h, body: JSON.stringify(body) });
  const text = await r.text(); responses.push(text.slice(0, 2000));
  let j; try { j = JSON.parse(text); } catch { j = { raw: text.slice(0, 80) }; }
  delete j.image; return { s: r.status, ...j };
}
const ops = async (path, auth, method = "GET") => {
  const r = await fetch(BASE + path, { method, headers: auth === undefined ? {} : { authorization: auth } });
  const text = await r.text(); responses.push(text); let j; try { j = JSON.parse(text); } catch { j = { raw: text }; } return { s: r.status, ...j };
};
const out = []; const T = (n, pass, d) => { out.push(`${pass ? "PASS" : "FAIL"} | ${n} | ${JSON.stringify(d).slice(0, 260)}`); };
const g = (cat) => ({ image: garment, category: cat, photoType: "flat-lay" });
const one = { modelImage: person, garments: [g("tops")], items: [{ itemId: "sample-tee-01", color: "#efece4", size: "M", category: "top" }] };
const two = { modelImage: person, garments: [g("bottoms"), g("tops")], items: [{ itemId: "sample-slacks-01", color: "#3b3c40", size: "30", category: "bottom" }, { itemId: "sample-tee-01", color: "#efece4", size: "M", category: "top" }] };
const reset = async () => { await q("delete from ai_usage; delete from fitting_sessions; update app_limits set per_user_daily=20, per_user_monthly=200, global_daily=300, global_monthly=6000, per_user_daily_failed=8, circuit_open_until=null, circuit_min_failures=5, reconcile_max_attempts=12"); await ctl({ failFinish: false, failRemove: false, failRemoveOnce: false, failDeleteUser: false, dropRpc: "" }); };
const reconcile = () => ops("/api/ops/reconcile", `Bearer ${SECRET}`);

// ══ 1. 동일 요청 동시 실행 ══
await reset(); await mode("ok");
let [r1, r2] = await Promise.all([fit("tokA", one, "same-key-0001"), fit("tokA", one, "same-key-0001")]);
let rows = await q("select status, units_charged from ai_usage where user_id=$1", [A]);
T("1. 같은 요청 2개 동시 → 1개만 처리, 1회만 과금", [r1.s, r2.s].sort().join() === "200,409" && rows.length === 1 && rows[0].units_charged === 1 && (await fashnLog()).log.length === 1, { s: [r1.s, r2.s], codes: [r1.code, r2.code], rows, fashnCalls: (await fashnLog()).log.length });
r1 = await fit("tokA", one, "same-key-0001");
T("1b. 처리 끝난 요청 재전송 → 409 DUPLICATE, FASHN 호출·과금 없음", r1.s === 409 && r1.code === "DUPLICATE_REQUEST" && (await fashnLog()).log.length === 1 && (await q("select count(*)::int c from ai_usage")) [0].c === 1, { s: r1.s, code: r1.code, prev: r1.previous });

// ══ 2. 예약 직후 서버 종료 ══
await reset();
const res0 = await (await fetch(SB + "/rest/v1/rpc/consume_ai_quota", { method: "POST", headers: { authorization: "Bearer service-key", "content-type": "application/json" }, body: JSON.stringify({ p_user: B, p_units: 2 }) })).json();
await q("update ai_usage set created_at = now() - interval '6 minutes', reconcile_attempts = 0 where id=$1", [res0.usage_id]);
await q("update app_limits set reconcile_max_attempts = 2");
let rc = await reconcile();
let row = (await q("select status, units_charged, unknown_units, needs_admin, reconcile_attempts from ai_usage where id=$1", [res0.usage_id]))[0];
T("2. 예약 후 서버 종료(기록 없음) → 무료 처리 안 함, unsettled 로 대사 시도", rc.s === 200 && row.status === "unsettled" && row.unknown_units === 2 && !row.needs_admin, { rc: rc.reconcile, row });
rc = await reconcile(); row = (await q("select status, needs_admin from ai_usage where id=$1", [res0.usage_id]))[0];
T("2b. 확인할 방법이 없음 → 시도 한도 후 관리자 검토(needs_admin), 사용량은 예약분 그대로", row.status === "unsettled" && row.needs_admin === true, { row, alerts: rc.alerts });

// ══ 3. FASHN 완료 직후 응답 유실 (우리 쪽 시간 초과 → 나중에 FASHN 은 완료) ══
await reset(); await mode("timeout2");
let r = await fit("tokA", two, "lost-resp-0001");
row = (await q("select id, status, units_charged, unknown_units, delivered_steps from ai_usage where user_id=$1", [A]))[0];
T("3a. 2번째 옷 응답 유실 → 1벌 부분 결과 + 결과 모름 1 (unsettled)", r.s === 200 && r.partial && row.status === "unsettled" && row.units_charged === 1 && row.unknown_units === 1 && row.delivered_steps === 1, { s: r.s, row });
await mode("ok", false); // FASHN 쪽에서는 2번째 작업이 결국 완료
rc = await reconcile();
row = (await q("select status, units_charged, settled_by, recovery->>'state' rec from ai_usage where id=$1", [row.id]))[0];
const recovered = await q("select r.image_path, s.items from fitting_results r join fitting_sessions s on s.id = r.session_id where r.user_id=$1 and (r.meta->>'recovered')::boolean", [A]);
const keys = await storeKeys();
T("3b. 자동 대사: FASHN 확인(완료) → succeeded 2회 과금 + 못 받은 최종 결과 복구", row.status === "succeeded" && row.units_charged === 2 && row.settled_by === "reconcile" && row.rec === "recovered" && recovered.length === 1 && keys.includes(`fitting-results/${recovered[0]?.image_path}`) && JSON.stringify(recovered[0]?.items).includes("sample-tee-01"), { rc: rc.reconcile, recovery: rc.recovery, row, recovered });
rc = await reconcile();
T("6. 같은 작업 중복 정산·중복 복구 없음 (대사 재실행)", rc.reconcile.checked === 0 && rc.recovery.checked === 0 && (await q("select count(*)::int c from fitting_results where user_id=$1", [A]))[0].c === 1 && (await q("select count(*)::int c from ai_usage_audit"))[0].c === 1, { rc: rc.reconcile, rec: rc.recovery });

// ══ 4. 결과 다운로드 실패 및 재시도 ══
await reset(); await mode("flaky");
r = await fit("tokA", one, "flaky-0001");
T("4a. 결과 다운로드 1회 실패 → 서버가 다시 받아 성공 (1회 과금)", r.s === 200 && !r.partial && r.charged === 1 && (await fashnLog()).dl.hits === 2, { s: r.s, dl: (await fashnLog()).dl });
await reset(); await mode("gone");
r = await fit("tokA", one, "gone-0001");
row = (await q("select id, status, units_charged, delivered_steps, recovery->>'state' rec, recovery->>'job_id' job from ai_usage where user_id=$1", [A]))[0];
T("4b. 다운로드가 끝내 실패 → 비용 발생으로 1회 차감 + 복구 대기(작업 ID 보존)", r.s === 502 && r.used === 1 && row.units_charged === 1 && row.delivered_steps === 0 && row.rec === "pending" && !!row.job, { s: r.s, msg: r.message, row });
await mode("ok", false);
rc = await reconcile();
row = (await q("select recovery->>'state' rec from ai_usage where id=$1", [row.id]))[0];
T("4c. 다음 대사 때 FASHN 에서 결과를 다시 받아 피팅 기록에 복구", rc.recovery.recovered === 1 && row.rec === "recovered", { recovery: rc.recovery, row });
await reset(); await mode("empty1");
r = await fit("tokA", one, "empty-0001");
row = (await q("select units_charged, recovery->>'state' rec from ai_usage where user_id=$1", [A]))[0];
T("12a. 잘못된 응답: '완료'인데 결과 비어 있음 → 시간 낭비 없이 과금 1 + 복구 대기", r.s === 502 && row.units_charged === 1 && row.rec === "pending", { s: r.s, row });

// ══ 5. 정산 도중 DB 연결 끊김 ══
await reset(); await mode("ok"); await ctl({ dropRpc: "finish_ai_usage" });
r = await fit("tokC", one, "dbdrop-0001");
row = (await q("select id, status, jsonb_array_length(jobs) jobs from ai_usage where user_id=$1", [C]))[0];
T("5a. 정산 중 DB 연결 끊김 → 사용자는 결과 받음, 행은 pending + 단계 기록 보존", r.s === 200 && row.status === "pending" && row.jobs === 1, { s: r.s, row });
await ctl({ dropRpc: "" });
await q("update ai_usage set created_at = now() - interval '6 minutes' where id=$1", [row.id]);
rc = await reconcile();
row = (await q("select status, units_charged, settled_by, coalesce(recovery->>'state','none') rec from ai_usage where id=$1", [row.id]))[0];
T("5b. 대사: 기록만으로 결론(완료 1) → succeeded, 이미 받았을 수 있어 중복 복구 안 함", row.status === "succeeded" && row.units_charged === 1 && row.rec === "none", { rc: rc.reconcile, row });

// ══ 7. 여러 계정 동시 요청 → 전체 한도 경쟁 ══
await reset(); await mode("ok");
const users = Array.from({ length: 12 }, (_, i) => `00000000-0000-0000-0000-${String(i + 1).padStart(12, "0")}`);
await q("insert into auth.users(id,email) select unnest($1::uuid[]), 'u' on conflict do nothing", [users]);
await q("update app_limits set global_daily = 5");
const many = await Promise.all(users.map((u) => fit(`tok:${u}`, one)));
const ok = many.filter((x) => x.s === 200).length, denied = many.filter((x) => x.code === "QUOTA_GLOBAL_DAILY").length;
const counted = (await q("select coalesce(sum(units_charged),0)::int s from ai_usage where status in ('succeeded','partial')"))[0].s;
T("7. 12개 계정 동시 요청, 전체 하루 한도 5 → 정확히 5건만 통과", ok === 5 && denied === 7 && counted === 5, { ok, denied, counted, other: many.filter((x) => x.s !== 200 && x.code !== "QUOTA_GLOBAL_DAILY").map((x) => x.code) });

// ══ 8. 만료된 서명 URL ══
await reset();
r = await fit("tokA", { ...one, modelImage: `${SB}/storage/v1/object/sign/user-photos/${A}/me.jpg?token=expired` });
T("8. 만료된 서명 URL → 쉬운 안내, 예약·과금 없음", r.s === 422 && /만료/.test(r.message) && (await q("select count(*)::int c from ai_usage"))[0].c === 0, { s: r.s, msg: r.message });

// ══ 12. 잘못된 외부 API 응답 ══
for (const [m, expect] of [["garbage-run", "unknown-nojob"], ["run-5xx", "unknown-nojob"], ["run-400", "nocharge"], ["status-weird", "unknown-job"], ["status-garbage", "unknown-job"]]) {
  await reset(); await mode(m);
  r = await fit("tokB", one);
  row = (await q("select status, units_charged, unknown_units, jobs->0->>'job_id' job from ai_usage where user_id=$1", [B]))[0];
  const pass = expect === "nocharge" ? row.status === "failed" && row.units_charged === 0
    : expect === "unknown-nojob" ? row.status === "unsettled" && row.unknown_units === 1 && /^none-/.test(row.job)
    : row.status === "unsettled" && row.unknown_units === 1 && /^job/.test(row.job);
  T(`12. FASHN '${m}' → ${expect === "nocharge" ? "확실한 거부: 차감 없음" : "확인 불가: 무료 처리 안 함(unsettled)"}`, pass && r.s >= 400, { s: r.s, row });
}

// ══ 장애 차단기 (외부 장애가 내부로 번지지 않게) ══
await reset(); await mode("network-run"); await q("update app_limits set circuit_min_failures = 3");
const t0 = Date.now(); const seq = [];
for (const u of [A, B, C, users[0]]) { const x = await fit(u === A ? "tokA" : u === B ? "tokB" : u === C ? "tokC" : `tok:${u}`, one); seq.push(x.code); }
const callsBefore = (await fashnLog()).log.length;
T("C1. FASHN 연결 장애 3건 → 4번째 요청은 FASHN 을 부르지 않고 즉시 차단(provider_down), 차감 없음", seq[3] === "QUOTA_PROVIDER_DOWN" && (await q("select count(*)::int c from ai_usage where status='pending'"))[0].c === 0, { seq, ms: Date.now() - t0, fashnRuns: callsBefore });

// ══ 9·10·11. 계정·데이터 삭제 (Storage 실패 포함) ══
await reset(); await fetch(SB + "/__clear_store");
await q("delete from auth.users where id in ($1,$2)", [A, B]); await q("insert into auth.users(id,email) values ($1,'a'),($2,'b')", [A, B]);
for (const p of ["user-photos/A/p1.jpg", "fitting-results/A/r1.jpg", "fitting-results/A/r2.jpg", "clothing-images/A/c1.jpg", "user-photos/B/p1.jpg"]) await seed(p.split("/")[0], p.split("/").slice(1).join("/").replace("A/", A + "/").replace("B/", B + "/"));
await q("insert into body_measurements(user_id,height_cm) values ($1,176),($2,170)", [A, B]);
await ctl({ failRemove: true });
const del = async (tok, scope) => { const x = await fetch(BASE + "/api/account/delete", { method: "POST", headers: { "content-type": "application/json", cookie: cookieFor(tok) }, body: JSON.stringify({ scope, confirm: true }) }); return { s: x.status, ...(await x.json()) }; };
r = await del("tokA", "account");
const aFiles = (await storeKeys()).filter((k) => k.includes(A)).length;
T("10. 탈퇴 중 Storage 삭제 실패 → 계정·데이터·파일 그대로 (반쪽 삭제 없음)", r.s === 500 && r.code === "STORAGE_DELETE_FAILED" && (await q("select count(*)::int c from auth.users where id=$1", [A]))[0].c === 1 && (await q("select count(*)::int c from body_measurements where user_id=$1", [A]))[0].c === 1 && aFiles === 4, { r, aFiles });
await ctl({ failRemove: false, failDeleteUser: true });
r = await del("tokA", "account");
T("10b. 파일 삭제 후 계정 삭제 실패 → 오류 안내, 다시 시도 가능 (파일은 이미 지워짐)", r.s === 500 && r.code === "DELETE_FAILED" && (await q("select count(*)::int c from auth.users where id=$1", [A]))[0].c === 1 && (await storeKeys()).filter((k) => k.includes(A)).length === 0, { r });
await ctl({ failDeleteUser: false });
r = await del("tokA", "account");
T("10c. 재시도 → 계정·기록 삭제 완료, 다른 사용자 파일·기록은 그대로", r.s === 200 && (await q("select count(*)::int c from auth.users where id=$1", [A]))[0].c === 0 && (await q("select count(*)::int c from body_measurements where user_id=$1", [A]))[0].c === 0 && (await storeKeys()).filter((k) => k.includes(B)).length === 1 && (await q("select count(*)::int c from body_measurements where user_id=$1", [B]))[0].c === 1, { r, store: await storeKeys() });
await ctl({ failRemoveOnce: true });
r = await del("tokB", "data");
T("11. 데이터 삭제 중 Storage 실패 → 기록 그대로", r.s === 500 && (await q("select count(*)::int c from body_measurements where user_id=$1", [B]))[0].c === 1, { r });
await q("insert into ai_usage(user_id, units, token_hash, status, units_charged) values ($1, 1, 'x', 'succeeded', 1)", [B]);
r = await del("tokB", "data");
T("11b. 재시도 → 파일·치수 삭제, 계정과 AI 사용 기록은 유지(한도 초기화 방지)", r.s === 200 && (await storeKeys()).filter((k) => k.includes(B)).length === 0 && (await q("select count(*)::int c from body_measurements where user_id=$1", [B]))[0].c === 0 && (await q("select count(*)::int c from ai_usage where user_id=$1", [B]))[0].c === 1 && (await q("select count(*)::int c from auth.users where id=$1", [B]))[0].c === 1, { r });
r = await (await fetch(BASE + "/api/account/delete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ scope: "account", confirm: true }) })).json();
T("9. 로그인 없이 삭제 API → 거부", r.code === "UNAUTHORIZED", r);

// ══ 오래된 임시 파일 정리 ══
await q("insert into auth.users(id,email) values ($1,'a') on conflict do nothing", [A]);
await fetch(SB + "/__clear_store");
await seed("user-photos", `${A}/current.jpg`, 48); await seed("user-photos", `${A}/old-orphan.jpg`, 48); await seed("user-photos", `${A}/fresh-upload.jpg`, 1);
await seed("fitting-results", `99999999-9999-9999-9999-999999999999/left-behind.jpg`, 1);
await q("insert into avatars(user_id, photo_path) values ($1, $2)", [A, `${A}/current.jpg`]);
let mt = await ops("/api/ops/maintenance?dryRun=1", `Bearer ${SECRET}`);
const before = await storeKeys();
T("M1. 파일 정리 미리보기(dryRun) → 지우지 않고 개수만", mt.s === 200 && mt.summary["user-photos"].orphaned === 1 && mt.summary["fitting-results"].orphaned === 1 && before.length === 4, mt.summary);
mt = await ops("/api/ops/maintenance", `Bearer ${SECRET}`);
const after = await storeKeys();
T("M2. 참조 없는 24시간 넘은 파일 + 탈퇴 사용자 폴더만 삭제 (사용 중·방금 올린 파일 보존)", after.length === 2 && after.includes(`user-photos/${A}/current.jpg`) && after.includes(`user-photos/${A}/fresh-upload.jpg`), { after });

// ══ 13. 관리자 권한 위조 ══
const tries = [
  ["인증 없음", undefined], ["틀린 비밀값", "Bearer wrong-secret-wrong-secret-wrong-secret!!"], ["비밀값 일부", `Bearer ${SECRET.slice(0, 20)}`],
  ["사용자 토큰", "Bearer tokA"], ["service role 키", "Bearer service-key"], ["Basic 방식", `Basic ${SECRET}`],
];
const codes = [];
for (const [, a] of tries) for (const p of ["/api/ops/reconcile", "/api/ops/maintenance", "/api/ops/health"]) codes.push((await ops(p, a)).s);
const cookieTry = await fetch(BASE + "/api/ops/health", { headers: { cookie: cookieFor("tokA") } });
T("13. 운영 API 위조 접근 18가지 + 로그인 쿠키 → 모두 401", codes.every((c) => c === 401) && cookieTry.status === 401, { codes, cookie: cookieTry.status });
const h = await ops("/api/ops/health", `Bearer ${SECRET}`);
T("13b. 올바른 비밀값 → 운영 보고", h.s === 200 && Array.isArray(h.report?.alerts), { alerts: h.report?.alerts, queue: h.report?.queue });

fs.writeFileSync(path.join(os.tmpdir(), "zxxt-ops-responses.txt"), responses.join("\n"));
console.log(out.join("\n"));
await db.end();
