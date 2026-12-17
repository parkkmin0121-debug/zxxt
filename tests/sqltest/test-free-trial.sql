-- 0012 무료 체험(평생) 한도 SQL 테스트 (새 DB 에서 실행)
\set ON_ERROR_STOP 1
\set A '22222222-2222-2222-2222-222222222222'
\set B '33333333-3333-3333-3333-333333333333'
create schema if not exists tst;
grant usage on schema tst to anon, authenticated, service_role;
create or replace function tst.ok(cond boolean, label text) returns void language plpgsql as $$
begin raise notice '% | %', case when coalesce(cond, false) then 'OK' else 'FAIL' end, label; end $$;
grant execute on all functions in schema tst to anon, authenticated, service_role;
insert into auth.users (id, email) values (:'A','a'), (:'B','b');
select tst.ok((select per_user_free_total from public.app_limits) = 5, '기본 무료 체험 한도 = 5');
-- 하루·월 한도보다 무료 한도가 먼저 걸리게 크게 잡음
update public.app_limits set per_user_daily = 50, per_user_monthly = 500, global_daily = 500, global_monthly = 5000, per_user_daily_failed = 50, per_user_free_total = 3;
set role service_role;

-- 1. 성공 2벌 → 남은 1
select public.consume_ai_quota(:'A', 2, 'free-key-0001') as r1 \gset
select tst.ok((:'r1'::json->>'ok')::boolean and (:'r1'::json->>'free_remaining')::int = 1, '2벌 예약 → 무료 남은 1');
select public.finish_ai_usage((:'r1'::json->>'usage_id')::uuid, :'A', :'r1'::json->>'token', 'succeeded', 2, 0, 2, null, 0,
  '[{"step":1,"job_id":"job-f1","outcome":"completed"},{"step":2,"job_id":"job-f2","outcome":"completed"}]');

-- 2. 같은 요청 재전송 → 무료 소진이 아니라 duplicate (중복 차감 없음)
select public.consume_ai_quota(:'A', 2, 'free-key-0001') as rd \gset
select tst.ok(:'rd'::json->>'reason' = 'duplicate', '같은 요청 재전송 → duplicate, 추가 차감 없음');

-- 3. 실패(비용 없음)는 무료 횟수를 쓰지 않음
select public.consume_ai_quota(:'A', 1, 'free-key-0002') as r2 \gset
select public.finish_ai_usage((:'r2'::json->>'usage_id')::uuid, :'A', :'r2'::json->>'token', 'failed', 0, 0, null, 'x', 0,
  '[{"step":1,"job_id":"job-f3","outcome":"failed"}]');
-- 4. 남은 1 → 2벌 요청은 거부, 1벌은 허용
select public.consume_ai_quota(:'A', 2, 'free-key-0003') as r3 \gset
select tst.ok(:'r3'::json->>'reason' = 'free_trial_used' and (:'r3'::json->>'used')::int = 2, '남은 1인데 2벌 → free_trial_used (실패분은 안 셈)');
select public.consume_ai_quota(:'A', 1, 'free-key-0004') as r4 \gset
select tst.ok((:'r4'::json->>'ok')::boolean and (:'r4'::json->>'free_remaining')::int = 0, '1벌 → 허용, 남은 0');
select public.finish_ai_usage((:'r4'::json->>'usage_id')::uuid, :'A', :'r4'::json->>'token', 'succeeded', 1, 0, 1, null, 0,
  '[{"step":1,"job_id":"job-f4","outcome":"completed"}]');
select public.consume_ai_quota(:'A', 1, 'free-key-0005') as r5 \gset
select tst.ok(:'r5'::json->>'reason' = 'free_trial_used', '모두 쓴 뒤 → free_trial_used');

-- 5. 다른 사용자는 영향 없음
select public.consume_ai_quota(:'B', 1, 'free-key-b001') as rb \gset
select tst.ok((:'rb'::json->>'ok')::boolean, '다른 사용자는 자기 무료 횟수로 이용 가능');

-- 6. 조회 함수 (본인)
reset role;
select set_config('request.jwt.claim.sub', :'A', false);
set role authenticated;
select public.get_ai_quota() as q \gset
select tst.ok((:'q'::json->>'free_limit')::int = 3 and (:'q'::json->>'free_used')::int = 3 and (:'q'::json->>'free_remaining')::int = 0, '조회: 한도 3 · 사용 3 · 남은 0');
reset role;

-- 7. null = 무제한 (v2 유료 대비)
update public.app_limits set per_user_free_total = null;
set role service_role;
select public.consume_ai_quota(:'A', 1, 'free-key-0006') as r6 \gset
select tst.ok((:'r6'::json->>'ok')::boolean and :'r6'::json->>'free_remaining' is null, '한도 null → 무료 제한 없이 예약, free_remaining null');
reset role;

-- 8. 사용자는 직접 예약할 수 없음 (권한 유지)
set role authenticated;
do $$ begin perform public.consume_ai_quota('22222222-2222-2222-2222-222222222222'::uuid, 1);
  raise notice 'FAIL | 사용자가 직접 예약 가능';
exception when insufficient_privilege then raise notice 'OK | 사용자는 consume_ai_quota 실행 불가'; end $$;
reset role;
