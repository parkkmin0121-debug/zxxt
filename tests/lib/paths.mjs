// 테스트 공통 경로·설정 — 절대 경로 대신 이 파일 위치 기준(또는 환경변수)으로 계산
//  ZXXT_APP_DIR   앱 소스 폴더 (기본: 테스트 폴더의 상위 폴더 = 저장소 루트)
//  ZXXT_SHOTS_DIR 화면 캡처 저장 폴더 (기본: <테스트 폴더>/shots)
//  ZXXT_PG_DIR    임베디드 Postgres 데이터 폴더 (기본: OS 임시 폴더/zxxt-pgdata)
import path from "node:path"; import os from "node:os"; import fs from "node:fs"; import { fileURLToPath } from "node:url";
export const TESTS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const APP_DIR = path.resolve(process.env.ZXXT_APP_DIR ?? path.join(TESTS_DIR, ".."));
export const SHOTS_DIR = path.resolve(process.env.ZXXT_SHOTS_DIR ?? path.join(TESTS_DIR, "shots"));
export const PG_DIR = path.resolve(process.env.ZXXT_PG_DIR ?? path.join(os.tmpdir(), "zxxt-pgdata"));
export const CERT = path.join(TESTS_DIR, "certs", "cert.pem");
export const KEY = path.join(TESTS_DIR, "certs", "key.pem");
export const fixture = (name) => path.join(TESTS_DIR, name);
export const SERVER_LOG = process.env.ZXXT_SERVER_LOG ?? path.join(os.tmpdir(), "zxxt-next.log");
fs.mkdirSync(SHOTS_DIR, { recursive: true });

/** 실서비스(Supabase) 모드 테스트 서버 환경 — 가짜 Supabase·가짜 FASHN 만 사용 (실제 키 없음) */
export function sbServerEnv(cronSecret) {
  return {
    SUPABASE_SERVICE_ROLE_KEY: "service-key", FASHN_API_KEY: "test-key", FASHN_API_BASE: "http://localhost:4010/v1",
    AI_TIMEOUT_MS: "9000", CRON_SECRET: cronSecret, NODE_EXTRA_CA_CERTS: CERT, PORT: "3000",
    // 가짜 결과 이미지 서버(https://localhost:4011)를 허용 목록에 — 테스트 전용 루프백 허용 (Vercel 에서는 무시됨)
    FASHN_OUTPUT_HOSTS: "localhost:4011", FASHN_OUTPUT_ALLOW_LOOPBACK_FOR_TESTS: "1",
  };
}
