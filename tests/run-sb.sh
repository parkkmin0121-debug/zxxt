#!/bin/bash
# 실서비스 모드 통합 테스트 하나를 깨끗한 DB 에서 실행: bash run-sb.sh <script> [args]
# 전제: 임베디드 Postgres(54329)·가짜 Supabase(4020)·가짜 FASHN(4010/4011)·앱 서버(3000) 실행 중 (run-all.mjs 가 자동으로 띄움)
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PGPASSWORD=pw
bash "$HERE/sqltest/fresh.sh" >/dev/null || exit 1
psql -h localhost -p 54329 -U postgres -d t -q -f "$HERE/sqltest/seed.sql"
curl -s -XPOST localhost:4020/__clear_store >/dev/null; curl -s -XPOST localhost:4020/__reset_ctl >/dev/null
SECRET="${TEST_CRON_SECRET:-$(cat "${TMPDIR:-/tmp}/zxxt-cron-secret" 2>/dev/null)}"
cd "$HERE" && TEST_CRON_SECRET="$SECRET" timeout 900 node "$@"
