-- ZXXT · 단계 기록과 최종 정산 일치 (0010 다음에 실행, 여러 번 실행해도 안전)
-- 0001~0010 은 수정하지 않는다.
--
--  문제 (0008 finish_ai_usage)
--   FASHN 작업이 끝났는데 '완료' 단계 기록(record_ai_step)만 DB 에 실패하면(일시적 연결 끊김),
--   최종 정산은 서버가 보낸 과금 수(units_charged)로 성공하지만 jobs 에는 여전히 '접수(submitted)' 로 남는다.
--    → 정산(과금 1)과 단계 기록(완료 0)이 어긋나고,
--    → '마지막 완료 작업'을 찾지 못해 결과 복구(recovery)가 예약되지 않아 비용을 낸 결과를 잃을 수 있다.
--
--  해결
--   finish_ai_usage 가 서버가 알고 있는 단계 결과(p_jobs)를 함께 받아, DB 에 빠진 기록만 채운다(backfilled 표시).
--    - 이미 확정된 DB 기록(completed/failed)은 절대 바꾸지 않는다
--    - 같은 작업 ID 의 submitted/unknown 기록, 또는 기록이 아예 없는 단계만 채운다 (작업 ID 가 다르면 손대지 않음 → 대사가 판단)
--    - 형식이 이상하면 정산 자체를 거부 (서버는 재시도 → 실패 시 pending → 자동 대사)
--   p_jobs 를 보내지 않는 예전 서버 코드는 0008 과 똑같이 동작한다.

drop function if exists public.finish_ai_usage(uuid, uuid, text, text, int, int, int, text, int);

create or replace function public.finish_ai_usage(
  p_id uuid, p_user uuid, p_token text, p_status text, p_units_charged int, p_unknown_units int default 0,
  p_credits int default null, p_error text default null, p_delivered int default null, p_jobs jsonb default null)
returns boolean language plpgsql security definer set search_path = public, extensions as $$
declare
  r public.ai_usage;
  v_jobs jsonb;
  e jsonb;
  cur jsonb;
  st int;
  oc text;
  jid text;
  completed int;
  charged int;
  last_job text;
begin
  if p_status not in ('succeeded','partial','failed','unsettled') then raise exception 'bad status'; end if;
  if p_credits is not null and p_credits < 0 then raise exception 'bad credits'; end if;
  if p_delivered is not null and p_delivered < 0 then raise exception 'bad delivered'; end if;
  if p_jobs is not null and (jsonb_typeof(p_jobs) <> 'array' or jsonb_array_length(p_jobs) > 3) then raise exception 'bad jobs'; end if;
  select * into r from public.ai_usage
   where id = p_id and user_id = p_user and status = 'pending'
     and token_hash = encode(digest(coalesce(p_token,''), 'sha256'), 'hex')
   for update;
  if not found then return false; end if;   -- 이미 정산됨(중복 정산) 또는 위조 → 아무것도 바꾸지 않음

  -- 빠진 단계 기록 채우기
  v_jobs := coalesce(r.jobs, '[]'::jsonb);
  for e in select x from jsonb_array_elements(coalesce(p_jobs, '[]'::jsonb)) x loop
    if jsonb_typeof(e) <> 'object' or coalesce(e->>'step', '') !~ '^[1-3]$' then raise exception 'bad jobs'; end if;
    st := (e->>'step')::int;
    oc := e->>'outcome';
    jid := e->>'job_id';
    if st > r.units or oc is null or oc not in ('completed','failed','unknown')
       or jid is null or jid !~ '^[A-Za-z0-9_-]{1,100}$'
       or (e ? 'credits' and e->'credits' <> 'null'::jsonb and coalesce(e->>'credits', '') !~ '^[0-9]{1,6}$') then
      raise exception 'bad jobs';
    end if;
    select j into cur from jsonb_array_elements(v_jobs) j where (j->>'step')::int = st limit 1;
    if cur is null
       or (cur->>'outcome' in ('submitted', 'unknown') and cur->>'job_id' = jid and cur->>'outcome' <> oc) then
      v_jobs := coalesce((select jsonb_agg(j) from jsonb_array_elements(v_jobs) j where (j->>'step')::int <> st), '[]'::jsonb)
                || jsonb_build_array(jsonb_build_object('step', st, 'job_id', jid, 'outcome', oc,
                                                        'credits', case when e->>'credits' ~ '^[0-9]{1,6}$' then (e->>'credits')::int end,
                                                        'at', now(), 'backfilled', true));
    end if;
  end loop;

  completed := least(r.units, public._ai_jobs_count(v_jobs, 'completed'));
  charged := greatest(coalesce(p_units_charged, 0), completed);
  if charged > r.units or coalesce(p_unknown_units, -1) < 0 or charged + p_unknown_units > r.units then raise exception 'bad settlement'; end if;
  if p_status = 'succeeded' and charged <> r.units then raise exception 'succeeded requires all units charged'; end if;
  if p_status = 'failed' and (charged <> 0 or p_unknown_units <> 0) then raise exception 'failed requires zero charge'; end if;
  if p_status = 'partial' and (charged = 0 or charged = r.units or p_unknown_units <> 0) then raise exception 'partial requires 0 < charged < units'; end if;
  if p_status = 'unsettled' and p_unknown_units = 0 then raise exception 'unsettled requires unknown units'; end if;

  -- 비용은 났는데(완료) 사용자에게 그 결과를 주지 못했으면 복구 대상
  select j->>'job_id' into last_job from jsonb_array_elements(v_jobs) j
   where j->>'outcome' = 'completed' order by (j->>'step')::int desc limit 1;

  update public.ai_usage
     set status = p_status, units_charged = charged, unknown_units = p_unknown_units, jobs = v_jobs,
         credits_used = p_credits, error = left(p_error, 500), settled_by = 'server', finished_at = now(),
         delivered_steps = least(coalesce(p_delivered, 0), charged),
         recovery = case when p_status in ('succeeded','partial') and charged > coalesce(p_delivered, 0) and last_job is not null
                         then jsonb_build_object('state', 'pending', 'job_id', last_job, 'attempts', 0) else recovery end
   where id = p_id;
  return true;
end; $$;

revoke all on function public.finish_ai_usage(uuid, uuid, text, text, int, int, int, text, int, jsonb) from public, anon, authenticated;
grant execute on function public.finish_ai_usage(uuid, uuid, text, text, int, int, int, text, int, jsonb) to service_role;
