-- ZXXT · AI 피팅 사용량 '정산' 개선 (0002 다음에 실행)
--
-- 바뀐 점
--  1) 예약한 횟수(units)와 실제로 비용이 발생한 횟수(units_charged)를 따로 기록
--     · succeeded : 모든 옷 생성 완료              → units_charged = units
--     · partial   : 일부만 생성되고 나머지 실패      → units_charged = 생성된 벌 수 (사용자에게 부분 결과 제공)
--     · failed    : 하나도 생성되지 않음(FASHN 미과금) → units_charged = 0
--     · unsettled : 결과를 확정할 수 없음(시간 초과·정산 실패) → 관리자 확인 전까지 예약 전체를 사용량으로 계산
--  2) 단계별 기록(record_ai_step): FASHN 작업 ID 와 결과를 즉시 남겨, 최종 정산이 실패해도 복구 가능
--  3) 실패 반복 제한: 하루 실패 횟수 한도(per_user_daily_failed) — 무료 재시도 악용 방지
--  4) 서버가 죽거나 정산 기록이 실패해 5분 넘게 'pending' 인 건 → 'unsettled' 로 전환(환불하지 않음)
--  5) 관리자 정산 함수(admin_resolve_ai_usage) — service_role 만 실행 가능

alter table public.ai_usage add column if not exists units_charged int;
alter table public.ai_usage add column if not exists unknown_units int not null default 0;
alter table public.ai_usage add column if not exists jobs jsonb not null default '[]'::jsonb;
alter table public.ai_usage add column if not exists settled_by text;
alter table public.ai_usage add column if not exists admin_note text;

alter table public.ai_usage drop constraint if exists ai_usage_status_check;
alter table public.ai_usage add constraint ai_usage_status_check
  check (status in ('pending','succeeded','partial','failed','unsettled'));
alter table public.ai_usage drop constraint if exists ai_usage_units_charged_check;
alter table public.ai_usage add constraint ai_usage_units_charged_check
  check (units_charged is null or (units_charged between 0 and units and unknown_units between 0 and units - units_charged));

-- 0002 에서 실패로 기록된 기존 행 정리
update public.ai_usage set units_charged = case when status = 'succeeded' then units else 0 end where units_charged is null and status <> 'pending';

alter table public.app_limits add column if not exists per_user_daily_failed int not null default 8;

create index if not exists ai_usage_unsettled_idx on public.ai_usage(created_at) where status = 'unsettled';

-- 한도 계산에 쓰는 '사용한 횟수'
create or replace function public._ai_units_counted(p_status text, p_units int, p_charged int)
returns int language sql immutable as $$
  select case when p_status in ('pending','unsettled') then p_units else coalesce(p_charged, 0) end
$$;

-- 기록된 단계 중 '완료'된 수
create or replace function public._ai_jobs_count(p_jobs jsonb, p_outcome text)
returns int language sql immutable as $$
  select count(*)::int from jsonb_array_elements(coalesce(p_jobs, '[]'::jsonb)) j where j->>'outcome' = p_outcome
$$;

-- 오래된 pending → unsettled (환불하지 않고 관리자 확인 대상으로)
-- units_charged = 기록상 '완료'된 단계 수, unknown_units = 완료도 실패도 확인되지 않은 단계 수
create or replace function public._ai_mark_stale(p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.ai_usage u
     set status = 'unsettled',
         units_charged = c.done,
         unknown_units = greatest(0, u.units - c.done - least(c.fail, u.units - c.done)),
         error = coalesce(u.error, 'stale: 서버 정산 기록 없음'),
         settled_by = 'stale',
         finished_at = now()
    from (select id, least(units, public._ai_jobs_count(jobs, 'completed')) as done, public._ai_jobs_count(jobs, 'failed') as fail
            from public.ai_usage
           where status = 'pending' and created_at < now() - interval '5 minutes'
             and (p_user is null or user_id = p_user)) c
   where u.id = c.id;
end; $$;
revoke all on function public._ai_mark_stale(uuid) from public, anon, authenticated;

create or replace function public.get_ai_quota()
returns json language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  lim public.app_limits;
  used_day int; used_month int; failed_day int; review int;
begin
  if uid is null then raise exception 'not authenticated'; end if;
  select * into lim from public.app_limits where id;
  select coalesce(sum(public._ai_units_counted(status, units, units_charged)),0) into used_day from public.ai_usage
    where user_id = uid and created_at >= public._kst_day_start();
  select coalesce(sum(public._ai_units_counted(status, units, units_charged)),0) into used_month from public.ai_usage
    where user_id = uid and created_at >= public._kst_month_start();
  select count(*) into failed_day from public.ai_usage
    where user_id = uid and status = 'failed' and created_at >= public._kst_day_start();
  select count(*) into review from public.ai_usage where user_id = uid and status = 'unsettled';
  return json_build_object(
    'enabled', lim.ai_enabled,
    'daily_limit', lim.per_user_daily, 'daily_used', used_day,
    'daily_remaining', greatest(lim.per_user_daily - used_day, 0),
    'monthly_limit', lim.per_user_monthly, 'monthly_used', used_month,
    'failed_today', failed_day, 'failed_limit', lim.per_user_daily_failed,
    'under_review', review);
end; $$;

create or replace function public.consume_ai_quota(p_units int)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare
  uid uuid := auth.uid();
  lim public.app_limits;
  used_day int; used_month int; used_global int; failed_day int;
  v_token text; v_id uuid;
begin
  if uid is null then return json_build_object('ok', false, 'reason', 'unauthenticated'); end if;
  if p_units is null or p_units < 1 or p_units > 3 then return json_build_object('ok', false, 'reason', 'bad_units'); end if;

  perform pg_advisory_xact_lock(hashtext('ai_quota:' || uid::text));
  select * into lim from public.app_limits where id;
  if not lim.ai_enabled then return json_build_object('ok', false, 'reason', 'disabled'); end if;

  perform public._ai_mark_stale(uid);

  if exists (select 1 from public.ai_usage where user_id = uid and status = 'pending') then
    return json_build_object('ok', false, 'reason', 'in_progress');
  end if;

  select count(*) into failed_day from public.ai_usage
    where user_id = uid and status = 'failed' and created_at >= public._kst_day_start();
  if failed_day >= lim.per_user_daily_failed then
    return json_build_object('ok', false, 'reason', 'too_many_failures', 'limit', lim.per_user_daily_failed);
  end if;

  select coalesce(sum(public._ai_units_counted(status, units, units_charged)),0) into used_day from public.ai_usage
    where user_id = uid and created_at >= public._kst_day_start();
  if used_day + p_units > lim.per_user_daily then
    return json_build_object('ok', false, 'reason', 'user_daily', 'limit', lim.per_user_daily, 'used', used_day);
  end if;

  select coalesce(sum(public._ai_units_counted(status, units, units_charged)),0) into used_month from public.ai_usage
    where user_id = uid and created_at >= public._kst_month_start();
  if used_month + p_units > lim.per_user_monthly then
    return json_build_object('ok', false, 'reason', 'user_monthly', 'limit', lim.per_user_monthly, 'used', used_month);
  end if;

  perform pg_advisory_xact_lock(hashtext('ai_quota:global'));
  select coalesce(sum(public._ai_units_counted(status, units, units_charged)),0) into used_global from public.ai_usage
    where created_at >= public._kst_day_start();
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

-- 단계 기록: FASHN 작업을 '접수'/'완료'/'실패'/'모름' 할 때마다 즉시 남긴다
create or replace function public.record_ai_step(p_id uuid, p_token text, p_step int, p_job_id text, p_outcome text, p_credits int default null)
returns boolean language plpgsql security definer set search_path = public, extensions as $$
declare n int;
begin
  if p_outcome not in ('submitted','completed','failed','unknown') then raise exception 'bad outcome'; end if;
  if p_step < 1 or p_step > 3 then raise exception 'bad step'; end if;
  update public.ai_usage
     set jobs = coalesce((select jsonb_agg(j) from jsonb_array_elements(jobs) j where (j->>'step')::int <> p_step), '[]'::jsonb)
                || jsonb_build_array(jsonb_build_object('step', p_step, 'job_id', left(p_job_id, 100), 'outcome', p_outcome, 'credits', p_credits, 'at', now()))
   where id = p_id and user_id = auth.uid() and status = 'pending'
     and token_hash = encode(digest(coalesce(p_token,''), 'sha256'), 'hex');
  get diagnostics n = row_count;
  return n = 1;
end; $$;

drop function if exists public.finish_ai_usage(uuid, text, text, int, text);

create or replace function public.finish_ai_usage(
  p_id uuid, p_token text, p_status text, p_units_charged int, p_unknown_units int default 0,
  p_credits int default null, p_error text default null)
returns boolean language plpgsql security definer set search_path = public, extensions as $$
declare
  r public.ai_usage;
  completed int;
  charged int;
begin
  select * into r from public.ai_usage
   where id = p_id and user_id = auth.uid() and status = 'pending'
     and token_hash = encode(digest(coalesce(p_token,''), 'sha256'), 'hex')
   for update;
  if not found then return false; end if;

  -- 이미 '완료'로 기록된 단계보다 적게 정산할 수 없음 (과소 정산 방지)
  completed := least(r.units, public._ai_jobs_count(r.jobs, 'completed'));
  charged := greatest(coalesce(p_units_charged, 0), completed);
  if charged > r.units or p_unknown_units < 0 or charged + p_unknown_units > r.units then raise exception 'bad settlement'; end if;

  if p_status = 'succeeded' and charged <> r.units then raise exception 'succeeded requires all units charged'; end if;
  if p_status = 'failed' and (charged <> 0 or p_unknown_units <> 0) then raise exception 'failed requires zero charge'; end if;
  if p_status = 'partial' and (charged = 0 or charged = r.units or p_unknown_units <> 0) then raise exception 'partial requires 0 < charged < units'; end if;
  if p_status = 'unsettled' and p_unknown_units = 0 then raise exception 'unsettled requires unknown units'; end if;
  if p_status not in ('succeeded','partial','failed','unsettled') then raise exception 'bad status'; end if;

  update public.ai_usage
     set status = p_status, units_charged = charged, unknown_units = p_unknown_units,
         credits_used = p_credits, error = left(p_error, 500), settled_by = 'server', finished_at = now()
   where id = p_id;
  return true;
end; $$;

-- 관리자 정산 (Supabase 대시보드 SQL Editor 또는 service_role 키로만 실행)
-- (0007 에서 검증·감사 기록을 갖춘 버전으로 교체됨. 재실행 시 반환형이 달라 먼저 삭제)
drop function if exists public.admin_resolve_ai_usage(uuid, text, int, int, text);
create or replace function public.admin_resolve_ai_usage(p_id uuid, p_status text, p_units_charged int, p_credits int default null, p_note text default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if p_status not in ('succeeded','partial','failed') then raise exception 'bad status'; end if;
  update public.ai_usage
     set status = p_status, units_charged = p_units_charged, unknown_units = 0, credits_used = coalesce(p_credits, credits_used),
         admin_note = left(p_note, 500), settled_by = 'admin', finished_at = coalesce(finished_at, now())
   where id = p_id and status in ('unsettled','pending');
  get diagnostics n = row_count;
  return n = 1;
end; $$;

-- 관리자 확인 목록 (0007 에서 사용자 접근 권한 회수)
create or replace view public.ai_usage_review with (security_invoker = true) as
  select id, user_id, units, units_charged, unknown_units, credits_used, jobs, error, settled_by, created_at, finished_at
    from public.ai_usage where status = 'unsettled' order by created_at;

-- 예약·정산 함수는 사용자에게 열지 않는다 (0007 에서 서버 전용 버전으로 교체됨)
revoke all on function public.consume_ai_quota(int) from public, anon, authenticated;
revoke all on function public.record_ai_step(uuid, text, int, text, text, int) from public, anon, authenticated;
revoke all on function public.finish_ai_usage(uuid, text, text, int, int, int, text) from public, anon, authenticated;
revoke all on function public.admin_resolve_ai_usage(uuid, text, int, int, text) from public, anon, authenticated;
grant execute on function public.record_ai_step(uuid, text, int, text, text, int) to service_role;
grant execute on function public.finish_ai_usage(uuid, text, text, int, int, int, text) to service_role;
grant execute on function public.admin_resolve_ai_usage(uuid, text, int, int, text) to service_role;
