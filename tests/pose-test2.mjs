import { APP_DIR, SHOTS_DIR, SERVER_LOG, CERT, KEY, PG_DIR, fixture, sbServerEnv } from "./lib/paths.mjs";
import path from "node:path";
import puppeteer from "puppeteer-core"; import fs from "node:fs";
const MODEL = fs.readFileSync(fixture("testmodel/package/assets/pose_landmarker_lite.task"));
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", headless: "new",
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--no-proxy-server"] });
const page = await browser.newPage(); const errs = [];
page.on("pageerror", (e) => errs.push(e.message)); page.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); });
await page.setRequestInterception(true);
// 테스트 전용: 샌드박스에서 구글 저장소 접근 불가 → 모델 파일 대신 제공 (배포물에는 포함 안 됨)
page.on("request", (r) => r.url().includes("pose_landmarker_lite.task") ? r.respond({ status: 200, contentType: "application/octet-stream", body: MODEL, headers: { "access-control-allow-origin": "*" } }) : r.continue());
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const out = []; const T = (n, p, d) => out.push(`${p ? "PASS" : "FAIL"} | ${n} | ${JSON.stringify(d)}`);
await page.setViewport({ width: 1300, height: 1500 });
await page.goto("http://localhost:3000/avatar/new", { waitUntil: "load" }); await page.evaluate(() => indexedDB.deleteDatabase("zxxt-demo")); await page.reload({ waitUntil: "load" }); await wait(1500);
await page.type("#height_cm", "176");
await page.type("#shoulder_cm", "45"); // 직접 측정
await (await page.$("input[type=file]")).uploadFile(fixture("mannequin.png"));
await page.waitForFunction(() => document.body.innerText.includes("사진 품질 점수"), { timeout: 60000 }); await wait(1000);
const rows = await page.evaluate(() => [...document.querySelectorAll("table tbody tr")].map((tr) => {
  const td = tr.querySelectorAll("td"); return { name: td[1].textContent, checked: td[0].querySelector("input").checked, disabled: td[0].querySelector("input").disabled,
    est: td[2].querySelector("input").value, conf: td[3].textContent, measured: td[4].textContent }; }));
const sh = rows.find((r) => r.name === "어깨너비");
T("직접 측정한 어깨너비: 체크 불가 + 측정값 나란히 표시", sh.disabled && !sh.checked && sh.measured.includes("45"), sh);
const chest = rows.find((r) => r.name === "가슴둘레"); const arm = rows.find((r) => r.name === "팔 길이");
const aiConf = Number(chest.conf.match(/(\d+)%/)[1]);
// 가슴둘레: 사용자가 숫자 수정 + 체크(신뢰도 낮아 기본 해제일 수 있음)
await page.evaluate(() => {
  const tr = [...document.querySelectorAll("table tbody tr")].find((t) => t.textContent.includes("가슴둘레"));
  const cb = tr.querySelector("input[type=checkbox]"); if (!cb.checked) cb.click();
  const inp = tr.querySelector("input[type=number]"); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  set.call(inp, "99"); inp.dispatchEvent(new Event("input", { bubbles: true }));
});
await wait(300);
T("수정하면 'AI 원래값' 함께 표시", await page.evaluate(() => document.body.innerText.includes("수정함 · AI 원래값")), {});
await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent.includes("선택한 분석값 적용")).click()); await wait(800);
const tag = (id) => page.evaluate((id) => document.getElementById(id).closest("div").querySelector("span")?.textContent, id);
const chestTag = await tag("chest_cm"), shTag = await tag("shoulder_cm"), armTag = await tag("arm_cm");
T("가슴둘레: '사진 추정 · 수정함' + AI 원래 신뢰도 유지(90%로 안 올라감)", chestTag.includes("사진 추정") && chestTag.includes("수정함") && chestTag.includes(`${aiConf}%`) && !chestTag.includes("90%"), { chestTag, aiConf });
T("어깨너비: 직접 측정 유지 (사진값으로 안 바뀜)", shTag === "직접 측정" && (await page.$eval("#shoulder_cm", (e) => e.value)) === "45", { shTag });
T("팔 길이(수정 안 함): 사진 추정, 수정 표시 없음", armTag.includes("사진 추정") && !armTag.includes("수정함"), { armTag, arm });
// 저장 → 편집 화면에서 유지되는지
await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent.includes("아바타 저장하고 다듬기")).click());
await page.waitForFunction(() => location.pathname === "/avatar/edit", { timeout: 20000 }); await wait(2000);
const editTags = await page.evaluate(() => [...document.querySelectorAll("input[type=range]")].map((r) => r.parentElement.querySelector("span span")?.textContent));
T("저장 후 편집 화면에서도 출처·수정 여부·AI 신뢰도 유지", editTags.some((t) => t?.includes("수정함") && t.includes(`${aiConf}%`)) && editTags.includes("직접 측정"), editTags);
// 슬라이더로 바꾸면 '직접 수정' 으로 바뀌고 사진 정보 제거
await page.evaluate(() => { const r = document.querySelector('input[aria-label="가슴둘레"]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(r, "100"); r.dispatchEvent(new Event("input", { bubbles: true })); });
await wait(300);
const after = await page.evaluate(() => document.querySelector('input[aria-label="가슴둘레"]').parentElement.querySelector("span span")?.textContent);
T("슬라이더로 바꾸면 '직접 수정'", after === "직접 수정", { after });
const box = await page.evaluate(() => { const el = document.querySelector("table")?.closest(".border"); if (!el) return null; el.scrollIntoView(); const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; });
if (box) await page.screenshot({ path: path.join(SHOTS_DIR, "30-pose-panel-v2.png"), clip: box });
console.log(out.join("\n")); console.log("ERRORS", JSON.stringify(errs.filter((e) => !e.includes("Failed to load resource"))));
await browser.close();
