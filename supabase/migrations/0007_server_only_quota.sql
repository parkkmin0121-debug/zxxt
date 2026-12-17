-- ZXXT · AI 사용량 예약·정산을 '서버 전용'으로 전환 + 관리자 정산 검증 강화 (0006 다음에 실행)
--
-- 왜 바꾸나 (0002·0005 구조의 위험)
--  · consume_ai_quota / record_ai_step / finish_ai_usage 가 로그인 사용자(authenticated)에게 열려 있어
--    사용자가 Supabase REST(/rest/v1/rpc/...)로 직접 호출할 수 있었다.
--    - 직접 예약하면 예약 토큰이 사용자에게 그대로 돌아간다 → 그 예약을 마음대로 '실패/부분' 정산 가능
--    - 계정을 여러 개 만들어 예약만 반복하면 서비스 전체 하루 한도(global_daily)를 비용 없이 소진 → 다른 사용자 차단(DoS)
--    - 가짜 FASHN 작업 ID 를 기록해 관리자 확인 목록을 오염 가능
--  · ai_usage.token_hash, jobs 열과 ai_usage_review 뷰를 사용자가 읽을 수 있었다.
--
-- 바뀐 구조
--  · 예약·단계 기록·정산 함수는 service_role 만 실행 (서버 API 가 SUPABASE_SERVICE_ROLE_KEY 로 호출)
--    사용자 ID 는 서버가 Supabase Auth 로 확인한 값만 넘긴다(p_user). 예약 토큰은 서버 밖으로 나가지 않는다.
--  · 사용자는 get_ai_quota()(본인 사용량 읽기)만 호출 가능
--  · ai_usage 는 민감하지 않은 열만 읽기 가능, 쓰기 권한 전부 회수
--  · 관리자 정산: 완료 기록·서버 정산값보다 적게 정산 금지, 예약 수 초과 금지, 상태별 조건 검사, 감사 기록 필수
--
-- 이 파일은 여러 번 실행해도 같은 결과가 되도록 작성했다.

-- ───────────── 1. 사용자 직접 호출용 옛 함수 제거 ─────────────
drop function if exists public.consume_ai_quota(int);
drop function if exists public.record_ai_step(uuid, text, int, text, text, int);
drop function if exists public.finish_ai_usage(uuid, text, text, int, int, int, text);

-- ───────────── 2. 서버 전용 함수 ─────────────
create or replace function public.consume_ai_quota(p_user uuid, p_units int)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare
  lim public.app_limits;
  used_day int; used_month int; used_global int; failed_day int;
  v_token text; v_id uuid;
begin
  if p_user is null or not exists (select 1 from auth.users where id = p_user) then
    return json_build_object('ok', false, 'reason', 'unauthenticated');
  end if;
  if p_units is null or p_units < 1 or p_units > 3 then return json_build_object('ok', false, 'reason', 'bad_units'); end if;

  perform pg_advisory_xact_lock(hashtext('ai_quota:' || p_user::text));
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
  select coalesce(sum(public._ai_units_counted(status, units, units_charged)),0) into used_global from public.ai_usage
    where created_at >= public._kst_day_start();
  if used_global + p_units > lim.global_daily then
    return json_build_object('ok', false, 'reason', 'global_daily');
  end if;

  v_token := encode(gen_random_bytes(24), 'hex');
  insert into public.ai_usage (user_id, units, token_hash)
    values (p_user, p_units, encode(digest(v_token, 'sha256'), 'hex'))
    returning id into v_id;

  return json_build_object('ok', true, 'usage_id', v_id, 'token', v_token,
    'daily_remaining', lim.per_user_daily - used_day - p_units);
end; $$;

create or replace function public.record_ai_step(p_id uuid, p_user uuid, p_token text, p_step int, p_job_id text, p_outcome text, p_credits int default null)
returns boolean language plpgsql security definer set search_path = public, extensions as $$
declare n int;
begin
  if p_outcome not in ('submitted','completed','failed','unknown') then raise exception 'bad outcome'; end if;
  if p_step < 1 or p_step > 3 then raise exception 'bad step'; end if;
  if p_credits is not null and p_credits < 0 then raise exception 'bad credits'; end if;
  update public.ai_usage
     set jobs = coalesce((select jsonb_agg(j) from jsonb_array_elements(jobs) j where (j->>'step')::int <> p_step), '[]'::jsonb)
                || jsonb_build_array(jsonb_build_object('step', p_step, 'job_id', left(p_job_id, 100), 'outcome', p_outcome, 'credits', p_credits, 'at', now()))
   where id = p_id and user_id = p_user and status = 'pending' and p_step <= units
     and token_hash = encode(digest(coalesce(p_token,''), 'sha256'), 'hex');
  get diagnostics n = row_count;
  return n = 1;
end; $$;

create or replace function public.finish_ai_usage(
  p_id uuid, p_user uuid, p_token text, p_status text, p_units_charged int, p_unknown_units int default 0,
  p_credits int default null, p_error text default null)
returns boolean language plpgsql security definer set search_path = public, extensions as $$
declare
  r public.ai_usage;
  completed int;
  charged int;
begin
  if p_status not in ('succeeded','partial','failed','unsettled') then raise exception 'bad status'; end if;
  if p_credits is not null and p_credits < 0 then raise exception 'bad credits'; end if;
  select * into r from public.ai_usage
   where id = p_id and user_id = p_user and status = 'pending'
     and token_hash = encode(digest(coalesce(p_token,''), 'sha256'), 'hex')
   for update;
  if not found then return false; end if;

  completed := least(r.units, public._ai_jobs_count(r.jobs, 'completed'));
  charged := greatest(coalesce(p_units_charged, 0), completed);   -- 완료 기록보다 적게 정산 불가
  if charged > r.units or coalesce(p_unknown_units, -1) < 0 or charged + p_unknown_units > r.units then raise exception 'bad settlement'; end if;
  if p_status = 'succeeded' and charged <> r.units then raise exception 'succeeded requires all units charged'; end if;
  if p_status = 'failed' and (charged <> 0 or p_unknown_units <> 0) then raise exception 'failed requires zero charge'; end if;
  if p_status = 'partial' and (charged = 0 or charged = r.units or p_unknown_units <> 0) then raise exception 'partial requires 0 < charged < units'; end if;
  if p_status = 'unsettled' and p_unknown_units = 0 then raise exception 'unsettled requires unknown units'; end if;

  update public.ai_usage
     set status = p_status, units_charged = charged, unknown_units = p_unknown_units,
         credits_used = p_credits, error = left(p_error, 500), settled_by = 'server', finished_at = now()
   where id = p_id;
  return true;
end; $$;

-- ───────────── 3. 관리자 정산: 검증 + 감사 기록 ─────────────
create table if not exists public.ai_usage_audit (
  id bigint generated always as identity primary key,
  usage_id uuid not null references public.ai_usage(id) on delete cascade,
  actor text not null,
  before jsonb not null,
  after jsonb not null,
  note text not null,
  created_at timestamptz not null default now()
);
alter table public.ai_usage_audit enable row level security;   -- 정책 없음 → service_role 외 접근 불가

drop function if exists public.admin_resolve_ai_usage(uuid, text, int, int, text);
create or replace function public.admin_resolve_ai_usage(p_id uuid, p_status text, p_units_charged int, p_credits int default null, p_note text default null)
returns json language plpgsql security definer set search_path = public as $$
declare
  r public.ai_usage;
  floor_charged int;
begin
  if p_status not in ('succeeded','partial','failed') then raise exception 'bad status: %', p_status; end if;
  if p_note is null or length(trim(p_note)) < 5 then raise exception 'note required (확인 근거를 5자 이상 적어 주세요)'; end if;
  if p_units_charged is null or p_units_charged < 0 then raise exception 'units_charged must be >= 0'; end if;
  if p_credits is not null and p_credits < 0 then raise exception 'credits must be >= 0'; end if;

  select * into r from public.ai_usage where id = p_id for update;
  if not found then raise exception 'usage % not found', p_id; end if;
  -- 확인 대상만: unsettled, 또는 서버가 멈춘 지 5분 넘은 pending (진행 중인 요청과 경쟁 방지)
  if not (r.status = 'unsettled' or (r.status = 'pending' and r.created_at < now() - interval '5 minutes')) then
    raise exception 'usage % is % — only unsettled (or stale pending) can be resolved', p_id, r.status;
  end if;

  -- 하한: 기록상 완료된 단계 수와 서버가 확정한 과금 수 중 큰 값
  floor_charged := greatest(least(r.units, public._ai_jobs_count(r.jobs, 'completed')), coalesce(r.units_charged, 0));
  if p_units_charged < floor_charged then
    raise exception 'units_charged % is below confirmed charge % (완료 기록보다 적게 정산할 수 없음)', p_units_charged, floor_charged;
  end if;
  if p_units_charged > r.units then
    raise exception 'units_charged % exceeds reserved units % (예약 수 초과)', p_units_charged, r.units;
  end if;
  if p_status = 'succeeded' and p_units_charged <> r.units then raise exception 'succeeded requires units_charged = units (%)', r.units; end if;
  if p_status = 'partial' and not (p_units_charged > 0 and p_units_charged < r.units) then raise exception 'partial requires 0 < units_charged < units'; end if;
  if p_status = 'failed' and p_units_charged <> 0 then raise exception 'failed requires units_charged = 0'; end if;

  insert into public.ai_usage_audit (usage_id, actor, before, after, note)
  values (p_id, coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), current_user),
    jsonb_build_object('status', r.status, 'units', r.units, 'units_charged', r.units_charged, 'unknown_units', r.unknown_units, 'credits_used', r.credits_used),
    jsonb_build_object('status', p_status, 'units_charged', p_units_charged, 'credits_used', coalesce(p_credits, r.credits_used)),
    left(trim(p_note), 500));

  update public.ai_usage
     set status = p_status, units_charged = p_units_charged, unknown_units = 0, credits_used = coalesce(p_credits, credits_used),
         admin_note = left(trim(p_note), 500), settled_by = 'admin', finished_at = coalesce(finished_at, now())
   where id = p_id;
  return json_build_object('ok', true, 'usage_id', p_id, 'status', p_status, 'units_charged', p_units_charged);
end; $$;

-- ───────────── 4. 권한 정리 ─────────────
-- Supabase 는 public 스키마의 새 함수를 anon/authenticated 에게 자동으로 열어 주므로 명시적으로 회수한다.
revoke all on function public.consume_ai_quota(uuid, int) from public, anon, authenticated;
revoke all on function public.record_ai_step(uuid, uuid, text, int, text, text, int) from public, anon, authenticated;
revoke all on function public.finish_ai_usage(uuid, uuid, text, text, int, int, int, text) from public, anon, authenticated;
revoke all on function public.admin_resolve_ai_usage(uuid, text, int, int, text) from public, anon, authenticated;
grant execute on function public.consume_ai_quota(uuid, int) to service_role;
grant execute on function public.record_ai_step(uuid, uuid, text, int, text, text, int) to service_role;
grant execute on function public.finish_ai_usage(uuid, uuid, text, text, int, int, int, text) to service_role;
grant execute on function public.admin_resolve_ai_usage(uuid, text, int, int, text) to service_role;

-- 내부 함수: 트리거·보조 함수는 직접 호출할 일이 없다
revoke all on function public.handle_new_user() from public, anon, authenticated;
revoke all on function public._ai_mark_stale(uuid) from public, anon, authenticated;

-- 본인 사용량 읽기만 사용자에게 허용
revoke all on function public.get_ai_quota() from public, anon;
grant execute on function public.get_ai_quota() to authenticated;

-- ai_usage: 사용자는 민감하지 않은 열만 읽기 (token_hash·jobs·error·admin_note 제외), 쓰기 전부 회수
revoke all on public.ai_usage from anon, authenticated;
grant select (id, user_id, provider, units, units_charged, unknown_units, status, created_at, finished_at) on public.ai_usage to authenticated;
revoke all on public.ai_usage_review from anon, authenticated;
revoke all on public.app_limits from anon, authenticated;
revoke all on public.ai_usage_audit from anon, authenticated;
grant all on public.ai_usage, public.ai_usage_review, public.app_limits, public.ai_usage_audit to service_role;
