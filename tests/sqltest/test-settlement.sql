-- 0011 단계 기록·정산 일치 SQL 테스트 (새 DB 에서 실행)
\set ON_ERROR_STOP 1
\set A '11111111-1111-1111-1111-111111111111'
create schema if not exists tst;
grant usage on schema tst to anon, authenticated, service_role;
create or replace function tst.ok(cond boolean, label text) returns void language plpgsql as $$
begin raise notice '% | %', case when coalesce(cond, false) then 'OK' else 'FAIL' end, label; end $$;
create or replace function tst.denied(q text, label text, expect text default null) returns void language plpgsql as $$
begin execute q; raise notice 'FAIL | % (실행됨)', label;
exception when insufficient_privilege then raise notice '% | % (권한 없음)', case when expect is null then 'OK' else 'FAIL' end, label;
  when others then if expect is not null and sqlerrm ilike '%' || expect || '%' then raise notice 'OK | % (%)', label, left(sqlerrm, 60);
  else raise notice 'FAIL | % (예상 밖: %)', label, sqlerrm; end if; end $$;
grant execute on all functions in schema tst to anon, authenticated, service_role;
create or replace function tst.u(id uuid) returns public.ai_usage language sql as $$ select * from public.ai_usage where ai_usage.id = $1 $$;
create or replace function tst.outcome(id uuid, st int) returns text language sql as $$
  select j->>'outcome' || coalesce(case when (j->>'backfilled')::boolean then '+bf' end, '') from public.ai_usage u, jsonb_array_elements(u.jobs) j where u.id = $1 and (j->>'step')::int = st $$;
grant execute on all functions in schema tst to service_role;
insert into auth.users (id, email) values (:'A','a');
update public.app_limits set per_user_daily = 50, per_user_monthly = 500, global_daily = 500, global_monthly = 5000, per_user_daily_failed = 50, per_user_free_total = null;
set role service_role;

-- 1. '완료' 단계 기록만 유실 → 정산 때 채움, 결과를 못 줬으면 복구 예약
select public.consume_ai_quota(:'A', 1, 'settle-key-0001') as r \gset
select public.record_ai_step((:'r'::json->>'usage_id')::uuid, :'A', :'r'::json->>'token', 1, 'job-s1', 'submitted');
-- (completed 기록 실패를 가정) → finish 에 서버가 아는 결과를 함께 보냄
select tst.ok(public.finish_ai_usage((:'r'::json->>'usage_id')::uuid, :'A', :'r'::json->>'token', 'succeeded', 1, 0, 1, null, 0,
  '[{"step":1,"job_id":"job-s1","outcome":"completed","credits":1}]'), '정산 성공');
select tst.ok(tst.outcome((:'r'::json->>'usage_id')::uuid, 1) = 'completed+bf', '빠진 완료 기록 채움(backfilled 표시)');
select tst.ok((tst.u((:'r'::json->>'usage_id')::uuid)).recovery->>'job_id' = 'job-s1', '결과 미전달 → 그 작업으로 복구 예약');
select tst.ok((tst.u((:'r'::json->>'usage_id')::uuid)).units_charged = 1, '과금 1 (단계 기록과 일치)');
select tst.ok(public.finish_ai_usage((:'r'::json->>'usage_id')::uuid, :'A', :'r'::json->>'token', 'succeeded', 1, 0, 1, null, 0,
  '[{"step":1,"job_id":"job-s1","outcome":"completed"}]') = false, '중복 정산 → false, 변경 없음');

-- 2. 확정된 DB 기록은 서버 주장으로 바꾸지 않음
select public.consume_ai_quota(:'A', 2, 'settle-key-0002') as r2 \gset
select public.record_ai_step((:'r2'::json->>'usage_id')::uuid, :'A', :'r2'::json->>'token', 1, 'job-t1', 'completed', 1);
select public.record_ai_step((:'r2'::json->>'usage_id')::uuid, :'A', :'r2'::json->>'token', 2, 'job-t2', 'submitted');
select public.finish_ai_usage((:'r2'::json->>'usage_id')::uuid, :'A', :'r2'::json->>'token', 'unsettled', 1, 1, 1, null, 1,
  '[{"step":1,"job_id":"job-t1","outcome":"failed"},{"step":2,"job_id":"OTHER-job","outcome":"completed"}]');
select tst.ok(tst.outcome((:'r2'::json->>'usage_id')::uuid, 1) = 'completed', '확정된 completed 는 failed 주장으로 바뀌지 않음');
select tst.ok(tst.outcome((:'r2'::json->>'usage_id')::uuid, 2) = 'submitted', '작업 ID 가 다르면 손대지 않음(대사가 판단)');
select tst.ok((tst.u((:'r2'::json->>'usage_id')::uuid)).units_charged = 1 and (tst.u((:'r2'::json->>'usage_id')::uuid)).status = 'unsettled', '정산은 서버 값대로(미정산 1)');

-- 3. 같은 작업의 unknown → failed 로 확정 (비용 없음 확인됨)
select public.consume_ai_quota(:'A', 1, 'settle-key-0003') as r3 \gset
select public.record_ai_step((:'r3'::json->>'usage_id')::uuid, :'A', :'r3'::json->>'token', 1, 'job-u1', 'unknown');
select public.finish_ai_usage((:'r3'::json->>'usage_id')::uuid, :'A', :'r3'::json->>'token', 'failed', 0, 0, null, 'x', 0,
  '[{"step":1,"job_id":"job-u1","outcome":"failed"}]');
select tst.ok(tst.outcome((:'r3'::json->>'usage_id')::uuid, 1) = 'failed+bf' and (tst.u((:'r3'::json->>'usage_id')::uuid)).units_charged = 0, 'unknown → failed 확정, 과금 0');

-- 4. 정산 수가 채운 완료 수보다 적으면 완료 수가 우선 (덜 과금 불가)
select public.consume_ai_quota(:'A', 2, 'settle-key-0004') as r4 \gset
select tst.denied(format($$select public.finish_ai_usage(%L::uuid, %L::uuid, %L, 'failed', 0, 0, null, 'x', 0, '[{"step":1,"job_id":"job-v1","outcome":"completed"}]')$$,
  :'r4'::json->>'usage_id', :'A', :'r4'::json->>'token'), '완료 기록이 있는데 failed(과금 0) 정산 → 거부', 'failed requires zero charge');

-- 5. 형식 검사
select tst.denied(format($$select public.finish_ai_usage(%L::uuid, %L::uuid, %L, 'failed', 0, 0, null, 'x', 0, '{"step":1}')$$, :'r4'::json->>'usage_id', :'A', :'r4'::json->>'token'), '배열이 아닌 단계 목록 거부', 'bad jobs');
select tst.denied(format($$select public.finish_ai_usage(%L::uuid, %L::uuid, %L, 'failed', 0, 0, null, 'x', 0, '[{"step":3,"job_id":"j","outcome":"failed"}]')$$, :'r4'::json->>'usage_id', :'A', :'r4'::json->>'token'), '예약 벌 수를 넘는 단계 거부', 'bad jobs');
select tst.denied(format($$select public.finish_ai_usage(%L::uuid, %L::uuid, %L, 'failed', 0, 0, null, 'x', 0, '[{"step":1,"job_id":"j;drop","outcome":"failed"}]')$$, :'r4'::json->>'usage_id', :'A', :'r4'::json->>'token'), '이상한 작업 ID 거부', 'bad jobs');
select tst.denied(format($$select public.finish_ai_usage(%L::uuid, %L::uuid, %L, 'failed', 0, 0, null, 'x', 0, '[{"step":1,"job_id":"j","outcome":"submitted"}]')$$, :'r4'::json->>'usage_id', :'A', :'r4'::json->>'token'), 'submitted 는 정산 때 보낼 수 없음', 'bad jobs');
select tst.denied(format($$select public.finish_ai_usage(%L::uuid, %L::uuid, %L, 'failed', 0, 0, null, 'x', 0, '[{"step":1,"job_id":"j","outcome":"failed","credits":"9e99"}]')$$, :'r4'::json->>'usage_id', :'A', :'r4'::json->>'token'), '이상한 크레딧 거부', 'bad jobs');
select tst.ok((tst.u((:'r4'::json->>'usage_id')::uuid)).status = 'pending', '거부된 정산은 아무것도 바꾸지 않음 (pending 유지)');

-- 6. 예전 호출(단계 목록 없이)도 그대로 동작
select tst.ok(public.finish_ai_usage((:'r4'::json->>'usage_id')::uuid, :'A', :'r4'::json->>'token', 'failed', 0, 0, null, 'x', 0), '단계 목록 없는 예전 방식 호출');

-- 7. 권한
reset role; set role authenticated; select set_config('request.jwt.claim.sub', :'A', false);
select tst.denied($$select public.finish_ai_usage(gen_random_uuid(), auth.uid(), 'x', 'failed', 0, 0, null, null, 0, '[]')$$, '사용자는 정산 함수 호출 불가');
reset role; set role anon;
select tst.denied($$select public.finish_ai_usage(gen_random_uuid(), gen_random_uuid(), 'x', 'failed', 0)$$, '익명은 정산 함수 호출 불가');
reset role;
drop schema tst cascade;
