-- 0008 운영 강화 SQL 테스트 (새 DB 에서 실행)
\set ON_ERROR_STOP 1
\set A '11111111-1111-1111-1111-111111111111'
\set B '22222222-2222-2222-2222-222222222222'
create schema if not exists tst;
grant usage on schema tst to anon, authenticated, service_role;
create or replace function tst.ok(cond boolean, label text) returns void language plpgsql as $$
begin raise notice '% | %', case when cond then 'OK' else 'FAIL' end, label; end $$;
create or replace function tst.denied(q text, label text, expect text default null) returns void language plpgsql as $$
begin execute q; raise notice 'FAIL | % (실행됨)', label;
exception when insufficient_privilege then raise notice '% | % (권한 없음)', case when expect is null then 'OK' else 'FAIL' end, label;
  when others then if expect is not null and sqlerrm ilike '%' || expect || '%' then raise notice 'OK | % (%)', label, left(sqlerrm, 60);
  else raise notice 'FAIL | % (예상 밖: %)', label, sqlerrm; end if; end $$;
create or replace function tst.scalar(q text) returns text language plpgsql as $$ declare v text; begin execute q into v; return v; end $$;
grant execute on all functions in schema tst to anon, authenticated, service_role;

insert into auth.users (id, email) values (:'A','a'), (:'B','b');
update public.app_limits set per_user_daily = 20, per_user_monthly = 100, global_daily = 300, global_monthly = 1000, per_user_daily_failed = 10, per_user_free_total = null;

-- ═════ 1. 멱등성 ═════
set role service_role;
select public.consume_ai_quota(:'A', 2, 'idem-key-0001', '[{"itemId":"sample-tee-01","size":"M"}]') as r \gset
select tst.ok((:'r'::json->>'ok')::boolean, '첫 요청 예약');
select tst.ok(public.consume_ai_quota(:'A', 2, 'idem-key-0001')->>'reason' = 'in_progress', '같은 키 재전송(진행 중) → 새 예약 없음');
select public.record_ai_step((:'r'::json->>'usage_id')::uuid, :'A', :'r'::json->>'token', 1, 'job-a1', 'completed', 1);
select public.record_ai_step((:'r'::json->>'usage_id')::uuid, :'A', :'r'::json->>'token', 2, 'job-a2', 'completed', 1);
select public.finish_ai_usage((:'r'::json->>'usage_id')::uuid, :'A', :'r'::json->>'token', 'succeeded', 2, 0, 2, null, 2);
select tst.ok(public.consume_ai_quota(:'A', 2, 'idem-key-0001')->>'reason' = 'duplicate', '같은 키 재전송(완료 후) → duplicate, 재과금 없음');
select tst.ok(tst.scalar($$select count(*) from public.ai_usage where idempotency_key = 'idem-key-0001'$$) = '1', '같은 키로 만들어진 행은 1개');
select tst.ok(public.consume_ai_quota(:'B', 1, 'idem-key-0001')->>'ok' = 'true', '다른 사용자는 같은 키 써도 별개');
reset role; delete from public.ai_usage where user_id = :'B'; set role service_role;
select tst.ok(public.consume_ai_quota(:'A', 1, 'bad key!')->>'reason' = 'bad_idempotency_key', '형식이 잘못된 키 거부');
select tst.ok(public.consume_ai_quota(:'A', 1, null, '{"x":1}')->>'reason' = 'bad_meta', '형식이 잘못된 요청 정보 거부');
select tst.ok(not public.finish_ai_usage((:'r'::json->>'usage_id')::uuid, :'A', :'r'::json->>'token', 'succeeded', 2, 0, 2, null, 2), '같은 작업 중복 정산 → 무시');
select tst.ok(tst.scalar(format($$select (recovery is null)::text from public.ai_usage where id = %L$$, :'r'::json->>'usage_id')) = 'true', '전부 전달된 요청은 복구 대상 아님');

-- ═════ 2. 월간 전체 한도 ═════
reset role; update public.app_limits set global_monthly = 3; set role service_role;
select tst.ok(public.consume_ai_quota(:'A', 2)->>'reason' = 'global_monthly', '서비스 전체 월간 한도 초과 차단');
reset role; update public.app_limits set global_monthly = 1000; set role service_role;

-- ═════ 3. 결과 다운로드 실패 → 복구 대상 → 복구 ═════
select public.consume_ai_quota(:'A', 1, 'idem-out-0001', '[{"itemId":"sample-tee-01","color":"#000000","size":"M","category":"top"}]') as o \gset
select public.record_ai_step((:'o'::json->>'usage_id')::uuid, :'A', :'o'::json->>'token', 1, 'job-out1', 'completed', 1);
select public.finish_ai_usage((:'o'::json->>'usage_id')::uuid, :'A', :'o'::json->>'token', 'succeeded', 1, 0, 1, 'OUTPUT@1: download failed', 0);
select tst.ok(tst.scalar(format($$select recovery->>'state' || ',' || (recovery->>'job_id') from public.ai_usage where id = %L$$, :'o'::json->>'usage_id')) = 'pending,job-out1', '과금됐지만 전달 못 한 결과 → 복구 대기(작업 ID 보존)');
select tst.ok(tst.scalar('select count(*) from public.system_recovery_candidates(10)')::int = 1, '복구 후보 목록에 나타남');
select tst.denied(format($$select public.system_store_ai_result(%L::uuid, '22222222-2222-2222-2222-222222222222/x.jpg', 1, 'recovery')$$, :'o'::json->>'usage_id'), '남의 폴더 경로로 복구 저장 거부', 'bad path');
select tst.denied(format($$select public.system_store_recovered_result(%L::uuid, true, %L)$$, :'o'::json->>'usage_id', :'A' || '/recovered-1.jpg'), '(0009) 경로가 매번 다른 옛 성공 기록 함수는 차단', 'use system_store_ai_result');
select tst.ok((public.system_store_recovered_result((:'o'::json->>'usage_id')::uuid, false, null, 'net error')->>'attempts')::int = 1, '복구 실패 → 시도 1회 기록, 계속 대기');
select tst.ok((public.system_store_ai_result((:'o'::json->>'usage_id')::uuid, public._ai_result_path(:'A', (:'o'::json->>'usage_id')::uuid), 1, 'recovery')->>'ok')::boolean, '복구 성공 → 피팅 기록 생성');
select tst.ok(tst.scalar(format($$select count(*) from public.fitting_results where user_id = %L and (meta->>'recovered')::boolean$$, :'A')) = '1', '사용자 피팅 기록에 복구 결과 1건 (AI 생성 표시 유지)');
select tst.ok(tst.scalar(format($$select items::text from public.fitting_sessions s join public.fitting_results r on r.session_id = s.id where r.user_id = %L and (r.meta->>'recovered')::boolean$$, :'A')) like '%sample-tee-01%', '복구 기록에 원래 입힌 옷 정보 포함');
select tst.ok((public.system_store_ai_result((:'o'::json->>'usage_id')::uuid, public._ai_result_path(:'A', (:'o'::json->>'usage_id')::uuid), 1, 'recovery')->>'existed')::boolean, '같은 복구 중복 실행 → 기존 기록 재사용');
select tst.ok(tst.scalar(format($$select count(*) from public.fitting_results where user_id = %L$$, :'A')) = '1', '중복 복구로 기록이 늘지 않음');

-- ═════ 4. 자동 대사 ═════
-- 4-1 시간 초과(작업 ID 있음): FASHN 확인 → 완료 → succeeded
select public.consume_ai_quota(:'A', 2, 'idem-rec-0001') as u \gset
select public.record_ai_step((:'u'::json->>'usage_id')::uuid, :'A', :'u'::json->>'token', 1, 'job-r1', 'completed', 1);
select public.record_ai_step((:'u'::json->>'usage_id')::uuid, :'A', :'u'::json->>'token', 2, 'job-r2', 'unknown');
select public.finish_ai_usage((:'u'::json->>'usage_id')::uuid, :'A', :'u'::json->>'token', 'unsettled', 1, 1, 1, 'TIMEOUT@2: late', 1);
select tst.ok(tst.scalar('select count(*) from public.system_reconcile_candidates(10)')::int = 1, '대사 후보 1건');
-- 다른 job_id 로 위조한 결과는 반영 안 됨
select tst.ok((public.system_reconcile_ai_usage((:'u'::json->>'usage_id')::uuid, '[{"step":2,"job_id":"forged","outcome":"failed"}]')->>'resolved')::boolean = false, 'job_id 가 다른 확인 결과는 무시(결론 불가 유지)');
select tst.ok((public.system_reconcile_ai_usage((:'u'::json->>'usage_id')::uuid, '[{"step":2,"job_id":"job-r2","outcome":"completed","credits":1}]')->>'status') = 'succeeded', 'FASHN 확인(완료) → succeeded 자동 정산');
select tst.ok(tst.scalar(format($$select units_charged || ',' || settled_by || ',' || (recovery->>'state') from public.ai_usage where id = %L$$, :'u'::json->>'usage_id')) = '2,reconcile,pending', '과금 2, 2번째 결과는 전달 못 했으므로 복구 대기');
select tst.ok((public.system_reconcile_ai_usage((:'u'::json->>'usage_id')::uuid, '[]')->>'resolved')::boolean = false, '이미 정산된 건 재대사 → 아무것도 안 바뀜');
select tst.ok(tst.scalar(format($$select count(*) from public.ai_usage_audit where usage_id = %L$$, :'u'::json->>'usage_id')) = '1', '자동 정산 감사 기록 1건(중복 없음)');

-- 4-2 FASHN 확인(실패) → 그 단계 미과금, 앞 단계만 과금 → partial
select public.consume_ai_quota(:'A', 2) as v \gset
select public.record_ai_step((:'v'::json->>'usage_id')::uuid, :'A', :'v'::json->>'token', 1, 'job-v1', 'completed', 1);
select public.record_ai_step((:'v'::json->>'usage_id')::uuid, :'A', :'v'::json->>'token', 2, 'job-v2', 'unknown');
select public.finish_ai_usage((:'v'::json->>'usage_id')::uuid, :'A', :'v'::json->>'token', 'unsettled', 1, 1, 1, 'NETWORK@2: lost', 1);
select tst.ok((public.system_reconcile_ai_usage((:'v'::json->>'usage_id')::uuid, '[{"step":2,"job_id":"job-v2","outcome":"failed"}]')->>'status') = 'partial', 'FASHN 확인(실패) → partial (1회만 과금)');
select tst.ok(tst.scalar(format($$select coalesce(recovery->>'state','none') from public.ai_usage where id = %L$$, :'v'::json->>'usage_id')) = 'none', '이미 전달된 결과만 과금 → 복구 대상 아님');

-- 4-3 예약 직후 서버 종료 (단계 기록 없음) → stale → 확인 불가 → 시도 누적 → 관리자 검토
select public.consume_ai_quota(:'B', 1) as s \gset
reset role; update public.ai_usage set created_at = now() - interval '6 minutes' where id = (:'s'::json->>'usage_id')::uuid;
update public.app_limits set reconcile_max_attempts = 3; set role service_role;
select tst.ok(tst.scalar(format($$select count(*) from public.system_reconcile_candidates(10) c where c->>'id' = %L$$, :'s'::json->>'usage_id')) = '1', '예약 후 서버 종료(5분 경과) → unsettled 로 전환되어 대사 후보');
select tst.ok(tst.scalar(format($$select status || ',' || unknown_units from public.ai_usage where id = %L$$, :'s'::json->>'usage_id')) = 'unsettled,1', '무료 처리하지 않음 (모름 1, 사용량에 포함)');
select public.system_reconcile_ai_usage((:'s'::json->>'usage_id')::uuid, '[]');
select public.system_reconcile_ai_usage((:'s'::json->>'usage_id')::uuid, '[]');
select tst.ok((public.system_reconcile_ai_usage((:'s'::json->>'usage_id')::uuid, '[]')->>'needs_admin')::boolean, '3회 확인 실패 → 관리자 검토(needs_admin)');
select tst.ok(tst.scalar(format($$select count(*) from public.system_reconcile_candidates(10) c where c->>'id' = %L$$, :'s'::json->>'usage_id')) = '0', '관리자 검토 건은 자동 대사에서 제외');
select tst.ok(tst.scalar($$select (public.system_ops_report()->'alerts')::text$$) like '%NEEDS_ADMIN%', '운영 보고에 NEEDS_ADMIN 경보');
select tst.ok((public.admin_resolve_ai_usage((:'s'::json->>'usage_id')::uuid, 'failed', 0, 0, 'FASHN 기록 없음 확인 — 제출 전 종료')->>'ok')::boolean, '관리자 정산 후');
select tst.ok(tst.scalar(format($$select needs_admin::text from public.ai_usage where id = %L$$, :'s'::json->>'usage_id')) = 'false', 'needs_admin 해제');
select tst.denied(format($$select public.system_reconcile_ai_usage(%L::uuid, '[{"step":1,"job_id":"x","outcome":"weird"}]')$$, :'s'::json->>'usage_id'), '대사: 잘못된 결과값', 'bad outcome');

-- ═════ 5. 장애 차단기 ═════
reset role;
update public.app_limits set circuit_min_failures = 3, circuit_window_min = 10, circuit_cooldown_min = 5, circuit_open_until = null;
insert into public.ai_usage (user_id, units, token_hash, status, units_charged, error)
select :'B', 1, 'x', 'failed', 0, 'NETWORK@1: down' from generate_series(1,3);
set role service_role;
select tst.ok(public.consume_ai_quota(:'A', 1)->>'reason' = 'provider_down', 'FASHN 장애 3건 → 차단기 열림, 새 예약 차단');
select tst.ok(tst.scalar('select (circuit_open_until > now())::text from public.app_limits') = 'true', '차단 해제 시각 기록');
select tst.ok(tst.scalar($$select (public.system_ops_report()->'alerts')::text$$) like '%CIRCUIT_OPEN%', '운영 보고에 CIRCUIT_OPEN');
reset role; update public.app_limits set circuit_open_until = now() - interval '1 second'; delete from public.ai_usage where error = 'NETWORK@1: down'; set role service_role;
select tst.ok(public.consume_ai_quota(:'A', 1)->>'ok' = 'true', '쿨다운 지나고 장애 기록이 줄면 다시 허용');
reset role; delete from public.ai_usage where status = 'pending'; set role service_role;

-- ═════ 6. 정합성 (남의 행 연결 금지) ═════
reset role;
insert into public.body_measurements (id, user_id, height_cm) values ('aaaaaaaa-0000-0000-0000-00000000000b', :'B', 170);
insert into public.avatars (id, user_id, measurement_id) values ('bbbbbbbb-0000-0000-0000-00000000000b', :'B', 'aaaaaaaa-0000-0000-0000-00000000000b');
insert into public.fitting_sessions (id, user_id, mode) values ('cccccccc-0000-0000-0000-00000000000b', :'B', 'ai_image');
set role authenticated; select set_config('request.jwt.claim.sub', :'A', false);
select tst.denied($$insert into public.avatars (user_id, measurement_id) values (auth.uid(), 'aaaaaaaa-0000-0000-0000-00000000000b')$$, '내 아바타에 남의 치수 연결');
select tst.denied($$insert into public.fitting_sessions (user_id, mode, avatar_id) values (auth.uid(), 'ai_image', 'bbbbbbbb-0000-0000-0000-00000000000b')$$, '내 세션에 남의 아바타 연결');
select tst.denied($$insert into public.fitting_results (session_id, user_id, image_path, provider, is_ai_generated) values ('cccccccc-0000-0000-0000-00000000000b', auth.uid(), 'x', 'fashn', true)$$, '내 결과를 남의 세션에 연결');
insert into public.body_measurements (user_id, height_cm) values (auth.uid(), 176);
select tst.ok(true, '내 치수 저장은 정상');
select tst.denied($$select public.system_ops_report()$$, '사용자가 운영 보고 호출');
select tst.denied($$select public.system_purge_user_data(auth.uid())$$, '사용자가 데이터 삭제 함수 직접 호출');
select tst.denied($$select public.system_reconcile_ai_usage(gen_random_uuid(), '[]')$$, '사용자가 대사 함수 호출');
select tst.denied($$select public.system_store_recovered_result(gen_random_uuid(), true, 'x')$$, '사용자가 복구 저장 함수 호출');
select tst.denied($$select * from public.system_referenced_paths('user-photos')$$, '사용자가 파일 경로 목록 조회');
select tst.denied($$select idempotency_key from public.ai_usage$$, '사용자가 멱등 키 열 읽기');
select tst.denied($$select recovery from public.ai_usage$$, '사용자가 복구 정보 열 읽기');
reset role;

-- ═════ 7. 데이터 삭제(계정 유지): 사용 기록은 보존 ═════
set role service_role;
select tst.ok(((public.system_purge_user_data(:'A'))->>'measurements')::int >= 1, '내 데이터 삭제 실행');
reset role;
select tst.ok((select count(*) from public.body_measurements where user_id = :'A') + (select count(*) from public.fitting_results where user_id = :'A') = 0, '치수·피팅 기록 삭제됨');
select tst.ok((select count(*) from public.ai_usage where user_id = :'A') > 0, '사용 기록은 남음 (데이터 삭제로 한도 초기화 불가)');
select tst.ok((select count(*) from public.body_measurements where user_id = :'B') = 1, '다른 사용자 데이터는 그대로');
drop schema tst cascade;
