// 가짜 FASHN 서버 (테스트 전용) — 실제 API 와 같은 형태
// mode (작업 상태를 조회하는 '그 순간'의 모드로 응답):
//   ok | fail1 | fail2 | failall | timeout2(2번째 처리 중 고정) | output1(결과 주소 접속 불가) | credits
//   empty1(완료인데 결과 비어 있음) | flaky(결과 https 주소, 첫 다운로드 실패 후 성공) | gone(결과 https 404)
//   garbage-run(200 + HTML) | run-5xx | run-400 | status-garbage | status-weird | network-run(연결 끊음)
//   SSRF·결과 검증용 결과 주소: out-http | out-private | out-ipv6 | out-evil | out-userinfo | out-redirect | out-spoof | out-big | out-slow
//                               | b64-bad | b64-mismatch | out-ok(허용 호스트의 정상 https 결과)
import { fixture, KEY, CERT } from "./lib/paths.mjs";
import http from "node:http"; import https from "node:https"; import fs from "node:fs";
let mode = "ok"; let n = 0; const jobs = new Map(); const log = []; const dl = { hits: 0 };
const PERSON = fs.readFileSync(fixture("person.jpg"));
const send = (res, code, obj, headers = {}) => { res.writeHead(code, { "content-type": "application/json", ...headers }); res.end(JSON.stringify(obj)); };
http.createServer(async (req, res) => {
  let body = ""; for await (const c of req) body += c;
  if (req.url === "/__mode") { const j = JSON.parse(body); mode = j.mode; if (j.reset !== false) { n = 0; log.length = 0; dl.hits = 0; dl.urls = []; } return send(res, 200, { mode }); }
  if (req.url === "/__log") return send(res, 200, { log, dl });
  if (req.headers.authorization !== "Bearer test-key") return send(res, 401, { error: "Unauthorized" });
  if (req.url === "/v1/run" && req.method === "POST") {
    const j = JSON.parse(body); n++;
    if (mode === "credits") return send(res, 402, { error: "Insufficient credits" });
    if (mode === "failall-net") { req.socket.destroy(); return; }
    if (mode === "network-run") { req.socket.destroy(); return; }
    if (mode === "garbage-run") { res.writeHead(200, { "content-type": "text/html" }); return res.end("<html>gateway</html>"); }
    if (mode === "run-5xx") return send(res, 502, { error: "bad gateway" });
    if (mode === "run-400") return send(res, 400, { error: { name: "InputValidationError", message: "bad" } });
    const id = `job${n}-` + Math.random().toString(36).slice(2, 6); jobs.set(id, { j, polls: 0, idx: n });
    log.push({ id, category: j.inputs.category });
    return send(res, 200, { id, error: null });
  }
  const m = req.url.match(/^\/v1\/status\/(.+)$/);
  if (m) {
    const job = jobs.get(m[1]); if (!job) return send(res, 404, { error: "not found" });
    job.polls++;
    if (mode === "status-garbage") { res.writeHead(200, { "content-type": "text/plain" }); return res.end("oops"); }
    if (mode === "status-weird") return send(res, 200, { status: "exploded" });
    if (job.polls < 2 && mode !== "ok-fast") return send(res, 200, { status: "processing" });
    const fail = { status: "failed", error: { name: "PoseError", message: "no pose" } };
    if (mode === "failall") return send(res, 200, fail);
    if (mode === "fail1" && job.idx === 1) return send(res, 200, fail);
    if (mode === "fail2" && job.idx === 2) return send(res, 200, fail);
    if (mode === "timeout2" && job.idx === 2) return send(res, 200, { status: "processing" });
    if (mode === "output1" && job.idx === 1) return send(res, 200, { status: "completed", output: ["https://127.0.0.1:9/never.jpg"] }, { "x-fashn-credits-used": "1" });
    if (mode === "empty1" && job.idx === 1) return send(res, 200, { status: "completed", output: [] }, { "x-fashn-credits-used": "1" });
    if (mode === "flaky") return send(res, 200, { status: "completed", output: [`https://localhost:4011/out/${m[1]}.jpg`] }, { "x-fashn-credits-used": "1" });
    if (mode === "gone") return send(res, 200, { status: "completed", output: [`https://localhost:4011/gone/${m[1]}.jpg`] }, { "x-fashn-credits-used": "1" });
    const outs = {
      "out-http": "http://localhost:4011/ok/x.jpg", "out-private": "https://169.254.169.254/latest/meta-data", "out-ipv6": "https://[::1]:4011/ok/x.jpg",
      "out-evil": "https://evil.example/x.jpg", "out-userinfo": "https://localhost:4011@evil.example/x.jpg", "out-redirect": `https://localhost:4011/redirect/${m[1]}`,
      "out-spoof": "https://localhost:4011/spoof", "out-big": "https://localhost:4011/big", "out-slow": "https://localhost:4011/slow",
      "out-ok": `https://localhost:4011/ok/${m[1]}.jpg`, "b64-bad": "data:image/jpeg;base64,@@@not-base64@@@",
      "b64-mismatch": "data:image/png;base64," + PERSON.toString("base64"),
    };
    if (outs[mode]) return send(res, 200, { status: "completed", output: [outs[mode]] }, { "x-fashn-credits-used": "1" });
    const b64 = job.j.inputs.model_image.split(",")[1];
    return send(res, 200, { status: "completed", output: [b64] }, { "x-fashn-credits-used": "1" });
  }
  send(res, 404, {});
}).listen(4010, () => console.log("mock fashn :4010"));

// 결과 이미지 https 서버: /out/* 은 첫 요청 실패 후 성공, /gone/* 은 항상 404
const seen = new Set();
https.createServer({ key: fs.readFileSync(KEY), cert: fs.readFileSync(CERT) }, (req, res) => {
  dl.hits++; (dl.urls ??= []).push(req.url);
  if (req.url.startsWith("/ok/")) { res.writeHead(200, { "content-type": "image/jpeg" }); return res.end(PERSON); }
  if (req.url.startsWith("/redirect/")) { res.writeHead(302, { location: "https://localhost:4011/ok/redirected.jpg" }); return res.end(); }
  if (req.url === "/spoof") { res.writeHead(200, { "content-type": "image/png" }); return res.end(PERSON); }
  if (req.url === "/big") { res.writeHead(200, { "content-type": "image/jpeg" }); const c = Buffer.alloc(256 * 1024, 1); let k = 0; const pump = () => { while (k++ < 120) if (!res.write(c)) return res.once("drain", pump); res.end(); }; res.on("close", () => { k = 1e9; }); return pump(); }
  if (req.url === "/slow") return; // 응답 없음
  if (req.url.startsWith("/gone/")) { res.writeHead(404); return res.end(); }
  if (!seen.has(req.url)) { seen.add(req.url); res.writeHead(503); return res.end("busy"); }
  res.writeHead(200, { "content-type": "image/jpeg" }); res.end(PERSON);
}).listen(4011, () => console.log("mock output https :4011"));
