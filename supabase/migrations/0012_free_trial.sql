-- 0012 · v1 MVP 무료 체험 횟수 (사용자별 '평생' 무료 이용 한도)
--
-- 목적: 결제 기능이 없는 v1 에서 한 사용자가 쓸 수 있는 AI 피팅 총 횟수를 제한한다.
--  · 기존 하루·한 달·서비스 전체 한도, 실패 반복 제한, 진행 중 중복 차단, 멱등성(같은 요청 재전송 시 중복 차감 없음)은 그대로.
--  · 세는 방법은 기존 한도와 같다 (_ai_units_counted: 실제 비용이 났거나 모르는 벌 수만 셈, 실패해 비용 없는 건 0).
--  · per_user_free_total 이 null 이면 무료 체험 한도 없음 (v2 에서 유료 요금제 도입 시 사용).
--  · 계정을 탈퇴하면 사용 기록도 지워지므로 재가입 시 다시 체험 가능 — 알려진 한계 (README).
--
-- 기존 마이그레이션은 수정하지 않고, 0009 의 consume_ai_quota · 0005 의 get_ai_quota 를 같은 시그니처로 교체한다.

alter table public.app_limits add column if not exists per_user_free_total int default 5
  check (per_user_free_total is null or per_user_free_total >= 0);
comment on column public.app_limits.per_user_free_total is '사용자 1명이 평생 쓸 수 있는 무료 AI 피팅 횟수(옷 1벌 = 1). null = 제한 없음';

-- ───────────── 예약 (서버 전용) ─────────────
create or replace function public.consume_ai_quota(p_user uuid, p_units int, p_idem text default null, p_meta jsonb default null, p_req_hash text default null)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare
  lim public.app_limits;
  ex public.ai_usage;
  used_day int; used_month int; used_total int; used_global int; used_global_month int; failed_day int;
  v_token text; v_id uuid; circuit text;
begin
  if p_user is null or not exists (select 1 from auth.users where id = p_user) then
    return json_build_object('ok', false, 'reason', 'unauthenticated');
  end if;
  if p_units is null or p_units < 1 or p_units > 3 then return json_build_object('ok', false, 'reason', 'bad_units'); end if;
  if p_idem is not null and p_idem !~ '^[A-Za-z0-9_-]{8,64}$' then return json_build_object('ok', false, 'reason', 'bad_idempotency_key'); end if;
  if p_req_hash is not null and p_req_hash !~ '^[0-9a-f]{64}$' then return json_build_object('ok', false, 'reason', 'bad_request_hash'); end if;
  if p_meta is not null and (jsonb_typeof(p_meta) <> 'array' or jsonb_array_length(p_meta) > 3 or length(p_meta::text) > 2000) then
    return json_build_object('ok', false, 'reason', 'bad_meta');
  end if;

  perform pg_advisory_xact_lock(hashtext('ai_quota:' || p_user::text));

  -- 같은 요청 재전송: 한도 검사보다 먼저 (이미 차감된 요청을 다시 보내도 '무료 횟수 소진'이 아니라 중복으로 처리)
  if p_idem is not null then
    select * into ex from public.ai_usage where user_id = p_user and idempotency_key = p_idem;
    if found then
      if ex.request_hash is not null and p_req_hash is not null and ex.request_hash <> p_req_hash then
        return json_build_object('ok', false, 'reason', 'idempotency_mismatch');
      end if;
      return json_build_object('ok', false, 'reason', case when ex.status = 'pending' then 'in_progress' else 'duplicate' end,
        'duplicate', true, 'status', ex.status, 'units_charged', ex.units_charged, 'delivered_steps', ex.delivered_steps);
    end if;
  end if;

  if not public._account_writable(p_user) then return json_build_object('ok', false, 'reason', 'account_deleting'); end if;

  select * into lim from public.app_limits where id;
  if not lim.ai_enabled then return json_build_object('ok', false, 'reason', 'disabled'); end if;

  perform public._ai_mark_stale(p_user);
  if exists (select 1 from public.ai_usage where user_id = p_user and status = 'pending') then
    return json_build_object('ok', false, 'reason', 'in_progress');
  end if;

  select count(*) into failed_day from public.ai_usage
    where user_id = p_user and status = 'failed' and created_at >= public._kst_day_start();
  if failed_day >= lim.per_user_daily_failed then
    return json_build_object('ok', false, 'reason', 'too_many_failures', 'limit', lim.per_user_daily_failed);
  end if;

  -- 무료 체험 (평생)
  select coalesce(sum(public._ai_units_counted(status, units, units_charged)),0) into used_total from public.ai_usage
    where user_id = p_user;
  if lim.per_user_free_total is not null and used_total + p_units > lim.per_user_free_total then
    return json_build_object('ok', false, 'reason', 'free_trial_used', 'limit', lim.per_user_free_total, 'used', used_total);
  end if;

  select coalesce(sum(public._ai_units_counted(status, units, units_charged)),0) into used_day from public.ai_usage
    where user_id = p_user and created_at >= public._kst_day_start();
  if used_day + p_units > lim.per_user_daily then
    return json_build_object('ok', false, 'reason', 'user_daily', 'limit', lim.per_user_daily, 'used', used_day);
  end if;
  select coalesce(sum(public._ai_units_counted(status, units, units_charged)),0) into used_month from public.ai_usage
    where user_id = p_user and created_at >= public._kst_month_start();
  if used_month + p_units > lim.per_user_monthly then
    return json_build_object('ok', false, 'reason', 'user_monthly', 'limit', lim.per_user_monthly, 'used', used_month);
  end if;

  perform pg_advisory_xact_lock(hashtext('ai_quota:global'));
  select * into lim from public.app_limits where id;
  circuit := public._ai_provider_check(lim);
  if circuit in ('open','opened') then return json_build_object('ok', false, 'reason', 'provider_down'); end if;

  select coalesce(sum(public._ai_units_counted(status, units, units_charged)),0) into used_global from public.ai_usage
    where created_at >= public._kst_day_start();
  if used_global + p_units > lim.global_daily then return json_build_object('ok', false, 'reason', 'global_daily'); end if;
  select coalesce(sum(public._ai_units_counted(status, units, units_charged)),0) into used_global_month from public.ai_usage
    where created_at >= public._kst_month_start();
  if used_global_month + p_units > lim.global_monthly then return json_build_object('ok', false, 'reason', 'global_monthly'); end if;

  v_token := encode(gen_random_bytes(24), 'hex');
  insert into public.ai_usage (user_id, units, token_hash, idempotency_key, request_meta, request_hash)
    values (p_user, p_units, encode(digest(v_token, 'sha256'), 'hex'), p_idem, p_meta, p_req_hash)
    returning id into v_id;

  return json_build_object('ok', true, 'usage_id', v_id, 'token', v_token,
    'daily_remaining', lim.per_user_daily - used_day - p_units,
    'free_remaining', case when lim.per_user_free_total is null then null else lim.per_user_free_total - used_total - p_units end);
end; $$;

-- ───────────── 남은 횟수 조회 (로그인 사용자 본인) ─────────────
create or replace function public.get_ai_quota()
returns json language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  lim public.app_limits;
  used_day int; used_month int; used_total int; failed_day int; review int;
begin
  if uid is null then raise exception 'not authenticated'; end if;
  select * into lim from public.app_limits where id;
  select coalesce(sum(public._ai_units_counted(status, units, units_charged)),0) into used_day from public.ai_usage
    where user_id = uid and created_at >= public._kst_day_start();
  select coalesce(sum(public._ai_units_counted(status, units, units_charged)),0) into used_month from public.ai_usage
    where user_id = uid and created_at >= public._kst_month_start();
  select coalesce(sum(public._ai_units_counted(status, units, units_charged)),0) into used_total from public.ai_usage
    where user_id = uid;
  select count(*) into failed_day from public.ai_usage
    where user_id = uid and status = 'failed' and created_at >= public._kst_day_start();
  select count(*) into review from public.ai_usage where user_id = uid and status = 'unsettled';
  return json_build_object(
    'enabled', lim.ai_enabled,
    'daily_limit', lim.per_user_daily, 'daily_used', used_day,
    'daily_remaining', greatest(lim.per_user_daily - used_day, 0),
    'monthly_limit', lim.per_user_monthly, 'monthly_used', used_month,
    'free_limit', lim.per_user_free_total, 'free_used', used_total,
    'free_remaining', case when lim.per_user_free_total is null then null else greatest(lim.per_user_free_total - used_total, 0) end,
    'failed_today', failed_day, 'failed_limit', lim.per_user_daily_failed,
    'under_review', review);
end; $$;

-- 권한은 기존과 동일 (create or replace 는 권한을 유지하지만 명시적으로 다시 확인)
revoke all on function public.consume_ai_quota(uuid, int, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.consume_ai_quota(uuid, int, text, jsonb, text) to service_role;
revoke all on function public.get_ai_quota() from public, anon;
grant execute on function public.get_ai_quota() to authenticated;
