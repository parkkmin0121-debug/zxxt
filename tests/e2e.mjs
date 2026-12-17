// v1 MVP 핵심 동선 E2E (모바일 우선): 옷 고르기 → 사진 업로드 → AI 피팅(가짜 FASHN) → 결과 저장·다운로드
// 데모 빌드(기능 스위치 기본값 = v1) + DEMO_AI_ENABLED=true + mock-fashn 에서 실행한다.
import { SHOTS_DIR, fixture } from "./lib/paths.mjs";
import puppeteer from "puppeteer-core";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE = "http://localhost:3000";
fs.mkdirSync(SHOTS_DIR, { recursive: true });
const DL = fs.mkdtempSync(path.join(os.tmpdir(), "zxxt-dl-"));
const errors = [];
const log = (...a) => console.log(...a);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (c, m) => { if (!c) throw new Error("assert: " + m); log("ok:", m); };
const mode = (m) => fetch("http://localhost:4010/__mode", { method: "POST", body: JSON.stringify({ mode: m }) });

const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--no-proxy-server"] });
const page = await browser.newPage();
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });
const requests = [];
page.on("request", (r) => requests.push(r.url()));
const cdp = await page.createCDPSession();
await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: DL });

const shot = async (n) => { await page.screenshot({ path: `${SHOTS_DIR}/${n}.png` }); log("shot", n); };
const bodyHas = (t) => page.evaluate((t) => document.body.innerText.includes(t), t);
const clickText = async (text, sel = "button, a") => {
  const ok = await page.evaluate((t, s) => {
    const el = [...document.querySelectorAll(s)].find((e) => e.textContent.trim().includes(t) && !e.disabled);
    if (el) { el.click(); return true; } return false;
  }, text, sel);
  if (!ok) throw new Error("not found/disabled: " + text);
};
const btnDisabled = (text) => page.evaluate((t) => [...document.querySelectorAll("button")].find((b) => b.textContent.includes(t))?.disabled ?? null, text);
const waitText = (t, ms = 20000) => page.waitForFunction((t) => document.body.innerText.includes(t), { timeout: ms }, t);
const waitDownload = async (n0) => { for (let i = 0; i < 40; i++) { const f = fs.readdirSync(DL).filter((x) => !x.endsWith(".crdownload")); if (f.length > n0) return f; await wait(250); } return fs.readdirSync(DL); };

await mode("ok");
// ───────── 모바일 ─────────
await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });

// 1. 첫 화면: 3단계 안내 + 바로 옷 고르기, 3D 는 불러오지 않음
requests.length = 0;
await page.goto(BASE, { waitUntil: "networkidle0" }); await wait(800);
await shot("v1-01-m-home");
assert(await bodyHas("내 사진에 먼저 입혀 보세요"), "첫 화면 소개");
assert(await bodyHas("입어 볼 옷을 골라 주세요"), "첫 화면에서 옷 고르기");
assert((await page.$$eval("canvas", (c) => c.length)) === 0, "첫 화면에 3D 캔버스 없음");
assert(!(await page.evaluate(() => document.querySelector("header")?.innerText ?? "")).match(/3D 피팅룸|내 아바타|내 코디/), "메뉴에 v2 기능(3D·아바타·코디) 숨김");
assert(!(await page.$('button[aria-label="찜하기"]')), "찜 버튼 숨김 (v1)");

// 2. 카드에서 '입어보기' → 다음 단계 바 → AI 피팅 화면
await page.evaluate(() => [...document.querySelectorAll("main ul li button")].find((b) => b.textContent.includes("입어보기")).click());
await waitText("피팅할 옷으로 골랐어요", 5000);
await waitText("내 사진에 입혀 보기", 5000);
await shot("v1-02-m-picked");
await clickText("내 사진에 입혀 보기", "a");
await page.waitForFunction(() => location.pathname === "/fitting", { timeout: 10000 }); await wait(1000);
assert((await page.$$eval("aside ul.divide-y > li", (l) => l.length)) === 1, "고른 옷 1벌이 피팅 화면에 전달됨");
assert((await page.$$eval("canvas", (c) => c.length)) === 0, "2D 피팅 화면에 3D 캔버스 없음");
assert(!requests.some((u) => /three|avatar-scene/i.test(u)), "핵심 화면에서 3D 코드 미요청");
await shot("v1-03-m-fitting-empty");

// 3. 개인정보 안내·동의 전에는 사진 업로드 불가
assert(await bodyHas("사진은 이렇게 쓰여요") && await bodyHas("저장하지 않아요"), "사진 개인정보 안내 표시");
assert(await btnDisabled("전신 사진 올리기") === true, "동의 전 업로드 버튼 비활성");
assert(await btnDisabled("AI 피팅 시작") === true, "사진 없으면 실행 버튼 비활성");
await page.click('input[type="checkbox"]');
assert(await btnDisabled("전신 사진 올리기") === false, "동의 후 업로드 가능");

// 4. 형식·크기 검증
const fileIn = await page.$('input[type="file"]');
await fileIn.uploadFile(fixture("g.gif")); await wait(800);
assert(await bodyHas("JPG · PNG · WEBP 사진만"), "GIF 거부");
await fileIn.uploadFile(fixture("tiny.png")); await wait(1200);
assert(await bodyHas("해상도가 너무 낮아요"), "저해상도 거부");
await fileIn.uploadFile(fixture("person.jpg")); await waitText("사진 준비 완료", 10000);
assert(await btnDisabled("AI 피팅 시작") === false, "사진 준비 후 실행 가능");
assert(await bodyHas("하루 3회까지"), "체험 횟수 안내 표시");
await shot("v1-04-m-photo-ready");

// 5. 실패 → 안내 + 다시 시도 (실패는 횟수 차감 없음)
await mode("fail1");
await clickText("AI 피팅 시작");
await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent.includes("입히는 중") && b.disabled), { timeout: 5000 }).catch(() => {});
log("진행 중 버튼 비활성(중복 실행 방지) 확인 시도");
await page.waitForSelector('[role="alert"]', { timeout: 30000 });
await shot("v1-05-m-failed");
assert(await bodyHas("다시 시도") && await bodyHas("횟수에서 빠지지 않아요"), "실패 상태 + 재시도 안내");
assert(!(await page.$('img[alt="AI 피팅 결과"]')), "실패 시 결과를 성공으로 표시하지 않음");

// 6. 다시 시도 → 성공 → 결과·저장 상태
await mode("ok");
await clickText("다시 시도");
await page.waitForSelector('img[alt="AI 피팅 결과"]', { timeout: 60000 });
await waitText("내 결과에 저장했어요", 10000);
await shot("v1-06-m-result");
assert(await bodyHas("AI 생성 이미지"), "결과에 AI 생성 표시");

// 7. 다운로드가 실제 파일로 저장됨
const before = fs.readdirSync(DL).length;
await clickText("다운로드");
const files = await waitDownload(before);
const got = files.find((f) => f.startsWith("zxxt-fitting-"));
assert(got && fs.statSync(path.join(DL, got)).size > 1000, `결과 다운로드 파일 생성 (${got})`);

// 8. 내 결과에서 다시 보기·다운로드
await page.goto(BASE + "/history", { waitUntil: "load" }); await wait(1200);
assert((await page.$$eval("main ul li img", (i) => i.length)) === 1, "내 결과에 1건 저장");
await page.click("main ul li button"); await wait(500);
const b2 = fs.readdirSync(DL).length;
await clickText("다운로드");
const files2 = await waitDownload(b2);
assert(files2.some((f) => f.startsWith("zxxt-result-")), "내 결과에서 다운로드");
await shot("v1-07-m-history");

// 9. 체험 횟수 제한 (데모: 하루 3회, IP 기준). 1회 사용 → 2회 더 성공 → 4번째 차단
await page.goto(BASE + "/fitting", { waitUntil: "load" }); await wait(800);
await (await page.$('input[type="file"]')).uploadFile(fixture("person.jpg")); await waitText("사진 준비 완료", 10000);
for (let i = 0; i < 2; i++) {
  await clickText(i === 0 ? "AI 피팅 시작" : "같은 사진으로 다시 피팅");
  await page.waitForSelector('img[alt="AI 피팅 결과"]', { timeout: 60000 }); await wait(500);
}
await clickText("같은 사진으로 다시 피팅");
await page.waitForSelector('[role="alert"]', { timeout: 30000 });
assert(await bodyHas("데모 체험은 하루 3회까지"), "체험 횟수 초과 시 명확한 안내");
await shot("v1-08-m-limit");

// 10. 모바일 화면 넘침 검사
const over = [];
for (const [p, n] of [["/", "v1-m-home"], ["/catalog", "v1-m-catalog"], ["/catalog/sample-trench-01", "v1-m-detail"], ["/fitting", "v1-m-fitting"], ["/history", "v1-m-history"], ["/mypage", "v1-m-mypage"], ["/settings", "v1-m-settings"], ["/auth", "v1-m-auth"]]) {
  await page.goto(BASE + p, { waitUntil: "load" }); await wait(1000); await shot(n);
  if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) over.push(p);
}
assert(over.length === 0, "모바일 가로 넘침 없음 " + JSON.stringify(over));

// ───────── PC ─────────
await page.setViewport({ width: 1440, height: 900 });
// 상세 → '이 옷으로 AI 피팅'
await page.goto(BASE + "/catalog/sample-slacks-01", { waitUntil: "load" }); await wait(1000);
await clickText("이 옷으로 AI 피팅", "button");
await page.waitForFunction(() => location.pathname === "/fitting", { timeout: 10000 }); await wait(800);
assert((await page.$$eval("aside ul.divide-y > li", (l) => l.length)) === 2, "상세에서 고른 하의가 추가됨 (상의+하의 2벌)");
await shot("v1-09-pc-fitting");
// 목록 검색·정렬·필터 (기존 기능 유지)
await page.goto(BASE + "/catalog", { waitUntil: "load" }); await wait(800);
await page.type('input[aria-label="상품 검색"]', "슬랙스"); await page.keyboard.press("Enter");
await page.waitForFunction(() => location.search.includes("q="), { timeout: 5000 }); await wait(600);
assert((await page.$$eval("main ul li a[aria-label]", (a) => a.map((x) => x.getAttribute("aria-label")))).join() === "세미 테이퍼드 슬랙스", "검색");
await page.goto(BASE + "/catalog?sort=price-asc", { waitUntil: "load" }); await wait(800);
const prices = await page.$$eval("main ul li a[aria-label] p:nth-of-type(3)", (p) => p.map((x) => Number(x.textContent.replace(/[^0-9]/g, ""))));
assert(prices.length === 12 && prices.every((v, i) => i === 0 || prices[i - 1] <= v), "가격순 정렬");
await clickText("20만원 이상", "aside button"); await wait(400);
assert((await page.$$eval("main ul li a[aria-label]", (a) => a.length)) === 1, "가격 필터");
// 격리된 v2 기능은 주소로는 그대로 살아 있음 (삭제 안 됨)
await page.goto(BASE + "/fitting/3d", { waitUntil: "load" }); await wait(3500);
assert((await page.$$eval("canvas", (c) => c.length)) >= 1, "3D 피팅룸(/fitting/3d)은 그대로 작동");
await page.goto(BASE + "/avatar/new", { waitUntil: "load" }); await wait(800);
assert(await page.$("#height_cm"), "아바타 만들기 화면 유지");

// 11. 데이터 모두 삭제 → 결과 비움
await page.goto(BASE + "/settings", { waitUntil: "load" });
page.on("dialog", (d) => d.accept());
await clickText("내 데이터 모두 삭제"); await wait(2000);
await page.goto(BASE + "/history", { waitUntil: "load" }); await wait(800);
assert(await bodyHas("아직 저장된 결과가 없어요"), "삭제 후 결과 비어 있음");

const bad = errors.filter((e) => !/status of (429|502|503)/.test(e) && !/mediapipe|ERR_NAME_NOT_RESOLVED/.test(e));
log("ERRORS:", JSON.stringify(bad, null, 1));
await browser.close();
fs.rmSync(DL, { recursive: true, force: true });
if (bad.length) { console.error("브라우저 오류 있음"); process.exit(1); }
