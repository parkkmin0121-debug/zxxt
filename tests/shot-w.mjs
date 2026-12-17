// 폭 지정 캡처: node shot-w.mjs <이름> <경로> <폭>
import puppeteer from "puppeteer-core"; import path from "node:path"; import { SHOTS_DIR } from "./lib/paths.mjs";
const [, , name, url, w] = process.argv;
const b = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--no-proxy-server"] });
const p = await b.newPage(); await p.setViewport({ width: Number(w), height: 1024 });
await p.goto("http://localhost:3000" + url, { waitUntil: "load" }); await new Promise((r) => setTimeout(r, 2000));
const over = await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
await p.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`), fullPage: true }); console.log(name, "overflow:", over); await b.close();
