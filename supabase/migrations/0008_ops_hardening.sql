-- ZXXT · 운영 안정성 강화 (0007 다음에 실행, 여러 번 실행해도 안전)
--
-- 기존 0001~0007 은 수정하지 않고, 기존 데이터에 영향을 주는 변경은 모두 이 파일에서 처리한다.
--
--  1) 멱등성      : 같은 요청(Idempotency-Key)이 다시 와도 두 번 예약·과금하지 않음
--  2) 비용 상한    : 서비스 전체 '월간' 한도 추가 (사용자 일/월, 전체 일은 기존)
--  3) 장애 차단기  : 최근 FASHN 장애(네트워크·시간 초과·요청 과다·인증·크레딧)가 몰리면 새 예약을 잠시 막음
--  4) 자동 대사    : unsettled 작업을 FASHN 이 '확인해 준' 결과로만 자동 정산. 확인 못 하면 관리자 검토로 남김
--  5) 결과 복구    : 생성은 됐는데 사용자에게 전달 못 한 결과를 다시 받아 피팅 기록에 넣을 수 있게 기록
--  6) 운영 보고    : 이상 징후(사용량 급증·장애·적체·멈춘 작업) 집계
--  7) 정합성      : 다른 사용자의 아바타·치수·세션에 내 기록을 연결하지 못하게 검사
--  8) 데이터 삭제  : '내 데이터 삭제'는 서버가 처리 (사용 기록은 한도 우회 방지를 위해 보존)
--
-- 원칙: 실제 비용 발생 여부를 확인할 수 없는 작업은 무료·성공 처리하지 않는다.

-- ───────────── 컬럼·설정 ─────────────
alter table public.ai_usage add column if not exists idempotency_key text;
alter table public.ai_usage add column if not exists request_meta jsonb;
alter table public.ai_usage add column if not exists delivered_steps int;
alter table public.ai_usage add column if not exists reconcile_attempts int not null default 0;
alter table public.ai_usage add column if not exists last_reconciled_at timestamptz;
alter table public.ai_usage add column if not exists needs_admin boolean not null default false;
alter table public.ai_usage add column if not exists recovery jsonb;

create unique index if not exists ai_usage_idem_uidx on public.ai_usage(user_id, idempotency_key) where idempotency_key is not null;
create index if not exists ai_usage_needs_admin_idx on public.ai_usage(created_at) where needs_admin;
create index if not exists ai_usage_recovery_idx on public.ai_usage(created_at) where (recovery->>'state') = 'pending';
create index if not exists ai_usage_pending_idx on public.ai_usage(created_at) where status = 'pending';

alter table public.app_limits add column if not exists global_monthly int not null default 6000;
alter table public.app_limits add column if not exists circuit_min_failures int not null default 5;
alter table public.app_limits add column if not exists circuit_window_min int not null default 10;
alter table public.app_limits add column if not exists circuit_cooldown_min int not null default 5;
alter table public.app_limits add column if not exists circuit_open_until timestamptz;
alter table public.app_limits add column if not exists user_hourly_alert int not null default 15;
alter table public.app_limits add column if not exists reconcile_max_attempts int not null default 12;

-- 외래 키 조회용 인덱스 (삭제·조인 성능)
create index if not exists fitting_results_session_idx on public.fitting_results(session_id);
create index if not exists fitting_sessions_avatar_idx on public.fitting_sessions(avatar_id);
create index if not exists avatars_measurement_idx on public.avatars(measurement_id);
create index if not exists ai_usage_audit_usage_idx on public.ai_usage_audit(usage_id);

-- ───────────── 정합성: 남의 행에 연결 금지 ─────────────
create or replace function public._check_avatar_refs() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.measurement_id is not null and not exists (
    select 1 from public.body_measurements m where m.id = new.measurement_id and m.user_id = new.user_id) then
    raise exception 'measurement does not belong to user' using errcode = '42501';
  end if;
  return new;
end; $$;
drop trigger if exists avatars_refs_check on public.avatars;
create trigger avatars_refs_check before insert or update of measurement_id, user_id on public.avatars
  for each row execute function public._check_avatar_refs();

create or replace function public._check_session_refs() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.avatar_id is not null and not exists (
    select 1 from public.avatars a where a.id = new.avatar_id and a.user_id = new.user_id) then
    raise exception 'avatar does not belong to user' using errcode = '42501';
  end if;
  return new;
end; $$;
drop trigger if exists fitting_sessions_refs_check on public.fitting_sessions;
create trigger fitting_sessions_refs_check before insert or update of avatar_id, user_id on public.fitting_sessions
  for each row execute function public._check_session_refs();

create or replace function public._check_result_refs() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.fitting_sessions s where s.id = new.session_id and s.user_id = new.user_id) then
    raise exception 'session does not belong to user' using errcode = '42501';
  end if;
  return new;
end; $$;
drop trigger if exists fitting_results_refs_check on public.fitting_results;
create trigger fitting_results_refs_check before insert or update of session_id, user_id on public.fitting_results
  for each row execute function public._check_result_refs();

-- ───────────── 장애 차단기 ─────────────
-- 최근 window 분 동안 공급자 오류가 min 건 이상이고 끝난 요청의 절반 이상이면 cooldown 분 동안 새 예약 차단
create or replace function public._ai_provider_check(lim public.app_limits)
returns text language plpgsql security definer set search_path = public as $$
declare pf int; tot int;
begin
  if lim.circuit_open_until is not null and lim.circuit_open_until > now() then return 'open'; end if;
  select count(*) filter (where error ~ '^(NETWORK|TIMEOUT|RATE|AUTH|CREDITS)@'), count(*)
    into pf, tot
    from public.ai_usage
   where created_at >= now() - make_interval(mins => lim.circuit_window_min) and status <> 'pending';
  if pf >= lim.circuit_min_failures and pf * 2 >= tot then
    update public.app_limits set circuit_open_until = now() + make_interval(mins => lim.circuit_cooldown_min) where id;
    return 'opened';
  end if;
  return 'closed';
end; $$;

-- ───────────── 예약 (멱등성 + 월간 한도 + 차단기) ─────────────
drop function if exists public.consume_ai_quota(uuid, int);
create or replace function public.consume_ai_quota(p_user uuid, p_units int, p_idem text default null, p_meta jsonb default null)
returns json language plpgsql security definer set search_path = public, extensions as $$
declare
  lim public.app_limits;
  ex public.ai_usage;
  used_day int; used_month int; used_global int; used_global_month int; failed_day int;
  v_token text; v_id uuid; circuit text;
begin
  if p_user is null or not exists (select 1 from auth.users where id = p_user) then
    return json_build_object('ok', false, 'reason', 'unauthenticated');
  end if;
  if p_units is null or p_units < 1 or p_units > 3 then return json_build_object('ok', false, 'reason', 'bad_units'); end if;
  if p_idem is not null and p_idem !~ '^[A-Za-z0-9_-]{8,64}$' then return json_build_object('ok', false, 'reason', 'bad_idempotency_key'); end if;
  if p_meta is not null and (jsonb_typeof(p_meta) <> 'array' or jsonb_array_length(p_meta) > 3 or length(p_meta::text) > 2000) then
    return json_build_object('ok', false, 'reason', 'bad_meta');
  end if;

  perform pg_advisory_xact_lock(hashtext('ai_quota:' || p_user::text));

  -- 같은 요청이 다시 왔는가 (사용자 잠금 안에서 확인 → 동시에 와도 한 번만 통과)
  if p_idem is not null then
    select * into ex from public.ai_usage where user_id = p_user and idempotency_key = p_idem;
    if found then
      return json_build_object('ok', false, 'reason', case when ex.status = 'pending' then 'in_progress' else 'duplicate' end,
        'duplicate', true, 'status', ex.status, 'units_charged', ex.units_charged, 'delivered_steps', ex.delivered_steps);
    end if;
  end if;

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

  -- 전체 한도·차단기는 전역 잠금 안에서 (여러 계정 동시 요청 경쟁 방지)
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
  insert into public.ai_usage (user_id, units, token_hash, idempotency_key, request_meta)
    values (p_user, p_units, encode(digest(v_token, 'sha256'), 'hex'), p_idem, p_meta)
    returning id into v_id;

  return json_build_object('ok', true, 'usage_id', v_id, 'token', v_token,
    'daily_remaining', lim.per_user_daily - used_day - p_units);
end; $$;

-- ───────────── 정산 (전달한 단계 수 기록 → 결과 복구 판단) ─────────────
drop function if exists public.finish_ai_usage(uuid, uuid, text, text, int, int, int, text);
create or replace function public.finish_ai_usage(
  p_id uuid, p_user uuid, p_token text, p_status text, p_units_charged int, p_unknown_units int default 0,
  p_credits int default null, p_error text default null, p_delivered int default null)
returns boolean language plpgsql security definer set search_path = public, extensions as $$
declare
  r public.ai_usage;
  completed int;
  charged int;
  last_job text;
begin
  if p_status not in ('succeeded','partial','failed','unsettled') then raise exception 'bad status'; end if;
  if p_credits is not null and p_credits < 0 then raise exception 'bad credits'; end if;
  if p_delivered is not null and p_delivered < 0 then raise exception 'bad delivered'; end if;
  select * into r from public.ai_usage
   where id = p_id and user_id = p_user and status = 'pending'
     and token_hash = encode(digest(coalesce(p_token,''), 'sha256'), 'hex')
   for update;
  if not found then return false; end if;   -- 이미 정산됨(중복 정산) 또는 위조 → 아무것도 바꾸지 않음

  completed := least(r.units, public._ai_jobs_count(r.jobs, 'completed'));
  charged := greatest(coalesce(p_units_charged, 0), completed);
  if charged > r.units or coalesce(p_unknown_units, -1) < 0 or charged + p_unknown_units > r.units then raise exception 'bad settlement'; end if;
  if p_status = 'succeeded' and charged <> r.units then raise exception 'succeeded requires all units charged'; end if;
  if p_status = 'failed' and (charged <> 0 or p_unknown_units <> 0) then raise exception 'failed requires zero charge'; end if;
  if p_status = 'partial' and (charged = 0 or charged = r.units or p_unknown_units <> 0) then raise exception 'partial requires 0 < charged < units'; end if;
  if p_status = 'unsettled' and p_unknown_units = 0 then raise exception 'unsettled requires unknown units'; end if;

  -- 비용은 났는데(완료) 사용자에게 그 결과를 주지 못했으면 복구 대상
  select j->>'job_id' into last_job from jsonb_array_elements(r.jobs) j
   where j->>'outcome' = 'completed' order by (j->>'step')::int desc limit 1;

  update public.ai_usage
     set status = p_status, units_charged = charged, unknown_units = p_unknown_units,
         credits_used = p_credits, error = left(p_error, 500), settled_by = 'server', finished_at = now(),
         delivered_steps = least(coalesce(p_delivered, 0), charged),
         recovery = case when p_status in ('succeeded','partial') and charged > coalesce(p_delivered, 0) and last_job is not null
                         then jsonb_build_object('state', 'pending', 'job_id', last_job, 'attempts', 0) else recovery end
   where id = p_id;
  return true;
end; $$;

-- ───────────── 자동 대사 ─────────────
-- 단계 기록만으로 결론이 나는지 판정: 경로는 '처음으로 완료가 아닌 단계'에서 멈추므로
--   completed → 계속 / failed → 종료(뒤 단계는 시도 안 함, 비용 없음) / unknown·submitted·기록 없음 → 결론 불가
create or replace function public._ai_resolution(p_units int, p_jobs jsonb)
returns json language plpgsql immutable as $$
declare k int; o text; charged int := 0; credits int := 0; c int;
begin
  for k in 1..p_units loop
    select j->>'outcome', nullif(j->>'credits','')::int into o, c from jsonb_array_elements(coalesce(p_jobs,'[]'::jsonb)) j where (j->>'step')::int = k limit 1;
    if o = 'completed' then charged := charged + 1; credits := credits + coalesce(c, 1);
    elsif o = 'failed' then return json_build_object('resolved', true, 'charged', charged, 'credits', credits);
    else return json_build_object('resolved', false, 'charged', charged, 'reason', format('step %s: %s', k, coalesce(o, 'no record')));
    end if;
  end loop;
  return json_build_object('resolved', true, 'charged', charged, 'credits', credits);
end; $$;

-- 대사 대상 목록 (오래된 pending 은 먼저 unsettled 로 전환)
create or replace function public.system_reconcile_candidates(p_limit int default 20)
returns setof json language plpgsql security definer set search_path = public as $$
begin
  perform public._ai_mark_stale(null);
  return query
    select json_build_object('id', u.id, 'units', u.units, 'jobs', u.jobs, 'attempts', u.reconcile_attempts, 'created_at', u.created_at)
      from public.ai_usage u
     where u.status = 'unsettled' and not u.needs_admin
     order by u.last_reconciled_at nulls first, u.created_at
     limit greatest(1, least(p_limit, 100));
end; $$;

-- FASHN 이 확인해 준 단계 결과만 반영해서 정산 시도
--   p_updates: [{ "step": 1, "job_id": "...", "outcome": "completed"|"failed", "credits": 1 }]
--   · 'unknown'/'submitted' 이고 job_id 가 같은 단계만 갱신 (완료를 실패로 낮출 수 없음)
--   · 결론이 나면 succeeded/partial/failed 로 정산 + 감사 기록, 안 나면 시도 횟수만 증가
--   · 최대 시도 횟수를 넘으면 needs_admin (자동 처리 중단)
create or replace function public.system_reconcile_ai_usage(p_id uuid, p_updates jsonb, p_note text default null)
returns json language plpgsql security definer set search_path = public as $$
declare
  r public.ai_usage; lim public.app_limits;
  u jsonb; newjobs jsonb; res json; charged int; st text; last_job text;
begin
  if p_updates is null or jsonb_typeof(p_updates) <> 'array' or jsonb_array_length(p_updates) > 3 then raise exception 'bad updates'; end if;
  -- 입력 검증을 먼저 (대상 상태와 관계없이 잘못된 값은 거부)
  for u in select * from jsonb_array_elements(p_updates) loop
    if jsonb_typeof(u) <> 'object' or (u->>'outcome') is null or (u->>'outcome') not in ('completed','failed') then raise exception 'bad outcome'; end if;
    if (u->>'step') !~ '^[1-3]$' then raise exception 'bad step'; end if;
    if coalesce((u->>'credits')::int, 0) < 0 then raise exception 'bad credits'; end if;
  end loop;
  select * into lim from public.app_limits where id;
  select * into r from public.ai_usage where id = p_id for update;
  if not found then raise exception 'usage % not found', p_id; end if;
  if r.status <> 'unsettled' or r.needs_admin then
    return json_build_object('resolved', false, 'reason', 'not a reconcile target', 'status', r.status);
  end if;

  newjobs := r.jobs;
  for u in select * from jsonb_array_elements(p_updates) loop
    newjobs := (
      select jsonb_agg(case
        when (j->>'step')::int = (u->>'step')::int and j->>'job_id' = u->>'job_id' and j->>'outcome' in ('unknown','submitted')
          then j || jsonb_build_object('outcome', u->>'outcome', 'credits', (u->>'credits')::int, 'verified_at', now(), 'verified_by', 'reconcile')
        else j end order by (j->>'step')::int)
      from jsonb_array_elements(newjobs) j);
  end loop;

  res := public._ai_resolution(r.units, newjobs);
  if not (res->>'resolved')::boolean then
    update public.ai_usage
       set jobs = coalesce(newjobs, '[]'::jsonb), reconcile_attempts = reconcile_attempts + 1, last_reconciled_at = now(),
           needs_admin = (reconcile_attempts + 1) >= lim.reconcile_max_attempts
     where id = p_id;
    return json_build_object('resolved', false, 'reason', res->>'reason',
      'needs_admin', (r.reconcile_attempts + 1) >= lim.reconcile_max_attempts);
  end if;

  charged := greatest((res->>'charged')::int, coalesce(r.units_charged, 0));
  st := case when charged = r.units then 'succeeded' when charged = 0 then 'failed' else 'partial' end;
  select j->>'job_id' into last_job from jsonb_array_elements(newjobs) j
   where j->>'outcome' = 'completed' order by (j->>'step')::int desc limit 1;

  insert into public.ai_usage_audit (usage_id, actor, before, after, note)
  values (p_id, 'system:reconcile',
    jsonb_build_object('status', r.status, 'units', r.units, 'units_charged', r.units_charged, 'unknown_units', r.unknown_units),
    jsonb_build_object('status', st, 'units_charged', charged, 'credits_used', (res->>'credits')::int),
    left(coalesce(p_note, 'FASHN 작업 상태 확인으로 자동 정산'), 500));

  update public.ai_usage
     set jobs = newjobs, status = st, units_charged = charged, unknown_units = 0,
         credits_used = (res->>'credits')::int, settled_by = 'reconcile',
         reconcile_attempts = reconcile_attempts + 1, last_reconciled_at = now(), finished_at = coalesce(finished_at, now()),
         -- 복구는 '전달 못 한 것이 확실한' 경우만: 서버가 정산하며 전달 단계 수를 남긴 경우.
         -- 서버 정산 기록이 없는(stale) 건은 사용자가 이미 결과를 받았을 수 있어 자동 복구하지 않는다(중복 기록 방지)
         recovery = case when r.delivered_steps is not null and charged > r.delivered_steps and last_job is not null
                         then jsonb_build_object('state', 'pending', 'job_id', last_job, 'attempts', 0) else recovery end
   where id = p_id;
  return json_build_object('resolved', true, 'status', st, 'charged', charged,
    'recovery', r.delivered_steps is not null and charged > r.delivered_steps and last_job is not null);
end; $$;

-- ───────────── 결과 복구 ─────────────
create or replace function public.system_recovery_candidates(p_limit int default 20)
returns setof json language sql security definer set search_path = public as $$
  select json_build_object('id', id, 'user_id', user_id, 'job_id', recovery->>'job_id', 'attempts', (recovery->>'attempts')::int)
    from public.ai_usage
   where (recovery->>'state') = 'pending'
   order by created_at
   limit greatest(1, least(p_limit, 100));
$$;

-- 복구 결과 기록: 성공이면 사용자의 피팅 기록(세션+결과)을 만들고, 실패면 시도 횟수 증가(5회 넘으면 failed)
create or replace function public.system_store_recovered_result(p_id uuid, p_ok boolean, p_path text default null, p_note text default null)
returns json language plpgsql security definer set search_path = public as $$
declare r public.ai_usage; sid uuid; rid uuid; att int;
begin
  select * into r from public.ai_usage where id = p_id for update;
  if not found or (r.recovery->>'state') is distinct from 'pending' then
    return json_build_object('ok', false, 'reason', 'not pending');   -- 중복 복구 방지
  end if;
  if p_ok then
    if p_path is null or p_path not like r.user_id::text || '/%' or p_path like '%..%' then raise exception 'bad path'; end if;
    insert into public.fitting_sessions (user_id, mode, items, status)
      values (r.user_id, 'ai_image', coalesce(r.request_meta, '[]'::jsonb), 'completed') returning id into sid;
    insert into public.fitting_results (session_id, user_id, image_path, provider, is_ai_generated, meta)
      values (sid, r.user_id, p_path, 'fashn', true, jsonb_build_object('recovered', true, 'usage_id', r.id))
      returning id into rid;
    update public.ai_usage set recovery = recovery || jsonb_build_object('state', 'recovered', 'result_id', rid, 'at', now()) where id = p_id;
    return json_build_object('ok', true, 'result_id', rid);
  end if;
  att := coalesce((r.recovery->>'attempts')::int, 0) + 1;
  update public.ai_usage
     set recovery = recovery || jsonb_build_object('attempts', att, 'state', case when att >= 5 then 'failed' else 'pending' end,
                                                   'last_error', left(coalesce(p_note, ''), 200))
   where id = p_id;
  return json_build_object('ok', false, 'attempts', att, 'state', case when att >= 5 then 'failed' else 'pending' end);
end; $$;

-- ───────────── 관리자 정산 (0007 과 같은 검증 + needs_admin 해제) ─────────────
create or replace function public.admin_resolve_ai_usage(p_id uuid, p_status text, p_units_charged int, p_credits int default null, p_note text default null)
returns json language plpgsql security definer set search_path = public as $$
declare
  r public.ai_usage;
  floor_charged int;
  last_job text;
begin
  if p_status not in ('succeeded','partial','failed') then raise exception 'bad status: %', p_status; end if;
  if p_note is null or length(trim(p_note)) < 5 then raise exception 'note required (확인 근거를 5자 이상 적어 주세요)'; end if;
  if p_units_charged is null or p_units_charged < 0 then raise exception 'units_charged must be >= 0'; end if;
  if p_credits is not null and p_credits < 0 then raise exception 'credits must be >= 0'; end if;

  select * into r from public.ai_usage where id = p_id for update;
  if not found then raise exception 'usage % not found', p_id; end if;
  if not (r.status = 'unsettled' or (r.status = 'pending' and r.created_at < now() - interval '5 minutes')) then
    raise exception 'usage % is % — only unsettled (or stale pending) can be resolved', p_id, r.status;
  end if;
  floor_charged := greatest(least(r.units, public._ai_jobs_count(r.jobs, 'completed')), coalesce(r.units_charged, 0));
  if p_units_charged < floor_charged then
    raise exception 'units_charged % is below confirmed charge % (완료 기록보다 적게 정산할 수 없음)', p_units_charged, floor_charged;
  end if;
  if p_units_charged > r.units then raise exception 'units_charged % exceeds reserved units % (예약 수 초과)', p_units_charged, r.units; end if;
  if p_status = 'succeeded' and p_units_charged <> r.units then raise exception 'succeeded requires units_charged = units (%)', r.units; end if;
  if p_status = 'partial' and not (p_units_charged > 0 and p_units_charged < r.units) then raise exception 'partial requires 0 < units_charged < units'; end if;
  if p_status = 'failed' and p_units_charged <> 0 then raise exception 'failed requires units_charged = 0'; end if;

  insert into public.ai_usage_audit (usage_id, actor, before, after, note)
  values (p_id, coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), current_user),
    jsonb_build_object('status', r.status, 'units', r.units, 'units_charged', r.units_charged, 'unknown_units', r.unknown_units, 'credits_used', r.credits_used, 'needs_admin', r.needs_admin),
    jsonb_build_object('status', p_status, 'units_charged', p_units_charged, 'credits_used', coalesce(p_credits, r.credits_used)),
    left(trim(p_note), 500));

  update public.ai_usage
     set status = p_status, units_charged = p_units_charged, unknown_units = 0, credits_used = coalesce(p_credits, credits_used),
         admin_note = left(trim(p_note), 500), settled_by = 'admin', finished_at = coalesce(finished_at, now()), needs_admin = false
   where id = p_id;
  return json_build_object('ok', true, 'usage_id', p_id, 'status', p_status, 'units_charged', p_units_charged);
end; $$;

-- ───────────── 운영 보고 (이상 징후) ─────────────
create or replace function public.system_ops_report()
returns json language plpgsql security definer set search_path = public as $$
declare
  lim public.app_limits;
  h_req int; h_units int; h_failed int; h_provider int; unsettled int; admin_q int; rec_pending int; rec_failed int;
  oldest_pending numeric; g_day int; g_month int; spikes json; alerts text[] := '{}';
begin
  select * into lim from public.app_limits where id;
  select count(*), coalesce(sum(units),0),
         count(*) filter (where status = 'failed'),
         count(*) filter (where error ~ '^(NETWORK|TIMEOUT|RATE|AUTH|CREDITS)@')
    into h_req, h_units, h_failed, h_provider
    from public.ai_usage where created_at >= now() - interval '1 hour';
  select count(*) filter (where status = 'unsettled' and not needs_admin), count(*) filter (where needs_admin),
         count(*) filter (where recovery->>'state' = 'pending'), count(*) filter (where recovery->>'state' = 'failed')
    into unsettled, admin_q, rec_pending, rec_failed from public.ai_usage;
  select extract(epoch from now() - min(created_at)) / 60 into oldest_pending from public.ai_usage where status = 'pending';
  select coalesce(sum(public._ai_units_counted(status, units, units_charged)),0) into g_day from public.ai_usage where created_at >= public._kst_day_start();
  select coalesce(sum(public._ai_units_counted(status, units, units_charged)),0) into g_month from public.ai_usage where created_at >= public._kst_month_start();
  select coalesce(json_agg(json_build_object('user_id', user_id, 'units', s)), '[]'::json) into spikes from (
    select user_id, sum(units) s from public.ai_usage where created_at >= now() - interval '1 hour'
     group by user_id having sum(units) >= lim.user_hourly_alert order by s desc limit 10) t;

  if g_day >= lim.global_daily * 0.8 then alerts := array_append(alerts, 'GLOBAL_DAILY_80'); end if;
  if g_month >= lim.global_monthly * 0.8 then alerts := array_append(alerts, 'GLOBAL_MONTHLY_80'); end if;
  if h_provider >= lim.circuit_min_failures then alerts := array_append(alerts, 'PROVIDER_ERRORS'); end if;
  if lim.circuit_open_until > now() then alerts := array_append(alerts, 'CIRCUIT_OPEN'); end if;
  if h_req >= 10 and h_failed * 2 >= h_req then alerts := array_append(alerts, 'HIGH_FAILURE_RATE'); end if;
  if unsettled >= 10 then alerts := array_append(alerts, 'UNSETTLED_BACKLOG'); end if;
  if admin_q > 0 then alerts := array_append(alerts, 'NEEDS_ADMIN'); end if;
  if rec_failed > 0 then alerts := array_append(alerts, 'RECOVERY_FAILED'); end if;
  if oldest_pending > 10 then alerts := array_append(alerts, 'STUCK_PENDING'); end if;
  if json_array_length(spikes) > 0 then alerts := array_append(alerts, 'USER_SPIKE'); end if;

  return json_build_object(
    'at', now(), 'alerts', to_json(alerts),
    'last_hour', json_build_object('requests', h_req, 'units', h_units, 'failed', h_failed, 'provider_errors', h_provider),
    'global', json_build_object('day_used', g_day, 'day_limit', lim.global_daily, 'month_used', g_month, 'month_limit', lim.global_monthly),
    'queue', json_build_object('unsettled_auto', unsettled, 'needs_admin', admin_q, 'recovery_pending', rec_pending, 'recovery_failed', rec_failed,
                               'oldest_pending_min', round(coalesce(oldest_pending, 0), 1)),
    'circuit_open_until', lim.circuit_open_until,
    'user_spikes', spikes);
end; $$;

-- ───────────── 데이터 삭제 (계정 유지) ─────────────
-- 서버가 Storage 파일을 모두 지운 '뒤에' 호출. ai_usage(사용 기록)는 일일·월간 한도 우회를 막기 위해 보존
create or replace function public.system_purge_user_data(p_user uuid)
returns json language plpgsql security definer set search_path = public as $$
declare n_sess int; n_out int; n_av int; n_m int; n_cl int;
begin
  if p_user is null then raise exception 'user required'; end if;
  delete from public.fitting_sessions where user_id = p_user; get diagnostics n_sess = row_count;   -- 결과는 cascade
  delete from public.saved_outfits where user_id = p_user; get diagnostics n_out = row_count;
  delete from public.avatars where user_id = p_user; get diagnostics n_av = row_count;
  delete from public.body_measurements where user_id = p_user; get diagnostics n_m = row_count;
  delete from public.clothing_items where owner_id = p_user; get diagnostics n_cl = row_count;
  return json_build_object('sessions', n_sess, 'outfits', n_out, 'avatars', n_av, 'measurements', n_m, 'clothing', n_cl);
end; $$;

-- Storage 정리용: DB 가 참조하는 파일 경로 목록 (참조 없는 오래된 파일만 지우기 위해)
create or replace function public.system_referenced_paths(p_bucket text)
returns setof text language sql stable security definer set search_path = public as $$
  select photo_path from public.avatars where p_bucket = 'user-photos' and photo_path is not null
  union all select image_path from public.clothing_items where p_bucket = 'clothing-images' and image_path is not null
  union all select model_3d_url from public.clothing_items where p_bucket = 'clothing-models' and model_3d_url is not null
  union all select image_path from public.fitting_results where p_bucket = 'fitting-results'
  union all select thumbnail_path from public.saved_outfits where p_bucket = 'fitting-results' and thumbnail_path is not null;
$$;

create or replace function public.system_user_exists(p_user uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from auth.users where id = p_user);
$$;

-- ───────────── 권한 ─────────────
do $$
declare f text;
begin
  foreach f in array array[
    'public.consume_ai_quota(uuid, int, text, jsonb)',
    'public.finish_ai_usage(uuid, uuid, text, text, int, int, int, text, int)',
    'public.system_reconcile_candidates(int)',
    'public.system_reconcile_ai_usage(uuid, jsonb, text)',
    'public.system_recovery_candidates(int)',
    'public.system_store_recovered_result(uuid, boolean, text, text)',
    'public.admin_resolve_ai_usage(uuid, text, int, int, text)',
    'public.system_ops_report()',
    'public.system_purge_user_data(uuid)',
    'public.system_referenced_paths(text)',
    'public.system_user_exists(uuid)',
    'public._ai_provider_check(public.app_limits)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
  foreach f in array array['public._check_avatar_refs()', 'public._check_session_refs()', 'public._check_result_refs()'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
end $$;

-- 회원 탈퇴는 서버 API(/api/account/delete)만: Storage 파일을 먼저 지우고 확인한 뒤 계정을 지우기 위해
-- 사용자가 delete_my_account() 를 직접 불러 '파일만 남는' 탈퇴를 하지 못하게 한다
revoke all on function public.delete_my_account() from public, anon, authenticated;
grant execute on function public.delete_my_account() to service_role;

-- 새 열이 사용자에게 보이지 않도록 열 단위 권한을 다시 확인 (0007 과 같은 안전한 열만)
revoke all on public.ai_usage from anon, authenticated;
grant select (id, user_id, provider, units, units_charged, unknown_units, status, created_at, finished_at) on public.ai_usage to authenticated;
