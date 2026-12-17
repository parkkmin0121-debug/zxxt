// 보안 단위 테스트 — 외부 이미지 다운로드(SSRF), 이미지 검증, IP 제한
// 실제 서버 코드(src/lib/server/*.ts)를 그대로 불러와 검사. 실제 API 키·사용자 데이터 없음, 외부 네트워크 접속 없음
// (로컬 https 서버 + 가짜 DNS 응답만 사용). 실행: npm run test:unit
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import https from "node:https"; import fs from "node:fs"; import path from "node:path";
import { pathToFileURL } from "node:url";
import { APP_DIR, CERT, KEY, fixture } from "../lib/paths.mjs";

process.env.ZXXT_APP_DIR = APP_DIR;
delete process.env.VERCEL; delete process.env.FASHN_OUTPUT_HOSTS; delete process.env.FASHN_OUTPUT_ALLOW_LOOPBACK_FOR_TESTS;
const mod = (p, q = "") => import(pathToFileURL(path.join(APP_DIR, "src", p)).href + q);
const sf = await mod("lib/server/safe-fetch.ts");
const ic = await mod("lib/server/image-check.ts");
const fa = await mod("lib/server/fashn.ts");

const JPEG = fs.readFileSync(fixture("person.jpg"));
const PNG = fs.readFileSync(fixture("person.png"));
const WEBP = fs.readFileSync(fixture("garment.webp"));
const b64 = (b) => b.toString("base64");

/* ── 로컬 https 테스트 서버 (인증서: certs/, CN=localhost) ── */
let server, PORT; const hits = []; let bigSent = 0;
before(async () => {
  server = https.createServer({ key: fs.readFileSync(KEY), cert: fs.readFileSync(CERT) }, (req, res) => {
    hits.push(req.url);
    if (req.url === "/ok.jpg") { res.writeHead(200, { "content-type": "image/jpeg" }); return res.end(JPEG); }
    if (req.url === "/ok.png") { res.writeHead(200, { "content-type": "image/png" }); return res.end(PNG); }
    if (req.url === "/redirect") { res.writeHead(302, { location: `https://localhost:${PORT}/ok.jpg` }); return res.end(); }
    if (req.url === "/redirect-internal") { res.writeHead(301, { location: "http://169.254.169.254/latest/meta-data" }); return res.end(); }
    if (req.url === "/big-declared") { res.writeHead(200, { "content-type": "image/jpeg", "content-length": String(50 * 1024 * 1024) }); return res.end(); }
    if (req.url === "/big-stream") { // 크기 정보 없이 계속 보냄 → 받는 쪽이 한도에서 끊어야 함
      res.writeHead(200, { "content-type": "image/jpeg" });
      const chunk = Buffer.alloc(64 * 1024, 1); let n = 0;
      const pump = () => { while (n < 400) { n++; bigSent += chunk.length; if (!res.write(chunk)) return res.once("drain", pump); } res.end(); };
      res.on("close", () => { n = 1e9; });
      return pump();
    }
    if (req.url === "/spoof-png") { res.writeHead(200, { "content-type": "image/png" }); return res.end(JPEG); } // 형식 위장
    if (req.url === "/html") { res.writeHead(200, { "content-type": "text/html" }); return res.end(JPEG); }
    if (req.url === "/garbage") { res.writeHead(200, { "content-type": "image/jpeg" }); return res.end(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(5000, 7)])); }
    if (req.url === "/slow") return; // 응답 안 함 → 시간 초과
    if (req.url === "/404") { res.writeHead(404); return res.end(); }
    res.writeHead(500); res.end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  PORT = server.address().port;
});
after(() => server.close());

const loopEnv = () => ({ FASHN_OUTPUT_HOSTS: `localhost:${PORT}`, FASHN_OUTPUT_ALLOW_LOOPBACK_FOR_TESTS: "1" });
const local = async () => [{ address: "127.0.0.1", family: 4 }];
const dl = (url, extra = {}) => sf.safeDownload(url, { maxBytes: 15 * 1024 * 1024, deadline: Date.now() + 3000, env: loopEnv(), resolver: local, ...extra });
const rejectsWith = (p, cls, reason) => assert.rejects(p, (e) => e instanceof cls && (!reason || e.reason === reason));

describe("외부 이미지 다운로드 (SSRF)", () => {
  test("허용된 HTTPS 호스트 → 내려받음", async () => {
    const r = await dl(`https://localhost:${PORT}/ok.jpg`);
    assert.equal(r.buf.length, JPEG.length);
    assert.match(r.contentType, /image\/jpeg/);
  });
  test("기본 허용 목록은 FASHN 문서의 결과 도메인 2개뿐", () => {
    assert.deepEqual(sf.outputAllowlist({}).map((e) => `${e.host}:${e.port}`), ["cdn.fashn.ai:443", "media.fashn.ai:443"]);
    assert.throws(() => sf.outputAllowlist({ FASHN_OUTPUT_HOSTS: "bad host!" }), sf.UnsafeUrlError);
  });
  test("허용되지 않은 도메인 거부 (DNS 조회 전에)", async () => {
    let called = 0;
    await rejectsWith(sf.safeDownload("https://evil.example/x.jpg", { maxBytes: 1e6, deadline: Date.now() + 1000, env: {}, resolver: async () => { called++; return []; } }), sf.UnsafeUrlError, "host");
    assert.equal(called, 0);
  });
  test("HTTP 주소 거부", () => {
    assert.throws(() => sf.checkOutputUrl("http://cdn.fashn.ai/x.jpg", {}), (e) => e.reason === "scheme");
  });
  test("localhost 거부 (테스트 전용 허용 플래그가 없으면 허용 목록에 있어도 차단)", async () => {
    await rejectsWith(sf.safeDownload(`https://localhost:${PORT}/ok.jpg`, { maxBytes: 1e6, deadline: Date.now() + 1000, env: { FASHN_OUTPUT_HOSTS: `localhost:${PORT}` }, resolver: local }), sf.UnsafeUrlError, "private_ip");
  });
  test("테스트 전용 루프백 허용은 Vercel 에서 무시됨", () => {
    assert.equal(sf.loopbackAllowedForTests({ FASHN_OUTPUT_ALLOW_LOOPBACK_FOR_TESTS: "1", VERCEL: "1" }), false);
  });
  test("사설·예약 IP 숫자 주소 거부", () => {
    for (const u of ["https://10.0.0.5/x", "https://192.168.1.1/x", "https://172.16.0.1/x", "https://169.254.169.254/latest/meta-data", "https://127.0.0.1/x", "https://0.0.0.0/x", "https://100.64.0.1/x"]) {
      assert.throws(() => sf.checkOutputUrl(u, { FASHN_OUTPUT_HOSTS: "cdn.fashn.ai" }), (e) => e.reason === "ip_literal", u);
    }
  });
  test("IPv6 내부 주소 거부 (숫자 주소 + DNS 응답)", async () => {
    for (const u of ["https://[::1]/x", "https://[fd00::1]/x", "https://[fe80::1]/x", "https://[::ffff:127.0.0.1]/x"]) {
      assert.throws(() => sf.checkOutputUrl(u, {}), (e) => e instanceof sf.UnsafeUrlError, u);
    }
    for (const a of ["::1", "fe80::1", "fd12:3456::1", "::ffff:10.0.0.1", "::ffff:7f00:1", "64:ff9b::a00:1", "ff02::1", "::", "2001:db8::1"]) {
      await rejectsWith(sf.resolveSafe("cdn.fashn.ai", async () => [{ address: a, family: 6 }], {}), sf.UnsafeUrlError, "private_ip");
    }
    assert.equal(sf.isPublicIp("2606:4700::1111"), true);
    assert.equal(sf.isPublicIp("93.184.216.34"), true);
  });
  test("공인 IP 로만 풀리는 허용 호스트는 통과 (IPv4·IPv6)", async () => {
    assert.equal((await sf.resolveSafe("cdn.fashn.ai", async () => [{ address: "104.18.20.1", family: 4 }], {})).address, "104.18.20.1");
    assert.equal((await sf.resolveSafe("cdn.fashn.ai", async () => [{ address: "2606:4700::6812:1401", family: 6 }], {})).family, 6);
  });
  test("DNS 응답 중 하나라도 내부 주소면 거부 (섞어서 우회 방지)", async () => {
    await rejectsWith(sf.resolveSafe("cdn.fashn.ai", async () => [{ address: "93.184.216.34", family: 4 }, { address: "10.1.2.3", family: 4 }], {}), sf.UnsafeUrlError, "private_ip");
  });
  test("DNS rebinding: 검사한 IP 로 고정 연결 (연결 시 DNS 를 다시 묻지 않음)", async () => {
    let calls = 0;
    const flip = async () => { calls++; return calls === 1 ? [{ address: "127.0.0.1", family: 4 }] : [{ address: "10.9.9.9", family: 4 }]; };
    const r = await dl(`https://localhost:${PORT}/ok.jpg`, { resolver: flip });
    assert.equal(r.buf.length, JPEG.length);
    assert.equal(calls, 1, "DNS 는 검사 때 한 번만 조회");
  });
  test("주소 파싱·인코딩 우회 시도 거부", () => {
    const env = { FASHN_OUTPUT_HOSTS: "cdn.fashn.ai" };
    const bad = [
      "https://cdn.fashn.ai@evil.com/x", "https://user:pw@cdn.fashn.ai/x", "https://cdn.fashn.ai.evil.com/x", "https://evil.com#@cdn.fashn.ai",
      "https://evil.com\\@cdn.fashn.ai/x", "https:\\\\cdn.fashn.ai\\x", " https://cdn.fashn.ai/x", "https://cdn.fashn.ai/x\n", "https://cdn.fashn.ai:8443/x",
      "https://2130706433/x", "https://0x7f000001/x", "https://0177.0.0.1/x", "javascript:alert(1)", "file:///etc/passwd", "https://cdn.fashn.ai%2eevil.com/x",
      "//cdn.fashn.ai/x", "https://xn--cdn-fashn-ai.evil/x", "a".repeat(3000),
    ];
    for (const u of bad) assert.throws(() => sf.checkOutputUrl(u, env), (e) => e instanceof sf.UnsafeUrlError, JSON.stringify(u));
    // 정상 표기 변형은 허용 (대소문자, 끝의 점)
    assert.equal(sf.checkOutputUrl("https://CDN.FASHN.AI/x.jpg", env).host, "cdn.fashn.ai");
    assert.equal(sf.checkOutputUrl("https://cdn.fashn.ai./x.jpg", env).host, "cdn.fashn.ai");
  });
  test("리다이렉트 응답은 따라가지 않음", async () => {
    const before = hits.length;
    await rejectsWith(dl(`https://localhost:${PORT}/redirect`), sf.DownloadError, "redirect");
    await rejectsWith(dl(`https://localhost:${PORT}/redirect-internal`), sf.DownloadError, "redirect");
    assert.deepEqual(hits.slice(before), ["/redirect", "/redirect-internal"], "리다이렉트 대상은 요청하지 않음");
  });
  test("과도하게 큰 응답: 선언 크기 초과 → 본문 받기 전 거부", async () => {
    await rejectsWith(dl(`https://localhost:${PORT}/big-declared`), sf.DownloadError, "too_large");
  });
  test("과도하게 큰 응답: 크기 정보 없이 스트리밍 → 한도에서 즉시 끊음", async () => {
    bigSent = 0;
    await rejectsWith(dl(`https://localhost:${PORT}/big-stream`, { maxBytes: 1024 * 1024 }), sf.DownloadError, "too_large");
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(bigSent < 8 * 1024 * 1024, `서버가 보낸 양 ${bigSent} (전체 25MB 중 일부만)`);
  });
  test("다운로드 시간 초과", async () => {
    const t0 = Date.now();
    await rejectsWith(dl(`https://localhost:${PORT}/slow`, { deadline: Date.now() + 500 }), sf.DownloadError, "timeout");
    assert.ok(Date.now() - t0 < 2000);
  });
  test("마감이 이미 지났으면 연결하지 않음", async () => {
    await rejectsWith(dl(`https://localhost:${PORT}/ok.jpg`, { deadline: Date.now() - 1 }), sf.DownloadError, "timeout");
  });
});

describe("FASHN 결과 처리 (toDataUrl)", () => {
  before(() => Object.assign(process.env, loopEnv()));
  after(() => { delete process.env.FASHN_OUTPUT_HOSTS; delete process.env.FASHN_OUTPUT_ALLOW_LOOPBACK_FOR_TESTS; });
  const fails = (out, extra) => assert.rejects(fa.toDataUrl(out, "job-1", { deadline: Date.now() + 3000, tries: 1, ...extra }), (e) => e instanceof fa.FashnError && e.code === "OUTPUT" && e.charge === "yes");
  test("허용 호스트의 정상 결과 → 검증된 data URL", async () => {
    const r = await fa.toDataUrl(`https://localhost:${PORT}/ok.png`, "job-1", { deadline: Date.now() + 3000 });
    assert.ok(r.startsWith("data:image/png;base64,"));
  });
  test("Content-Type 위조 (image/png 라고 하고 JPEG) → 거부, 비용은 '발생'으로 분류", () => fails(`https://localhost:${PORT}/spoof-png`));
  test("이미지가 아닌 Content-Type (text/html) → 거부", () => fails(`https://localhost:${PORT}/html`));
  test("잘못된 이미지 파일 (헤더만 JPEG) → 거부", () => fails(`https://localhost:${PORT}/garbage`));
  test("http·내부·허용 안 된 결과 주소 → 거부 (다시 시도하지 않음)", async () => {
    await fails("http://localhost/x.jpg"); await fails("https://169.254.169.254/x"); await fails("https://evil.example/x.jpg");
  });
  test("리다이렉트 결과 주소 → 거부", () => fails(`https://localhost:${PORT}/redirect`));
  test("data URL 결과도 실제로 해독해 검증 (선언 형식 불일치·잘못된 Base64·빈 값)", async () => {
    await fails(`data:image/png;base64,${b64(JPEG)}`);
    await fails("data:image/jpeg;base64,@@@@");
    await fails("data:image/jpeg;base64,");
    await fails("data:image/gif;base64,R0lGODlhAQABAAAAACw=");
    const ok = await fa.toDataUrl(`data:image/jpg;base64,${b64(JPEG)}`, "job-1");
    assert.ok(ok.startsWith("data:image/jpeg;base64,"), "FASHN 의 image/jpg 표기는 jpeg 로 정규화");
  });
  test("만료된 Base64 표시(<base64>_expired) → 결과 오류", () => fails("<base64>_expired"));
});

describe("이미지 데이터 검증", () => {
  test("잘못된 Base64 거부 (문자·길이·패딩·비정상 표기·공백)", () => {
    for (const s of ["@@@@", "abc", "QQ=a", "QR==", "QQ==QQ==", "QU JD", "Q\nUJD", "===="]) {
      assert.throws(() => ic.decodeBase64Strict(s, 1e6, "t"), ic.ImageError, JSON.stringify(s));
    }
    assert.equal(ic.decodeBase64Strict("QUJD", 1e6, "t").toString(), "ABC");
  });
  test("해독 전에 크기 초과를 막음 (메모리 보호)", () => {
    const huge = "A".repeat(8 * 1024 * 1024); // 해독하면 6MB
    assert.throws(() => ic.decodeBase64Strict(huge, 4 * 1024 * 1024, "t"), /너무 큽니다/);
    assert.throws(() => ic.parseDataUrl("data:image/jpeg;base64," + "A".repeat(30 * 1024 * 1024), 15 * 1024 * 1024, "t"), /너무 큽니다/);
  });
  test("허용 형식은 JPEG·PNG·WEBP 만", () => {
    assert.equal(ic.validateImageBuffer(JPEG, "t").mime, "image/jpeg");
    assert.equal(ic.validateImageBuffer(PNG, "t").mime, "image/png");
    assert.throws(() => ic.parseDataUrl("data:image/gif;base64,R0lGODlh", 1e6, "t"), ic.ImageError);
    assert.throws(() => ic.parseDataUrl("data:image/svg+xml;base64,PHN2Zz4=", 1e6, "t"), ic.ImageError);
    assert.throws(() => ic.validateImageBuffer(Buffer.from("GIF89a" + "x".repeat(100)), "t"), ic.ImageError);
  });
  test("선언 형식과 실제 파일(매직 바이트)이 다르면 거부", async () => {
    await assert.rejects(ic.normalizeImageInput(`data:image/png;base64,${b64(JPEG)}`, "t"), /형식 정보가 실제 파일과 다릅니다/);
    assert.ok((await ic.normalizeImageInput(`data:image/jpeg;base64,${b64(JPEG)}`, "t")).startsWith("data:image/jpeg;base64,"));
    assert.ok((await ic.normalizeImageInput(`data:image/webp;base64,${b64(WEBP)}`, "t")).startsWith("data:image/webp;base64,"));
  });
  test("손상된 파일 거부 (잘린 JPEG·IEND 없는 PNG·길이가 안 맞는 WEBP)", () => {
    assert.throws(() => ic.validateImageBuffer(JPEG.subarray(0, JPEG.length - 500), "t"), /손상/);
    assert.throws(() => ic.validateImageBuffer(PNG.subarray(0, PNG.length - 12), "t"), /손상/);
    assert.throws(() => ic.validateImageBuffer(WEBP.subarray(0, WEBP.length - 40), "t"), /손상/);
  });
  test("빈 파일·비정상 해상도 거부", () => {
    assert.throws(() => ic.validateImageBuffer(Buffer.alloc(0), "t"), /비어/);
    assert.throws(() => ic.validateImageBuffer(fs.readFileSync(fixture("tiny.png")), "t"), /해상도가 너무 낮/);
    const bomb = Buffer.from(PNG); bomb.writeUInt32BE(100000, 16); bomb.writeUInt32BE(100000, 20); // 헤더만 거대한 해상도
    assert.throws(() => ic.validateImageBuffer(bomb, "t"), /해상도가 너무 큽/);
    assert.throws(() => ic.validateOutputBuffer(bomb, "t"), /해상도가 너무 큽|픽셀/);
  });
  test("입력 4MB · 결과 15MB 기준이 따로 적용됨", () => {
    // 주석(COM) 덩어리로 5MB 로 키운 '구조상 올바른' JPEG
    const parts = [JPEG.subarray(0, 2)]; let size = 2;
    while (size < 5 * 1024 * 1024) { const n = 65000; const seg = Buffer.alloc(n + 2); seg[0] = 0xff; seg[1] = 0xfe; seg.writeUInt16BE(n, 2); parts.push(seg); size += seg.length; }
    parts.push(JPEG.subarray(2)); const big = Buffer.concat(parts);
    assert.throws(() => ic.validateImageBuffer(big, "t"), /최대 4MB/);
    assert.equal(ic.validateOutputBuffer(big, "t").mime, "image/jpeg");
    assert.throws(() => ic.validateOutputBuffer(Buffer.concat([big, big, big]), "t"), /최대 15MB/);
  });
});

describe("IP 기반 데모 제한", () => {
  const req = (h) => new Request("http://x/api/fitting", { headers: h });
  let g;
  before(async () => { g = await mod("lib/server/ai-guard.ts", "?unit=1"); });
  test("기본(Vercel 아님): 위조 가능한 헤더를 믿지 않음 → 확인 불가(unknown)", () => {
    assert.equal(g.clientIp(req({ "x-forwarded-for": "1.2.3.4" }), {}), g.UNKNOWN_IP);
    assert.equal(g.clientIp(req({ "x-real-ip": "1.2.3.4" }), {}), g.UNKNOWN_IP);
  });
  test("Vercel: Vercel 이 덮어쓴 x-forwarded-for 사용, 이상한 값은 unknown", () => {
    assert.equal(g.clientIp(req({ "x-forwarded-for": "203.0.113.7" }), { VERCEL: "1" }), "203.0.113.7");
    assert.equal(g.clientIp(req({ "x-forwarded-for": "not-an-ip" }), { VERCEL: "1" }), g.UNKNOWN_IP);
    assert.equal(g.clientIp(req({}), { VERCEL: "1" }), g.UNKNOWN_IP);
  });
  test("직접 지정한 프록시 헤더만 신뢰, 여러 값(쉼표)은 위조 가능성 → unknown", () => {
    const env = { TRUSTED_PROXY: "header", TRUSTED_IP_HEADER: "x-real-ip" };
    assert.equal(g.clientIp(req({ "x-real-ip": "198.51.100.9", "x-forwarded-for": "1.1.1.1" }), env), "198.51.100.9");
    assert.equal(g.clientIp(req({ "x-real-ip": "1.1.1.1, 198.51.100.9" }), env), g.UNKNOWN_IP);
    assert.equal(g.clientIp(req({ "x-real-ip": "1.1.1.1" }), { TRUSTED_PROXY: "header" }), g.UNKNOWN_IP, "헤더 이름이 없으면 불신");
    assert.equal(g.clientIp(req({ "x-forwarded-for": "1.1.1.1" }), { TRUSTED_PROXY: "none", VERCEL: "1" }), g.UNKNOWN_IP);
  });
  test("빈 설정값은 '설정 안 함'으로 취급 (.env 에 빈 줄로 남아도 안전한 기본값)", () => {
    assert.equal(g.clientIp(req({ "x-forwarded-for": "203.0.113.8" }), { TRUSTED_PROXY: "", VERCEL: "1" }), "203.0.113.8");
    assert.equal(g.clientIp(req({ "x-forwarded-for": "203.0.113.8" }), { TRUSTED_PROXY: " " }), g.UNKNOWN_IP);
    assert.equal(sf.outputAllowlist({ FASHN_OUTPUT_HOSTS: "" }).length, 2);
  });
  test("IPv6 는 /64 단위로 묶음 (주소를 바꿔 가며 우회 방지)", () => {
    const env = { VERCEL: "1" };
    const a = g.clientIp(req({ "x-forwarded-for": "2001:470:1:2::1" }), env), b = g.clientIp(req({ "x-forwarded-for": "2001:470:1:2:ffff::9" }), env);
    assert.equal(a, b);
    assert.equal(g.clientIp(req({ "x-forwarded-for": "::ffff:203.0.113.5" }), env), "203.0.113.5");
  });
  test("위조 헤더를 바꿔 가며 보내도 unknown 한 묶음으로 같이 제한", async () => {
    const m = await mod("lib/server/ai-guard.ts", "?unit=spoof");
    process.env.DEMO_AI_PER_IP_DAILY = "3"; process.env.DEMO_AI_UNKNOWN_IP_DAILY = ""; process.env.DEMO_AI_DAILY_LIMIT = "100"; // 빈 값 = 기본(IP 당 한도와 같음)
    const results = [];
    for (let i = 0; i < 5; i++) {
      const ip = m.clientIp(req({ "x-forwarded-for": `9.9.9.${i}` }), {});
      const r = m.demoAcquire(ip, 1); results.push(r.ok); if (r.ok) m.demoRelease(ip, 1, 1);
    }
    assert.deepEqual(results, [true, true, true, false, false]);
  });
  test("같은 IP 반복 요청 → 하루 한도에서 차단, 진행 중 동시 요청도 차단", async () => {
    const m = await mod("lib/server/ai-guard.ts", "?unit=same");
    process.env.DEMO_AI_PER_IP_DAILY = "2";
    assert.equal(m.demoAcquire("198.51.100.1", 1).ok, true);
    assert.equal(m.demoAcquire("198.51.100.1", 1).ok, false, "진행 중에는 같은 IP 추가 요청 불가");
    m.demoRelease("198.51.100.1", 1, 1);
    assert.equal(m.demoAcquire("198.51.100.1", 1).ok, true); m.demoRelease("198.51.100.1", 1, 1);
    assert.equal(m.demoAcquire("198.51.100.1", 1).ok, false, "하루 2회 초과");
    assert.equal(m.demoAcquire("198.51.100.2", 1).ok, true, "다른 IP 는 별도");
  });
  test("다중 인스턴스: 메모리 제한은 인스턴스마다 따로 → Vercel 에서는 운영자 동의 없이는 데모 AI 차단", async () => {
    process.env.DEMO_AI_PER_IP_DAILY = "1";
    const i1 = await mod("lib/server/ai-guard.ts", "?unit=inst1"), i2 = await mod("lib/server/ai-guard.ts", "?unit=inst2");
    assert.equal(i1.demoAcquire("198.51.100.50", 1).ok, true); i1.demoRelease("198.51.100.50", 1, 1);
    assert.equal(i1.demoAcquire("198.51.100.50", 1).ok, false);
    assert.equal(i2.demoAcquire("198.51.100.50", 1).ok, true, "다른 인스턴스는 처음부터 다시 셈 (알려진 한계)");
    const keep = { ...process.env };
    try {
      Object.assign(process.env, { FASHN_API_KEY: "unit-fake", DEMO_AI_ENABLED: "true", VERCEL: "1" });
      delete process.env.DEMO_AI_ACCEPT_PER_INSTANCE_LIMITS;
      assert.equal(i1.aiAvailability().reason, "demo_instance_limits");
      process.env.DEMO_AI_ACCEPT_PER_INSTANCE_LIMITS = "true";
      assert.equal(i1.aiAvailability().available, true);
      delete process.env.VERCEL; delete process.env.DEMO_AI_ACCEPT_PER_INSTANCE_LIMITS;
      assert.equal(i1.aiAvailability().available, true, "단일 서버(비서버리스)는 기존대로");
    } finally { for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k]; Object.assign(process.env, keep); }
  });
});
