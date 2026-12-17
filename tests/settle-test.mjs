import { APP_DIR, SHOTS_DIR, SERVER_LOG, CERT, KEY, PG_DIR, fixture, sbServerEnv } from "./lib/paths.mjs";
import fs from "node:fs"; import pg from "pg";
const db = new pg.Pool({ host: "localhost", port: 54329, user: "postgres", password: "pw", database: "t" });
const BASE = "http://localhost:3000", SB = "http://localhost:4020";
const A = "11111111-1111-1111-1111-111111111111", B = "22222222-2222-2222-2222-222222222222", C = "33333333-3333-3333-3333-333333333333";
const person = "data:image/jpeg;base64," + fs.readFileSync(fixture("person.jpg")).toString("base64");
const garment = "data:image/webp;base64," + fs.readFileSync(fixture("garment.webp")).toString("base64");
const session = (tok) => "sb-localhost-auth-token=base64-" + Buffer.from(JSON.stringify({ access_token: tok, refresh_token: "r", token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: "x" } })).toString("base64url");
const mode = (m) => fetch("http://localhost:4010/__mode", { method: "POST", body: JSON.stringify({ mode: m }) });
const ctl = async (o) => (await fetch(SB + "/__ctl", { method: "POST", body: JSON.stringify(o ?? {}) })).json();
const last = async (uid) => (await db.query("select status, units, units_charged, unknown_units, settled_by, jsonb_array_length(jobs) jobs, left(error,40) err from ai_usage where user_id=$1 order by created_at desc limit 1", [uid])).rows[0];
async function call(tok, body) {
  const t0 = Date.now();
  // 0009 부터 실서비스 모드는 멱등 키 필수 → 매 요청 새 키
  const r = await fetch(BASE + "/api/fitting", { method: "POST", headers: { "content-type": "application/json", cookie: session(tok), "idempotency-key": "k" + Math.random().toString(36).slice(2) + Date.now().toString(36) }, body: JSON.stringify(body) });
  const text = await r.text(); if (text.includes("test-key") || text.includes("service-key") || /"token"/.test(text) || /usage_?id/i.test(text)) throw new Error("SECRET LEAK: " + text.slice(0, 120));
  const j = JSON.parse(text); delete j.image; return { s: r.status, ms: Date.now() - t0, ...j };
}
const out = []; const T = (name, pass, detail) => out.push(`${pass ? "PASS" : "FAIL"} | ${name} | ${JSON.stringify(detail)}`);
const g = (cat) => ({ image: garment, category: cat, photoType: "flat-lay" });

// ── 1. 스트리밍 다운로드 ──
await mode("ok");
let r = await call("tokA", { modelImage: `${SB}/storage/v1/object/sign/user-photos/${A}/ok.jpg?token=x`, garments: [g("tops")] });
T("Storage 정상 이미지(스트리밍) 사용", r.s === 200, { s: r.s, msg: r.message });
r = await call("tokA", { modelImage: `${SB}/storage/v1/object/sign/user-photos/${A}/huge.jpg?token=x`, garments: [g("tops")] });
await new Promise((x) => setTimeout(x, 300)); let c = await ctl();
T("길이 정보 없는 60MB 이미지 → 4MB 넘는 순간 중단 (보낸 쪽은 TCP 버퍼만큼 더 밀어넣을 수 있음)", r.s === 422 && c.bytesSent < 16 * 1024 * 1024 && c.aborted, { s: r.s, msg: r.message, serverSentMB: (c.bytesSent / 1048576).toFixed(2), aborted: c.aborted, ms: r.ms });
r = await call("tokA", { modelImage: `${SB}/storage/v1/object/sign/user-photos/${A}/declared-huge.jpg?token=x`, garments: [g("tops")] });
T("Content-Length 50MB 선언 → 본문 받기 전 거부", r.s === 422, { s: r.s, ms: r.ms });
r = await call("tokA", { modelImage: `${SB}/storage/v1/object/sign/user-photos/${A}/%2E%2E/${B}/ok.jpg?token=x`, garments: [g("tops")] });
T("인코딩된 ../ 경로 거부", r.s === 422, { s: r.s, msg: r.message });

// ── 2. 정산 ──
await mode("fail2");
r = await call("tokA", { modelImage: person, garments: [g("bottoms"), g("tops")] });
let row = await last(A);
T("2벌 중 2번째 실패 → 부분 결과 + 1회만 차감", r.s === 200 && r.partial && r.applied === 1 && r.used === 1 && row.status === "partial" && row.units_charged === 1, { r: { s: r.s, partial: r.partial, applied: r.applied, used: r.used, msg: r.message }, row });
await mode("fail1");
r = await call("tokA", { modelImage: person, garments: [g("bottoms"), g("tops")] });
row = await last(A);
T("1번째부터 실패 → 차감 0, 이후 옷은 호출 안 함", r.s === 502 && r.used === 0 && row.status === "failed" && row.units_charged === 0 && row.jobs === 1, { r: { s: r.s, used: r.used, msg: r.message }, row, fashnCalls: (await (await fetch("http://localhost:4010/__log")).json()).length });
await mode("timeout2");
r = await call("tokA", { modelImage: person, garments: [g("bottoms"), g("tops")] });
row = await last(A);
T("2번째 시간 초과 → 부분 결과, 결과 모름 1회 포함 2회 반영, 관리자 확인 대상", r.s === 200 && r.partial && r.unknownCharge === 1 && row.status === "unsettled" && row.units_charged === 1 && row.unknown_units === 1, { r: { s: r.s, applied: r.applied, used: r.used, msg: r.message }, row });
await mode("output1");
r = await call("tokA", { modelImage: person, garments: [g("tops")] });
row = await last(A);
T("생성 완료 후 결과 다운로드 실패 → 비용 발생으로 1회 차감", r.s === 502 && r.used === 1 && row.units_charged === 1, { r: { s: r.s, used: r.used, msg: r.message }, row });
const q = await (await fetch(BASE + "/api/fitting", { headers: { cookie: session("tokA") } })).json();
T("A 남은 횟수 = 10 - (정상1 + 부분1 + 실패0 + 확인중2 + 다운로드실패1) = 5, 확인 중 1건", q.quota.daily_remaining === 5 && q.quota.under_review === 1, q.quota);

// ── 3. 실패 반복 제한 (B, 하루 실패 2회) ──
await db.query("update app_limits set per_user_daily_failed = 2"); // 테스트 조건을 명시적으로 설정 (예전엔 SQL 테스트가 남긴 값에 의존)
await mode("failall");
const b1 = await call("tokB", { modelImage: person, garments: [g("tops")] });
const b2 = await call("tokB", { modelImage: person, garments: [g("tops")] });
const b3 = await call("tokB", { modelImage: person, garments: [g("tops")] });
T("무료 실패 2회 후 3번째 차단", b1.s === 502 && b2.s === 502 && b3.s === 429 && b3.code === "QUOTA_TOO_MANY_FAILURES", [b1.s, b2.s, b3.s, b3.code]);

// ── 4. 정산 기록 실패 → 복구 ──
await mode("ok"); await ctl({ failFinish: true });
r = await call("tokC", { modelImage: person, garments: [g("tops")] });
row = await last(C);
T("정산 DB 기록 실패해도 사용자는 결과 받음, 단계 기록은 남음", r.s === 200 && row.status === "pending" && row.jobs === 1, { s: r.s, row });
await ctl({ failFinish: false });
await db.query("update ai_usage set created_at = now() - interval '6 minutes' where user_id=$1 and status='pending'", [C]);
r = await call("tokC", { modelImage: person, garments: [g("tops")] });
const rows = (await db.query("select status, units_charged, unknown_units, settled_by from ai_usage where user_id=$1 order by created_at", [C])).rows;
T("5분 뒤 다음 요청 때 'unsettled'(환불 없음, 완료 1회 기록)로 전환, 새 요청은 정상", r.s === 200 && rows[0].status === "unsettled" && rows[0].units_charged === 1 && rows[0].settled_by === "stale" && rows[1].status === "succeeded", rows);
const logTxt = fs.readFileSync(SERVER_LOG, "utf8");
T("서버 로그에 AI_SETTLEMENT_FAILED 기록(작업 ID 포함), 키 미노출", /AI_SETTLEMENT_FAILED.*job\d/.test(logTxt) && !logTxt.includes("test-key"), logTxt.split("\n").filter((l) => l.includes("SETTLEMENT")).map((l) => l.slice(0, 160)));
console.log(out.join("\n"));
await db.end();
