// 디자인 확인용 화면 캡처: node shot.mjs <이름> <경로> [mobile]
import puppeteer from "puppeteer-core"; import path from "node:path"; import { SHOTS_DIR } from "./lib/paths.mjs";
const [, , name, url, mobile] = process.argv;
const b = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--no-proxy-server"] });
const p = await b.newPage();
await p.setViewport(mobile ? { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true } : { width: 1440, height: 900 });
await p.goto("http://localhost:3000" + url, { waitUntil: "load" });
await new Promise((r) => setTimeout(r, 2500));
await p.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`), fullPage: true });
await b.close();
