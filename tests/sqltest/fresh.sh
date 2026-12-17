#!/bin/bash
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP="$(cd "${ZXXT_APP_DIR:-$HERE/../..}" && pwd)"   # 앱 폴더 (기본: 저장소 루트)
MIG="$APP/supabase/migrations"
# 새 DB 를 만들어 Supabase 스텁 + 마이그레이션 0001..N 을 순서대로 적용. 인자 2 를 주면 전체를 한 번 더 재실행.
export PGPASSWORD=pw
DB=${1:-t}
psql -h localhost -p 54329 -U postgres -q -c "drop database if exists $DB with (force)" -c "create database $DB encoding 'UTF8' template template0 lc_collate 'C' lc_ctype 'C'" 2>&1 | grep -v NOTICE
psql -h localhost -p 54329 -U postgres -d $DB -q -f $HERE/stub.sql 2>&1 | grep -v "already exists"
for pass in $(seq 1 ${2:-1}); do
  for f in $MIG/*.sql; do
    out=$(psql -h localhost -p 54329 -U postgres -d $DB -q -v ON_ERROR_STOP=1 -f $f 2>&1 | grep -v NOTICE)
    if [ -n "$out" ]; then echo "[pass $pass] $(basename $f): $out"; exit 1; fi
  done
  echo "[pass $pass] all migrations OK"
done
