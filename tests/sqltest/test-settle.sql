\set ON_ERROR_STOP 1
insert into auth.users (id, email) values ('11111111-1111-1111-1111-111111111111','a@x.com');
update public.app_limits set per_user_daily = 10, per_user_daily_failed = 2;
set role authenticated; select set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111', false);

\echo '--- 1) 부분 성공: 3벌 예약, 1벌 완료 후 실패 → partial, 1회만 차감'
select public.consume_ai_quota(3) as r \gset
select public.record_ai_step((:'r'::json->>'usage_id')::uuid, :'r'::json->>'token', 1, 'job1', 'completed', 1) as step1;
select public.record_ai_step((:'r'::json->>'usage_id')::uuid, 'wrong-token', 2, 'jobX', 'failed') as step_forged;
select public.finish_ai_usage((:'r'::json->>'usage_id')::uuid, :'r'::json->>'token', 'partial', 1, 0, 1, 'step2 failed') as finish_partial;
select (public.get_ai_quota())->>'daily_used' as used_after_partial;   -- 1

\echo '--- 2) 과소 정산 방지: 완료 기록 2개인데 0으로 정산 시도'
select public.consume_ai_quota(2) as r \gset
select public.record_ai_step((:'r'::json->>'usage_id')::uuid, :'r'::json->>'token', 1, 'j1', 'completed', 1);
select public.record_ai_step((:'r'::json->>'usage_id')::uuid, :'r'::json->>'token', 2, 'j2', 'completed', 1);
do $$ begin
  perform public.finish_ai_usage((current_setting('x.id'))::uuid, current_setting('x.tok'), 'failed', 0);
exception when others then null; end $$;
select set_config('x.id', :'r'::json->>'usage_id', false), set_config('x.tok', :'r'::json->>'token', false) \gset
do $$ begin
  perform public.finish_ai_usage(current_setting('x.id')::uuid, current_setting('x.tok'), 'failed', 0);
  raise exception 'FAIL: under-settlement accepted';
exception when raise_exception then
  if sqlerrm like 'FAIL%' then raise; end if;
  raise notice 'OK: failed-with-completed-steps rejected (%)', sqlerrm;
end $$;
select public.finish_ai_usage(current_setting('x.id')::uuid, current_setting('x.tok'), 'succeeded', 0) as finish_succeeded_autocorrect;
select units_charged from public.ai_usage where id = current_setting('x.id')::uuid;  -- 2
select (public.get_ai_quota())->>'daily_used' as used_now;  -- 3

\echo '--- 3) 실패(0회 과금)는 차감 없음, 하루 실패 한도 2회'
select public.consume_ai_quota(1) as r \gset
select public.finish_ai_usage((:'r'::json->>'usage_id')::uuid, :'r'::json->>'token', 'failed', 0, 0, null, 'pose');
select public.consume_ai_quota(1) as r \gset
select public.finish_ai_usage((:'r'::json->>'usage_id')::uuid, :'r'::json->>'token', 'failed', 0, 0, null, 'pose');
select (public.get_ai_quota())->>'daily_used' as used_unchanged;   -- 3
select public.consume_ai_quota(1)->>'reason' as third_attempt;      -- too_many_failures

\echo '--- 4) 시간 초과(결과 모름) → unsettled, 예약분 전체를 사용량으로'
reset role; update public.app_limits set per_user_daily_failed = 10; set role authenticated;
select public.consume_ai_quota(2) as r \gset
select public.record_ai_step((:'r'::json->>'usage_id')::uuid, :'r'::json->>'token', 1, 'k1', 'completed', 1);
select public.record_ai_step((:'r'::json->>'usage_id')::uuid, :'r'::json->>'token', 2, 'k2', 'unknown');
select public.finish_ai_usage((:'r'::json->>'usage_id')::uuid, :'r'::json->>'token', 'unsettled', 1, 1, 1, 'timeout');
select (public.get_ai_quota())->>'daily_used' as used_with_unsettled;   -- 5 (3 + 2 reserved)
select (public.get_ai_quota())->>'under_review' as under_review;        -- 1

\echo '--- 5) 정산 실패(서버가 finish 못 함) → 5분 후 다음 요청 때 unsettled 로 전환, 환불 없음'
select public.consume_ai_quota(2) as r \gset
select set_config('x.id', :'r'::json->>'usage_id', false) \gset
select public.record_ai_step((:'r'::json->>'usage_id')::uuid, :'r'::json->>'token', 1, 's1', 'completed', 1);
reset role; update public.ai_usage set created_at = now() - interval '6 minutes' where id = current_setting('x.id')::uuid; set role authenticated;
select public.consume_ai_quota(1)->>'ok' as next_request_ok;
select status, units_charged, unknown_units, settled_by from public.ai_usage where id = current_setting('x.id')::uuid;  -- unsettled,1,1,stale
-- 원래 토큰으로 뒤늦은 정산 시도 → 이미 pending 이 아니므로 거부
select public.finish_ai_usage(current_setting('x.id')::uuid, :'r'::json->>'token', 'succeeded', 2) as late_finish;

\echo '--- 6) 관리자 정산: 일반 사용자 실행 불가, service_role 가능'
do $$ begin perform public.admin_resolve_ai_usage(current_setting('x.id')::uuid, 'partial', 1); raise exception 'FAIL';
exception when insufficient_privilege then raise notice 'OK: user cannot admin_resolve'; end $$;
reset role; set role service_role;
select public.admin_resolve_ai_usage(current_setting('x.id')::uuid, 'partial', 1, 1, 'FASHN 대시보드 확인: s2 미과금') as admin_ok;
reset role;
select status, units_charged, settled_by from public.ai_usage where id = current_setting('x.id')::uuid;
\echo '--- 7) 잘못된 정산 값 거부'
set role authenticated;
select public.consume_ai_quota(1)->>'reason';  -- in_progress (5번에서 만든 pending)
