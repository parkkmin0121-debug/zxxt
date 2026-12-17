-- ZXXT · AI 피팅 사용량 제한 (API 비용 보호)
-- 0001_init.sql 다음에 SQL Editor 에서 실행하세요.
--
-- 구조
--  · app_limits : 한도 설정(한 줄짜리 표). 대시보드 Table Editor 에서 숫자만 바꾸면 즉시 적용
--  · ai_usage   : AI 호출 1건 = 1줄. 사용자는 '읽기'만 가능하고, 쓰기는 아래 함수로만 가능
--  · consume_ai_quota()  : 한도 확인 + 예약(원자적). 서버 API 가 FASHN 호출 '전'에 부른다
--  · finish_ai_usage()   : 결과 기록. 예약 때 받은 비밀 토큰이 있어야만 바꿀 수 있다
--                          (사용자가 직접 호출해서 '실패'로 바꿔 한도를 돌려받는 우회 차단)

create extension if not exists "pgcrypto";

create table if not exists public.app_limits (
  id boolean primary key default true check (id),       -- 항상 한 줄만 존재
  ai_enabled boolean not null default true,             -- false 면 전체 AI 피팅 중단 (긴급 차단 스위치)
  per_user_daily int not null default 10,               -- 사용자 1명 하루 최대 '옷 1벌 입히기' 횟수
  per_user_monthly int not null default 100,
  global_daily int not null default 300,                -- 서비스 전체 하루 최대 (예산 상한)
  updated_at timestamptz not null default now()
);
insert into public.app_limits (id) values (true) on conflict (id) do nothing;
alter table public.app_limits enable row level security;
-- 정책 없음 = 일반 사용자는 읽기/쓰기 불가 (함수 내부에서만 사용)

create table if not exists public.ai_usage (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null default 'fashn',
  units int not null check (units between 1 and 3),     -- 입힌 옷 벌 수 = FASHN 호출 수
  status text not null default 'pending' check (status in ('pending','succeeded','failed')),
  credits_used int,
  error text,
  token_hash text not null,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists ai_usage_user_created_idx on public.ai_usage(user_id, created_at desc);
create index if not exists ai_usage_created_idx on public.ai_usage(created_at desc);

alter table public.ai_usage enable row level security;
drop policy if exists "ai_usage: read own" on public.ai_usage;
create policy "ai_usage: read own" on public.ai_usage for select using (auth.uid() = user_id);
-- insert/update/delete 정책 없음 → 아래 security definer 함수로만 변경 가능

-- 한국 시간 기준 오늘 0시
create or replace function public._kst_day_start() returns timestamptz
language sql stable as $$ select (date_trunc('day', now() at time zone 'Asia/Seoul')) at time zone 'Asia/Seoul' $$;
create or replace function public._kst_month_start() returns timestamptz
language sql stable as $$ select (date_trunc('month', now() at time zone 'Asia/Seoul')) at time zone 'Asia/Seoul' $$;

create or replace function public.get_ai_quota()
returns json language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  lim public.app_limits;
  used_day int; used_month int;
begin
  if uid is null then raise exception 'not authenticated'; end if;
  select * into lim from public.app_limits where id;
  select coalesce(sum(units),0) into used_day from public.ai_usage
    where user_id = uid and status <> 'failed' and created_at >= public._kst_day_start();
  select coalesce(sum(units),0) into used_month from public.ai_usage
    where user_id = uid and status <> 'failed' and created_at >= public._kst_month_start();
  return json_build_object(
    'enabled', lim.ai_enabled,
    'daily_limit', lim.per_user_daily, 'daily_used', used_day,
    'daily_remaining', greatest(lim.per_user_daily - used_day, 0),
    'monthly_limit', lim.per_user_monthly, 'monthly_used', used_month);
end; $$;

create or replace function public.consume_ai_quota(p_units int)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare
  uid uuid := auth.uid();
  lim public.app_limits;
  used_day int; used_month int; used_global int;
  v_token text; v_id uuid;
begin
  if uid is null then return json_build_object('ok', false, 'reason', 'unauthenticated'); end if;
  if p_units is null or p_units < 1 or p_units > 3 then return json_build_object('ok', false, 'reason', 'bad_units'); end if;

  -- 같은 사용자의 동시 요청이 한도를 동시에 통과하지 못하도록 사용자 단위 잠금
  perform pg_advisory_xact_lock(hashtext('ai_quota:' || uid::text));

  select * into lim from public.app_limits where id;
  if not lim.ai_enabled then return json_build_object('ok', false, 'reason', 'disabled'); end if;

  -- 5분 넘게 '진행 중'인 건 서버가 중간에 죽은 것 → 실패 처리(한도 반환)
  update public.ai_usage set status = 'failed', error = 'stale', finished_at = now()
    where user_id = uid and status = 'pending' and created_at < now() - interval '5 minutes';

  if exists (select 1 from public.ai_usage where user_id = uid and status = 'pending') then
    return json_build_object('ok', false, 'reason', 'in_progress');
  end if;

  select coalesce(sum(units),0) into used_day from public.ai_usage
    where user_id = uid and status <> 'failed' and created_at >= public._kst_day_start();
  if used_day + p_units > lim.per_user_daily then
    return json_build_object('ok', false, 'reason', 'user_daily', 'limit', lim.per_user_daily, 'used', used_day);
  end if;

  select coalesce(sum(units),0) into used_month from public.ai_usage
    where user_id = uid and status <> 'failed' and created_at >= public._kst_month_start();
  if used_month + p_units > lim.per_user_monthly then
    return json_build_object('ok', false, 'reason', 'user_monthly', 'limit', lim.per_user_monthly, 'used', used_month);
  end if;

  perform pg_advisory_xact_lock(hashtext('ai_quota:global'));
  select coalesce(sum(units),0) into used_global from public.ai_usage
    where status <> 'failed' and created_at >= public._kst_day_start();
  if used_global + p_units > lim.global_daily then
    return json_build_object('ok', false, 'reason', 'global_daily');
  end if;

  v_token := encode(gen_random_bytes(24), 'hex');
  insert into public.ai_usage (user_id, units, token_hash)
    values (uid, p_units, encode(digest(v_token, 'sha256'), 'hex'))
    returning id into v_id;

  return json_build_object('ok', true, 'usage_id', v_id, 'token', v_token,
    'daily_remaining', lim.per_user_daily - used_day - p_units);
end; $$;

create or replace function public.finish_ai_usage(p_id uuid, p_token text, p_status text, p_credits int default null, p_error text default null)
returns boolean language plpgsql security definer set search_path = public, extensions as $$
declare n int;
begin
  if p_status not in ('succeeded','failed') then raise exception 'bad status'; end if;
  update public.ai_usage
     set status = p_status, credits_used = p_credits, error = left(p_error, 500), finished_at = now()
   where id = p_id
     and user_id = auth.uid()
     and status = 'pending'
     and token_hash = encode(digest(coalesce(p_token,''), 'sha256'), 'hex');
  get diagnostics n = row_count;
  return n = 1;
end; $$;

revoke all on function public.get_ai_quota() from public, anon;
-- 예약·정산 함수는 사용자에게 열지 않는다 (0007 에서 서버 전용 버전으로 교체됨, 위험 분석은 0007 머리말 참고)
revoke all on function public.consume_ai_quota(int) from public, anon, authenticated;
revoke all on function public.finish_ai_usage(uuid, text, text, int, text) from public, anon, authenticated;
grant execute on function public.get_ai_quota() to authenticated;
grant execute on function public.consume_ai_quota(int) to service_role;
grant execute on function public.finish_ai_usage(uuid, text, text, int, text) to service_role;
