-- 서버 통합 테스트용 기본 사용자 (A, B, C)
insert into auth.users (id, email) values
 ('11111111-1111-1111-1111-111111111111','a@test.dev'),
 ('22222222-2222-2222-2222-222222222222','b@test.dev'),
 ('33333333-3333-3333-3333-333333333333','c@test.dev') on conflict do nothing;
-- 무료 체험 평생 한도(0012)는 서버 통합 테스트 대부분과 무관하므로 끔.
-- 무료 체험 동작은 api-test.mjs(sb) 의 '무료 체험' 항목과 sqltest/test-free-trial.sql 에서 따로 켜서 검사한다.
update public.app_limits set per_user_free_total = null;
