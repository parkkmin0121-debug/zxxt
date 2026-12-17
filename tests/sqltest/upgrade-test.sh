#!/bin/bash
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP="$(cd "${ZXXT_APP_DIR:-$HERE/../..}" && pwd)"   # 앱 폴더 (기본: 저장소 루트)
MIG="$APP/supabase/migrations"
# 기존 DB(0001~0007 적용 + 실제 데이터) → 0008 적용 → 전체 재실행 2회. 데이터가 그대로인지 확인
# 결과 확인: chk "설명" 실제값 기대값 → PASS/FAIL 한 줄
chk() { if [ "$2" = "$3" ]; then echo "PASS | $1 ($2)"; else echo "FAIL | $1 (실제 $2, 기대 $3)"; fi; }
export PGPASSWORD=pw; P="psql -h localhost -p 54329 -U postgres -q"; D="$P -d up"
$P -c "drop database if exists up with (force)" -c "create database up encoding 'UTF8' template template0 lc_collate 'C' lc_ctype 'C'" 2>&1 | grep -v NOTICE
$D -f "$HERE/stub.sql" 2>&1 | grep -v "already exists"
for f in $MIG/000[1-7]*.sql; do $D -v ON_ERROR_STOP=1 -f $f 2>&1 | grep -v NOTICE; done
$D <<'SQL'
insert into auth.users(id,email) values ('11111111-1111-1111-1111-111111111111','a'),('22222222-2222-2222-2222-222222222222','b');
insert into body_measurements(id,user_id,height_cm,sources,confidence,photo_meta) values
 ('aaaaaaaa-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111',176,'{"height_cm":"measured","chest_cm":"photo"}','{"chest_cm":0.42}','{"chest_cm":{"aiValue":95,"aiConfidence":0.42,"userEdited":true}}');
insert into avatars(user_id,measurement_id,photo_path) values ('11111111-1111-1111-1111-111111111111','aaaaaaaa-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111/p.jpg');
insert into ai_usage(user_id,units,token_hash,status,units_charged,unknown_units,jobs,created_at) values
 ('11111111-1111-1111-1111-111111111111',2,'h1','succeeded',2,0,'[{"step":1,"job_id":"j1","outcome":"completed"},{"step":2,"job_id":"j2","outcome":"completed"}]',now()-interval '1 hour'),
 ('11111111-1111-1111-1111-111111111111',2,'h2','unsettled',1,1,'[{"step":1,"job_id":"k1","outcome":"completed"},{"step":2,"job_id":"k2","outcome":"unknown"}]',now()-interval '30 minutes'),
 ('22222222-2222-2222-2222-222222222222',1,'h3','pending',null,0,'[]',now()-interval '20 minutes');
insert into fitting_sessions(id,user_id,mode) values ('cccccccc-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','ai_image');
insert into fitting_results(session_id,user_id,image_path,provider,is_ai_generated) values ('cccccccc-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','11111111-1111-1111-1111-111111111111/r.jpg','fashn',true);
SQL
snap() { $D -tAc "select (select count(*) from auth.users)||'/'||(select count(*) from body_measurements)||'/'||(select count(*) from avatars)||'/'||(select count(*) from ai_usage)||'/'||(select count(*) from fitting_results)||'/'||(select string_agg(status||':'||coalesce(units_charged::text,'-'),',' order by token_hash) from ai_usage)||'/'||(select photo_meta::text from body_measurements)"; }
BEFORE=$(snap); echo "before : $BEFORE"
$D -v ON_ERROR_STOP=1 -f $MIG/0008_ops_hardening.sql 2>&1 | grep -v NOTICE
AFTER=$(snap); echo "after08: $AFTER"
# 0008 시절 복구로 생긴 결과(같은 사용 기록을 가리키는 기록 2건 — 예외 상황 재현)를 넣고 0009 적용
UID1=$($D -tAc "select id from ai_usage where token_hash='h1'")
$D -c "insert into fitting_results(session_id,user_id,image_path,provider,is_ai_generated,meta) values ('cccccccc-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','11111111-1111-1111-1111-111111111111/recovered-a.jpg','fashn',true,jsonb_build_object('usage_id','$UID1','recovered',true)),('cccccccc-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111','11111111-1111-1111-1111-111111111111/recovered-b.jpg','fashn',true,jsonb_build_object('usage_id','$UID1','recovered',true))" >/dev/null
$D -v ON_ERROR_STOP=1 -f $MIG/0009_integrity_hardening.sql 2>&1 | grep -v NOTICE
AFTER09=$(snap); echo "after09: $AFTER09"
# 0009 시절의 삭제 기록(진행 중 1건 = 서버 중단 상태, 탈퇴 완료 묘비 1건)을 넣고 0010 적용
$D -c "insert into account_deletions(user_id, scope, status, updated_at) values ('11111111-1111-1111-1111-111111111111','data','in_progress', now() - interval '5 minutes'), ('99999999-9999-9999-9999-999999999999','account','completed', now())" >/dev/null
$D -v ON_ERROR_STOP=1 -f $MIG/0010_deletion_ownership.sql 2>&1 | grep -v NOTICE
AFTER10=$(snap)
chk "0010: 0009 시절 진행 중 삭제 → 멈춘 작업으로 감지" "$($D -tAc "select count(*) from system_stuck_account_deletions(0)")" 1
chk "0010: 이어받기 가능" "$($D -tAc "select system_begin_account_deletion('11111111-1111-1111-1111-111111111111','data','aaaaaaaa-0000-0000-0000-000000000001')->>'ok'")" true
chk "0010: 탈퇴 완료 묘비 유지" "$($D -tAc "select status from account_deletions where user_id='99999999-9999-9999-9999-999999999999'")" completed
$D -c "delete from account_deletions" >/dev/null
AFTER10=$(snap)
# 0011: 기존 pending·정산된 사용 기록은 그대로, 정산 함수는 새 버전 하나만
$D -v ON_ERROR_STOP=1 -f $MIG/0011_settlement_consistency.sql 2>&1 | grep -v NOTICE
AFTER11=$(snap)
chk "0011: 정산 함수는 새 버전 하나만" "$($D -tAc "select count(*) from pg_proc where proname='finish_ai_usage'")" 1
chk "0011: 기존 데이터 변화 없음" "$([ "$AFTER10" = "$AFTER11" ] && echo same || echo changed)" same
# 0012: 무료 체험 한도 열 추가 — 기존 한도 행에 기본값 5, 사용 기록은 그대로, 예약 함수는 한 버전만
$D -v ON_ERROR_STOP=1 -f $MIG/0012_free_trial.sql 2>&1 | grep -v NOTICE
AFTER12=$(snap)
chk "0012: 기존 한도 행에 무료 체험 5" "$($D -tAc "select per_user_free_total from app_limits")" 5
chk "0012: 예약 함수는 한 버전만" "$($D -tAc "select count(*) from pg_proc where proname='consume_ai_quota'")" 1
chk "0012: 기존 데이터 변화 없음" "$([ "$AFTER11" = "$AFTER12" ] && echo same || echo changed)" same
chk "0009: 기존 결과 기록 보존" "$($D -tAc "select count(*) from fitting_results")" 3
chk "0009: 같은 사용 기록 연결 1건 유지" "$($D -tAc "select count(*) from fitting_results where meta->>'usage_id' = '$UID1'")" 1
chk "0009: 나머지는 중복 표시(삭제 안 함)" "$($D -tAc "select count(*) from fitting_results where meta ? 'usage_id_dup'")" 1
for i in 1 2; do for f in $MIG/*.sql; do out=$($D -v ON_ERROR_STOP=1 -f $f 2>&1 | grep -v NOTICE); [ -n "$out" ] && { echo "FAIL | 재실행 $i $(basename $f): $out"; exit 1; }; done; done
RERUN=$(snap); echo "rerun2 : $RERUN"
[ "$BEFORE" = "$AFTER" ] && [ "$AFTER09" = "$RERUN" ] && [ "$AFTER10" = "$RERUN" ] && [ "$AFTER11" = "$RERUN" ] && [ "$AFTER12" = "$RERUN" ] && echo "PASS | 기존 데이터 보존 (0008·0009·0010·0011·0012 적용 + 전체 2회 재실행)" || echo "FAIL | 데이터 변경됨"
chk "0008: 새 열 기본값" "$($D -tAc "select count(*) filter (where needs_admin=false and reconcile_attempts=0 and idempotency_key is null) || '/' || count(*) from ai_usage")" 3/3
chk "0008: 기존 unsettled 가 대사 후보" "$($D -tAc "set role service_role; select count(*) from public.system_reconcile_candidates(10)")" 2
chk "0008: 오래된 기존 pending → unsettled 전환" "$($D -tAc "select status from ai_usage where token_hash='h3'")" unsettled
chk "0008: 기존 행 수정 시 정합성 트리거 통과" "$($D -tAc "update avatars set name='x' returning 'ok'")" ok
