import { APP_DIR, SHOTS_DIR, SERVER_LOG, CERT, KEY, PG_DIR, fixture, sbServerEnv } from "./lib/paths.mjs";
import path from "node:path";
import puppeteer from "puppeteer-core"; import fs from "node:fs";
const MODEL = fs.readFileSync(fixture("testmodel/package/assets/pose_landmarker_lite.task"));
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", headless: "new",
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--no-proxy-server"] });
const page = await browser.newPage(); const errs = [];
page.on("pageerror", (e) => errs.push(e.message)); page.on("console", (m) => { const t = m.text(); if (!/^(INFO|W1|I1)/.test(t)) console.log("C:", t.slice(0, 250)); });
await page.setRequestInterception(true);
// 테스트 전용: 샌드박스에서 구글 저장소에 접근할 수 없어 모델 파일을 대신 제공
page.on("request", (r) => r.url().includes("pose_landmarker_lite.task") ? r.respond({ status: 200, contentType: "application/octet-stream", body: MODEL, headers: { "access-control-allow-origin": "*" } }) : r.continue());
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// 1) 기지(既知) 치수의 3D 마네킹을 '사진'으로 촬영
await page.setViewport({ width: 1200, height: 1500 });
await page.goto("http://localhost:3000/avatar/new", { waitUntil: "load" }); await wait(2000);
await page.type("#height_cm", "176"); await wait(1500);
const canvas = await page.$("canvas");
await canvas.screenshot({ path: "mannequin.png" });
const truth = await page.evaluate(() => [...document.querySelectorAll("input[id$=_cm]")].map((i) => [i.id, i.placeholder]));
console.log("TRUE (placeholder):", JSON.stringify(truth));
// 2) 그 사진을 업로드해 분석
const input = await page.$("input[type=file]"); await input.uploadFile(fixture("mannequin.png"));
await page.waitForFunction(() => document.body.innerText.includes("사진 품질 점수") || document.body.innerText.includes("실패"), { timeout: 60000 });
await wait(1500);
const txt = await page.evaluate(() => {
  const t = document.querySelector("table"); const checks = [...document.querySelectorAll('[aria-label="사진 품질 점검"] li')].map((l) => l.textContent);
  const rows = t ? [...t.querySelectorAll("tbody tr")].map((r) => [...r.querySelectorAll("td")].map((td) => td.querySelector("input[type=number]")?.value ?? td.textContent.trim()).join(" | ")) : [];
  return { checks, rows, notices: [...document.querySelectorAll(".border-l-2")].map((n) => n.textContent) };
});
console.log(JSON.stringify(txt, null, 1));
const panel = await page.$("table"); 
await page.evaluate(() => document.querySelector("table")?.scrollIntoView({ block: "center" }));
const box = await page.evaluate(() => { const el = document.querySelector("table").closest(".border"); const r = el.getBoundingClientRect(); return { x: r.x, y: r.y + scrollY, width: r.width, height: r.height }; });
await page.screenshot({ path: path.join(SHOTS_DIR, "20-pose-panel.png"), clip: box });
// 3) 적용 → 치수 출처 태그
await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent.includes("선택한 분석값 적용")).click()); await wait(800);
console.log("tags:", await page.evaluate(() => [...document.querySelectorAll("label.eyebrow")].map((l) => l.textContent + "=" + l.parentElement.querySelector("span")?.textContent).join(" / ")));
console.log("ERRORS", JSON.stringify(errs));
await browser.close();
