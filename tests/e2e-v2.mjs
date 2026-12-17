import { APP_DIR, SHOTS_DIR, SERVER_LOG, CERT, KEY, PG_DIR, fixture, sbServerEnv } from "./lib/paths.mjs";
import path from "node:path";
import puppeteer from "puppeteer-core";
import fs from "node:fs";

/* v2 기능(3D 아바타·3D 피팅룸·찜·코디) 회귀 테스트. NEXT_PUBLIC_FEATURES=all 로 빌드한 앱에서 실행한다. */

const BASE = "http://localhost:3000";
const OUT = SHOTS_DIR;
fs.mkdirSync(OUT, { recursive: true });
const errors = [];
const log = (...a) => console.log(...a);

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome",
  headless: "new",
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--no-proxy-server"],
});
const page = await browser.newPage();
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });
await page.setViewport({ width: 1440, height: 900 });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (n) => { await page.screenshot({ path: `${OUT}/${n}.png` }); log("shot", n); };
const clickText = async (text, sel = "button, a") => {
  const ok = await page.evaluate((t, s) => {
    const el = [...document.querySelectorAll(s)].find((e) => e.textContent.trim().includes(t));
    if (el) { el.click(); return true; } return false;
  }, text, sel);
  if (!ok) throw new Error("not found: " + text);
};
const bodyHas = (t) => page.evaluate((t) => document.body.innerText.includes(t), t);


// 2 avatar new
await page.goto(BASE + "/avatar/new", { waitUntil: "load" }); await wait(1500);
await page.type("#height_cm", "176");
await page.type("#waist_cm", "78");
await page.type("#chest_cm", "300"); // invalid
await wait(500);
log("invalid msg shown:", await bodyHas("60~140 사이로 입력"));
await page.$eval("#chest_cm", (e) => { e.value = ""; });
await page.click("#chest_cm", { clickCount: 3 }); await page.keyboard.press("Backspace");
await page.type("#chest_cm", "96");
// photo upload (생성한 테스트 이미지)
const input = await page.$("input[type=file]");
await input.uploadFile(fixture("person.png"));
await wait(1500);
await shot("v2-" + "02-avatar-new");
await clickText("아바타 저장하고 다듬기");
await page.waitForFunction(() => location.pathname === "/avatar/edit", { timeout: 15000 });
await wait(2500); await shot("v2-" + "03-avatar-edit");
log("edit has 직접 측정 tag:", await bodyHas("직접 측정"), "추정값:", await bodyHas("추정값"));
// slider change
await page.evaluate(() => {
  const r = document.querySelector('input[aria-label="어깨너비"]');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  setter.call(r, "50"); r.dispatchEvent(new Event("input", { bubbles: true }));
});
await wait(400);
await clickText("저장", "button"); await wait(1500);
log("adjusted tag:", await bodyHas("직접 수정"));
await clickText("측면"); await wait(800); await shot("v2-" + "04-avatar-side");

// 3 catalog (목록 → 상세 페이지 → 담기)
const assert = (c, m) => { if (!c) throw new Error("assert: " + m); log("ok:", m); };
const openItem = async (name) => {
  await page.goto(BASE + "/catalog", { waitUntil: "load" }); await wait(800);
  await clickText(name, "a");
  await page.waitForFunction(() => location.pathname.startsWith("/catalog/sample-"), { timeout: 10000 }); await wait(700);
};
await page.goto(BASE + "/catalog", { waitUntil: "load" }); await wait(1200); await shot("v2-" + "05-catalog");
// 검색 · 정렬 · 필터
await page.type('input[aria-label="상품 검색"]', "슬랙스"); await page.keyboard.press("Enter");
await page.waitForFunction(() => location.search.includes("q="), { timeout: 5000 }); await wait(600);
assert((await page.$$eval("main ul li a[aria-label]", (a) => a.map((x) => x.getAttribute("aria-label")))).join() === "세미 테이퍼드 슬랙스", "search finds only slacks");
await page.goto(BASE + "/catalog?sort=price-asc", { waitUntil: "load" }); await wait(800);
const prices = await page.$$eval("main ul li a[aria-label] p:nth-of-type(3)", (p) => p.map((x) => Number(x.textContent.replace(/[^0-9]/g, ""))));
assert(prices.length === 12 && prices.every((v, i) => i === 0 || prices[i - 1] <= v), "price ascending sort");
await clickText("20만원 이상", "aside button"); await wait(400);
assert((await page.$$eval("main ul li a[aria-label]", (a) => a.length)) === 1, "price filter 20만원+ → 1 item");
assert(await page.evaluate(() => document.body.innerText.includes("3D 피팅룸")), "v2: 3D 피팅룸 menu visible");
await page.goto(BASE + "/catalog?only3d=1", { waitUntil: "load" }); await wait(800);
assert((await page.$$eval("main ul li a[aria-label]", (a) => a.length)) === 2, "3D filter → 2 items");
// 찜
await page.evaluate(() => document.querySelector('main ul li button[aria-label="찜하기"]').click()); await wait(300);
assert(await page.evaluate(() => !!document.querySelector('main ul li button[aria-pressed="true"]')), "like toggles on");
await page.goto(BASE + "/likes", { waitUntil: "load" }); await wait(1000);
assert((await page.$$eval("main ul li a[aria-label]", (a) => a.length)) === 1, "likes page shows 1 item");
// 상세 페이지 + 담기
await openItem("더블 브레스트 트렌치 코트");
assert(await bodyHas("사이즈 표"), "detail shows size chart");
log("recommend shown:", await bodyHas("추천"));
await shot("v2-" + "06-item-detail");
await clickText("다른 옷도 함께 고르기", "button"); await wait(500);
assert(await bodyHas("피팅할 옷으로 골랐어요"), "add-to-fitting toast");
await openItem("세미 테이퍼드 슬랙스"); await clickText("다른 옷도 함께 고르기", "button"); await wait(400);
await openItem("울 블렌드 크루넥 니트"); await clickText("다른 옷도 함께 고르기", "button"); await wait(400);
await page.goto(BASE + "/fitting/3d", { waitUntil: "load" });
await wait(3000); await shot("v2-" + "07-fitting-3d");
await clickText("후면"); await wait(800); await shot("v2-" + "08-fitting-back");

// snapshot save + outfit save
await clickText("스냅샷 저장"); await wait(2000);
await page.type('input[placeholder^="코디 이름"]', "가을 출근룩");
await clickText("저장", "aside button"); await wait(2000);
log("outfit toast:", await bodyHas("코디를 저장했어요"));

// AI fitting (키 없음 → 오류 안내 기대)
await shot("v2-" + "09-fitting-ai-blocked");
log("ai blocked notice:", await bodyHas("비용 보호"), "button disabled:", await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent.includes("AI 이미지 피팅 실행"))?.disabled));

// second outfit for compare
await clickText("세미 테이퍼드 슬랙스", "aside *").catch(() => {});
await openItem("헤비웨이트 크루 티셔츠"); await clickText("다른 옷도 함께 고르기", "button"); await wait(400);
await page.goto(BASE + "/fitting/3d", { waitUntil: "load" }); await wait(2500);
await page.type('input[placeholder^="코디 이름"]', "주말룩");
await clickText("저장", "aside button"); await wait(2000);

// 4 outfits compare
await page.goto(BASE + "/outfits", { waitUntil: "load" }); await wait(1500);
await page.evaluate(() => [...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === "비교").forEach((b) => b.click()));
await wait(800); await shot("v2-" + "10-outfits-compare");
log("compare section:", await bodyHas("Compare"));

// 5 history
await page.goto(BASE + "/history", { waitUntil: "load" }); await wait(1200); await shot("v2-" + "11-history");
log("history items:", await page.$$eval("ul li img", (i) => i.length));

// 6 mypage, settings, auth
await page.goto(BASE + "/mypage", { waitUntil: "load" }); await wait(2500); await shot("v2-" + "12-mypage");
await page.goto(BASE + "/settings", { waitUntil: "load" }); await wait(1000); await shot("v2-" + "13-settings");
await page.goto(BASE + "/auth", { waitUntil: "load" }); await wait(800); await shot("v2-" + "14-auth");

// 7 mobile
await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
const over = [];
for (const [p, n] of [["/", "15-m-landing"], ["/fitting/3d", "16-m-fitting3d"], ["/catalog", "17-m-catalog"], ["/avatar/edit", "18-m-edit"], ["/models", "19-m-models"], ["/settings", "19b-m-settings"], ["/outfits", "19c-m-outfits"], ["/history", "19d-m-history"], ["/mypage", "19e-m-mypage"], ["/avatar/new", "19f-m-new"], ["/auth", "19g-m-auth"], ["/catalog/sample-trench-01", "19h-m-detail"], ["/likes", "19i-m-likes"]]) {
  await page.goto(BASE + p, { waitUntil: "load" }); await wait(1800); await shot("v2-" + n);
  if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) over.push(p);
}
log("mobile horizontal overflow pages:", JSON.stringify(over));

// 8 delete all
await page.setViewport({ width: 1440, height: 900 });
await page.goto(BASE + "/settings", { waitUntil: "load" });
page.on("dialog", (d) => d.accept());
await clickText("내 데이터 모두 삭제"); await wait(2000);
await page.goto(BASE + "/history", { waitUntil: "load" }); await wait(800);
assert(await bodyHas("아직 저장된 결과가 없어요"), "after wipe empty");

log("ERRORS:", JSON.stringify(errors.filter((e) => !e.includes("503")), null, 1));
await browser.close();
