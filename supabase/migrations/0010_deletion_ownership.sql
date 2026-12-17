-- ZXXT · 계정·데이터 삭제 작업의 소유권(임대)과 삭제 범위 일치 (0009 다음에 실행, 여러 번 실행해도 안전)
-- 0001~0009 는 수정하지 않는다.
--
--  문제 (0009)
--   - 삭제 시작 함수가 '최종 삭제 범위'를 돌려줘도 서버가 사용자가 요청한 범위로 삭제를 진행했다
--   - '2분 동안 갱신이 없으면 다시 시작 가능' 규칙이라, 파일 목록 조회·대량 삭제가 2분 넘게 걸리면
--     실제로 일하는 작업이 있는데도 두 번째 작업이 시작될 수 있었다
--   - 누구든 완료·실패 표시를 할 수 있었다 (다른 작업이 맡은 삭제를 끝난 것으로 처리 가능)
--   - '탈퇴 완료' 표시가 실제 계정 삭제 여부를 확인하지 않았다
--
--  해결
--   - 작업 소유자 토큰(owner) + 임대 만료 시각(lease_until). 시작할 때 토큰을 받고, 갱신·완료·실패 표시는
--     토큰이 맞고 임대가 살아 있을 때만 된다. 서버가 죽으면 임대가 끝난 뒤에만 다른 작업이 이어받는다
--   - 삭제 범위 규칙: 진행 중(중단 포함)인 회원 탈퇴는 끝까지 탈퇴로 진행 (데이터 삭제 요청이 와도 범위를 줄이지 않음).
--     이전 시도가 '실패'로 끝났다면 계정은 그대로이므로 새 요청의 범위를 따른다
--   - 탈퇴 완료는 Auth 사용자가 실제로 없어야만 기록. 데이터 삭제 완료는 사용자가 있어야만 기록
--   - 0009 의 토큰 없는 시작·갱신·완료 함수는 막는다 (예전 서버 코드가 남아 있어도 소유권을 우회하지 못하게)

alter table public.account_deletions add column if not exists owner uuid;
alter table public.account_deletions add column if not exists lease_until timestamptz;
alter table public.account_deletions add column if not exists requested_scope text;

-- 임대 시간 허용 범위 (초): 너무 짧으면 정상 작업이 뺏기고, 너무 길면 서버 중단 뒤 이어받기가 늦어진다
create or replace function public._deletion_ttl(p int) returns interval language sql immutable as $$
  select make_interval(secs => greatest(30, least(coalesce(p, 90), 600)));
$$;
revoke all on function public._deletion_ttl(int) from public, anon, authenticated;
grant execute on function public._deletion_ttl(int) to service_role;

-- 진행 중 작업이 살아 있는가: 0010 이후는 임대 시각, 0009 시절 행(임대 없음)은 마지막 갱신 후 2분
create or replace function public._deletion_alive(d public.account_deletions) returns boolean language sql stable as $$
  select d.status = 'in_progress' and coalesce(d.lease_until, d.updated_at + interval '2 minutes') > now();
$$;
revoke all on function public._deletion_alive(public.account_deletions) from public, anon, authenticated;
grant execute on function public._deletion_alive(public.account_deletions) to service_role;

-- 삭제 시작 / 중단된 작업 이어받기
--  반환: {ok:true, scope, owner, attempt, resumed, lease_until} 또는 {ok:false, reason}
--   reason: no_user(계정도 진행 중 탈퇴도 없음) / in_progress(다른 작업이 임대 중) / completed(이미 탈퇴 완료)
create or replace function public.system_begin_account_deletion(p_user uuid, p_scope text, p_owner uuid, p_ttl_seconds int default 90)
returns json language plpgsql security definer set search_path = public as $$
declare d public.account_deletions; v_scope text; v_exists boolean; v_resumed boolean := false;
begin
  if p_scope is null or p_scope not in ('data','account') then raise exception 'bad scope'; end if;
  if p_owner is null then raise exception 'owner required'; end if;
  perform pg_advisory_xact_lock(hashtext('account_deletion:' || p_user::text));
  v_exists := exists (select 1 from auth.users where id = p_user);
  select * into d from public.account_deletions where user_id = p_user for update;

  if found and d.status = 'completed' then return json_build_object('ok', false, 'reason', 'completed'); end if;
  if found and public._deletion_alive(d) then return json_build_object('ok', false, 'reason', 'in_progress'); end if;

  if found and d.status = 'in_progress' then
    -- 임대가 끝난(서버 중단 등) 작업: 원래 범위를 줄이지 않고 이어받는다 (탈퇴 > 데이터 삭제)
    v_scope := case when d.scope = 'account' or p_scope = 'account' then 'account' else 'data' end;
    v_resumed := true;
  else
    -- 새로 시작하거나, 이전 시도가 실패로 끝난 경우: 이번 요청의 범위
    v_scope := p_scope;
  end if;

  if not v_exists then
    -- 계정이 이미 없음: 중단된 탈퇴를 마무리하는 경우에만 허용 (남은 파일 정리 + 완료 표시)
    if not (found and d.status = 'in_progress' and d.scope = 'account') then
      return json_build_object('ok', false, 'reason', 'no_user');
    end if;
    v_scope := 'account';
  end if;

  insert into public.account_deletions (user_id, scope, requested_scope, status, attempts, started_at, updated_at, owner, lease_until)
    values (p_user, v_scope, p_scope, 'in_progress', 1, now(), now(), p_owner, now() + public._deletion_ttl(p_ttl_seconds))
  on conflict (user_id) do update
    set scope = v_scope, requested_scope = p_scope, status = 'in_progress', attempts = account_deletions.attempts + 1,
        updated_at = now(), last_error = null, owner = p_owner, lease_until = now() + public._deletion_ttl(p_ttl_seconds);
  select * into d from public.account_deletions where user_id = p_user;
  return json_build_object('ok', true, 'scope', d.scope, 'owner', d.owner, 'attempt', d.attempts,
                           'resumed', v_resumed, 'lease_until', d.lease_until);
end; $$;

-- 임대 갱신: 토큰이 맞고(다른 작업이 이어받지 않았고) 아직 진행 중일 때만. false 면 작업을 잃은 것 → 호출한 쪽은 즉시 멈춰야 함
create or replace function public.system_renew_account_deletion(p_user uuid, p_owner uuid, p_ttl_seconds int default 90)
returns boolean language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.account_deletions
     set lease_until = now() + public._deletion_ttl(p_ttl_seconds), updated_at = now()
   where user_id = p_user and owner = p_owner and status = 'in_progress';  -- 다른 작업이 이어받았다면 owner 가 바뀌어 있음
  get diagnostics n = row_count;
  return n = 1;
end; $$;

-- 시간 예산을 다 써서 일부러 멈출 때: 임대를 바로 풀어 다음 실행(사용자 재시도·운영 점검)이 곧바로 이어받게
create or replace function public.system_yield_account_deletion(p_user uuid, p_owner uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.account_deletions set lease_until = now(), updated_at = now()
   where user_id = p_user and owner = p_owner and status = 'in_progress';
  get diagnostics n = row_count;
  return n = 1;
end; $$;

-- 완료·실패 표시: 토큰이 맞을 때만. 탈퇴 완료는 Auth 사용자가 실제로 없을 때만, 데이터 삭제 완료는 사용자가 있을 때만
create or replace function public.system_finish_account_deletion(p_user uuid, p_owner uuid, p_ok boolean, p_error text default null)
returns json language plpgsql security definer set search_path = public as $$
declare d public.account_deletions; v_exists boolean;
begin
  perform pg_advisory_xact_lock(hashtext('account_deletion:' || p_user::text));
  select * into d from public.account_deletions where user_id = p_user for update;
  if not found then return json_build_object('ok', false, 'reason', 'not_found'); end if;
  if d.status <> 'in_progress' or d.owner is distinct from p_owner then
    return json_build_object('ok', false, 'reason', 'not_owner');
  end if;
  v_exists := exists (select 1 from auth.users where id = p_user);
  if p_ok then
    if d.scope = 'account' then
      if v_exists then return json_build_object('ok', false, 'reason', 'auth_user_exists'); end if;
      update public.account_deletions set status = 'completed', updated_at = now(), last_error = null, owner = null, lease_until = null
       where user_id = p_user;
      return json_build_object('ok', true, 'scope', 'account', 'status', 'completed');
    end if;
    if not v_exists then return json_build_object('ok', false, 'reason', 'auth_user_missing'); end if;
    delete from public.account_deletions where user_id = p_user;
    return json_build_object('ok', true, 'scope', 'data', 'status', 'cleared');
  end if;
  if d.scope = 'account' and not v_exists then
    -- 계정은 이미 지워졌는데 남은 파일 정리 등이 실패: '실패'로 풀어 주면 이어받을 방법이 없어지므로
    -- 진행 중으로 두고 임대만 풀어 운영 점검이 다시 시도하게 한다
    update public.account_deletions set lease_until = now(), updated_at = now(), last_error = left(p_error, 300), owner = null
     where user_id = p_user;
    return json_build_object('ok', true, 'scope', 'account', 'status', 'in_progress');
  end if;
  update public.account_deletions set status = 'failed', updated_at = now(), last_error = left(p_error, 300), owner = null, lease_until = null
   where user_id = p_user;
  return json_build_object('ok', true, 'scope', d.scope, 'status', 'failed');
end; $$;

-- 이어받을 작업 목록: 임대가 끝난 진행 중 작업
create or replace function public.system_stuck_account_deletions(p_older_minutes int default 0)
returns setof json language sql security definer set search_path = public as $$
  select json_build_object('user_id', user_id, 'scope', scope, 'attempts', attempts,
                           'user_exists', exists (select 1 from auth.users u where u.id = d.user_id))
    from public.account_deletions d
   where status = 'in_progress' and not public._deletion_alive(d)
     and coalesce(d.lease_until, d.updated_at) < now() - make_interval(mins => greatest(p_older_minutes, 0))
   order by updated_at limit 50;
$$;

-- 상태 조회 (테스트·운영 확인용, 토큰은 돌려주지 않음)
create or replace function public.system_account_deletion_status(p_user uuid)
returns json language sql stable security definer set search_path = public as $$
  select json_build_object('status', d.status, 'scope', d.scope, 'requested_scope', d.requested_scope, 'attempts', d.attempts,
                           'alive', public._deletion_alive(d), 'user_exists', exists (select 1 from auth.users u where u.id = p_user))
    from public.account_deletions d where d.user_id = p_user;
$$;

-- 0009 의 토큰 없는 함수는 소유권을 우회하므로 막는다 (같은 이름·다른 인자 버전)
create or replace function public.system_begin_account_deletion(p_user uuid, p_scope text)
returns json language plpgsql security definer set search_path = public as $$
begin raise exception 'owner required: use system_begin_account_deletion(p_user, p_scope, p_owner, p_ttl_seconds)'; end; $$;
create or replace function public.system_touch_account_deletion(p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
begin raise exception 'owner required: use system_renew_account_deletion'; end; $$;
create or replace function public.system_finish_account_deletion(p_user uuid, p_ok boolean, p_error text default null)
returns json language plpgsql security definer set search_path = public as $$
begin raise exception 'owner required: use system_finish_account_deletion(p_user, p_owner, p_ok, p_error)'; end; $$;

-- 권한: 전부 service_role 만 (Supabase 는 새 함수를 anon·authenticated 에 자동 허용하므로 명시적으로 회수)
do $$
declare f text;
begin
  foreach f in array array[
    'public.system_begin_account_deletion(uuid, text, uuid, int)',
    'public.system_renew_account_deletion(uuid, uuid, int)',
    'public.system_yield_account_deletion(uuid, uuid)',
    'public.system_finish_account_deletion(uuid, uuid, boolean, text)',
    'public.system_stuck_account_deletions(int)',
    'public.system_account_deletion_status(uuid)',
    'public.system_begin_account_deletion(uuid, text)',
    'public.system_touch_account_deletion(uuid)',
    'public.system_finish_account_deletion(uuid, boolean, text)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
