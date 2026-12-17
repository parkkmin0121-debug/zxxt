import puppeteer from "puppeteer-core";
const b = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--no-proxy-server"] });
const errs = [];
for (const [w, tag] of [[1440, "pc"], [390, "m"]]) {
  const p = await b.newPage(); await p.setViewport({ width: w, height: w > 500 ? 900 : 844, deviceScaleFactor: w > 500 ? 1 : 2 });
  p.on("pageerror", (e) => errs.push(tag + " " + e.message)); p.on("console", (m) => m.type() === "error" && errs.push(tag + " C " + m.text()));
  await p.goto("http://localhost:8090/index.html", { waitUntil: "load" }); await new Promise((r) => setTimeout(r, 800));
  for (const h of ["home", "catalog-outer", "item-sample-trench-01", "fitting", "likes"]) {
    await p.evaluate((h) => (location.hash = h), h); await new Promise((r) => setTimeout(r, 400));
    if (h === "item-sample-trench-01") { await p.evaluate(() => { document.querySelector("[data-add]").click(); document.querySelector("[data-like]").click(); }); await p.evaluate(() => (location.hash = "item-sample-slacks-01")); await new Promise((r) => setTimeout(r, 300)); await p.evaluate(() => document.querySelector("[data-add]").click()); await p.evaluate(() => (location.hash = "item-sample-trench-01")); await new Promise((r) => setTimeout(r, 300)); }
    const over = await p.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    await p.screenshot({ path: `/home/claude/tools/shots/web-${tag}-${h}.png`, fullPage: true }); if (over) errs.push(tag + " overflow " + h);
  }
  // 검색·필터 확인
  await p.evaluate(() => (location.hash = "catalog")); await new Promise((r) => setTimeout(r, 300));
  const n = await p.evaluate(() => { const f = [...document.querySelectorAll("[data-search]")].find((x) => x.offsetParent) || document.querySelector("[data-search]"); f.querySelector("input").value = "슬랙스"; f.dispatchEvent(new Event("submit", { cancelable: true })); return document.querySelectorAll("#app .pc").length; });
  console.log(tag, "search 슬랙스 →", n, "items");
}
console.log("ERRORS", JSON.stringify(errs)); await b.close();
