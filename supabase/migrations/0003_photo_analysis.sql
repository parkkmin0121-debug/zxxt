-- ZXXT · 사진 관절 분석 결과 저장
-- 치수별 신뢰도(0~1)를 저장합니다. 관절 좌표·분석 이미지는 저장하지 않습니다(브라우저에서만 처리).
alter table public.body_measurements add column if not exists confidence jsonb not null default '{}'::jsonb;

-- sources 값 검증: measured / photo / estimated / adjusted 만 허용
create or replace function public._valid_measure_sources(j jsonb) returns boolean
language sql immutable as $$
  select coalesce(bool_and(value in ('measured','photo','estimated','adjusted')), true) from jsonb_each_text(j)
$$;
alter table public.body_measurements drop constraint if exists body_measurements_sources_check;
alter table public.body_measurements add constraint body_measurements_sources_check
  check (jsonb_typeof(sources) = 'object' and public._valid_measure_sources(sources));
