-- ZXXT · 사진 추정값의 원본 정보 분리 저장
-- photo_meta: { "<치수>": { aiValue, aiConfidence, userEdited, method, analyzedAt } }
--  · confidence 열의 사진 추정 신뢰도는 항상 AI 원래 신뢰도 (사용자가 숫자를 고쳐도 올라가지 않음)
--  · 사용자가 고쳤는지는 userEdited 로 따로 기록
alter table public.body_measurements add column if not exists photo_meta jsonb not null default '{}'::jsonb;

-- 신뢰도 값 범위 검사 (0~1)
create or replace function public._valid_confidence(j jsonb) returns boolean
language sql immutable as $$
  select coalesce(bool_and(jsonb_typeof(value) = 'number' and (value::text)::numeric between 0 and 1), true) from jsonb_each(j)
$$;
alter table public.body_measurements drop constraint if exists body_measurements_confidence_check;
alter table public.body_measurements add constraint body_measurements_confidence_check
  check (jsonb_typeof(confidence) = 'object' and public._valid_confidence(confidence));

-- '사진 추정' 이 아닌 치수에 photo_meta 가 남지 않도록 (직접 측정값과 섞이지 않게)
create or replace function public._photo_meta_matches(sources jsonb, meta jsonb) returns boolean
language sql immutable as $$
  select coalesce(bool_and(sources->>key = 'photo'), true) from jsonb_object_keys(meta) as key
$$;
alter table public.body_measurements drop constraint if exists body_measurements_photo_meta_check;
alter table public.body_measurements add constraint body_measurements_photo_meta_check
  check (jsonb_typeof(photo_meta) = 'object' and public._photo_meta_matches(sources, photo_meta));
