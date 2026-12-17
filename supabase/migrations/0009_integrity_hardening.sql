-- ZXXT · 장애 경계 상황·데이터 무결성 강화 (0008 다음에 실행, 여러 번 실행해도 안전)
-- 0001~0008 은 수정하지 않는다.
--
--  1) 회원 탈퇴·데이터 삭제 잠금: 진행 상태(account_deletions)를 먼저 기록하고, 진행 중에는
--     사용자의 업로드·DB 변경·AI 예약을 막는다. 탈퇴 완료 후에도 기록(묘비)을 남겨,
--     아직 만료되지 않은 로그인 토큰으로 파일을 올리는 것까지 막는다.
--     (기존 정책을 약화하지 않도록 '제한(RESTRICTIVE)' 정책을 추가 — 기존 정책과 AND 로 적용)
--  2) AI 결과의 서버 저장: 결과 1건 = 사용 기록 1건 (usage_id 고유). 정해진 경로(<사용자>/ai-<사용기록>.jpg)에만
--     저장하며, 같은 요청을 몇 번 기록해도 결과 레코드는 하나 (더 많이 입힌 결과가 오면 갱신)
--  3) 멱등성: 같은 키에 다른 요청 내용이 오면 거부 (request_hash)
--  4) 정리 작업 보호: DB 가 참조하거나 곧 참조할(진행 중·미정산·복구 대기) 결과 파일은 삭제 대상에서 제외
--  5) 운영 작업 중복 실행 방지(리스), 결과 파일 누락 시 복구 재시도

-- ───────────── 1. 탈퇴·데이터 삭제 잠금 ─────────────
-- user_id 에 외래 키를 걸지 않는다: 계정이 삭제된 뒤에도 '탈퇴 완료' 기록이 남아야 하기 때문 (사용자 ID 외 개인정보 없음)
create table if not exists public.account_deletions (
  user_id uuid primary key,
  scope text not null check (scope in ('data','account')),
  status text not null check (status in ('in_progress','failed','completed')),
  attempts int not null default 1,
  started_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_error text
);
alter table public.account_deletions enable row level security;   -- 정책 없음 → service_role 만
revoke all on public.account_deletions from anon, authenticated;
grant all on public.account_deletions to service_role;

-- 쓰기 가능한 계정인가: 존재하고, 삭제가 진행 중이거나 끝나지 않았어야 함
create or replace function public._account_writable(p_user uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select p_user is not null
     and exists (select 1 from auth.users where id = p_user)
     and not exists (select 1 from public.account_deletions d where d.user_id = p_user and d.status in ('in_progress','completed'));
$$;
revoke all on function public._account_writable(uuid) from public, anon, authenticated;
grant execute on function public._account_writable(uuid) to service_role;
-- 정책용: 인자 없이 '나 자신'만 확인 (다른 사용자 ID 로 존재 여부를 알아내는 데 쓸 수 없게)
create or replace function public._my_account_writable()
returns boolean language sql stable security definer set search_path = public as $$ select public._account_writable(auth.uid()) $$;
revoke all on function public._my_account_writable() from public, anon;
grant execute on function public._my_account_writable() to authenticated, service_role;

-- 제한 정책: Storage 업로드·수정
drop policy if exists "deletion guard: storage insert" on storage.objects;
create policy "deletion guard: storage insert" on storage.objects as restrictive for insert to authenticated
  with check (public._my_account_writable());
drop policy if exists "deletion guard: storage update" on storage.objects;
create policy "deletion guard: storage update" on storage.objects as restrictive for update to authenticated
  using (public._my_account_writable()) with check (public._my_account_writable());

-- 제한 정책: 사용자 데이터 표의 추가·수정
do $$
declare t text;
begin
  foreach t in array array['profiles','avatars','body_measurements','clothing_items','fitting_sessions','fitting_results','saved_outfits'] loop
    execute format('drop policy if exists "deletion guard: insert" on public.%I', t);
    execute format('create policy "deletion guard: insert" on public.%I as restrictive for insert to authenticated with check (public._my_account_writable())', t);
    execute format('drop policy if exists "deletion guard: update" on public.%I', t);
    execute format('create policy "deletion guard: update" on public.%I as restrictive for update to authenticated using (public._my_account_writable()) with check (public._my_account_writable())', t);
  end loop;
end $$;

-- 삭제 시작: 진행 중 표시(이 순간부터 업로드·변경 차단). 서버가 멈춘 경우를 위해 2분 지난 진행 중 건은 다시 시작 가능
create or replace function public.system_begin_account_deletion(p_user uuid, p_scope text)
returns json language plpgsql security definer set search_path = public as $$
declare d public.account_deletions;
begin
  if p_scope not in ('data','account') then raise exception 'bad scope'; end if;
  if not exists (select 1 from auth.users where id = p_user) then return json_build_object('ok', false, 'reason', 'no_user'); end if;
  perform pg_advisory_xact_lock(hashtext('account_deletion:' || p_user::text));
  select * into d from public.account_deletions where user_id = p_user;
  if found and d.status = 'in_progress' and d.updated_at > now() - interval '2 minutes' then
    return json_build_object('ok', false, 'reason', 'in_progress');
  end if;
  insert into public.account_deletions (user_id, scope, status, attempts, started_at, updated_at)
    values (p_user, p_scope, 'in_progress', 1, now(), now())
  on conflict (user_id) do update
    set scope = case when account_deletions.scope = 'account' then 'account' else excluded.scope end,  -- 탈퇴가 데이터 삭제보다 우선
        status = 'in_progress', attempts = account_deletions.attempts + 1, updated_at = now(), last_error = null;
  select * into d from public.account_deletions where user_id = p_user;
  return json_build_object('ok', true, 'scope', d.scope, 'attempt', d.attempts);
end; $$;

-- 진행 중 표시 갱신 (오래 걸리는 삭제가 '멈춘 것'으로 오인되지 않게)
create or replace function public.system_touch_account_deletion(p_user uuid)
returns void language sql security definer set search_path = public as $$
  update public.account_deletions set updated_at = now() where user_id = p_user and status = 'in_progress';
$$;

-- 삭제 종료: 성공이면 탈퇴=묘비(completed), 데이터 삭제=기록 제거(잠금 해제). 실패면 failed(잠금 해제, 다시 시도 가능)
create or replace function public.system_finish_account_deletion(p_user uuid, p_ok boolean, p_error text default null)
returns json language plpgsql security definer set search_path = public as $$
declare d public.account_deletions;
begin
  select * into d from public.account_deletions where user_id = p_user for update;
  if not found then return json_build_object('ok', false, 'reason', 'not_found'); end if;
  if p_ok then
    if d.scope = 'account' then
      update public.account_deletions set status = 'completed', updated_at = now(), last_error = null where user_id = p_user;
    else
      delete from public.account_deletions where user_id = p_user;
    end if;
  else
    update public.account_deletions set status = 'failed', updated_at = now(), last_error = left(p_error, 300) where user_id = p_user;
  end if;
  return json_build_object('ok', true);
end; $$;

-- 멈춘 삭제(서버 종료 등) 목록과 묘비 정리
create or replace function public.system_stuck_account_deletions(p_older_minutes int default 10)
returns setof json language sql security definer set search_path = public as $$
  select json_build_object('user_id', user_id, 'scope', scope, 'attempts', attempts,
                           'user_exists', exists (select 1 from auth.users u where u.id = d.user_id))
    from public.account_deletions d
   where status = 'in_progress' and updated_at < now() - make_interval(mins => p_older_minutes)
   order by updated_at limit 50;
$$;
create or replace function public.system_cleanup_deletion_tombstones(p_days int default 7)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  -- 로그인 토큰 수명(기본 1시간)보다 충분히 지난 묘비만 삭제
  delete from public.account_deletions where status = 'completed' and updated_at < now() - make_interval(days => greatest(p_days, 1))
    and not exists (select 1 from auth.users u where u.id = account_deletions.user_id);
  get diagnostics n = row_count;
  return n;
end; $$;
create or replace function public.system_account_writable(p_user uuid)
returns boolean language sql stable security definer set search_path = public as $$ select public._account_writable(p_user) $$;

-- ───────────── 2. 멱등성: 요청 내용 지문 ─────────────
alter table public.ai_usage add column if not exists request_hash text;
drop function if exists public.consume_ai_quota(uuid, int, text, jsonb);
-- 0008 과 같은 예약 함수에 ① 탈퇴 진행 중 차단 ② 같은 키·다른 내용 거부 ③ 요청 지문 저장을 더한 버전
create or replace function public.consume_ai_quota(p_user uuid, p_units int, p_idem text default null, p_meta jsonb default null, p_req_hash text default null)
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
  if p_req_hash is not null and p_req_hash !~ '^[0-9a-f]{64}$' then return json_build_object('ok', false, 'reason', 'bad_request_hash'); end if;
  if p_meta is not null and (jsonb_typeof(p_meta) <> 'array' or jsonb_array_length(p_meta) > 3 or length(p_meta::text) > 2000) then
    return json_build_object('ok', false, 'reason', 'bad_meta');
  end if;

  perform pg_advisory_xact_lock(hashtext('ai_quota:' || p_user::text));

  -- 같은 요청이 다시 왔는가 (사용자 잠금 안에서 확인 → 동시에 와도 한 번만 통과)
  if p_idem is not null then
    select * into ex from public.ai_usage where user_id = p_user and idempotency_key = p_idem;
    if found then
      -- 같은 키인데 요청 내용(사진·옷·종류)이 다르면 이전 결과를 돌려주지 않고 거부
      if ex.request_hash is not null and p_req_hash is not null and ex.request_hash <> p_req_hash then
        return json_build_object('ok', false, 'reason', 'idempotency_mismatch');
      end if;
      return json_build_object('ok', false, 'reason', case when ex.status = 'pending' then 'in_progress' else 'duplicate' end,
        'duplicate', true, 'status', ex.status, 'units_charged', ex.units_charged, 'delivered_steps', ex.delivered_steps);
    end if;
  end if;

  -- 탈퇴(또는 데이터 삭제) 진행 중인 사용자는 새 예약 금지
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
  insert into public.ai_usage (user_id, units, token_hash, idempotency_key, request_meta, request_hash)
    values (p_user, p_units, encode(digest(v_token, 'sha256'), 'hex'), p_idem, p_meta, p_req_hash)
    returning id into v_id;

  return json_build_object('ok', true, 'usage_id', v_id, 'token', v_token,
    'daily_remaining', lim.per_user_daily - used_day - p_units);
end; $$;
-- ───────────── 3. AI 결과 저장 (서버 저장·복구 공통, 사용 기록당 1건) ─────────────
-- 기존 DB 에 같은 사용 기록을 가리키는 결과가 여럿이면(예외적 상황) 지우지 않고, 가장 오래된 것만 연결을 유지하고
-- 나머지는 연결 키를 'usage_id_dup' 로 옮긴다 (사용자 기록·파일은 그대로 보존)
update public.fitting_results fr set meta = (fr.meta - 'usage_id') || jsonb_build_object('usage_id_dup', fr.meta->>'usage_id')
 where fr.meta ? 'usage_id' and exists (
   select 1 from public.fitting_results o where o.meta->>'usage_id' = fr.meta->>'usage_id'
      and (o.created_at, o.id) < (fr.created_at, fr.id));
create unique index if not exists fitting_results_usage_uidx on public.fitting_results ((meta->>'usage_id')) where meta ? 'usage_id';

-- 결과 파일 경로 규칙: <사용자 ID>/ai-<사용 기록 ID>.jpg (재시도해도 같은 경로 → 덮어쓰기, 파일이 여러 개 생기지 않음)
create or replace function public._ai_result_path(p_user uuid, p_id uuid)
returns text language sql immutable as $$ select p_user::text || '/ai-' || p_id::text || '.jpg' $$;

-- 결과 기록 (몇 번 불러도 결과 레코드 1개). p_steps = 이 이미지에 입혀진 옷 벌 수
--   · 처음: 세션 + 결과 생성
--   · 이미 있음: 더 많이 입힌 결과면 갱신, 아니면 그대로 (중복 생성 없음)
--   · p_source='recovery' 면 복구 상태를 recovered 로
create or replace function public.system_store_ai_result(p_id uuid, p_path text, p_steps int, p_source text default 'request')
returns json language plpgsql security definer set search_path = public as $$
declare r public.ai_usage; ex record; sid uuid; rid uuid; v_items jsonb;
begin
  if p_source not in ('request','recovery') then raise exception 'bad source'; end if;
  select * into r from public.ai_usage where id = p_id for update;
  if not found then raise exception 'usage % not found', p_id; end if;
  if p_path is distinct from public._ai_result_path(r.user_id, r.id) then raise exception 'bad path'; end if;
  if p_steps is null or p_steps < 1 or p_steps > r.units then raise exception 'bad steps'; end if;
  if not exists (select 1 from auth.users where id = r.user_id) then return json_build_object('ok', false, 'reason', 'no_user'); end if;
  v_items := coalesce((select jsonb_agg(e) from (select e from jsonb_array_elements(coalesce(r.request_meta, '[]'::jsonb)) with ordinality t(e, i) where i <= p_steps) x), '[]'::jsonb);

  select fr.id, fr.session_id, coalesce((fr.meta->>'steps')::int, 0) as steps into ex
    from public.fitting_results fr where fr.meta->>'usage_id' = r.id::text;
  if found then
    if p_steps > ex.steps then
      update public.fitting_results set image_path = p_path,
             meta = meta || jsonb_build_object('steps', p_steps, 'recovered', p_source = 'recovery' or coalesce((meta->>'recovered')::boolean, false))
       where id = ex.id;
      update public.fitting_sessions set items = v_items where id = ex.session_id;
    end if;
    rid := ex.id;
  else
    insert into public.fitting_sessions (user_id, mode, items, status) values (r.user_id, 'ai_image', v_items, 'completed') returning id into sid;
    insert into public.fitting_results (session_id, user_id, image_path, provider, is_ai_generated, meta)
      values (sid, r.user_id, p_path, 'fashn', true, jsonb_build_object('usage_id', r.id, 'steps', p_steps, 'recovered', p_source = 'recovery'))
      returning id into rid;
  end if;
  if p_source = 'recovery' and (r.recovery->>'state') = 'pending' then
    update public.ai_usage set recovery = recovery || jsonb_build_object('state', 'recovered', 'result_id', rid, 'path', p_path, 'at', now()) where id = p_id;
  end if;
  return json_build_object('ok', true, 'result_id', rid, 'path', p_path,
    'steps', greatest(p_steps, coalesce(ex.steps, 0)), 'existed', ex.id is not null);
end; $$;

-- 결과 기록 확인 (응답이 끊겨 기록 여부를 모를 때 사용)
create or replace function public.system_ai_result_status(p_id uuid)
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'result_id', fr.id, 'path', fr.image_path, 'steps', coalesce((fr.meta->>'steps')::int, 0),
    'recovery', (select u.recovery->>'state' from public.ai_usage u where u.id = p_id),
    'expected_path', (select public._ai_result_path(u.user_id, u.id) from public.ai_usage u where u.id = p_id))
  from (select 1) one left join public.fitting_results fr on fr.meta->>'usage_id' = p_id::text;
$$;

-- 같은 멱등 키 재요청 때: 서버가 저장한 결과 기록 ID (응답을 잃은 사용자가 기록에서 바로 찾도록)
create or replace function public.system_ai_result_by_key(p_user uuid, p_idem text)
returns uuid language sql stable security definer set search_path = public as $$
  select fr.id from public.ai_usage u join public.fitting_results fr on fr.meta->>'usage_id' = u.id::text
   where u.user_id = p_user and u.idempotency_key = p_idem limit 1;
$$;

-- 결과 파일이 사라졌을 때 복구 재시도 예약 (마지막 완료 작업 ID 가 있을 때만)
create or replace function public.system_rearm_recovery(p_id uuid, p_note text default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare r public.ai_usage; last_job text;
begin
  select * into r from public.ai_usage where id = p_id for update;
  if not found then return false; end if;
  select j->>'job_id' into last_job from jsonb_array_elements(r.jobs) j where j->>'outcome' = 'completed' order by (j->>'step')::int desc limit 1;
  if last_job is null or (r.recovery->>'state') = 'pending' then return false; end if;
  update public.ai_usage set recovery = jsonb_build_object('state', 'pending', 'job_id', last_job, 'attempts', 0,
    'reason', left(coalesce(p_note, 'result file missing'), 200), 'previous', r.recovery) where id = p_id;
  return true;
end; $$;

-- 결과 파일 무결성 점검 대상: 사용 기록과 연결된 AI 결과
create or replace function public.system_ai_results_for_check(p_days int default 7)
returns setof json language sql stable security definer set search_path = public as $$
  select json_build_object('usage_id', fr.meta->>'usage_id', 'path', fr.image_path, 'steps', fr.meta->>'steps')
    from public.fitting_results fr
   where fr.meta ? 'usage_id' and fr.created_at >= now() - make_interval(days => p_days)
   order by fr.created_at desc limit 1000;
$$;

-- 자동 대사: 서버가 정산 전에 멈춘(stale) 건도, 0009 이후 요청이면 '저장된 결과 단계 수' 기준으로 복구 대상 판정
create or replace function public.system_reconcile_ai_usage(p_id uuid, p_updates jsonb, p_note text default null)
returns json language plpgsql security definer set search_path = public as $$
declare v_delivered int; 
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
  -- 전달된 단계 수: 서버 정산 기록이 있으면 그것, 없으면(서버가 정산 전에 멈춤) 0009 이후 요청에 한해
  -- '서버가 실제로 저장한 결과'의 단계 수 (0009 부터는 브라우저가 따로 저장하지 않으므로 중복 기록 위험 없음)
  v_delivered := coalesce(r.delivered_steps,
    case when r.request_hash is not null then
      coalesce((select (fr.meta->>'steps')::int from public.fitting_results fr where fr.meta->>'usage_id' = r.id::text limit 1), 0) end);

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
         recovery = case when v_delivered is not null and charged > v_delivered and last_job is not null and coalesce(recovery->>'state', '') <> 'recovered'
                         then jsonb_build_object('state', 'pending', 'job_id', last_job, 'attempts', 0) else recovery end
   where id = p_id;
  return json_build_object('resolved', true, 'status', st, 'charged', charged,
    'recovery', v_delivered is not null and charged > v_delivered and last_job is not null);
end; $$;

-- 0008 의 복구 저장 함수: 성공 기록(p_ok=true)은 경로가 매번 달라 중복 레코드를 만들 수 있으므로 막는다.
-- 성공 기록은 system_store_ai_result(사용 기록당 1건, 정해진 경로)만 사용. 실패 기록(시도 횟수 증가)은 그대로.
create or replace function public.system_store_recovered_result(p_id uuid, p_ok boolean, p_path text default null, p_note text default null)
returns json language plpgsql security definer set search_path = public as $$
declare r public.ai_usage; att int;
begin
  if p_ok then raise exception 'use system_store_ai_result'; end if;
  select * into r from public.ai_usage where id = p_id for update;
  if not found or (r.recovery->>'state') is distinct from 'pending' then
    return json_build_object('ok', false, 'reason', 'not pending');
  end if;
  att := coalesce((r.recovery->>'attempts')::int, 0) + 1;
  update public.ai_usage
     set recovery = recovery || jsonb_build_object('attempts', att, 'state', case when att >= 5 then 'failed' else 'pending' end,
                                                   'last_error', left(coalesce(p_note, ''), 200))
   where id = p_id;
  return json_build_object('ok', false, 'attempts', att, 'state', case when att >= 5 then 'failed' else 'pending' end);
end; $$;

-- 복구 후보 (몇 번째 단계의 결과인지 포함)
create or replace function public.system_recovery_candidates_v2(p_limit int default 20)
returns setof json language sql stable security definer set search_path = public as $$
  select json_build_object('id', u.id, 'user_id', u.user_id, 'job_id', u.recovery->>'job_id',
                           'attempts', coalesce((u.recovery->>'attempts')::int, 0),
                           'step', (select (j->>'step')::int from jsonb_array_elements(u.jobs) j where j->>'job_id' = u.recovery->>'job_id' limit 1))
    from public.ai_usage u
   where (u.recovery->>'state') = 'pending' and exists (select 1 from auth.users a where a.id = u.user_id)
   order by u.created_at
   limit greatest(1, least(p_limit, 100));
$$;

-- ───────────── 4. 정리 작업 보호: 참조 중 + 곧 참조할 결과 파일 ─────────────
create or replace function public.system_referenced_paths(p_bucket text)
returns setof text language sql stable security definer set search_path = public as $$
  select photo_path from public.avatars where p_bucket = 'user-photos' and photo_path is not null
  union all select image_path from public.clothing_items where p_bucket = 'clothing-images' and image_path is not null
  union all select model_3d_url from public.clothing_items where p_bucket = 'clothing-models' and model_3d_url is not null
  union all select image_path from public.fitting_results where p_bucket = 'fitting-results'
  union all select thumbnail_path from public.saved_outfits where p_bucket = 'fitting-results' and thumbnail_path is not null
  -- 진행 중·미정산·복구 대기 사용 기록의 결과 파일 (업로드 직후 DB 기록 전이어도 보호)
  union all select public._ai_result_path(user_id, id) from public.ai_usage
   where p_bucket = 'fitting-results'
     and (status in ('pending','unsettled') or recovery->>'state' in ('pending','recovered') or created_at > now() - interval '2 days')
  union all select recovery->>'path' from public.ai_usage where p_bucket = 'fitting-results' and recovery ? 'path';
$$;

-- ───────────── 5. 운영 작업 리스 (같은 작업 동시 실행 방지) ─────────────
create table if not exists public.ops_leases (
  name text primary key,
  holder text not null,
  expires_at timestamptz not null
);
alter table public.ops_leases enable row level security;
revoke all on public.ops_leases from anon, authenticated;
grant all on public.ops_leases to service_role;

create or replace function public.system_acquire_lease(p_name text, p_holder text, p_ttl_seconds int default 300)
returns boolean language plpgsql security definer set search_path = public as $$
declare n int;
begin
  insert into public.ops_leases (name, holder, expires_at) values (p_name, p_holder, now() + make_interval(secs => p_ttl_seconds))
  on conflict (name) do update set holder = excluded.holder, expires_at = excluded.expires_at
    where ops_leases.expires_at < now() or ops_leases.holder = excluded.holder;
  get diagnostics n = row_count;
  return n = 1;
end; $$;
create or replace function public.system_release_lease(p_name text, p_holder text)
returns void language sql security definer set search_path = public as $$
  delete from public.ops_leases where name = p_name and holder = p_holder;
$$;

-- ───────────── 6. 권한 ─────────────
do $$
declare f text;
begin
  foreach f in array array[
    'public.consume_ai_quota(uuid, int, text, jsonb, text)',
    'public.system_begin_account_deletion(uuid, text)',
    'public.system_touch_account_deletion(uuid)',
    'public.system_finish_account_deletion(uuid, boolean, text)',
    'public.system_stuck_account_deletions(int)',
    'public.system_cleanup_deletion_tombstones(int)',
    'public.system_account_writable(uuid)',
    'public.system_store_ai_result(uuid, text, int, text)',
    'public.system_ai_result_status(uuid)',
    'public.system_ai_result_by_key(uuid, text)',
    'public.system_reconcile_ai_usage(uuid, jsonb, text)',
    'public.system_rearm_recovery(uuid, text)',
    'public.system_recovery_candidates_v2(int)',
    'public.system_store_recovered_result(uuid, boolean, text, text)',
    'public.system_ai_results_for_check(int)',
    'public.system_referenced_paths(text)',
    'public.system_acquire_lease(text, text, int)',
    'public.system_release_lease(text, text)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

revoke all on public.ai_usage from anon, authenticated;
grant select (id, user_id, provider, units, units_charged, unknown_units, status, created_at, finished_at) on public.ai_usage to authenticated;
