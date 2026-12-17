-- 0009 무결성 강화 SQL 테스트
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
update public.app_limits set per_user_daily = 20, per_user_daily_failed = 10, per_user_free_total = null;

-- ═════ 1. 탈퇴 잠금 ═════
set role authenticated; select set_config('request.jwt.claim.sub', :'A', false);
insert into public.body_measurements (user_id, height_cm) values (auth.uid(), 176);
insert into storage.objects (bucket_id, name) values ('user-photos', :'A' || '/before.jpg');
select tst.ok(true, '평소에는 업로드·저장 가능');
select tst.denied($$select public._account_writable('22222222-2222-2222-2222-222222222222')$$, '사용자가 남의 계정 상태 조회 (ID 존재 여부 탐색)');
reset role; set role service_role;
select tst.ok((public.system_begin_account_deletion(:'A', 'account', 'aaaaaaaa-0000-0000-0000-000000000001')->>'ok')::boolean, '탈퇴 시작 기록');
select tst.ok(public.system_begin_account_deletion(:'A', 'account', 'aaaaaaaa-0000-0000-0000-000000000002')->>'reason' = 'in_progress', '같은 탈퇴 동시 시작 → 진행 중');
select tst.ok(public.consume_ai_quota(:'A', 1)->>'reason' = 'account_deleting', '탈퇴 진행 중 AI 예약 차단');
reset role; set role authenticated; select set_config('request.jwt.claim.sub', :'A', false);
select tst.denied($$insert into storage.objects (bucket_id, name) values ('user-photos', '11111111-1111-1111-1111-111111111111/during.jpg')$$, '탈퇴 진행 중 Storage 업로드 차단');
select tst.denied($$insert into public.body_measurements (user_id, height_cm) values (auth.uid(), 180)$$, '탈퇴 진행 중 치수 추가 차단');
select tst.ok(tst.scalar($$with u as (update public.body_measurements set height_cm = 181 where user_id = auth.uid() returning 1) select count(*) from u$$) = '0', '탈퇴 진행 중 치수 수정 → 0행 반영');
select tst.ok(tst.scalar($$select count(*) from public.body_measurements$$) = '1', '본인 데이터 읽기는 가능(삭제 전 확인용)');
reset role; set role service_role;
-- (0010) 서버가 멈춰 임대가 끝남 → 이어받기 가능
reset role; update public.account_deletions set lease_until = now() - interval '1 second' where user_id = :'A'; set role service_role;
select tst.ok(tst.scalar('select count(*) from public.system_stuck_account_deletions(0)') = '1', '멈춘 탈퇴 감지');
select tst.ok((public.system_begin_account_deletion(:'A', 'account', 'aaaaaaaa-0000-0000-0000-000000000003')->>'attempt')::int = 2, '멈춘 탈퇴 다시 시작 (시도 2)');
-- 실패 → 잠금 해제
select public.system_finish_account_deletion(:'A', 'aaaaaaaa-0000-0000-0000-000000000003', false, 'storage error');
reset role; set role authenticated; select set_config('request.jwt.claim.sub', :'A', false);
insert into storage.objects (bucket_id, name) values ('user-photos', :'A' || '/after-fail.jpg');
select tst.ok(true, '탈퇴 실패 후에는 다시 사용 가능');
reset role; set role service_role;
-- 성공: 계정 삭제 + 묘비
select public.system_begin_account_deletion(:'A', 'account', 'aaaaaaaa-0000-0000-0000-000000000004');
reset role; delete from auth.users where id = :'A'; set role service_role;
select public.system_finish_account_deletion(:'A', 'aaaaaaaa-0000-0000-0000-000000000004', true);
select tst.ok(tst.scalar(format($$select status from public.account_deletions where user_id = %L$$, :'A')) = 'completed', '탈퇴 완료 → 묘비 기록');
reset role; set role authenticated; select set_config('request.jwt.claim.sub', :'A', false);  -- 아직 만료 안 된 토큰
select tst.denied($$insert into storage.objects (bucket_id, name) values ('user-photos', '11111111-1111-1111-1111-111111111111/zombie.jpg')$$, '탈퇴 후 남은 토큰으로 업로드 차단');
reset role; set role service_role;
select tst.ok(public.system_cleanup_deletion_tombstones(7) = 0, '최근 묘비는 유지');
reset role; update public.account_deletions set updated_at = now() - interval '8 days'; set role service_role;
select tst.ok(public.system_cleanup_deletion_tombstones(7) = 1, '7일 지난 묘비 정리');
-- 데이터 삭제(계정 유지)는 끝나면 잠금 해제
select public.system_begin_account_deletion(:'B', 'data', 'aaaaaaaa-0000-0000-0000-000000000001');
reset role; set role authenticated; select set_config('request.jwt.claim.sub', :'B', false);
select tst.denied($$insert into public.saved_outfits (user_id, name) values (auth.uid(), 'x')$$, '데이터 삭제 진행 중 저장 차단');
reset role; set role service_role;
select public.system_finish_account_deletion(:'B', 'aaaaaaaa-0000-0000-0000-000000000001', true);
reset role; set role authenticated; select set_config('request.jwt.claim.sub', :'B', false);
insert into public.saved_outfits (user_id, name) values (auth.uid(), 'after');
select tst.ok(true, '데이터 삭제 완료 후 다시 저장 가능');
select tst.denied($$select public.system_begin_account_deletion(auth.uid(), 'account', gen_random_uuid())$$, '사용자가 탈퇴 상태 함수 직접 호출');
select tst.denied($$select * from public.account_deletions$$, '사용자가 탈퇴 기록 표 조회');
reset role;

-- ═════ 2. 멱등성: 같은 키 + 다른 내용 ═════
set role service_role;
select tst.ok(public.consume_ai_quota(:'B', 1, 'idem-hash-0001', null, repeat('a', 64))->>'ok' = 'true', '첫 요청');
select tst.ok(public.consume_ai_quota(:'B', 1, 'idem-hash-0001', null, repeat('b', 64))->>'reason' = 'idempotency_mismatch', '같은 키 + 다른 요청 내용 → 거부');
select tst.ok(public.consume_ai_quota(:'B', 1, 'idem-hash-0001', null, repeat('a', 64))->>'reason' = 'in_progress', '같은 키 + 같은 내용 → 진행 중');
select tst.ok(public.consume_ai_quota(:'B', 1, 'idem-hash-0002', null, 'not-a-hash')->>'reason' = 'bad_request_hash', '잘못된 지문 형식 거부');
select tst.ok(tst.scalar($$select count(*) from public.ai_usage where idempotency_key like 'idem-hash-%'$$) = '1', '사용 기록은 1건뿐');

-- ═════ 3. AI 결과 저장 (중복 없음) ═════
reset role; delete from public.ai_usage where status = 'pending'; set role service_role;
select public.consume_ai_quota(:'B', 2, 'store-0001', '[{"itemId":"sample-slacks-01"},{"itemId":"sample-tee-01"}]', repeat('c', 64)) as u \gset
select tst.denied(format($$select public.system_store_ai_result(%L::uuid, '22222222-2222-2222-2222-222222222222/other.jpg', 1)$$, :'u'::json->>'usage_id'), '정해진 경로가 아니면 거부', 'bad path');
select tst.denied(format($$select public.system_store_ai_result(%L::uuid, %L, 3)$$, :'u'::json->>'usage_id', :'B' || '/ai-' || (:'u'::json->>'usage_id') || '.jpg'), '예약보다 많은 단계 거부', 'bad steps');
select tst.ok((public.system_store_ai_result((:'u'::json->>'usage_id')::uuid, :'B' || '/ai-' || (:'u'::json->>'usage_id') || '.jpg', 1)->>'existed') = 'false', '부분 결과(1벌) 저장');
select tst.ok((public.system_store_ai_result((:'u'::json->>'usage_id')::uuid, :'B' || '/ai-' || (:'u'::json->>'usage_id') || '.jpg', 1)->>'existed') = 'true', '같은 결과 다시 기록 → 기존 레코드 반환');
select tst.ok((public.system_store_ai_result((:'u'::json->>'usage_id')::uuid, :'B' || '/ai-' || (:'u'::json->>'usage_id') || '.jpg', 2, 'recovery')->>'steps') = '2', '더 많이 입힌 결과(복구) → 같은 레코드 갱신');
select tst.ok(tst.scalar(format($$select count(*) from public.fitting_results where meta->>'usage_id' = %L$$, :'u'::json->>'usage_id')) = '1', '결과 레코드는 1건');
select tst.ok(tst.scalar(format($$select jsonb_array_length(s.items) from public.fitting_sessions s join public.fitting_results r on r.session_id = s.id where r.meta->>'usage_id' = %L$$, :'u'::json->>'usage_id')) = '2', '옷 정보도 2벌로 갱신');
select tst.ok((public.system_ai_result_status((:'u'::json->>'usage_id')::uuid)->>'steps') = '2', '결과 상태 조회');
select tst.ok((public.system_ai_result_status(gen_random_uuid())->>'result_id') is null, '없는 기록 상태 조회 → 결과 없음');
reset role;
-- 유일 인덱스: 직접 중복 삽입도 DB 가 막음
select tst.denied(format($$insert into public.fitting_results (session_id, user_id, image_path, provider, is_ai_generated, meta) select session_id, user_id, 'dup', 'fashn', true, meta from public.fitting_results where meta->>'usage_id' = %L$$, :'u'::json->>'usage_id'), 'DB 유일 인덱스: 같은 사용 기록 결과 중복 금지', 'duplicate key');

-- ═════ 4. 정리 보호 ═════
set role service_role;
select tst.ok(tst.scalar(format($$select count(*) from public.system_referenced_paths('fitting-results') p where p = %L$$, :'B' || '/ai-' || (:'u'::json->>'usage_id') || '.jpg')) >= '1', '진행 중 사용 기록의 결과 경로는 정리 대상에서 제외');
-- 파일 누락 → 복구 재예약
reset role; update public.ai_usage set jobs = '[{"step":1,"job_id":"jx1","outcome":"completed"},{"step":2,"job_id":"jx2","outcome":"completed"}]', status = 'succeeded', units_charged = 2 where id = (:'u'::json->>'usage_id')::uuid; set role service_role;
select tst.ok(public.system_rearm_recovery((:'u'::json->>'usage_id')::uuid, 'file missing'), '결과 파일 누락 → 복구 재예약');
select tst.ok(not public.system_rearm_recovery((:'u'::json->>'usage_id')::uuid, 'again'), '이미 복구 대기면 중복 예약 안 함');
select tst.ok(tst.scalar(format($$select recovery->>'job_id' from public.ai_usage where id = %L$$, :'u'::json->>'usage_id')) = 'jx2', '마지막 완료 작업으로 복구');

-- ═════ 5. 리스 ═════
select tst.ok(public.system_acquire_lease('reconcile', 'w1', 60), '작업자 1 리스 획득');
select tst.ok(not public.system_acquire_lease('reconcile', 'w2', 60), '작업자 2 동시 실행 차단');
select public.system_release_lease('reconcile', 'w1');
select tst.ok(public.system_acquire_lease('reconcile', 'w2', 60), '해제 후 다른 작업자 획득');
reset role; update public.ops_leases set expires_at = now() - interval '1 second'; set role service_role;
select tst.ok(public.system_acquire_lease('reconcile', 'w3', 60), '만료된 리스는 넘겨받음 (작업자가 죽은 경우)');
reset role;
set role authenticated; select set_config('request.jwt.claim.sub', :'B', false);
select tst.denied($$select public.system_store_ai_result(gen_random_uuid(), 'x', 1)$$, '사용자가 결과 저장 함수 호출');
select tst.denied($$select public.system_acquire_lease('x', 'y', 1)$$, '사용자가 리스 함수 호출');
select tst.denied($$select * from public.ops_leases$$, '사용자가 리스 표 조회');
reset role;
drop schema tst cascade;
