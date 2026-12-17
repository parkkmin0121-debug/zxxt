// 장애 주입 테스트 (0009 무결성 강화 검증)
// 실서비스 모드 서버 + 가짜 Supabase(실제 Postgres·실제 권한·실제 0009 정책 함수) + 가짜 FASHN.
// 각 항목은 '응답이 성공인지'가 아니라 장애 뒤 DB 행·Storage 파일의 최종 상태를 확인한다.
// 실행: bash run-sb.sh fault-test.mjs   (서버를 한 번 재시작하는 항목이 있어 SERVER_ENV 필요 → 아래 restartServer 참고)
import { APP_DIR, SHOTS_DIR, SERVER_LOG, CERT, KEY, PG_DIR, fixture, sbServerEnv } from "./lib/paths.mjs";
import fs from "node:fs"; import pg from "pg"; import { spawn, execSync } from "node:child_process";
const db = new pg.Pool({ host: "localhost", port: 54329, user: "postgres", password: "pw", database: "t" });
db.on("error", () => {});
const BASE = "http://localhost:3000", SB = "http://localhost:4020", FA = "http://localhost:4010";
const SECRET = process.env.TEST_CRON_SECRET;
const A = "11111111-1111-1111-1111-111111111111", B = "22222222-2222-2222-2222-222222222222", C = "33333333-3333-3333-3333-333333333333";
const person = "data:image/jpeg;base64," + fs.readFileSync(fixture("person.jpg")).toString("base64");
const garment = "data:image/webp;base64," + fs.readFileSync(fixture("garment.webp")).toString("base64");
const garment2 = "data:image/jpeg;base64," + fs.readFileSync(fixture("person.jpg")).toString("base64"); // 내용이 다른 옷 이미지
const cookieFor = (tok) => "sb-localhost-auth-token=base64-" + Buffer.from(JSON.stringify({ access_token: tok, refresh_token: "r", token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: "x" } })).toString("base64url");
const tokOf = (u) => (u === A ? "tokA" : u === B ? "tokB" : u === C ? "tokC" : `tok:${u}`);
const mode = (m, reset = true) => fetch(FA + "/__mode", { method: "POST", body: JSON.stringify({ mode: m, reset }) });
const fashnLog = async () => (await (await fetch(FA + "/__log")).json());
const post = async (url, o) => (await fetch(url, { method: "POST", body: JSON.stringify(o ?? {}) })).json();
const ctl = (o) => post(SB + "/__ctl", o);
const storeKeys = async () => (await (await fetch(SB + "/__store")).json());
const userFiles = async (u) => (await storeKeys()).filter((k) => k.split("/")[1] === u);
const fileInfo = async (key) => (await fetch(SB + "/__file?key=" + encodeURIComponent(key))).json();
const q = async (sql, p = []) => (await db.query(sql, p)).rows;
const one = { modelImage: person, garments: [{ image: garment, category: "tops", photoType: "flat-lay" }], items: [{ itemId: "sample-tee-01", color: "#000000", size: "M", category: "top" }] };
const two = { modelImage: person, garments: [{ image: garment, category: "bottoms", photoType: "flat-lay" }, { image: garment, category: "tops", photoType: "flat-lay" }] };
const key = () => "k" + Math.random().toString(36).slice(2) + Date.now().toString(36);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fit(tok, body, idem, signal) {
  const r = await fetch(BASE + "/api/fitting", { method: "POST", signal, headers: { "content-type": "application/json", cookie: cookieFor(tok), "idempotency-key": idem ?? key() }, body: JSON.stringify(body) });
  const text = await r.text();
  if (/test-key|service-key|"token"/.test(text)) throw new Error("SECRET LEAK");
  const j = JSON.parse(text); delete j.image; return { s: r.status, ...j };
}
const ops = async (path, method = "GET") => {
  const r = await fetch(BASE + path, { method, headers: { authorization: `Bearer ${SECRET}` } });
  const j = await r.json().catch(() => ({})); return { s: r.status, ...j };
};
const reconcile = () => ops("/api/ops/reconcile");
const maintenance = (qs = "") => ops("/api/ops/maintenance" + qs);
const delAccount = async (tok, scope) => {
  const r = await fetch(BASE + "/api/account/delete", { method: "POST", headers: { "content-type": "application/json", cookie: cookieFor(tok) }, body: JSON.stringify({ scope, confirm: true }) });
  return { s: r.status, ...(await r.json()) };
};
// 사용자 토큰으로 Storage 에 직접 업로드 (브라우저가 하는 것과 같은 경로)
const userUpload = async (tok, bucket, path) => {
  const r = await fetch(`${SB}/storage/v1/object/${bucket}/${path}`, { method: "POST", headers: { authorization: `Bearer ${tok}`, "content-type": "image/jpeg" }, body: fs.readFileSync(fixture("person.jpg")) });
  return r.status;
};
// 사용자 권한으로 DB 쓰기 (PostgREST 가 하는 것과 같은 역할 전환)
async function userInsert(u) {
  const c = await db.connect();
  try {
    await c.query("begin"); await c.query("set local role authenticated"); await c.query("select set_config('request.jwt.claim.sub', $1, true)", [u]);
    await c.query("insert into body_measurements(user_id, height_cm) values ($1, 170)", [u]); await c.query("commit"); return "ok";
  } catch (e) { await c.query("rollback").catch(() => {}); return e.message.slice(0, 60); } finally { c.release(); }
}
async function reset() {
  await q(`delete from ai_usage; delete from fitting_sessions; delete from account_deletions; delete from ops_leases; delete from body_measurements;
           update app_limits set per_user_daily=50, per_user_monthly=500, global_daily=500, global_monthly=6000, per_user_daily_failed=20, circuit_open_until=null, circuit_min_failures=50, reconcile_max_attempts=12`);
  await q("insert into auth.users(id,email) values ($1,'a'),($2,'b'),($3,'c') on conflict do nothing", [A, B, C]);
  await post(SB + "/__clear_store"); await post(SB + "/__reset_ctl"); await mode("ok");
}
const resultPath = (u, id) => `${u}/ai-${id}.jpg`;
const resultsOf = async (u) => q("select r.id, r.image_path, r.meta from fitting_results r where r.user_id=$1", [u]);

// 서버 재시작 (실제 프로세스 종료 → 다시 시작)
async function restartServer() {
  try { execSync("pkill -f 'next start'"); } catch {}
  try { execSync("pkill -f 'next-server'"); } catch {}
  await sleep(800);
  const env = { ...process.env, ...sbServerEnv(SECRET) };
  const p = spawn("npm", ["start"], { cwd: APP_DIR, env, detached: true, stdio: ["ignore", fs.openSync(SERVER_LOG, "a"), fs.openSync(SERVER_LOG, "a")] });
  p.unref();
  for (let i = 0; i < 60; i++) { await sleep(500); try { if ((await fetch(BASE + "/api/fitting")).status < 500) return true; } catch {} }
  return false;
}

const out = []; let fails = 0;
const T = (n, pass, d) => { if (!pass) fails++; out.push(`${pass ? "PASS" : "FAIL"} | ${n} | ${JSON.stringify(d).slice(0, 300)}`); console.log(out.at(-1)); };

// ═════ F1. Storage 업로드 성공 → DB 연결 끊김 (결과 기록 RPC 실행 전 끊김) ═════
await reset(); await ctl({ dropRpc: "system_store_ai_result" });
let r = await fit("tokA", one);
let u = (await q("select id, status, delivered_steps, recovery->>'state' rec from ai_usage where user_id=$1", [A]))[0];
let fi = await fileInfo(`fitting-results/${resultPath(A, u.id)}`);
T("F1a. 업로드 후 DB 기록 끊김 → 사용자는 결과 받음, 파일은 지우지 않음, 기록 없음 확인 → '전달 0'으로 정산 → 복구 대기", r.s === 200 && r.resultStore === "pending" && fi.exists && u.status === "succeeded" && u.delivered_steps === 0 && u.rec === "pending" && (await resultsOf(A)).length === 0, { s: r.s, store: r.resultStore, file: fi.exists, u });
await ctl({ dropRpc: "" });
let rc = await reconcile();
u = (await q("select recovery->>'state' rec, recovery->>'path' path from ai_usage where id=$1", [u.id]))[0];
let res = await resultsOf(A);
T("F1b. 다음 대사 때 같은 경로로 복구 → 기록 1건, 파일 존재, 복구 완료 상태와 일치", rc.recovery?.recovered === 1 && u.rec === "recovered" && res.length === 1 && res[0].image_path === u.path && (await fileInfo(`fitting-results/${u.path}`)).exists && (await userFiles(A)).length === 1, { rec: rc.recovery, u, res: res.length, files: await userFiles(A) });

// F1c. DB 가 완전히 끊김(기록 + 상태 조회 모두 실패) → '모름' → 파일 보존, 전달 0, 복구가 나중에 확정
await reset(); await ctl({ dropRpc: "system_store_ai_result,system_ai_result_status" });
r = await fit("tokA", one);
u = (await q("select id, delivered_steps, recovery->>'state' rec from ai_usage where user_id=$1", [A]))[0];
fi = await fileInfo(`fitting-results/${resultPath(A, u.id)}`);
T("F1c. 기록·확인 모두 끊김(커밋 여부 불명) → 파일 삭제 안 함 + 복구 대기 (무료·성공 처리 없음)", r.s === 200 && fi.exists && u.delivered_steps === 0 && u.rec === "pending", { s: r.s, file: fi.exists, u, log: fs.readFileSync(SERVER_LOG, "utf8").includes("RESULT_STORE_AMBIGUOUS") });
await ctl({ dropRpc: "" }); rc = await reconcile();
T("F1d. 연결 회복 후 복구 → 기록 1건, 파일 1개", (await resultsOf(A)).length === 1 && (await userFiles(A)).length === 1 && rc.recovery?.recovered === 1, { rec: rc.recovery });

// ═════ F2. DB 커밋 후 응답 유실 ═════
await reset(); await ctl({ dropAfterRpc: "system_store_ai_result", dropAfterTimes: 1 });
r = await fit("tokA", one);
u = (await q("select id, delivered_steps, coalesce(recovery->>'state','none') rec from ai_usage where user_id=$1", [A]))[0];
res = await resultsOf(A);
T("F2a. 결과 기록은 커밋됐는데 응답 유실 → 상태 조회로 확인, 저장 완료로 처리 (중복 기록·복구 없음)", r.s === 200 && r.resultStore === "saved" && r.savedResultId === res[0]?.id && res.length === 1 && u.delivered_steps === 1 && u.rec === "none", { s: r.s, store: r.resultStore, u, res: res.length });
// 정리 작업이 이 파일을 지우지 않는지: 파일을 48시간 전 것으로 만들고 정리 실행
await post(SB + "/__age", { key: `fitting-results/${resultPath(A, u.id)}`, hours: 48 });
await post(SB + "/__seed_file", { bucket: "fitting-results", path: `${A}/orphan-old.jpg`, ageHours: 48 });
let mt = await maintenance("?minAgeHours=24");
T("F2b. 정리 작업: DB 가 참조하는 결과 파일은 보존, 참조 없는 오래된 파일만 삭제", mt.s === 200 && (await fileInfo(`fitting-results/${resultPath(A, u.id)}`)).exists && !(await fileInfo(`fitting-results/${A}/orphan-old.jpg`)).exists, { s: mt.s, sum: mt.summary?.["fitting-results"], integ: mt.integrity });

// F2c. 복구 중 커밋 후 응답 유실 + 확인도 실패 → 다음 실행이 '이미 저장됨'으로 확정, 시도 횟수 증가 없음
await reset(); await mode("gone");
r = await fit("tokA", one);
u = (await q("select id, recovery->>'state' rec from ai_usage where user_id=$1", [A]))[0];
await mode("ok", false);
await ctl({ dropAfterRpc: "system_store_ai_result", dropAfterTimes: 1, dropRpc: "system_ai_result_status", dropRpcTimes: 4 });
rc = await reconcile();
let u2 = (await q("select recovery->>'state' rec, coalesce((recovery->>'attempts')::int,0) att from ai_usage where id=$1", [u.id]))[0];
T("F2c. 복구 기록 커밋 후 응답·확인 모두 실패 → 파일 보존, 시도 횟수 증가 없음, DB 는 커밋된 대로 '복구 완료'(파일과 일치)", rc.recovery?.ambiguous === 1 && (await fileInfo(`fitting-results/${resultPath(A, u.id)}`)).exists && u2.att === 0 && u2.rec === "recovered" && (await resultsOf(A)).length === 1, { rec: rc.recovery, u2 });
await ctl({ dropRpc: "", dropAfterRpc: "" });
rc = await reconcile();
T("F2d. 다음 실행: 할 일 없음, 기록 1건·파일 1개 그대로 (중복 복구 없음)", rc.recovery?.checked === 0 && (await resultsOf(A)).length === 1 && (await userFiles(A)).length === 1, { rec: rc.recovery });

// F2e. 요청 처리 중 결과 기록이 커밋됐지만 응답·확인 모두 실패 → 서버는 '전달 0'으로 정산(복구 대기)
//      → 복구가 '이미 저장된 기록 + 파일'을 확인하고 FASHN 에서 다시 받지 않고 상태만 확정
await reset(); await ctl({ dropAfterRpc: "system_store_ai_result", dropAfterTimes: 1, dropRpc: "system_ai_result_status", dropRpcTimes: 3 });
r = await fit("tokA", one);
u = (await q("select id, delivered_steps, recovery->>'state' rec from ai_usage where user_id=$1", [A]))[0];
const pre2e = { results: (await resultsOf(A)).length, store: r.resultStore };
await ctl({ dropRpc: "", dropAfterRpc: "" });
const fashnBefore = (await fashnLog()).log.length;
rc = await reconcile();
u2 = (await q("select recovery->>'state' rec from ai_usage where id=$1", [u.id]))[0];
T("F2e. 기록은 커밋됐는데 서버가 확인 못 함 → 복구 대기, 다음 대사가 기존 기록 확인으로 완료 (기록 1건 유지, 새 생성 없음)", pre2e.results === 1 && pre2e.store === "pending" && u.delivered_steps === 0 && u.rec === "pending" && rc.recovery?.alreadyStored === 1 && u2.rec === "recovered" && (await resultsOf(A)).length === 1 && (await userFiles(A)).length === 1 && (await fashnLog()).log.length === fashnBefore, { pre2e, u, rec: rc.recovery, u2 });

// ═════ F3. Storage 삭제 도중 오류 (여러 묶음 중 일부만 지워진 상태) ═════
await reset();
await post(SB + "/__seed_many", { bucket: "user-photos", paths: Array.from({ length: 250 }, (_, i) => `${A}/p${String(i).padStart(3, "0")}.jpg`) });
await userInsert(A);
await ctl({ failRemoveAfter: 1 }); // 첫 100개 삭제 후 오류
r = await delAccount("tokA", "account");
let left = (await userFiles(A)).length;
let del = (await q("select status, attempts from account_deletions where user_id=$1", [A]))[0];
T("F3a. 삭제 중간 오류 → 계정·DB 그대로, 오류 응답(조용한 성공 없음), 삭제 상태 failed → 잠금 해제", r.s === 500 && r.code === "STORAGE_DELETE_FAILED" && left === 150 && (await q("select count(*)::int c from auth.users where id=$1", [A]))[0].c === 1 && (await q("select count(*)::int c from body_measurements where user_id=$1", [A]))[0].c === 1 && del?.status === "failed" && (await userUpload("tokA", "user-photos", `${A}/again.jpg`)) === 200, { r: r.code, left, del });
await ctl({ failRemoveAfter: -1 });
r = await delAccount("tokA", "account");
T("F3b. 재시도 → 남은 파일 0, 계정 삭제, 탈퇴 기록(completed)", r.s === 200 && (await userFiles(A)).length === 0 && (await q("select count(*)::int c from auth.users where id=$1", [A]))[0].c === 0 && (await q("select status from account_deletions where user_id=$1", [A]))[0]?.status === "completed", { r, left: (await userFiles(A)).length });
T("F3c. 탈퇴 후 옛 로그인 토큰으로 업로드 시도 → 거부 (고아 파일 생성 불가)", (await userUpload("tokA", "user-photos", `${A}/after.jpg`)) === 400 && (await userFiles(A)).length === 0, { files: await userFiles(A) });

// ═════ F4. 계정 삭제 중 동시 업로드·데이터 변경·AI 요청 ═════
await reset();
for (const b of ["user-photos", "clothing-images", "fitting-results", "clothing-models"]) await post(SB + "/__seed_many", { bucket: b, paths: Array.from({ length: 30 }, (_, i) => `${A}/f${i}.jpg`) });
await ctl({ removeDelayMs: 400 });
const delP = delAccount("tokA", "account");
await sleep(150);
const during = { uploads: [], inserts: [], ai: null, second: null };
for (let i = 0; i < 6; i++) { during.uploads.push(await userUpload("tokA", ["user-photos", "clothing-images", "fitting-results", "clothing-models"][i % 4], `${A}/during-${i}.jpg`)); during.inserts.push(await userInsert(A)); await sleep(60); }
during.ai = (await fit("tokA", one)).code;
during.second = (await delAccount("tokA", "account")).code;
r = await delP;
await ctl({ removeDelayMs: 0 });
T("F4a. 삭제 진행 중: 업로드·DB 쓰기·AI 예약 모두 차단, 두 번째 삭제 요청은 409", during.uploads.every((s) => s === 400) && during.inserts.every((x) => x !== "ok") && ["ACCOUNT_DELETING", "UNAUTHORIZED"].includes(during.ai) && during.second === "DELETE_IN_PROGRESS", during);
T("F4b. 삭제 완료 → 모든 버킷에서 사용자 파일 0개, 계정 없음", r.s === 200 && (await userFiles(A)).length === 0 && (await q("select count(*)::int c from auth.users where id=$1", [A]))[0].c === 0, { r, left: await userFiles(A) });

// F4c. '삭제 시작' 직전에 시작된 업로드가 삭제 도중 늦게 끝나는 경우 → 최종 확인 단계에서 다시 지움
await reset();
await post(SB + "/__seed_many", { bucket: "user-photos", paths: [`${A}/x1.jpg`] });
await q("insert into account_deletions(user_id, scope, status) values ($1,'data','failed')", [A]); // (무관) 이전 실패 기록이 있어도 재시작 가능
const lateWrite = async () => { await sleep(200); await post(SB + "/__seed_many", { bucket: "user-photos", paths: [`${A}/late-upload.jpg`] }); }; // 정책 검사를 이미 통과한 업로드가 늦게 저장되는 상황
await ctl({ removeDelayMs: 300 });
const [rr] = await Promise.all([delAccount("tokA", "data"), lateWrite()]);
await ctl({ removeDelayMs: 0 });
T("F4c. 잠금 직전 시작된 업로드가 늦게 저장돼도 → 재탐색으로 지워 최종 0개, 데이터 삭제 후 잠금 해제", rr.s === 200 && (await userFiles(A)).length === 0 && (await q("select count(*)::int c from account_deletions where user_id=$1", [A]))[0].c === 0 && (await userUpload("tokA", "user-photos", `${A}/new.jpg`)) === 200, { rr, files: await userFiles(A) });

// F4d. 서버가 삭제 도중 죽음(진행 중 표시만 남음) → 사용자는 계속 잠김 → 운영 점검이 이어서 끝냄
await reset();
await post(SB + "/__seed_many", { bucket: "user-photos", paths: [`${A}/a.jpg`, `${A}/deep/b/c/d/e/f.jpg`] });
await q("insert into account_deletions(user_id, scope, status, updated_at) values ($1,'account','in_progress', now() - interval '10 minutes')", [A]);
const lockedUpload = await userUpload("tokA", "user-photos", `${A}/blocked.jpg`);
mt = await maintenance();
T("F4d. 중단된 탈퇴 → 그동안 업로드 차단, 운영 점검이 이어서 완료 (파일 0, 계정 없음, 탈퇴 기록 completed)", lockedUpload === 400 && mt.s === 200 && mt.deletions?.finished === 1 && (await userFiles(A)).length === 0 && (await q("select count(*)::int c from auth.users where id=$1", [A]))[0].c === 0 && (await q("select status from account_deletions where user_id=$1", [A]))[0]?.status === "completed", { lockedUpload, del: mt.deletions });
// 계정은 지워졌는데 완료 표시 전에 죽은 경우
await reset();
await q("delete from auth.users where id=$1", [B]);
await post(SB + "/__seed_many", { bucket: "fitting-results", paths: [`${B}/left.jpg`] });
await q("insert into account_deletions(user_id, scope, status, updated_at) values ($1,'account','in_progress', now() - interval '10 minutes')", [B]);
mt = await maintenance();
T("F4e. 계정 삭제 후 완료 표시 전에 중단 → 남은 파일 정리 + 완료 확정", mt.deletions?.finished === 1 && (await userFiles(B)).length === 0 && (await q("select status from account_deletions where user_id=$1", [B]))[0]?.status === "completed", { del: mt.deletions });

// ═════ F5. FASHN 완료 직후 서버 종료 (결과 저장·정산 전) ═════
await reset();
const res5 = await (await fetch(SB + "/rest/v1/rpc/consume_ai_quota", { method: "POST", headers: { authorization: "Bearer service-key", "content-type": "application/json" }, body: JSON.stringify({ p_user: A, p_units: 1, p_idem: "crash-after-fashn-01", p_meta: one.items, p_req_hash: "a".repeat(64) }) })).json();
const run5 = await (await fetch(FA + "/v1/run", { method: "POST", headers: { authorization: "Bearer test-key", "content-type": "application/json" }, body: JSON.stringify({ model_name: "tryon-v1.6", inputs: { model_image: person, garment_image: garment, category: "tops" } }) })).json();
await q("select public.record_ai_step($1, $2, $3, 1, $4, 'submitted')", [res5.usage_id, A, res5.token, run5.id]);
await q("update ai_usage set created_at = now() - interval '6 minutes' where id=$1", [res5.usage_id]);
rc = await reconcile(); if (!(await resultsOf(A)).length) rc = await reconcile();
u = (await q("select status, units_charged, recovery->>'state' rec from ai_usage where id=$1", [res5.usage_id]))[0];
res = await resultsOf(A);
T("F5. FASHN 완료 후 서버 종료(저장·정산 기록 없음) → 대사가 FASHN 확인 → 1회 과금 + 결과 복구 1건", u.status === "succeeded" && u.units_charged === 1 && u.rec === "recovered" && res.length === 1 && (await fileInfo(`fitting-results/${res[0].image_path}`)).exists, { u, res: res.length, rc: rc.reconcile, rec: rc.recovery });

// ═════ F6. 복구 도중 서버 재시작 (파일만 올라가고 기록 전에 죽음) ═════
await reset(); await mode("gone");
await fit("tokA", one);
u = (await q("select id, recovery->>'state' rec from ai_usage where user_id=$1", [A]))[0];
await post(SB + "/__seed_many", { bucket: "fitting-results", paths: [resultPath(A, u.id)] }); // 죽기 직전 올라간 파일
const restarted = await restartServer();
await mode("ok", false);
rc = await reconcile();
u2 = (await q("select recovery->>'state' rec from ai_usage where id=$1", [u.id]))[0];
T("F6. 복구 중 서버 재시작 → 재시작 후 같은 경로에 덮어써 복구 완료, 파일 1개·기록 1건", restarted && u.rec === "pending" && u2.rec === "recovered" && (await userFiles(A)).length === 1 && (await resultsOf(A)).length === 1, { restarted, rec: rc.recovery, files: await userFiles(A) });

// ═════ F7. 같은 복구 요청 10번 동시 ═════
await reset(); await mode("gone");
await fit("tokA", one);
u = (await q("select id from ai_usage where user_id=$1", [A]))[0];
await mode("ok", false);
const ten = await Promise.all(Array.from({ length: 10 }, () => reconcile()));
await sleep(300);
u2 = (await q("select recovery->>'state' rec from ai_usage where id=$1", [u.id]))[0];
T("F7a. 운영 API 10번 동시 호출 → 한 번만 실행(나머지 already_running), 기록 1건·파일 1개·복구 완료", ten.every((x) => x.s === 200) && u2.rec === "recovered" && (await resultsOf(A)).length === 1 && (await userFiles(A)).length === 1, { skipped: ten.filter((x) => x.skipped).length, rec: u2 });
// 임대(lease)를 거치지 않고 DB 기록 함수를 10번 동시에 불러도 1건
await reset(); await mode("gone"); await fit("tokA", one);
u = (await q("select id from ai_usage where user_id=$1", [A]))[0];
const tenDb = await Promise.all(Array.from({ length: 10 }, () => fetch(SB + "/rest/v1/rpc/system_store_ai_result", { method: "POST", headers: { authorization: "Bearer service-key", "content-type": "application/json" }, body: JSON.stringify({ p_id: u.id, p_path: resultPath(A, u.id), p_steps: 1, p_source: "recovery" }) }).then((x) => x.json())));
T("F7b. 결과 기록 함수 10번 동시 실행 → 기록 1건 (9건은 기존 기록 재사용)", tenDb.filter((x) => x.ok).length === 10 && tenDb.filter((x) => x.existed).length === 9 && (await resultsOf(A)).length === 1 && new Set(tenDb.map((x) => x.result_id)).size === 1, { existed: tenDb.filter((x) => x.existed).length });

// ═════ F8. 깊은 폴더·많은 파일·페이지 넘김·빈 폴더 표시 파일 ═════
await reset();
const deep = [];
for (const b of ["user-photos", "clothing-models"]) deep.push(...[1, 2, 3, 4, 5, 6, 7, 12].map((d) => `${A}/${Array.from({ length: d }, (_, i) => "lv" + i).join("/")}/file-${d}.jpg`).map((p) => [b, p]));
for (const [b, p] of deep) await post(SB + "/__seed_many", { bucket: b, paths: [p] });
await post(SB + "/__seed_many", { bucket: "clothing-images", paths: Array.from({ length: 333 }, (_, i) => `${A}/many/${String(i).padStart(4, "0")}.jpg`) });
await post(SB + "/__seed_many", { bucket: "clothing-images", paths: [`${A}/empty/.emptyFolderPlaceholder`] });
await post(SB + "/__seed_many", { bucket: "user-photos", paths: [`${B}/lv0/lv1/lv2/lv3/lv4/keep.jpg`] });
const before8 = (await userFiles(A)).length;
r = await delAccount("tokA", "data");
T("F8a. 12단계 깊이 + 한 폴더 333개(4페이지) + 빈 폴더 표시 → 전부 삭제, 남은 파일 0, 다른 사용자 파일 보존", r.s === 200 && before8 === 16 + 334 && (await userFiles(A)).length === 0 && (await userFiles(B)).length === 1, { r, before8, left: (await userFiles(A)).length });
await post(SB + "/__seed_many", { bucket: "user-photos", paths: [`${A}/${Array.from({ length: 40 }, (_, i) => "d" + i).join("/")}/too-deep.jpg`, `${A}/top.jpg`] });
await userInsert(A);
r = await delAccount("tokA", "data");
T("F8b. 탐색 한계(32단계) 초과 → 오류 반환(조용한 성공 없음), DB 기록·파일 그대로", r.s === 500 && r.code === "STORAGE_DELETE_FAILED" && (await userFiles(A)).length === 2 && (await q("select count(*)::int c from body_measurements where user_id=$1", [A]))[0].c === 1, { r: r.code, files: (await userFiles(A)).length });

// ═════ F9. DB 정산 성공 뒤 클라이언트 연결 끊김 ═════
await reset();
const k9 = key(); const ac = new AbortController();
const p9 = fit("tokA", one, k9, ac.signal).catch((e) => ({ aborted: e.name }));
await sleep(400); ac.abort();
const a9 = await p9;
for (let i = 0; i < 40; i++) { await sleep(250); if ((await q("select status from ai_usage where user_id=$1", [A]))[0]?.status !== "pending") break; }
u = (await q("select id, status, delivered_steps from ai_usage where user_id=$1", [A]))[0];
res = await resultsOf(A);
const runs9 = (await fashnLog()).log.length;
r = await fit("tokA", one, k9); // 새로고침 뒤 같은 키로 다시
T("F9a. 응답 전 브라우저 연결 끊김 → 서버는 끝까지 처리, 결과를 서버가 기록에 저장 (1회 과금)", a9.aborted === "AbortError" && u.status === "succeeded" && u.delivered_steps === 1 && res.length === 1 && (await fileInfo(`fitting-results/${res[0].image_path}`)).exists, { a9, u, res: res.length });
T("F9b. 새로고침·재접속 후 같은 키 재전송 → 409 + 저장된 기록 ID, FASHN 재호출·재과금 없음", r.s === 409 && r.code === "DUPLICATE_REQUEST" && r.savedResultId === res[0]?.id && (await fashnLog()).log.length === runs9 && (await q("select count(*)::int c from ai_usage"))[0].c === 1, { s: r.s, code: r.code, saved: r.savedResultId === res[0]?.id, runs: (await fashnLog()).log.length });

// ═════ F10. 같은 키 동시 다발 / 다른 내용 같은 키 / 키 없음 ═════
await reset();
const k10 = key();
const many = await Promise.all(Array.from({ length: 12 }, () => fit("tokA", one, k10)));
T("F10a. 같은 키 12개 동시 → 1건만 처리, FASHN 1회, 과금 1회, 결과 기록 1건", many.filter((x) => x.s === 200).length === 1 && many.filter((x) => x.s === 409).length === 11 && (await fashnLog()).log.length === 1 && (await q("select count(*)::int c, sum(units_charged)::int s from ai_usage"))[0].s === 1 && (await resultsOf(A)).length === 1, { codes: many.map((x) => x.s).join(","), runs: (await fashnLog()).log.length });
r = await fit("tokA", { ...one, garments: [{ image: garment2, category: "tops", photoType: "flat-lay" }] }, k10);
T("F10b. 같은 키 + 다른 옷 이미지 → 422 거부 (이전 결과를 돌려주지 않음), FASHN 호출 없음", r.s === 422 && r.code === "IDEMPOTENCY_MISMATCH" && (await fashnLog()).log.length === 1 && r.savedResultId === undefined, { s: r.s, code: r.code });
r = await fit("tokA", { ...one, garments: [{ image: garment, category: "bottoms", photoType: "flat-lay" }] }, k10);
T("F10c. 같은 키 + 다른 옷 종류 → 422 거부", r.s === 422 && r.code === "IDEMPOTENCY_MISMATCH", { s: r.s });
const nk = await fetch(BASE + "/api/fitting", { method: "POST", headers: { "content-type": "application/json", cookie: cookieFor("tokA") }, body: JSON.stringify(one) });
T("F10d. 실서비스 모드에서 키 없음 → 428, 예약·FASHN 호출 없음", nk.status === 428 && (await fashnLog()).log.length === 1 && (await q("select count(*)::int c from ai_usage"))[0].c === 1, { s: nk.status });
// 서로 다른 사용자가 같은 키 → 각자 별개 (키는 사용자별)
r = await fit("tokB", one, k10);
T("F10e. 다른 사용자가 같은 키 → 남의 결과에 접근 못 하고 별개 요청으로 처리", r.s === 200 && r.savedResultId && r.savedResultId !== (await resultsOf(A))[0]?.id, { s: r.s });

// ═════ F11. 결과 파일 누락 감지 → 복구 재예약 ═════
await reset();
await fit("tokA", one);
u = (await q("select id from ai_usage where user_id=$1", [A]))[0];
await fetch(`${SB}/storage/v1/object/fitting-results`, { method: "DELETE", headers: { authorization: "Bearer service-key", "content-type": "application/json" }, body: JSON.stringify({ prefixes: [resultPath(A, u.id)] }) });
mt = await maintenance();
u2 = (await q("select recovery->>'state' rec from ai_usage where id=$1", [u.id]))[0];
rc = await reconcile();
T("F11. 기록은 있는데 파일이 사라짐 → 점검이 감지·복구 재예약 → 같은 경로로 복구, 기록은 여전히 1건", mt.integrity?.missing === 1 && u2.rec === "pending" && rc.recovery?.recovered === 1 && (await fileInfo(`fitting-results/${resultPath(A, u.id)}`)).exists && (await resultsOf(A)).length === 1, { integ: mt.integrity, rec: rc.recovery });

// ═════ F12. 부분 결과(2벌 중 1벌) 저장 후 나머지 복구 → 같은 기록이 갱신 ═════
await reset(); await mode("timeout2");
r = await fit("tokA", two);
res = await resultsOf(A);
await mode("ok", false); rc = await reconcile();
const res12 = await resultsOf(A);
T("F12. 부분 결과 서버 저장(1단계) → 대사 후 최종(2단계) 결과로 같은 기록 갱신, 기록 1건", r.s === 200 && r.partial && res.length === 1 && res[0].meta.steps === 1 && res12.length === 1 && res12[0].meta.steps === 2 && res12[0].id === res[0].id, { before: res[0]?.meta, after: res12[0]?.meta });

// 로그에 비밀값 없음
const logs = fs.readFileSync(SERVER_LOG, "utf8");
T("로그에 키·토큰 노출 없음", !/test-key|service-key|tokA|Bearer/.test(logs), {});

console.log(`\n${out.length - fails}/${out.length} PASS`);
await db.end();
process.exit(fails ? 1 : 0);
