\set ON_ERROR_STOP 1
insert into auth.users (id, email) values ('11111111-1111-1111-1111-111111111111','a@x.com'),('22222222-2222-2222-2222-222222222222','b@x.com');
select 'profiles auto-created: ' || count(*) from public.profiles;

-- A 사용자로 전환
set role authenticated; select set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111', false);
insert into public.body_measurements (user_id, height_cm) values (auth.uid(), 176);
select 'A sees own measurements: ' || count(*) from public.body_measurements;
-- A 가 B 행 삽입 시도 → RLS 거부
do $$ begin
  insert into public.body_measurements (user_id, height_cm) values ('22222222-2222-2222-2222-222222222222', 170);
  raise exception 'FAIL: cross-user insert allowed';
exception when insufficient_privilege then raise notice 'OK: cross-user insert blocked'; end $$;
-- A 가 ai_usage 직접 삽입 시도 → 거부
do $$ begin
  insert into public.ai_usage (user_id, units, token_hash) values (auth.uid(), 1, 'x');
  raise exception 'FAIL: direct ai_usage insert allowed';
exception when insufficient_privilege then raise notice 'OK: direct ai_usage insert blocked'; end $$;
-- app_limits 읽기/수정 거부
select 'A sees app_limits rows (expect 0): ' || count(*) from public.app_limits;
update public.app_limits set per_user_daily = 9999;
-- 스토리지: 본인 폴더만
insert into storage.objects (bucket_id, name) values ('user-photos', '11111111-1111-1111-1111-111111111111/p.jpg');
do $$ begin
  insert into storage.objects (bucket_id, name) values ('user-photos', '22222222-2222-2222-2222-222222222222/p.jpg');
  raise exception 'FAIL: storage cross-folder';
exception when insufficient_privilege then raise notice 'OK: storage cross-folder blocked'; end $$;

-- 할당량
select public.consume_ai_quota(2) as r1 \gset
select :'r1'::json->>'ok' as first_ok, :'r1'::json->>'daily_remaining' as remaining;
select public.consume_ai_quota(1)->>'reason' as second_while_pending;   -- in_progress 기대
-- 토큰 없이 실패 처리(한도 반환) 시도 → false 기대
select public.finish_ai_usage((:'r1'::json->>'usage_id')::uuid, 'wrong', 'failed') as finish_wrong_token;
select public.finish_ai_usage((:'r1'::json->>'usage_id')::uuid, :'r1'::json->>'token', 'succeeded', 2) as finish_ok;
select public.finish_ai_usage((:'r1'::json->>'usage_id')::uuid, :'r1'::json->>'token', 'failed') as refinish_after_done;
-- 한도 소진: 남은 8 → 3+3 성공 후 3 은 거부
select public.consume_ai_quota(3) as r2 \gset
select public.finish_ai_usage((:'r2'::json->>'usage_id')::uuid, :'r2'::json->>'token', 'succeeded', 3);
select public.consume_ai_quota(3) as r3 \gset
select public.finish_ai_usage((:'r3'::json->>'usage_id')::uuid, :'r3'::json->>'token', 'succeeded', 3);
select public.consume_ai_quota(3)->>'reason' as over_limit;  -- user_daily 기대
-- 실패한 호출은 한도에 포함 안 됨
select public.consume_ai_quota(2) as r4 \gset
select public.finish_ai_usage((:'r4'::json->>'usage_id')::uuid, :'r4'::json->>'token', 'failed', null, 'boom');
select public.get_ai_quota();

-- B 는 A 의 사용 기록을 볼 수 없음
select set_config('request.jwt.claim.sub','22222222-2222-2222-2222-222222222222', false);
select 'B sees A usage (expect 0): ' || count(*) from public.ai_usage;
select 'B sees A measurements (expect 0): ' || count(*) from public.body_measurements;
-- 익명
reset role; set role anon; select set_config('request.jwt.claim.sub','', false);
do $$ begin perform public.consume_ai_quota(1); raise exception 'FAIL: anon can call'; 
exception when insufficient_privilege then raise notice 'OK: anon cannot call consume_ai_quota'; end $$;
reset role;
select 'limits unchanged: ' || per_user_daily from public.app_limits;
-- 탈퇴
set role authenticated; select set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111', false);
select public.delete_my_account();
reset role;
select 'A rows after delete (expect 0): ' || (select count(*) from public.body_measurements where user_id='11111111-1111-1111-1111-111111111111') + (select count(*) from public.ai_usage where user_id='11111111-1111-1111-1111-111111111111');
