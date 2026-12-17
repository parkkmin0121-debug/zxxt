// 계정·데이터 삭제 범위·동시성 회귀 테스트 (0010)
// 실서비스 모드 서버 + 가짜 Supabase(실제 Postgres·실제 0009/0010 함수·정책) — 매 항목 끝에 실제 DB·Storage 상태를 확인한다.
// 실행: bash run-sb.sh deletion-test.mjs   (D4 는 실제로 2분 넘게 걸리는 삭제를 돌리므로 약 3분 소요)
import { APP_DIR, SHOTS_DIR, SERVER_LOG, CERT, KEY, PG_DIR, fixture, sbServerEnv } from "./lib/paths.mjs";
import fs from "node:fs"; import pg from "pg"; import { spawn, execSync } from "node:child_process"; import { randomUUID } from "node:crypto";
const db = new pg.Pool({ host: "localhost", port: 54329, user: "postgres", password: "pw", database: "t" });
db.on("error", () => {});
const BASE = "http://localhost:3000", SB = "http://localhost:4020";
const SECRET = process.env.TEST_CRON_SECRET;
const A = "11111111-1111-1111-1111-111111111111", B = "22222222-2222-2222-2222-222222222222", C = "33333333-3333-3333-3333-333333333333";
const BUCKETS = ["user-photos", "clothing-images", "fitting-results", "clothing-models"];
const TABLES = ["avatars", "body_measurements", "clothing_items", "fitting_sessions", "fitting_results", "saved_outfits"];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cookieFor = (tok) => "sb-localhost-auth-token=base64-" + Buffer.from(JSON.stringify({ access_token: tok, refresh_token: "r", token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: "x" } })).toString("base64url");
const tok = (u) => (u === A ? "tokA" : u === B ? "tokB" : "tokC");
const post = async (url, o) => (await fetch(url, { method: "POST", body: JSON.stringify(o ?? {}) })).json();
const ctl = (o) => post(SB + "/__ctl", o);
const q = async (sql, p = []) => (await db.query(sql, p)).rows;
const rpc = async (name, args) => (await fetch(`${SB}/rest/v1/rpc/${name}`, { method: "POST", headers: { authorization: "Bearer service-key", "content-type": "application/json" }, body: JSON.stringify(args) })).json();
const del = async (u, scope) => {
  const r = await fetch(BASE + "/api/account/delete", { method: "POST", headers: { "content-type": "application/json", cookie: cookieFor(tok(u)) }, body: JSON.stringify({ scope, confirm: true }) });
  return { s: r.status, ...(await r.json().catch(() => ({}))) };
};
const maintenance = async () => { const r = await fetch(BASE + "/api/ops/maintenance", { headers: { authorization: `Bearer ${SECRET}` } }); return { s: r.status, ...(await r.json().catch(() => ({}))) }; };
const userFiles = async (u) => (await (await fetch(SB + "/__store")).json()).filter((k) => k.split("/")[1] === u);
const seedFiles = async (u, n = 5) => { for (const b of BUCKETS) await post(SB + "/__seed_many", { bucket: b, paths: Array.from({ length: n }, (_, i) => `${u}/f${i}.jpg`).concat([`${u}/deep/a/b/c/d/e/x.jpg`]) }); };
async function seedRows(u) {
  const [av] = await q("insert into avatars(user_id, name) values ($1, 'me') returning id", [u]);
  await q("insert into body_measurements(user_id, height_cm) values ($1, 170)", [u]);
  await q("insert into clothing_items(owner_id, name, category) values ($1, 'x', 'top')", [u]);
  await q("insert into saved_outfits(user_id, name) values ($1, 'o')", [u]);
  return av;
}
const rowCount = async (u) => { let n = 0; for (const t of TABLES) n += (await q(`select count(*)::int c from ${t} where ${t === "clothing_items" ? "owner_id" : "user_id"}=$1`, [u]))[0].c; return n; };
const authExists = async (u) => (await q("select count(*)::int c from auth.users where id=$1", [u]))[0].c === 1;
const delRow = async (u) => (await q("select status, scope, requested_scope, attempts, owner is not null as has_owner, lease_until > now() as alive from account_deletions where user_id=$1", [u]))[0] ?? null;
// '탈퇴가 끝까지 완료됐다'의 최종 조건
async function accountGone(u) {
  const files = (await userFiles(u)).length, rows = await rowCount(u), auth = await authExists(u), d = await delRow(u);
  const usage = (await q("select count(*)::int c from ai_usage where user_id=$1", [u]))[0].c;
  return { ok: !auth && files === 0 && rows === 0 && usage === 0 && d?.status === "completed" && d?.scope === "account", auth, files, rows, usage, d };
}
async function reset() {
  await q(`delete from ai_usage; delete from fitting_sessions; delete from account_deletions; delete from ops_leases;
           delete from avatars; delete from body_measurements; delete from clothing_items where owner_id is not null; delete from saved_outfits`);
  await q("insert into auth.users(id,email) values ($1,'a'),($2,'b'),($3,'c') on conflict do nothing", [A, B, C]);
  await post(SB + "/__clear_store"); await post(SB + "/__reset_ctl");
}
async function restartServer() {
  try { execSync("pkill -9 -f 'next start'"); } catch {}
  try { execSync("pkill -9 -f 'next-server'"); } catch {}
  await sleep(800);
  const env = { ...process.env, ...sbServerEnv(SECRET) };
  const p = spawn("npm", ["start"], { cwd: APP_DIR, env, detached: true, stdio: ["ignore", fs.openSync(SERVER_LOG, "a"), fs.openSync(SERVER_LOG, "a")] });
  p.unref();
  for (let i = 0; i < 60; i++) { await sleep(500); try { if ((await fetch(BASE + "/api/fitting")).status < 500) return true; } catch {} }
  return false;
}
const out = []; let fails = 0;
const T = (n, pass, d) => { if (!pass) fails++; out.push(`${pass ? "PASS" : "FAIL"} | ${n} | ${JSON.stringify(d).slice(0, 400)}`); console.log(out.at(-1)); };

// ═════ D1. 탈퇴 진행 중 데이터 삭제 요청 ═════
await reset(); await seedFiles(A, 40); await seedRows(A);
await ctl({ removeDelayMs: 1500 });
let p1 = del(A, "account"); await sleep(400);
let r2 = await del(A, "data");
let r1 = await p1; await ctl({ removeDelayMs: 0 });
let g = await accountGone(A);
T("D1. 탈퇴 진행 중 데이터 삭제 요청 → 409, 탈퇴는 끝까지 완료 (Auth 없음·4버킷 0개·데이터 0·completed)", r2.s === 409 && r2.code === "DELETE_IN_PROGRESS" && r1.s === 200 && r1.scope === "account" && g.ok, { r1: r1.scope, r2: r2.code, g });

// ═════ D2. 데이터 삭제 진행 중 탈퇴 요청 ═════
await reset(); await seedFiles(B, 40); await seedRows(B);
await ctl({ removeDelayMs: 1500 });
p1 = del(B, "data"); await sleep(400);
r2 = await del(B, "account");
r1 = await p1; await ctl({ removeDelayMs: 0 });
const afterData = { auth: await authExists(B), files: (await userFiles(B)).length, rows: await rowCount(B), d: await delRow(B) };
const r3 = await del(B, "account");
g = await accountGone(B);
T("D2. 데이터 삭제 진행 중 탈퇴 요청 → 409, 데이터 삭제는 데이터만(계정 유지·잠금 해제), 이후 탈퇴 요청은 완료", r2.s === 409 && r1.s === 200 && r1.scope === "data" && afterData.auth && afterData.files === 0 && afterData.rows === 0 && afterData.d === null && r3.s === 200 && r3.scope === "account" && g.ok, { r1: r1.scope, r2: r2.code, afterData, g });

// ═════ D3. 탈퇴 도중 서버 종료(실제 프로세스 강제 종료) → 데이터 삭제 요청으로 재시도 ═════
await reset(); await seedFiles(A, 250); await seedRows(A);
await ctl({ removeDelayMs: 1500 });
p1 = del(A, "account").catch((e) => ({ s: 0, err: e.name }));
await sleep(2500);
const before3 = (await userFiles(A)).length;
const restarted = await restartServer();
await p1; await ctl({ removeDelayMs: 0 });
const mid = { d: await delRow(A), auth: await authExists(A), files: (await userFiles(A)).length };
const blockedUpload = (await fetch(`${SB}/storage/v1/object/user-photos/${A}/sneak.jpg`, { method: "POST", headers: { authorization: "Bearer tokA", "content-type": "image/jpeg" }, body: fs.readFileSync(fixture("person.jpg")) })).status;
const early = await del(A, "data"); // 임대가 아직 살아 있음 (죽은 작업이 마지막으로 갱신한 지 90초 이내)
await q("update account_deletions set lease_until = now() - interval '1 second' where user_id=$1", [A]); // 시간 경과(임대 만료) 재현
r1 = await del(A, "data");
g = await accountGone(A);
T("D3a. 서버 강제 종료 직후: 진행 중 유지, 업로드 차단, 임대가 남은 동안 재시도는 409", restarted && before3 > 0 && mid.d?.status === "in_progress" && mid.d?.scope === "account" && mid.auth && blockedUpload === 400 && early.s === 409, { restarted, before3, mid, blockedUpload, early: early.s });
T("D3b. 임대 만료 후 데이터 삭제 요청 → DB 가 돌려준 범위(탈퇴)로 끝까지 진행, 응답에 실제 범위 표시", r1.s === 200 && r1.scope === "account" && r1.requestedScope === "data" && g.ok && g.d.requested_scope === "data" && g.d.attempts === 2, { r1, g });

// ═════ D5. 두 삭제 요청 동시 ═════
for (const [s1, s2] of [["account", "account"], ["account", "data"], ["data", "account"]]) {
  await reset(); await seedFiles(C, 20); await seedRows(C);
  await ctl({ removeDelayMs: 300 });
  const [x, y] = await Promise.all([del(C, s1), del(C, s2)]);
  await ctl({ removeDelayMs: 0 });
  const winner = x.s === 200 ? x : y, loser = x.s === 200 ? y : x;
  const fin = { auth: await authExists(C), files: (await userFiles(C)).length, rows: await rowCount(C), d: await delRow(C) };
  const consistent = winner.scope === "account" ? (await accountGone(C)).ok : fin.auth && fin.files === 0 && fin.rows === 0 && fin.d === null;
  T(`D5. 동시 요청 (${s1} + ${s2}) → 정확히 하나만 실행, 다른 하나 409, 최종 상태가 실행된 범위와 일치`, [x.s, y.s].sort().join() === "200,409" && loser.code === "DELETE_IN_PROGRESS" && consistent, { codes: [x.s, y.s], winner: winner.scope, fin });
  if (winner.scope !== "account") { await reset(); }
  else await q("delete from account_deletions where user_id=$1", [C]); // 다음 항목을 위해 묘비 제거(테스트 전용: 같은 ID 재사용)
}

// ═════ D7. 삭제 실패 후 재시도 ═════
await reset(); await seedFiles(A, 150); await seedRows(A);
await ctl({ failRemoveAfter: 1 });
r1 = await del(A, "account");
await ctl({ failRemoveAfter: -1 });
const afterFail = { auth: await authExists(A), rows: await rowCount(A), files: (await userFiles(A)).length, d: await delRow(A) };
r2 = await del(A, "account");
g = await accountGone(A);
T("D7a. 탈퇴 중 Storage 오류 → 500, 계정·데이터 유지, 상태 failed(소유자·임대 해제)", r1.s === 500 && afterFail.auth && afterFail.rows > 0 && afterFail.files > 0 && afterFail.d?.status === "failed" && !afterFail.d.has_owner, { r1: r1.code, afterFail });
T("D7b. 재시도 → 완료 (Auth 없음·파일 0·데이터 0·completed, 시도 2)", r2.s === 200 && g.ok && g.d.attempts === 2, { r2: r2.scope, g });
// 실패한 탈퇴 뒤 '데이터 삭제'를 고르면 → 계정은 그대로 두고 데이터만 (사용자의 새 선택을 따름)
await reset(); await seedFiles(B, 150); await seedRows(B);
await ctl({ failRemoveAfter: 1 }); await del(B, "account"); await ctl({ failRemoveAfter: -1 });
r2 = await del(B, "data");
T("D7c. 실패한 탈퇴 뒤 데이터 삭제 요청 → 데이터만 삭제, 계정 유지, 잠금 해제", r2.s === 200 && r2.scope === "data" && (await authExists(B)) && (await userFiles(B)).length === 0 && (await rowCount(B)) === 0 && (await delRow(B)) === null, { r2 });

// ═════ D8. 소유권 없는 완료 처리 차단 / 작업을 빼앗긴 작업자는 아무것도 확정 못 함 ═════
await reset(); await seedFiles(A, 300); await seedRows(A);
await ctl({ removeDelayMs: 1500 });
p1 = del(A, "account"); await sleep(800);
const fake = await rpc("system_finish_account_deletion", { p_user: A, p_owner: randomUUID(), p_ok: true, p_error: null });
const fakeFail = await rpc("system_finish_account_deletion", { p_user: A, p_owner: randomUUID(), p_ok: false, p_error: "x" });
const stillRunning = await delRow(A);
// 다른 작업자가 '임대 만료'를 틈타 이어받음 (작업자 1 은 아직 살아서 진행 중인 상황)
await q("update account_deletions set lease_until = now() - interval '1 second' where user_id=$1", [A]);
const thief = randomUUID();
const tb = await rpc("system_begin_account_deletion", { p_user: A, p_scope: "account", p_owner: thief, p_ttl_seconds: 30 });
r1 = await p1; await ctl({ removeDelayMs: 0 });
const afterLost = { d: await delRow(A), auth: await authExists(A) };
T("D8a. 소유자가 아닌 완료·실패 표시 → not_owner, 상태 그대로", fake.reason === "not_owner" && fakeFail.reason === "not_owner" && stillRunning?.status === "in_progress", { fake, fakeFail, stillRunning });
T("D8b. 작업을 빼앗긴 원래 작업자 → 다음 갱신에서 멈춤(409), 계정 삭제·완료 표시 안 함", tb.ok === true && r1.s === 409 && afterLost.d?.status === "in_progress" && afterLost.auth, { tb: tb.ok, r1: r1.code, afterLost });
await q("update account_deletions set lease_until = now() - interval '1 second' where user_id=$1", [A]); // 새 작업자도 죽었다고 가정
let mt = await maintenance();
g = await accountGone(A);
T("D8c. 운영 점검이 이어받아 완료 → 최종 상태 일치", mt.deletions?.finished === 1 && g.ok, { del: mt.deletions, g });

// ═════ D6. 탈퇴 완료 뒤 Auth 와 상태 비교 (전체 사용자) ═════
const mismatch = await q(`select d.user_id, d.status, exists(select 1 from auth.users u where u.id = d.user_id) as auth from account_deletions d
                           where (d.status = 'completed' and exists(select 1 from auth.users u where u.id = d.user_id))`);
T("D6. account_deletions 가 completed 인데 Auth 계정이 남은 경우 0건", mismatch.length === 0, { mismatch });

// ═════ D4. 2분 넘게 걸리는 실제 삭제 중 두 번째 요청 (운영 점검이 이어받아 처리, 실시간 약 2분 20초) ═════
await reset(); await seedRows(B);
await post(SB + "/__seed_many", { bucket: "user-photos", paths: Array.from({ length: 300 }, (_, i) => `${B}/big/${String(i).padStart(4, "0")}.jpg`) });
await q("insert into account_deletions(user_id, scope, status, updated_at) values ($1,'account','in_progress', now() - interval '10 minutes')", [B]); // 중단된 탈퇴
await ctl({ removeDelayMs: 45_000 }); // 100개 묶음 하나 지우는 데 45초 → 3묶음 135초
const t0 = Date.now();
const mp = maintenance();
await sleep(125_000); // 0009 규칙(갱신 없이 2분)이었다면 두 번째 작업이 시작될 수 있는 시점
const second = await del(B, "data");
const secondMaint = await maintenance();
const midRow = await delRow(B);
mt = await mp; await ctl({ removeDelayMs: 0 });
g = await accountGone(B);
const elapsed = Math.round((Date.now() - t0) / 1000);
T("D4a. 2분 넘게 삭제 중(임대 계속 갱신) → 두 번째 사용자 요청 409, 두 번째 운영 점검은 실행 안 함(already_running)", elapsed > 120 && second.s === 409 && secondMaint.skipped === "already_running" && midRow?.status === "in_progress" && midRow.alive, { elapsed, second: second.code, secondMaint: secondMaint.skipped, midRow });
T("D4b. 긴 작업이 끝까지 완료 → 탈퇴 범위 유지, 최종 상태 일치", mt.deletions?.finished === 1 && g.ok, { del: mt.deletions, g });

// ═════ D9. 시간 예산 소진 (Vercel 함수 제한 시간 대비) → 스스로 멈추고 임대를 풀어 곧바로 이어받기 ═════
// 운영 점검의 삭제 예산은 150초 (함수 제한 300초). 묶음 하나 삭제에 60초 → 세 번째 묶음 뒤 예산 초과
await reset(); await seedRows(C);
await post(SB + "/__seed_many", { bucket: "user-photos", paths: Array.from({ length: 300 }, (_, i) => `${C}/big/${String(i).padStart(4, "0")}.jpg`) });
await post(SB + "/__seed_many", { bucket: "clothing-images", paths: [`${C}/later.jpg`] });
await q("insert into account_deletions(user_id, scope, status, updated_at) values ($1,'account','in_progress', now() - interval '10 minutes')", [C]);
await ctl({ removeDelayMs: 60_000 });
mt = await maintenance();
await ctl({ removeDelayMs: 0 });
const yielded = { d: await delRow(C), auth: await authExists(C), files: (await userFiles(C)).length };
r1 = await del(C, "data"); // 임대가 풀려 있으므로 바로 이어받음 (범위는 탈퇴 유지)
g = await accountGone(C);
T("D9a. 예산 초과 → 계정 삭제 전에 멈춤, 진행 중 유지(업로드 계속 차단) + 임대 즉시 해제", mt.deletions?.continuing === 1 && yielded.d?.status === "in_progress" && yielded.d.alive === false && yielded.auth && yielded.files > 0, { del: mt.deletions, yielded });
T("D9b. 바로 다음 요청이 이어받아 탈퇴 완료", r1.s === 200 && r1.scope === "account" && g.ok, { r1, g });

const logs = fs.readFileSync(SERVER_LOG, "utf8");
T("로그에 키·토큰 노출 없음", !/test-key|service-key|tokA|tokB|Bearer/.test(logs), {});
console.log(`\n${out.length - fails}/${out.length} PASS`);
await db.end();
process.exit(fails ? 1 : 0);
