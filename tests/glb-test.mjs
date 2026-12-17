import { APP_DIR, SHOTS_DIR, SERVER_LOG, CERT, KEY, PG_DIR, fixture, sbServerEnv } from "./lib/paths.mjs";
import path from "node:path";
import puppeteer from "puppeteer-core";
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", headless: "new",
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--no-proxy-server"] });
const page = await browser.newPage(); const errs = [];
page.on("pageerror", (e) => errs.push(e.message)); page.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); });
page.on("dialog", (d) => d.accept());
await page.setViewport({ width: 1440, height: 900 });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const click = (t, sel = "button, a") => page.evaluate((t, s) => { const el = [...document.querySelectorAll(s)].find((e) => e.textContent.trim().includes(t)); if (!el) throw new Error("nf " + t); el.click(); }, t, sel);
const has = (t) => page.evaluate((t) => document.body.innerText.includes(t), t);
await page.goto("http://localhost:3000/fitting", { waitUntil: "load" }); await page.evaluate(() => localStorage.clear());
await page.goto("http://localhost:3000/catalog", { waitUntil: "load" }); await wait(1000);
console.log("catalog GLB tags:", await page.evaluate(() => [...document.querySelectorAll("span")].filter((s) => s.textContent === "3D 모델").length));
const toDetail = async (name) => { await click(name, "a"); await page.waitForFunction(() => /^\/catalog\/.+/.test(location.pathname)); await wait(800); };
await toDetail("헤비웨이트 크루 티셔츠");
console.log("detail tier:", await has("GLB 모델 · 정지 메쉬"));
await click("다른 옷도 함께 고르기", "button"); await wait(300);
await page.goto("http://localhost:3000/catalog", { waitUntil: "load" }); await wait(800);
await toDetail("세미 테이퍼드 슬랙스"); await click("다른 옷도 함께 고르기", "button"); await wait(300);
await page.goto("http://localhost:3000/fitting/3d", { waitUntil: "load" }); await wait(4000);
await page.screenshot({ path: path.join(SHOTS_DIR, "21-glb-fitting.png") });
console.log("viewer tag:", await page.evaluate(() => [...document.querySelectorAll("span")].map((s) => s.textContent).find((t) => t.includes("천 시뮬레이션 아님"))));
// 사이즈 S vs XL — 픽셀 폭 비교
const shirtWidth = async () => page.evaluate(() => {
  const c = document.querySelector("canvas"); const g = c.getContext("webgl2") || c.getContext("webgl");
  const w = g.drawingBufferWidth, h = g.drawingBufferHeight; const px = new Uint8Array(w * 4); const row = Math.round(h * 0.6);
  g.readPixels(0, row, w, 1, g.RGBA, g.UNSIGNED_BYTE, px);
  let l = -1, r = -1; for (let x = 0; x < w; x++) { const R = px[x*4], G = px[x*4+1], B = px[x*4+2]; const isShirt = R > 200 && G > 195 && B > 180 && R - B >= 6 && R - B < 30; if (isShirt) { if (l < 0) l = x; r = x; } }
  return r - l;
});
await page.evaluate(() => [...document.querySelectorAll("aside li")][0].querySelectorAll("button").forEach((b) => { if (b.textContent === "S") b.click(); })); await wait(1500);
const wS = await shirtWidth();
await page.evaluate(() => [...document.querySelectorAll("aside li")][0].querySelectorAll("button").forEach((b) => { if (b.textContent === "XL") b.click(); })); await wait(1500);
const wXL = await shirtWidth();
console.log("shirt pixel width S vs XL:", wS, wXL);
// 색상 변경 (Black)
await page.evaluate(() => [...document.querySelectorAll("aside li")][0].querySelector('button[aria-label="Black"]').click()); await wait(1500);
await page.screenshot({ path: path.join(SHOTS_DIR, "22-glb-black-xl.png") });
// 사용자 GLB 업로드: 내 옷장 아이템 만들고 GLB 연결
await page.goto("http://localhost:3000/catalog?src=closet", { waitUntil: "load" }); await wait(1000);
await click("옷 사진 추가"); await wait(300);
const [photoIn] = await page.$$("input[type=file]"); await photoIn.uploadFile(fixture("garment.webp")); await wait(800);
await page.type("#cn", "내 테스트 티"); await click("옷장에 추가"); await wait(1200);
await toDetail("내 테스트 티");
const glbIn = await page.$('input[accept*=".glb"]');
await glbIn.uploadFile(path.join(APP_DIR, "public/models/sample-tee.glb")); await wait(1500);
console.log("user GLB attached:", await has("GLB 모델 · 정지 메쉬"));
// 잘못된 파일 거부
await glbIn.uploadFile(fixture("person.jpg")); await wait(800);
console.log("invalid file rejected:", await has("GLB(.glb) 파일만"));
await click("다른 옷도 함께 고르기", "button"); await wait(300);
await page.goto("http://localhost:3000/fitting/3d", { waitUntil: "load" }); await wait(4000);
await page.screenshot({ path: path.join(SHOTS_DIR, "23-user-glb.png") });
await page.goto("http://localhost:3000/models", { waitUntil: "load" }); await wait(1000);
console.log("models page GLB count line:", await page.evaluate(() => [...document.querySelectorAll("section span")].map((s) => s.textContent).filter((t) => t.startsWith("GLB")).join(", ")));
await page.screenshot({ path: path.join(SHOTS_DIR, "24-models.png"), fullPage: true });
console.log("ERRORS", JSON.stringify(errs));
await browser.close();
