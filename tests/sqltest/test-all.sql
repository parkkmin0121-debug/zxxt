-- ZXXT DB 보안·정산 통합 테스트 (Supabase 스텁 + 마이그레이션 0001~0007 적용된 DB 에서 실행)
-- 결과: NOTICE 줄에 'OK |' 또는 'FAIL |'
\set ON_ERROR_STOP 1
\set A '11111111-1111-1111-1111-111111111111'
\set B '22222222-2222-2222-2222-222222222222'

create schema if not exists tst;
grant usage on schema tst to anon, authenticated, service_role;
create or replace function tst.ok(cond boolean, label text) returns void language plpgsql as $$
begin raise notice '% | %', case when cond then 'OK' else 'FAIL' end, label; end $$;
-- sql 을 실행했을 때 '권한 없음'(42501) 또는 특정 오류 문구가 나와야 OK
create or replace function tst.denied(q text, label text, expect text default null) returns void language plpgsql as $$
begin
  execute q;
  raise notice 'FAIL | % (실행됨)', label;
exception
  when insufficient_privilege then
    raise notice '% | % (권한 없음)', case when expect is null then 'OK' else 'FAIL' end, label;
  when others then
    if expect is not null and sqlerrm ilike '%' || expect || '%' then raise notice 'OK | % (%)', label, left(sqlerrm, 70);
    else raise notice 'FAIL | % (예상 밖 오류: %)', label, sqlerrm; end if;
end $$;
create or replace function tst.scalar(q text) returns text language plpgsql as $$
declare v text; begin execute q into v; return v; end $$;
grant execute on all functions in schema tst to anon, authenticated, service_role;

insert into auth.users (id, email) values (:'A','a@x.com'), (:'B','b@x.com');
update public.app_limits set per_user_daily = 10, per_user_monthly = 100, global_daily = 300, per_user_daily_failed = 2, ai_enabled = true, per_user_free_total = null; -- 무료 체험 한도(0012)는 test-free-trial.sql 에서 따로 검사
select tst.ok((select count(*) from public.profiles) = 2, '가입 시 프로필 자동 생성');

-- ═════════ 1. 사용자(authenticated) 권한 ═════════
set role authenticated; select set_config('request.jwt.claim.sub', :'A', false);
insert into public.body_measurements (user_id, height_cm) values (auth.uid(), 176);
select tst.ok(tst.scalar('select count(*) from public.body_measurements')::int = 1, '본인 치수 저장·조회');
select tst.denied($$insert into public.body_measurements (user_id, height_cm) values ('22222222-2222-2222-2222-222222222222', 170)$$, '타인 user_id 로 치수 삽입');
select tst.denied($$select public.consume_ai_quota('11111111-1111-1111-1111-111111111111'::uuid, 1)$$, '사용자가 예약 RPC 직접 호출');
select tst.denied($$select public.record_ai_step(gen_random_uuid(), '11111111-1111-1111-1111-111111111111'::uuid, 'x', 1, 'job', 'completed')$$, '사용자가 단계 기록 RPC 직접 호출');
select tst.denied($$select public.finish_ai_usage(gen_random_uuid(), '11111111-1111-1111-1111-111111111111'::uuid, 'x', 'failed', 0)$$, '사용자가 정산 RPC 직접 호출');
select tst.denied($$select public.admin_resolve_ai_usage(gen_random_uuid(), 'failed', 0, null, 'hack attempt')$$, '사용자가 관리자 정산 호출');
select tst.denied($$select public.handle_new_user()$$, '트리거 함수 직접 호출');
select tst.denied($$select public._ai_mark_stale(null)$$, '내부 stale 처리 함수 호출');
select tst.denied($$select public.consume_ai_quota(1)$$, '옛 예약 함수(사용자용) 남아 있지 않음', 'does not exist');
select tst.denied($$select token_hash from public.ai_usage$$, 'ai_usage.token_hash 열 읽기');
select tst.denied($$select jobs from public.ai_usage$$, 'ai_usage.jobs 열 읽기');
select tst.denied($$select * from public.ai_usage_review$$, '관리자 확인 뷰 읽기');
select tst.denied($$select * from public.ai_usage_audit$$, '감사 기록 읽기');
select tst.denied($$select * from public.app_limits$$, '한도 설정 읽기');
select tst.denied($$update public.app_limits set per_user_daily = 9999$$, '한도 설정 변경');
select tst.denied($$insert into public.ai_usage (user_id, units, token_hash) values (auth.uid(), 1, 'x')$$, 'ai_usage 직접 삽입');
select tst.ok(tst.scalar($$select (public.get_ai_quota())->>'daily_limit'$$) = '10', '본인 사용량 조회(get_ai_quota)는 가능');
insert into storage.objects (bucket_id, name) values ('user-photos', :'A' || '/p.jpg');
select tst.denied($$insert into storage.objects (bucket_id, name) values ('user-photos', '22222222-2222-2222-2222-222222222222/p.jpg')$$, 'Storage 타인 폴더 업로드');
select tst.denied($$insert into storage.objects (bucket_id, name) values ('clothing-models', '22222222-2222-2222-2222-222222222222/m.glb')$$, 'Storage 타인 폴더(GLB) 업로드');

-- 익명
reset role; set role anon; select set_config('request.jwt.claim.sub', '', false);
select tst.denied($$select public.get_ai_quota()$$, '익명: 사용량 조회');
select tst.denied($$select public.delete_my_account()$$, '익명: 탈퇴 함수');
select tst.ok(tst.scalar('select count(*) from public.body_measurements')::int = 0, '익명: 치수 0행');
reset role;

-- ═════════ 2. 서버(service_role) 예약·정산 ═════════
set role service_role; select set_config('request.jwt.claim.sub', '', false);
select tst.ok(public.consume_ai_quota(gen_random_uuid(), 1)->>'reason' = 'unauthenticated', '존재하지 않는 사용자 예약 거부');
select tst.ok(public.consume_ai_quota(:'A', 4)->>'reason' = 'bad_units', '4벌 예약 거부');

select public.consume_ai_quota(:'A', 3) as r \gset
select tst.ok((:'r'::json->>'ok')::boolean, '예약 성공(3벌)');
select tst.ok(public.consume_ai_quota(:'A', 1)->>'reason' = 'in_progress', '진행 중 동시 예약 거부');
select tst.ok(not public.record_ai_step((:'r'::json->>'usage_id')::uuid, :'A', 'wrong', 1, 'j1', 'completed', 1), '토큰 위조 단계 기록 거부');
select tst.ok(not public.record_ai_step((:'r'::json->>'usage_id')::uuid, :'B', :'r'::json->>'token', 1, 'j1', 'completed', 1), '다른 사용자 ID 로 단계 기록 거부');
select tst.denied(format($$select public.record_ai_step(%L::uuid, %L::uuid, %L, 9, 'j', 'completed')$$, :'r'::json->>'usage_id', :'A', :'r'::json->>'token'), '범위 밖 단계 번호', 'bad step');
select tst.ok(public.record_ai_step((:'r'::json->>'usage_id')::uuid, :'A', :'r'::json->>'token', 1, 'j1', 'completed', 1), '단계 1 완료 기록');
select tst.denied(format($$select public.finish_ai_usage(%L::uuid, %L::uuid, %L, 'failed', 0)$$, :'r'::json->>'usage_id', :'A', :'r'::json->>'token'), '완료 기록 있는데 failed 정산', 'zero charge');
select tst.denied(format($$select public.finish_ai_usage(%L::uuid, %L::uuid, %L, 'partial', 5)$$, :'r'::json->>'usage_id', :'A', :'r'::json->>'token'), '예약보다 많이 정산', 'bad settlement');
select tst.ok(public.finish_ai_usage((:'r'::json->>'usage_id')::uuid, :'A', :'r'::json->>'token', 'partial', 0, 0, 1, 'step2 failed'), 'partial 정산 (0 으로 보내도 완료 1 로 보정)');
select tst.ok(tst.scalar(format('select units_charged from public.ai_usage where id = %L', :'r'::json->>'usage_id')) = '1', '부분 성공 → 1회만 과금 기록');
select tst.ok(not public.finish_ai_usage((:'r'::json->>'usage_id')::uuid, :'A', :'r'::json->>'token', 'succeeded', 3), '이미 정산된 요청 재정산 거부');

-- 실패 반복 제한(2회)
select public.consume_ai_quota(:'A', 1) as f \gset
select public.finish_ai_usage((:'f'::json->>'usage_id')::uuid, :'A', :'f'::json->>'token', 'failed', 0, 0, null, 'pose');
select public.consume_ai_quota(:'A', 1) as f \gset
select public.finish_ai_usage((:'f'::json->>'usage_id')::uuid, :'A', :'f'::json->>'token', 'failed', 0, 0, null, 'pose');
select tst.ok(public.consume_ai_quota(:'A', 1)->>'reason' = 'too_many_failures', '하루 실패 2회 후 차단');
reset role; update public.app_limits set per_user_daily_failed = 10; set role service_role;

-- 시간 초과 → unsettled (관리자 정산 대상 1)
select public.consume_ai_quota(:'A', 3) as u \gset
select set_config('x.u', :'u'::json->>'usage_id', false) \gset
select public.record_ai_step(current_setting('x.u')::uuid, :'A', :'u'::json->>'token', 1, 'k1', 'completed', 1);
select public.record_ai_step(current_setting('x.u')::uuid, :'A', :'u'::json->>'token', 2, 'k2', 'completed', 1);
select public.record_ai_step(current_setting('x.u')::uuid, :'A', :'u'::json->>'token', 3, 'k3', 'unknown');
select tst.ok(public.finish_ai_usage(current_setting('x.u')::uuid, :'A', :'u'::json->>'token', 'unsettled', 2, 1, 2, 'timeout'), 'unsettled 정산(완료2 + 모름1)');

-- 정산 실패 → stale (관리자 정산 대상 2) : 서버가 finish 를 못 한 채 5분 경과
select public.consume_ai_quota(:'A', 2) as s \gset
select set_config('x.s', :'s'::json->>'usage_id', false) \gset
select public.record_ai_step(current_setting('x.s')::uuid, :'A', :'s'::json->>'token', 1, 's1', 'completed', 1);
-- 진행 중(5분 미만)인 요청은 관리자도 건드릴 수 없음
select tst.denied(format($$select public.admin_resolve_ai_usage(%L::uuid, 'partial', 1, 1, 'too early resolve')$$, current_setting('x.s')), '진행 중(5분 미만) 요청 관리자 정산 거부', 'only unsettled');
reset role; update public.ai_usage set created_at = now() - interval '6 minutes' where id = current_setting('x.s')::uuid; set role service_role;

-- ═════════ 3. 관리자 정산 위변조 방지 ═════════
-- 대상 1: units 3, 완료 2, 모름 1
select tst.denied(format($$select public.admin_resolve_ai_usage(%L::uuid, 'partial', 1, 1, 'FASHN 확인 결과')$$, current_setting('x.u')), '완료 기록(2)보다 적게 정산', 'below confirmed');
select tst.denied(format($$select public.admin_resolve_ai_usage(%L::uuid, 'failed', 0, 0, 'FASHN 확인 결과')$$, current_setting('x.u')), '완료 기록 있는데 failed 로 전액 환불', 'below confirmed');
select tst.denied(format($$select public.admin_resolve_ai_usage(%L::uuid, 'succeeded', 4, 4, 'FASHN 확인 결과')$$, current_setting('x.u')), '예약 수(3) 초과 정산', 'exceeds reserved');
select tst.denied(format($$select public.admin_resolve_ai_usage(%L::uuid, 'succeeded', 2, 2, 'FASHN 확인 결과')$$, current_setting('x.u')), 'succeeded 인데 일부만 과금', 'succeeded requires');
select tst.denied(format($$select public.admin_resolve_ai_usage(%L::uuid, 'partial', 3, 3, 'FASHN 확인 결과')$$, current_setting('x.u')), 'partial 인데 전부 과금', 'partial requires');
select tst.denied(format($$select public.admin_resolve_ai_usage(%L::uuid, 'pending', 2, 2, 'FASHN 확인 결과')$$, current_setting('x.u')), '허용되지 않는 상태값', 'bad status');
select tst.denied(format($$select public.admin_resolve_ai_usage(%L::uuid, 'partial', 2, 2, '')$$, current_setting('x.u')), '근거 메모 없이 정산', 'note required');
select tst.denied(format($$select public.admin_resolve_ai_usage(%L::uuid, 'partial', 2, -5, 'FASHN 확인 결과')$$, current_setting('x.u')), '음수 크레딧', 'credits must');
select tst.denied(format($$select public.admin_resolve_ai_usage(%L::uuid, 'partial', -1, 0, 'FASHN 확인 결과')$$, current_setting('x.u')), '음수 과금 수', 'units_charged must');
select tst.denied($$select public.admin_resolve_ai_usage(gen_random_uuid(), 'failed', 0, 0, 'FASHN 확인 결과')$$, '없는 요청 ID', 'not found');
select tst.ok((public.admin_resolve_ai_usage(current_setting('x.u')::uuid, 'partial', 2, 2, 'FASHN 대시보드: k3 실패(미과금)')->>'ok')::boolean, '정상 관리자 정산 (partial 2/3)');
select tst.denied(format($$select public.admin_resolve_ai_usage(%L::uuid, 'failed', 0, 0, '두 번째 정산 시도')$$, current_setting('x.u')), '이미 정산된 요청 재정산', 'only unsettled');
-- 대상 2: stale pending (units 2, 완료 1) → 다음 예약 때 unsettled 로 전환
select tst.ok((public.consume_ai_quota(:'B', 1)->>'ok')::boolean, '다른 사용자 예약은 영향 없음');
select tst.ok(public.consume_ai_quota(:'A', 1)->>'reason' is null, 'A 다음 예약 → 오래된 pending 을 unsettled 로 전환');
select tst.ok(tst.scalar(format('select status||'',''||units_charged||'',''||settled_by from public.ai_usage where id = %L', current_setting('x.s'))) = 'unsettled,1,stale', 'stale 전환: 완료 1회 반영, 환불 없음');
select tst.denied(format($$select public.admin_resolve_ai_usage(%L::uuid, 'failed', 0, 0, 'FASHN 확인 결과')$$, current_setting('x.s')), 'stale 대상: 완료 1 이 있는데 failed', 'below confirmed');
select tst.ok((public.admin_resolve_ai_usage(current_setting('x.s')::uuid, 'succeeded', 2, 2, 'FASHN 대시보드: s2 도 완료(과금)')->>'ok')::boolean, 'stale 대상: succeeded 2/2 정산');
select tst.ok(tst.scalar('select count(*) from public.ai_usage_audit')::int = 2, '감사 기록 2건 (정상 정산만 기록)');
select tst.ok(tst.scalar(format($$select (before->>'status')||'>'||(after->>'status') from public.ai_usage_audit where usage_id = %L$$, current_setting('x.u'))) = 'unsettled>partial', '감사 기록에 변경 전/후 저장');
reset role;

-- ═════════ 4. 사용자 화면용 사용량 ═════════
set role authenticated; select set_config('request.jwt.claim.sub', :'A', false);
select tst.ok(tst.scalar($$select (public.get_ai_quota())->>'under_review'$$) = '0', '관리자 정산 후 확인 중 0건');
select tst.ok(tst.scalar($$select count(*) from public.ai_usage$$)::int >= 1 and tst.scalar($$select count(*) from public.ai_usage where user_id <> auth.uid()$$)::int = 0, '본인 사용 기록(안전한 열)만 조회');
select set_config('request.jwt.claim.sub', :'B', false);
select tst.ok(tst.scalar($$select count(*) from public.ai_usage where user_id = '11111111-1111-1111-1111-111111111111'$$)::int = 0, 'B 는 A 의 사용 기록을 볼 수 없음');
select tst.ok(tst.scalar('select count(*) from public.body_measurements')::int = 0, 'B 는 A 의 치수를 볼 수 없음');

-- ═════════ 5. 탈퇴 ═════════
select set_config('request.jwt.claim.sub', :'A', false);
-- 0008 부터: 사용자가 직접 탈퇴 함수를 부를 수 없음 (서버가 Storage 파일을 먼저 지운 뒤 계정 삭제)
select tst.denied($$select public.delete_my_account()$$, '사용자가 탈퇴 RPC 직접 호출 (서버 API 로만 가능)');
reset role;
-- 서버(auth.admin.deleteUser) 와 같은 효과: auth.users 삭제 → cascade
delete from auth.users where id = :'A';
select tst.ok((select count(*) from public.ai_usage where user_id = :'A') + (select count(*) from public.body_measurements where user_id = :'A') + (select count(*) from public.ai_usage_audit a join public.ai_usage u on u.id = a.usage_id where u.user_id = :'A') = 0, '탈퇴 시 사용 기록·치수·감사 기록 삭제');
drop schema tst cascade;
