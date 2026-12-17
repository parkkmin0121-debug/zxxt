// ZXXT 전체 테스트 실행기 — npm test
//
// 사용법
//   node run-all.mjs                         전체 (unit → sql → integration → demo → e2e → real)
//   node run-all.mjs --only=unit,sql         일부만
//   node run-all.mjs --skip-build            앱 빌드 생략 (이미 같은 모드로 빌드돼 있을 때)
//
// 결과는 PASS / FAIL / SKIP / BLOCKED 로 구분
//   PASS    실행했고 모든 항목 통과        FAIL    실행했고 하나 이상 실패 (종료 코드 1)
//   SKIP    --only 로 제외                BLOCKED 전제조건(도구·자격 증명·모델 파일 등)이 없어 실행 불가 — 원인 표시
// 모의 서버 테스트(가짜 Supabase·가짜 FASHN)와 실제 서비스 통합 테스트(real)를 구분한다.
// 실제 API 키·실제 사용자 데이터는 사용하지 않는다. real 은 자격 증명을 환경변수로 줄 때만, 읽기 전용 확인만 한다.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs"; import path from "node:path"; import net from "node:net"; import os from "node:os"; import crypto from "node:crypto";
import { TESTS_DIR, APP_DIR, CERT, SERVER_LOG, sbServerEnv, fixture } from "./lib/paths.mjs";

const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, v] = a.replace(/^--/, "").split("="); return [k, v ?? true]; }));
const GROUPS = ["unit", "sql", "integration", "demo", "e2e", "real"];
const only = args.only ? String(args.only).split(",") : GROUPS;
const RESULTS_DIR = path.join(TESTS_DIR, "results");
fs.mkdirSync(RESULTS_DIR, { recursive: true });
const CRON = crypto.randomBytes(24).toString("hex");
fs.writeFileSync(path.join(process.env.TMPDIR ?? os.tmpdir(), "zxxt-cron-secret"), CRON);
const CHROME = process.env.CHROME_PATH ?? ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((p) => fs.existsSync(p));

const rows = []; // { group, name, status, pass, fail, note, secs }
const started = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const portOpen = (port) => new Promise((r) => { const s = net.connect(port, "127.0.0.1"); s.on("connect", () => { s.destroy(); r(true); }); s.on("error", () => r(false)); });
const has = (cmd) => spawnSync("bash", ["-lc", `command -v ${cmd}`]).status === 0;
const record = (group, name, status, pass = 0, fail = 0, note = "", secs = 0) => { rows.push({ group, name, status, pass, fail, note, secs }); console.log(`[${status}] ${group}/${name} ${pass || fail ? `(${pass} 통과 / ${fail} 실패)` : ""} ${note}`); };

/** 명령 실행 → 로그 저장 → PASS/FAIL 줄 수 + 종료 코드 */
function runCmd(name, cmd, cmdArgs, { env = {}, cwd = TESTS_DIR, timeoutMs = 20 * 60_000 } = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now(); const logFile = path.join(RESULTS_DIR, `${name.replace(/[^\w.-]+/g, "_")}.log`);
    const p = spawn(cmd, cmdArgs, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (d) => { out += d; }); p.stderr.on("data", (d) => { out += d; });
    const timer = setTimeout(() => { out += "\n[run-all] 시간 초과로 중단\n"; p.kill("SIGKILL"); }, timeoutMs);
    p.on("close", (code) => {
      clearTimeout(timer); fs.writeFileSync(logFile, out);
      // 집계: 스크립트의 'PASS | …' / 'FAIL | …' 줄, SQL 의 'NOTICE:  OK | …' 줄, node --test(TAP) 의 '# pass N' 요약
      const lines = out.split("\n");
      let pass = lines.filter((l) => /^PASS\b/.test(l) || /NOTICE:\s+OK \|/.test(l)).length;
      let fail = lines.filter((l) => /^FAIL\b/.test(l) || /NOTICE:\s+FAIL \|/.test(l)).length;
      const tp = /^# pass (\d+)$/m.exec(out), tf = /^# fail (\d+)$/m.exec(out);
      if (tp) { pass = Number(tp[1]); fail = Number(tf?.[1] ?? 0); }
      resolve({ code, out, pass, fail, secs: Math.round((Date.now() - t0) / 1000), logFile });
    });
  });
}
async function suite(group, name, cmd, cmdArgs, opts = {}) {
  const r = await runCmd(`${group}-${name}`, cmd, cmdArgs, opts);
  const ok = r.code === 0 && r.fail === 0 && (opts.expect ? opts.expect.test(r.out) : r.pass > 0 || opts.exitOnly);
  record(group, name, ok ? "PASS" : "FAIL", r.pass, r.fail, ok ? "" : `로그: ${path.relative(TESTS_DIR, r.logFile)}`, r.secs);
  return ok;
}

/* ── 서비스 띄우기 ── */
async function ensurePg() {
  if (await portOpen(54329)) return true;
  const p = spawn("node", ["pg.mjs"], { cwd: TESTS_DIR, stdio: ["pipe", "pipe", "pipe"] }); started.push(p);
  for (let i = 0; i < 120; i++) { await sleep(500); if (await portOpen(54329)) return true; }
  return false;
}
async function ensureMocks() {
  for (const [file, port] of [["mock-supabase.mjs", 4020], ["mock-fashn.mjs", 4010]]) {
    if (await portOpen(port)) continue;
    const p = spawn("node", [file], { cwd: TESTS_DIR, stdio: "ignore" }); started.push(p);
    for (let i = 0; i < 40 && !(await portOpen(port)); i++) await sleep(250);
  }
}
let server = null;
function stopServer() {
  try { if (server) process.kill(-server.pid, "SIGKILL"); } catch { /* 이미 종료 */ }
  // 테스트가 직접 재시작한 서버까지 정리. 셸을 거치지 않고 pkill 을 바로 실행
  // (셸로 실행하면 패턴이 셸 자신의 명령줄과도 맞아 셸이 먼저 죽는 문제가 있었음)
  for (const pat of ["next-server", "next start"]) spawnSync("pkill", ["-9", "-f", pat], { stdio: "ignore" });
  server = null;
}
async function build(mode, env) {
  if (args["skip-build"]) return true;
  const r = await runCmd(`build-${mode}`, "npm", ["run", "build"], { cwd: APP_DIR, env, timeoutMs: 15 * 60_000 });
  const ok = r.code === 0;
  record("build", `next-build-${mode}`, ok ? "PASS" : "FAIL", 0, ok ? 0 : 1, ok ? "" : `로그: results/build-${mode}.log`, r.secs);
  return ok;
}
async function startServer(env) {
  stopServer();
  for (let i = 0; i < 40 && (await portOpen(3000)); i++) await sleep(250); // 이전 서버가 포트를 놓을 때까지
  if (await portOpen(3000)) throw new Error("3000 포트를 다른 프로세스가 쓰고 있어요");
  fs.writeFileSync(SERVER_LOG, "");
  server = spawn("npm", ["start"], { cwd: APP_DIR, env: { ...process.env, PORT: "3000", ...env }, detached: true, stdio: ["ignore", fs.openSync(SERVER_LOG, "a"), fs.openSync(SERVER_LOG, "a")] });
  for (let i = 0; i < 120; i++) { await sleep(500); try { if ((await fetch("http://localhost:3000/api/fitting")).status < 500) return true; } catch { /* 준비 중 */ } }
  return false;
}
function cleanup() { stopServer(); for (const p of started) { try { p.kill("SIGTERM"); } catch { /* */ } } }
process.on("SIGINT", () => { cleanup(); process.exit(130); });

/* ── 전제조건 ── */
const pre = { node: Number(process.versions.node.split(".")[0]) >= 22, psql: has("psql"), curl: has("curl"), bash: has("bash"), timeout: has("timeout"),
  app: fs.existsSync(path.join(APP_DIR, "package.json")), appModules: fs.existsSync(path.join(APP_DIR, "node_modules")),
  testModules: fs.existsSync(path.join(TESTS_DIR, "node_modules", "pg")), certs: fs.existsSync(CERT), chrome: !!CHROME,
  poseModel: fs.existsSync(fixture("testmodel/package/assets/pose_landmarker_lite.task")) };
console.log("전제조건:", JSON.stringify(pre));
console.log(`앱 폴더: ${APP_DIR}\n테스트 폴더: ${TESTS_DIR}\n`);
const blockedIf = (group, names, cond, why) => { if (cond) { for (const n of names) record(group, n, "BLOCKED", 0, 0, why); return true; } return false; };
const skip = (group, names) => { for (const n of names) record(group, n, "SKIP", 0, 0, "--only 로 제외"); };

/* ── 1. 단위 테스트 ── */
if (!only.includes("unit")) skip("unit", ["security"]);
else if (!blockedIf("unit", ["security"], !pre.node || !pre.app || !pre.appModules || !pre.certs, "Node 22+, 앱 폴더(node_modules 포함), certs/ 필요")) {
  await suite("unit", "security", "node", ["--experimental-transform-types", "--no-warnings", "--import", "./unit/register.mjs", "--test", "--test-reporter=tap", "unit/security.test.mjs"],
    { env: { ZXXT_APP_DIR: APP_DIR, NODE_EXTRA_CA_CERTS: CERT } });
}

/* ── 2. SQL 마이그레이션·권한 ── */
const SQL = ["migrations-fresh-x3", "test-all", "test-ops", "test-integrity", "test-ownership", "test-settlement", "test-free-trial", "upgrade", "privileges"];
if (!only.includes("sql")) skip("sql", SQL);
else if (!blockedIf("sql", SQL, !pre.psql || !pre.testModules, "psql 과 테스트 폴더 npm install(embedded-postgres, pg) 필요") && !blockedIf("sql", SQL, !(await ensurePg()), "임베디드 Postgres 시작 실패 (results 로그 확인)")) {
  const env = { ZXXT_APP_DIR: APP_DIR, PGPASSWORD: "pw" };
  await suite("sql", "migrations-fresh-x3", "bash", ["sqltest/fresh.sh", "t", "3"], { env, expect: /\[pass 3\] all migrations OK/, exitOnly: true });
  for (const t of ["test-all", "test-ops", "test-integrity", "test-ownership", "test-settlement", "test-free-trial"]) {
    await runCmd("sql-reset", "bash", ["sqltest/fresh.sh"], { env });
    await suite("sql", t, "psql", ["-h", "localhost", "-p", "54329", "-U", "postgres", "-d", "t", "-q", "-v", "ON_ERROR_STOP=1", "-f", `sqltest/${t}.sql`], { env });
  }
  await suite("sql", "upgrade", "bash", ["sqltest/upgrade-test.sh"], { env });
  // 권한: service_role 전용이어야 하는 함수(security definer)를 anon/authenticated 가 실행할 수 있으면 실패
  await runCmd("sql-reset", "bash", ["sqltest/fresh.sh"], { env });
  const pr = await runCmd("sql-privileges", "psql", ["-h", "localhost", "-p", "54329", "-U", "postgres", "-d", "t", "-At", "-F", "|", "-c",
    "select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prosecdef and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')) order by 1"], { env });
  const exposed = pr.out.trim().split("\n").filter(Boolean);
  const allowed = new Set(["_my_account_writable", "get_ai_quota"]); // 사용자 본인 정보만 돌려주는 함수 (의도된 공개)
  const bad = exposed.filter((f) => !allowed.has(f));
  record("sql", "privileges", pr.code === 0 && bad.length === 0 ? "PASS" : "FAIL", exposed.length - bad.length, bad.length, bad.length ? `사용자에게 열린 함수: ${bad.join(",")}` : `사용자 실행 가능: ${exposed.join(",")} (의도됨)`);
}

/* ── 3. 통합 테스트 (실서비스 모드 + 가짜 Supabase·FASHN) ── */
const INTEG = [["api-sb", ["api-test.mjs", "sb"]], ["settle", ["settle-test.mjs"]], ["ops", ["ops-test.mjs"]], ["security-api", ["security-api-test.mjs"]], ["fault", ["fault-test.mjs"]], ["deletion", ["deletion-test.mjs"]]];
if (!only.includes("integration")) skip("integration", INTEG.map((x) => x[0]));
else if (!blockedIf("integration", INTEG.map((x) => x[0]), !pre.psql || !pre.curl || !pre.app || !pre.appModules || !pre.testModules || !pre.certs, "psql·curl·앱 node_modules·테스트 node_modules·certs 필요")
  && !blockedIf("integration", INTEG.map((x) => x[0]), !(await ensurePg()), "임베디드 Postgres 시작 실패")) {
  await ensureMocks();
  const buildEnv = { NEXT_PUBLIC_SUPABASE_URL: "http://localhost:4020", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon" };
  if (!(await build("supabase", buildEnv))) blockedIf("integration", INTEG.map((x) => x[0]), true, "빌드 실패");
  else if (!(await startServer({ ...buildEnv, ...sbServerEnv(CRON) }))) blockedIf("integration", INTEG.map((x) => x[0]), true, "서버 시작 실패");
  else for (const [name, a] of INTEG) {
    if (!(await fetch("http://localhost:3000/api/fitting").then(() => true, () => false))) await startServer({ ...buildEnv, ...sbServerEnv(CRON) }); // 앞 테스트가 서버를 재시작했으면 확인
    await suite("integration", name, "bash", ["run-sb.sh", ...a], { env: { TEST_CRON_SECRET: CRON, ZXXT_APP_DIR: APP_DIR }, timeoutMs: 15 * 60_000 });
  }
  stopServer();
}

/* ── 4. 데모 모드 + 브라우저 E2E ── */
const DEMO = ["api-demo-blocked", "api-demo"]; const E2E = ["e2e", "e2e-v2", "pose", "glb"];
const wantDemo = only.includes("demo"), wantE2E = only.includes("e2e");
if (!wantDemo) skip("demo", DEMO);
if (!wantE2E) skip("e2e", E2E);
if ((wantDemo || wantE2E) && !blockedIf("demo", wantDemo ? DEMO : [], !pre.app || !pre.appModules, "앱 node_modules 필요")) {
  await ensureMocks();
  if (await build("demo", {})) {
    const demoEnv = { FASHN_API_KEY: "test-key", FASHN_API_BASE: "http://localhost:4010/v1", NODE_EXTRA_CA_CERTS: CERT, FASHN_OUTPUT_HOSTS: "localhost:4011", FASHN_OUTPUT_ALLOW_LOOPBACK_FOR_TESTS: "1" };
    if (wantDemo) {
      await startServer(demoEnv);
      await suite("demo", "api-demo-blocked", "node", ["api-test.mjs", "demo-blocked"]);
      await startServer({ ...demoEnv, DEMO_AI_ENABLED: "true" });
      await suite("demo", "api-demo", "node", ["api-test.mjs", "demo"]);
    }
    if (wantE2E && !blockedIf("e2e", E2E, !pre.chrome, "Chrome/Chromium 없음 (CHROME_PATH 로 지정)")) {
      // v1 핵심 동선 (기능 스위치 기본값)
      await startServer({ ...demoEnv, DEMO_AI_ENABLED: "true" });
      await suite("e2e", "e2e", "node", ["e2e.mjs"], { env: { CHROME_PATH: CHROME }, exitOnly: true });
      // v2 로 격리한 기능(3D·찜·코디·GLB)이 고장 나지 않았는지: 전부 켠 빌드로 다시 확인
      stopServer();
      if (await build("demo-v2", { NEXT_PUBLIC_FEATURES: "all" })) {
        await startServer({ ...demoEnv, DEMO_AI_ENABLED: "true" });
        await suite("e2e", "e2e-v2", "node", ["e2e-v2.mjs"], { env: { CHROME_PATH: CHROME }, exitOnly: true });
        if (!blockedIf("e2e", ["pose"], !pre.poseModel, "테스트용 자세 모델 없음 → bash scripts/fetch-test-model.sh (npm 에서 내려받음)")) await suite("e2e", "pose", "node", ["pose-test2.mjs"], { env: { CHROME_PATH: CHROME } });
        // GLB: 헤드리스 Chrome 의 IndexedDB 가 가끔 응답하지 않는 환경 문제(앱 수정 전 버전에서도 재현)가 있어 최대 2번 다시 실행하고 그 사실을 표시
        let ok = false, tries = 0;
        for (; tries < 3 && !ok; tries++) { const r = await runCmd("e2e-glb", "node", ["glb-test.mjs"], { env: { CHROME_PATH: CHROME } }); ok = r.code === 0; }
        record("e2e", "glb", ok ? "PASS" : "FAIL", ok ? 1 : 0, ok ? 0 : 1, tries > 1 ? `재시도 ${tries - 1}회 후 ${ok ? "통과" : "실패"} (헤드리스 IndexedDB 불안정)` : "");
      } else blockedIf("e2e", ["e2e-v2", "pose", "glb"], true, "v2 빌드 실패");
    }
    stopServer();
  } else { blockedIf("demo", wantDemo ? DEMO : [], true, "빌드 실패"); blockedIf("e2e", wantE2E ? E2E : [], true, "빌드 실패"); }
}

/* ── 5. 실제 서비스 통합 (선택) ── */
if (!only.includes("real")) skip("real", ["supabase-readonly", "fashn-paid"]);
else {
  if (!blockedIf("real", ["supabase-readonly"], !(process.env.REAL_SUPABASE_URL && process.env.REAL_SUPABASE_ANON_KEY), "REAL_SUPABASE_URL·REAL_SUPABASE_ANON_KEY 미설정 (실제 프로젝트의 공개 키만 필요, 읽기 전용 권한 확인)")) {
    await suite("real", "supabase-readonly", "node", ["real/supabase-readonly.mjs"]);
  }
  record("real", "fashn-paid", "BLOCKED", 0, 0, "실제 FASHN 호출은 비용이 발생해 자동 실행하지 않음 (README 의 수동 확인 절차 참고)");
}

cleanup();
/* ── 요약 ── */
const count = (s) => rows.filter((r) => r.status === s).length;
const md = ["| 그룹 | 테스트 | 결과 | 통과 | 실패 | 비고 |", "|---|---|---|---|---|---|", ...rows.map((r) => `| ${r.group} | ${r.name} | ${r.status} | ${r.pass} | ${r.fail} | ${r.note} |`)].join("\n");
fs.writeFileSync(path.join(RESULTS_DIR, "summary.md"), `# ZXXT 테스트 결과 (${new Date().toISOString()})\n\n${md}\n\nPASS ${count("PASS")} · FAIL ${count("FAIL")} · SKIP ${count("SKIP")} · BLOCKED ${count("BLOCKED")}\n`);
fs.writeFileSync(path.join(RESULTS_DIR, "summary.json"), JSON.stringify({ at: new Date().toISOString(), prerequisites: pre, rows }, null, 2));
console.log("\n" + md + `\n\nPASS ${count("PASS")} · FAIL ${count("FAIL")} · SKIP ${count("SKIP")} · BLOCKED ${count("BLOCKED")}`);
process.exit(count("FAIL") ? 1 : 0);
