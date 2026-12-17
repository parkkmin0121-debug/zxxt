// 가짜 Supabase (테스트 전용)
//  - Auth: 고정 토큰(tokA/tokB/tokC) 또는 "tok:<uuid>" → 해당 사용자, "service-key" → service_role
//  - REST RPC: 실제 Postgres 에서 PostgREST 처럼 역할(anon/authenticated/service_role)을 바꿔 실행 → 실제 권한으로 판정
//  - Storage: 메모리 저장소. 사용자 토큰은 본인 폴더만, service_role 은 전체 (Supabase 정책과 같은 규칙)
//  - Auth Admin: 사용자 삭제(auth.users 삭제 → cascade)
//  - 장애 주입: /__ctl 로 finish 실패, Storage 삭제 실패, 사용자 삭제 실패, RPC 끊김 등
import { fixture } from "./lib/paths.mjs";
import http from "node:http"; import pg from "pg"; import fs from "node:fs";
const pool = new pg.Pool({ host: "localhost", port: 54329, user: "postgres", password: "pw", database: process.env.MOCK_DB || "t", max: 30 });
pool.on("error", () => {}); // 테스트 중 DB 를 새로 만들면 기존 연결이 끊김 → 무시하고 새 연결 사용
const FIXED = { tokA: "11111111-1111-1111-1111-111111111111", tokB: "22222222-2222-2222-2222-222222222222", tokC: "33333333-3333-3333-3333-333333333333" };
const PERSON = fs.readFileSync(fixture("person.jpg"));
const ctl = { failFinish: false, failRemove: false, failRemoveOnce: false, failDeleteUser: false, dropRpc: "", dropRpcTimes: 0, dropRpcSkip: 0, dropAfterRpc: "", dropAfterTimes: 0,
  failRemoveAfter: -1, removeDelayMs: 0, uploadDelayMs: 0, bytesSent: 0, aborted: false, removeCalls: 0, rpcCalls: {} };
// 집합 반환 함수인지 (PostgREST 처럼 배열로 돌려줄지) DB 에서 확인해 기억
const setofCache = new Map();
async function isSetof(name) {
  if (!setofCache.has(name)) setofCache.set(name, (await pool.query("select bool_or(proretset) s from pg_proc where proname = $1", [name])).rows[0]?.s === true);
  return setofCache.get(name);
}
const store = new Map(); // "bucket/path" → { buf, type, created }
const send = (res, code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
const uidOf = (tok) => FIXED[tok] ?? (tok?.startsWith("tok:") ? tok.slice(4) : null);
const canTouch = (tok, path) => tok === "service-key" || (uidOf(tok) && path.split("/")[0] === uidOf(tok));

http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks); const body = raw.toString();
  const url = new URL(req.url, "http://x");
  const tok = (req.headers.authorization || "").replace("Bearer ", "");
  const uid = uidOf(tok);

  if (url.pathname === "/__ctl") { Object.assign(ctl, JSON.parse(body || "{}")); return send(res, 200, ctl); }
  if (url.pathname === "/__store") return send(res, 200, [...store.keys()]);
  if (url.pathname === "/__seed_file") { const { bucket, path, ageHours = 0 } = JSON.parse(body); const t = new Date(Date.now() - ageHours * 3600_000).toISOString(); store.set(`${bucket}/${path}`, { buf: PERSON, type: "image/jpeg", created: t, updated: t }); return send(res, 200, { ok: true }); }
  if (url.pathname === "/__seed_many") { // 많은 파일 한 번에 (경로 목록)
    const { bucket, paths, ageHours = 0 } = JSON.parse(body); const t = new Date(Date.now() - ageHours * 3600_000).toISOString();
    for (const p of paths) store.set(`${bucket}/${p}`, { buf: PERSON, type: "image/jpeg", created: t, updated: t });
    return send(res, 200, { ok: true, n: paths.length });
  }
  if (url.pathname === "/__age") { const { key, hours } = JSON.parse(body); const f = store.get(key); if (!f) return send(res, 404, {}); const t = new Date(Date.now() - hours * 3600_000).toISOString(); f.created = t; f.updated = t; return send(res, 200, { ok: true }); }
  if (url.pathname === "/__file") { const f = store.get(url.searchParams.get("key")); return send(res, 200, f ? { exists: true, size: f.buf.length, created: f.created, updated: f.updated } : { exists: false }); }
  if (url.pathname === "/__reset_ctl") { Object.assign(ctl, { failFinish: false, failRemove: false, failRemoveOnce: false, failDeleteUser: false, dropRpc: "", dropRpcTimes: 0, dropRpcSkip: 0, dropAfterRpc: "", dropAfterTimes: 0, failRemoveAfter: -1, removeDelayMs: 0, uploadDelayMs: 0, removeCalls: 0, rpcCalls: {} }); return send(res, 200, ctl); }
  if (url.pathname === "/__clear_store") { store.clear(); return send(res, 200, { ok: true }); }

  // ── Storage 서명 URL 다운로드 (기존 테스트용 특수 이름 포함) ──
  const signGet = req.method === "GET" && url.pathname.match(/^\/storage\/v1\/object\/sign\/([^/]+)\/(.+)$/);
  if (signGet) {
    const [, bucket, path] = signGet; const name = path.split("/").pop();
    if (url.searchParams.get("token") === "expired") return send(res, 400, { statusCode: "400", error: "InvalidJWT", message: '"exp" claim timestamp check failed' });
    ctl.bytesSent = 0; ctl.aborted = false;
    if (name === "ok.jpg") { res.writeHead(200, { "content-type": "image/jpeg", "content-length": PERSON.length }); return res.end(PERSON); }
    if (name === "declared-huge.jpg") { res.writeHead(200, { "content-type": "image/jpeg", "content-length": 50_000_000 }); res.write(PERSON); return; }
    if (name === "huge.jpg") {
      res.writeHead(200, { "content-type": "image/jpeg" });
      res.on("close", () => { ctl.aborted = !res.writableFinished; });
      const chunk = Buffer.alloc(256 * 1024, 0xff); chunk[0] = 0xff; chunk[1] = 0xd8; chunk[2] = 0xff;
      let sent = 0; const total = 60 * 1024 * 1024;
      const pump = () => { while (sent < total) { if (res.destroyed) return; sent += chunk.length; ctl.bytesSent = sent; if (!res.write(chunk)) return res.once("drain", pump); } res.end(); };
      return pump();
    }
    const f = store.get(`${bucket}/${decodeURIComponent(path)}`);
    if (!f) return send(res, 404, { error: "not_found", message: "Object not found" });
    res.writeHead(200, { "content-type": f.type, "content-length": f.buf.length }); return res.end(f.buf);
  }
  // ── Storage API ──
  const signPost = req.method === "POST" && url.pathname.match(/^\/storage\/v1\/object\/sign\/([^/]+)\/(.+)$/);
  if (signPost) {
    const [, bucket, path] = signPost;
    if (!canTouch(tok, decodeURIComponent(path))) return send(res, 400, { error: "Unauthorized", message: "new row violates row-level security policy" });
    return send(res, 200, { signedURL: `/object/sign/${bucket}/${path}?token=valid` });
  }
  const listM = req.method === "POST" && url.pathname.match(/^\/storage\/v1\/object\/list\/([^/]+)$/);
  if (listM) {
    const bucket = listM[1]; const { prefix = "", limit = 100, offset = 0, search = "" } = JSON.parse(body || "{}");
    if (prefix && !canTouch(tok, prefix + "/x")) return send(res, 200, []); // RLS: 보이는 것 없음
    if (!prefix && tok !== "service-key") return send(res, 200, []);
    const pre = prefix ? prefix.replace(/\/$/, "") + "/" : "";
    const seen = new Map();
    for (const [k, f] of store) {
      if (!k.startsWith(bucket + "/")) continue;
      const p = k.slice(bucket.length + 1);
      if (!p.startsWith(pre)) continue;
      const rest = p.slice(pre.length); const [head, ...more] = rest.split("/");
      if (more.length) seen.set(head, { name: head, id: null, created_at: null });
      else seen.set(head, { name: head, id: "obj-" + head, created_at: f.created, updated_at: f.updated ?? f.created, metadata: { size: f.buf.length } });
    }
    const all = [...seen.values()].filter((e) => !search || e.name.includes(search)).sort((a, b) => a.name.localeCompare(b.name));
    return send(res, 200, all.slice(offset, offset + limit));
  }
  const objM = url.pathname.match(/^\/storage\/v1\/object\/([^/]+)(?:\/(.+))?$/);
  if (objM && req.method === "DELETE" && !objM[2]) {
    const bucket = objM[1]; const { prefixes = [] } = JSON.parse(body || "{}"); ctl.removeCalls++;
    if (ctl.removeDelayMs) await new Promise((r) => setTimeout(r, ctl.removeDelayMs));
    const midFail = ctl.failRemoveAfter >= 0 && ctl.removeCalls > ctl.failRemoveAfter; // N번 성공한 뒤부터 실패 (삭제 도중 오류)
    if (ctl.failRemove || ctl.failRemoveOnce || midFail) { ctl.failRemoveOnce = false; return send(res, 500, { statusCode: "500", error: "internal", message: "storage backend unavailable (simulated)" }); }
    const out = [];
    for (const p of prefixes) { if (!canTouch(tok, p)) continue; if (store.delete(`${bucket}/${p}`)) out.push({ name: p }); }
    return send(res, 200, out);
  }
  if (objM && req.method === "POST" && objM[2]) {
    const [, bucket, path] = objM; const p = decodeURIComponent(path);
    if (!canTouch(tok, p)) return send(res, 400, { statusCode: "403", error: "Unauthorized", message: "new row violates row-level security policy" });
    // 사용자 토큰 업로드는 0009 의 제한 정책(삭제 진행 중·탈퇴 완료면 거부)을 실제 DB 함수로 그대로 판정
    if (tok !== "service-key") {
      const w = await pool.query("select public._account_writable($1::uuid) w", [uid]);
      if (!w.rows[0].w) return send(res, 400, { statusCode: "403", error: "Unauthorized", message: "new row violates row-level security policy" });
    }
    if (ctl.uploadDelayMs) await new Promise((r) => setTimeout(r, ctl.uploadDelayMs));
    const prev = store.get(`${bucket}/${p}`);
    if (prev && req.headers["x-upsert"] !== "true") return send(res, 400, { statusCode: "409", error: "Duplicate", message: "The resource already exists" });
    const now = new Date().toISOString();
    store.set(`${bucket}/${p}`, { buf: raw, type: req.headers["content-type"] || "application/octet-stream", created: prev?.created ?? now, updated: now });
    return send(res, 200, { Key: `${bucket}/${p}`, Id: "id-" + p });
  }

  // ── Auth ──
  if (url.pathname.startsWith("/auth/v1/user")) {
    if (!uid) return send(res, 401, { code: 401, msg: "invalid JWT" });
    return send(res, 200, { id: uid, aud: "authenticated", role: "authenticated", email: "user@test.dev", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" });
  }
  const getUser = req.method === "GET" && url.pathname.match(/^\/auth\/v1\/admin\/users\/([0-9a-f-]+)$/);
  if (getUser) {
    if (tok !== "service-key") return send(res, 401, { msg: "not admin" });
    const r = await pool.query("select id, email from auth.users where id = $1", [getUser[1]]);
    if (!r.rows.length) return send(res, 404, { code: 404, msg: "User not found" });
    return send(res, 200, { id: r.rows[0].id, email: r.rows[0].email, aud: "authenticated" });
  }
  const delUser = req.method === "DELETE" && url.pathname.match(/^\/auth\/v1\/admin\/users\/([0-9a-f-]+)$/);
  if (delUser) {
    if (tok !== "service-key") return send(res, 401, { msg: "not admin" });
    if (ctl.failDeleteUser) return send(res, 500, { msg: "auth unavailable (simulated)" });
    await pool.query("delete from auth.users where id = $1", [delUser[1]]);
    return send(res, 200, {});
  }

  // ── REST RPC (실제 Postgres 권한으로 실행) ──
  const m = url.pathname.match(/^\/rest\/v1\/rpc\/([a-z0-9_]+)/);
  if (m) {
    if (ctl.failFinish && m[1] === "finish_ai_usage") return send(res, 503, { message: "service unavailable (simulated)" });
    ctl.rpcCalls[m[1]] = (ctl.rpcCalls[m[1]] ?? 0) + 1;
    // 실행 전 연결 끊김 (DB 에 아무것도 반영 안 됨). dropRpcTimes>0 이면 그 횟수만큼만
    // dropRpcSkip: 처음 N 번은 통과시키고 그다음부터 끊음 (예: '접수' 기록은 되고 '완료' 기록만 유실)
    if (ctl.dropRpc && ctl.dropRpc.split(",").includes(m[1]) && ctl.dropRpcSkip > 0) ctl.dropRpcSkip--;
    else if (ctl.dropRpc && ctl.dropRpc.split(",").includes(m[1])) { if (ctl.dropRpcTimes > 0 && --ctl.dropRpcTimes === 0) ctl.dropRpc = ""; req.socket.destroy(); return; }
    const args = body ? JSON.parse(body) : {};
    const names = Object.keys(args);
    const sql = `select public.${m[1]}(${names.map((n, i) => `${n} => $${i + 1}`).join(", ")}) as r`;
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query(tok === "service-key" ? "set local role service_role" : uid ? "set local role authenticated" : "set local role anon");
      await c.query("select set_config('request.jwt.claim.sub', $1, true)", [uid ?? ""]);
      const vals = names.map((n) => (args[n] !== null && typeof args[n] === "object" ? JSON.stringify(args[n]) : args[n]));
      const r = await c.query(sql, vals); // 집합 반환 함수도 select 목록에서 여러 행으로 나옴
      await c.query("commit");
      // 커밋 후 응답 유실 (DB 에는 반영됨, 호출한 쪽은 결과를 모름)
      if (ctl.dropAfterRpc && m[1] === ctl.dropAfterRpc) { if (ctl.dropAfterTimes > 0 && --ctl.dropAfterTimes === 0) ctl.dropAfterRpc = ""; req.socket.destroy(); return; }
      const rows = r.rows.map((row) => row.r);
      return send(res, 200, (await isSetof(m[1])) ? rows : rows[0]);
    } catch (e) { await c.query("rollback").catch(() => {}); return send(res, e.code === "42501" ? 401 : 400, { message: e.message, code: e.code }); }
    finally { c.release(); }
  }
  send(res, 404, { message: "not mocked: " + req.method + " " + req.url });
}).listen(4020, () => console.log("mock supabase :4020"));
