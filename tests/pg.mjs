import { PG_DIR } from "./lib/paths.mjs";
import EmbeddedPostgres from "embedded-postgres";
const pg = new EmbeddedPostgres({ databaseDir: PG_DIR, user: "postgres", password: "pw", port: 54329, persistent: false });
// persistent:false 라 정상 종료 시 지워지는 임시 폴더. 강제 종료로 남은 찌꺼기가 있으면 지우고 새로 만든다
import fs from "node:fs";
if (fs.existsSync(PG_DIR)) fs.rmSync(PG_DIR, { recursive: true, force: true });
await pg.initialise(); await pg.start();
console.log("PG READY"); process.stdin.resume();
process.on("SIGTERM", async () => { await pg.stop(); process.exit(0); });
