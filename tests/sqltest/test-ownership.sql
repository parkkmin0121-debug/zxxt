-- 0010 삭제 작업 소유권·삭제 범위 SQL 테스트
\set ON_ERROR_STOP 1
\set A '11111111-1111-1111-1111-111111111111'
\set B '22222222-2222-2222-2222-222222222222'
\set C '33333333-3333-3333-3333-333333333333'
\set O1 'aaaaaaaa-0000-0000-0000-000000000001'
\set O2 'aaaaaaaa-0000-0000-0000-000000000002'
\set O3 'aaaaaaaa-0000-0000-0000-000000000003'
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
insert into auth.users (id, email) values (:'A','a'), (:'B','b'), (:'C','c');
create or replace function tst.st(u uuid) returns text language sql as $$ select status || ':' || scope from public.account_deletions where user_id = u $$;
create or replace function tst.expire(u uuid) returns void language sql as $$ update public.account_deletions set lease_until = now() - interval '1 second' where user_id = u $$;
set role service_role;

-- ═════ 1. 소유권 ═════
select tst.ok((public.system_begin_account_deletion(:'A', 'account', :'O1')->>'scope') = 'account', '탈퇴 시작 (작업자 1)');
select tst.ok(public.system_begin_account_deletion(:'A', 'data', :'O2')->>'reason' = 'in_progress', '탈퇴 진행 중 데이터 삭제 요청 → 진행 중으로 거부');
select tst.ok(public.system_begin_account_deletion(:'A', 'account', :'O2')->>'reason' = 'in_progress', '탈퇴 진행 중 두 번째 탈퇴 요청 → 거부');
select tst.ok(public.system_renew_account_deletion(:'A', :'O1'), '소유자는 임대 갱신 가능');
select tst.ok(not public.system_renew_account_deletion(:'A', :'O2'), '소유자가 아니면 임대 갱신 불가');
select tst.ok(public.system_finish_account_deletion(:'A', :'O2', true)->>'reason' = 'not_owner', '소유자가 아니면 완료 표시 불가');
select tst.ok(public.system_finish_account_deletion(:'A', :'O2', false, 'x')->>'reason' = 'not_owner', '소유자가 아니면 실패 표시도 불가');
select tst.ok(tst.st(:'A') = 'in_progress:account', '→ 상태 그대로 진행 중');
select tst.ok(public.system_finish_account_deletion(:'A', :'O1', true)->>'reason' = 'auth_user_exists', 'Auth 계정이 남아 있으면 탈퇴 완료 표시 거부');
select tst.ok(tst.st(:'A') = 'in_progress:account', '→ completed 로 바뀌지 않음');
-- 임대가 남아 있는 동안 (예: 2분 넘게 걸리는 대량 삭제 중 계속 갱신) 은 아무도 이어받지 못함
reset role; update public.account_deletions set updated_at = now() - interval '10 minutes' where user_id = :'A'; set role service_role;
select tst.ok(public.system_renew_account_deletion(:'A', :'O1'), '10분째 작업 중이어도 갱신하면 살아 있음');
select tst.ok(public.system_begin_account_deletion(:'A', 'account', :'O2')->>'reason' = 'in_progress', '→ 2분 넘게 걸려도 두 번째 작업 시작 불가');
select tst.ok((select count(*) from public.system_stuck_account_deletions(0)) = 0, '→ 멈춘 작업 목록에 없음');
-- 서버 중단: 임대 만료 → 이어받기, 원래 작업자는 더 이상 아무것도 못 함
reset role; select tst.expire(:'A'); set role service_role;
select tst.ok((select count(*) from public.system_stuck_account_deletions(0)) = 1, '임대 만료 → 멈춘 작업으로 감지');
select tst.ok((public.system_begin_account_deletion(:'A', 'data', :'O2')->>'scope') = 'account', '중단된 탈퇴를 데이터 삭제 요청이 이어받으면 → 범위는 탈퇴 유지');
select tst.ok((public.system_begin_account_deletion(:'A', 'data', :'O3')->>'reason') = 'in_progress', '이어받은 뒤에는 또 다른 작업 불가');
select tst.ok(not public.system_renew_account_deletion(:'A', :'O1'), '원래 작업자(되살아남)는 갱신 불가 → 스스로 멈춤');
select tst.ok(public.system_finish_account_deletion(:'A', :'O1', true)->>'reason' = 'not_owner', '원래 작업자는 완료 표시 불가');
reset role; delete from auth.users where id = :'A'; set role service_role;
select tst.ok(public.system_finish_account_deletion(:'A', :'O2', true)->>'status' = 'completed', 'Auth 계정 삭제 후 새 소유자가 완료 표시');
select tst.ok(tst.st(:'A') = 'completed:account', '최종 상태 completed:account');
select tst.ok(public.system_begin_account_deletion(:'A', 'data', :'O3')->>'reason' = 'completed', '탈퇴 완료 뒤 요청 → completed 로 거부');

-- ═════ 2. 범위 규칙 ═════
-- 데이터 삭제 진행 중 탈퇴 요청: 임대 중이면 거부, 만료 후에는 탈퇴로 넓혀 이어받음
select public.system_begin_account_deletion(:'B', 'data', :'O1');
select tst.ok(public.system_begin_account_deletion(:'B', 'account', :'O2')->>'reason' = 'in_progress', '데이터 삭제 진행 중 탈퇴 요청 → 거부(임대 중)');
reset role; select tst.expire(:'B'); set role service_role;
select tst.ok((public.system_begin_account_deletion(:'B', 'account', :'O2')->>'scope') = 'account', '중단된 데이터 삭제를 탈퇴 요청이 이어받으면 → 탈퇴');
-- 실패 후 재시도: 이전 시도가 실패면 새 요청 범위
select tst.ok(public.system_finish_account_deletion(:'B', :'O2', false, 'storage')->>'status' = 'failed', '탈퇴 실패 기록 (계정은 그대로)');
select tst.ok((public.system_begin_account_deletion(:'B', 'data', :'O3')->>'scope') = 'data', '실패한 탈퇴 뒤 데이터 삭제 요청 → 새 요청대로 데이터 삭제');
select tst.ok(public.system_finish_account_deletion(:'B', :'O3', true)->>'status' = 'cleared', '데이터 삭제 완료 → 기록 제거(잠금 해제)');
select tst.ok(tst.st(:'B') is null, '→ 탈퇴 기록 없음');
-- 계정이 이미 지워진 뒤 중단된 탈퇴: 이어받기 허용, 실패해도 '진행 중'으로 남아 다시 이어받을 수 있음
select public.system_begin_account_deletion(:'C', 'account', :'O1');
reset role; delete from auth.users where id = :'C'; select tst.expire(:'C'); set role service_role;
select tst.ok((public.system_begin_account_deletion(:'C', 'data', :'O2')->>'scope') = 'account', '계정 삭제 후 중단 → 이어받기(탈퇴)');
select tst.ok(public.system_finish_account_deletion(:'C', :'O2', false, 'storage')->>'status' = 'in_progress', '계정 없는 탈퇴의 실패 → failed 가 아니라 진행 중 유지(임대 해제)');
select tst.ok((select count(*) from public.system_stuck_account_deletions(0)) = 1, '→ 운영 점검이 다시 이어받을 목록에 있음');
select tst.ok(public.system_begin_account_deletion('44444444-4444-4444-4444-444444444444', 'account', :'O1')->>'reason' = 'no_user', '없는 사용자·진행 기록 없음 → no_user');
-- 데이터 삭제는 계정이 있어야 완료

select public.system_begin_account_deletion(:'B', 'data', :'O1');
reset role; delete from auth.users where id = :'B'; set role service_role;
select tst.ok(public.system_finish_account_deletion(:'B', :'O1', true)->>'reason' = 'auth_user_missing', '데이터 삭제 완료 표시인데 계정이 없음 → 거부');

-- ═════ 3. 예전 함수·권한 ═════
select tst.denied($$select public.system_begin_account_deletion('22222222-2222-2222-2222-222222222222'::uuid, 'data')$$, '0009 토큰 없는 시작 함수 차단', 'owner required');
select tst.denied($$select public.system_finish_account_deletion('22222222-2222-2222-2222-222222222222'::uuid, true)$$, '0009 토큰 없는 완료 함수 차단', 'owner required');
select tst.denied($$select public.system_touch_account_deletion('22222222-2222-2222-2222-222222222222'::uuid)$$, '0009 토큰 없는 갱신 함수 차단', 'owner required');
select tst.denied($$select public.system_begin_account_deletion('22222222-2222-2222-2222-222222222222', 'bogus', gen_random_uuid())$$, '잘못된 범위 거부', 'bad scope');
reset role; set role authenticated; select set_config('request.jwt.claim.sub', :'C', false);
select tst.denied($$select public.system_begin_account_deletion(auth.uid(), 'account', gen_random_uuid())$$, '사용자가 시작 함수 호출');
select tst.denied($$select public.system_finish_account_deletion(auth.uid(), gen_random_uuid(), true)$$, '사용자가 완료 함수 호출');
select tst.denied($$select public.system_renew_account_deletion(auth.uid(), gen_random_uuid())$$, '사용자가 갱신 함수 호출');
select tst.denied($$select public.system_account_deletion_status(auth.uid())$$, '사용자가 상태 함수 호출');
reset role; set role anon;
select tst.denied($$select public.system_yield_account_deletion(gen_random_uuid(), gen_random_uuid())$$, '익명이 양보 함수 호출');
reset role;
drop schema tst cascade;
