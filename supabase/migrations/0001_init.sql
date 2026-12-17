-- ZXXT 초기 데이터베이스 구조
-- Supabase 대시보드 > SQL Editor 에 이 파일 전체를 붙여넣고 실행하세요. (여러 번 실행해도 안전)
-- 모든 테이블은 RLS(행 수준 보안)로 "본인 데이터만" 읽고 쓸 수 있습니다.

create extension if not exists "pgcrypto";

-- ───────────────────────── profiles ─────────────────────────
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ───────────────────────── body_measurements ─────────────────────────
-- 값마다 출처(source)를 저장: measured(직접 입력) / estimated(추정) / adjusted(슬라이더로 수정)
create table if not exists public.body_measurements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  height_cm numeric(5,1) not null check (height_cm between 100 and 230),
  chest_cm numeric(5,1),
  waist_cm numeric(5,1),
  hip_cm numeric(5,1),
  shoulder_cm numeric(5,1),
  arm_cm numeric(5,1),
  leg_cm numeric(5,1),
  sources jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists body_measurements_user_idx on public.body_measurements(user_id);

-- ───────────────────────── avatars ─────────────────────────
create table if not exists public.avatars (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null default '나의 아바타',
  measurement_id uuid references public.body_measurements(id) on delete set null,
  photo_path text,               -- Storage 'user-photos' 버킷 내부 경로
  appearance jsonb not null default '{}'::jsonb,  -- 피부톤, 헤어 등
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists avatars_user_idx on public.avatars(user_id);

-- ───────────────────────── clothing_items ─────────────────────────
-- owner_id 가 NULL 이면 공용 카탈로그 상품, 값이 있으면 사용자 개인 옷장
create table if not exists public.clothing_items (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid references auth.users(id) on delete cascade,
  name text not null,
  brand text,
  category text not null check (category in ('top','bottom','outer','one-piece')),
  colors jsonb not null default '[]'::jsonb,
  sizes jsonb not null default '[]'::jsonb,
  size_chart jsonb not null default '{}'::jsonb,
  image_path text,               -- Storage 'clothing-images' 경로 또는 외부 URL
  model_3d_url text,             -- 실제 GLB 모델이 있을 때만
  is_sample boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists clothing_items_owner_idx on public.clothing_items(owner_id);

-- ───────────────────────── fitting_sessions ─────────────────────────
create table if not exists public.fitting_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  avatar_id uuid references public.avatars(id) on delete set null,
  mode text not null check (mode in ('ai_image','3d_preview')),
  items jsonb not null default '[]'::jsonb,   -- [{item_id, color, size}]
  status text not null default 'completed' check (status in ('pending','completed','failed')),
  error text,
  created_at timestamptz not null default now()
);
create index if not exists fitting_sessions_user_idx on public.fitting_sessions(user_id);

-- ───────────────────────── fitting_results ─────────────────────────
create table if not exists public.fitting_results (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.fitting_sessions(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  image_path text not null,      -- Storage 'fitting-results' 경로
  provider text not null,        -- 'fashn' | '3d-snapshot'
  is_ai_generated boolean not null,
  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists fitting_results_user_idx on public.fitting_results(user_id);

-- ───────────────────────── saved_outfits ─────────────────────────
create table if not exists public.saved_outfits (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  items jsonb not null default '[]'::jsonb,
  thumbnail_path text,
  created_at timestamptz not null default now()
);
create index if not exists saved_outfits_user_idx on public.saved_outfits(user_id);

-- ───────────────────────── RLS ─────────────────────────
alter table public.profiles          enable row level security;
alter table public.body_measurements enable row level security;
alter table public.avatars           enable row level security;
alter table public.clothing_items    enable row level security;
alter table public.fitting_sessions  enable row level security;
alter table public.fitting_results   enable row level security;
alter table public.saved_outfits     enable row level security;

drop policy if exists "profiles: own" on public.profiles;
create policy "profiles: own" on public.profiles
  for all using (auth.uid() = id) with check (auth.uid() = id);

drop policy if exists "measurements: own" on public.body_measurements;
create policy "measurements: own" on public.body_measurements
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "avatars: own" on public.avatars;
create policy "avatars: own" on public.avatars
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "clothing: read catalog or own" on public.clothing_items;
create policy "clothing: read catalog or own" on public.clothing_items
  for select using (owner_id is null or auth.uid() = owner_id);
drop policy if exists "clothing: insert own" on public.clothing_items;
create policy "clothing: insert own" on public.clothing_items
  for insert with check (auth.uid() = owner_id);
drop policy if exists "clothing: update own" on public.clothing_items;
create policy "clothing: update own" on public.clothing_items
  for update using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
drop policy if exists "clothing: delete own" on public.clothing_items;
create policy "clothing: delete own" on public.clothing_items
  for delete using (auth.uid() = owner_id);

drop policy if exists "sessions: own" on public.fitting_sessions;
create policy "sessions: own" on public.fitting_sessions
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "results: own" on public.fitting_results;
create policy "results: own" on public.fitting_results
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "outfits: own" on public.saved_outfits;
create policy "outfits: own" on public.saved_outfits
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- ───────────────────────── 회원가입 시 프로필 자동 생성 ─────────────────────────
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email, '@', 1)))
  on conflict (id) do nothing;
  return new;
end; $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ───────────────────────── 회원 탈퇴 (본인만) ─────────────────────────
-- Storage 파일은 앱에서 먼저 지운 뒤 호출합니다. 나머지 데이터는 cascade 로 삭제됩니다.
create or replace function public.delete_my_account()
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  delete from auth.users where id = auth.uid();
end; $$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- ───────────────────────── Storage 버킷 (모두 비공개) ─────────────────────────
insert into storage.buckets (id, name, public) values
  ('user-photos', 'user-photos', false),
  ('clothing-images', 'clothing-images', false),
  ('fitting-results', 'fitting-results', false)
on conflict (id) do nothing;

-- 경로 규칙: <user_id>/<파일명>  → 첫 폴더가 본인 id 인 파일만 접근 가능
drop policy if exists "storage: own folder read" on storage.objects;
create policy "storage: own folder read" on storage.objects
  for select to authenticated
  using (bucket_id in ('user-photos','clothing-images','fitting-results')
         and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "storage: own folder insert" on storage.objects;
create policy "storage: own folder insert" on storage.objects
  for insert to authenticated
  with check (bucket_id in ('user-photos','clothing-images','fitting-results')
              and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "storage: own folder update" on storage.objects;
create policy "storage: own folder update" on storage.objects
  for update to authenticated
  using (bucket_id in ('user-photos','clothing-images','fitting-results')
         and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "storage: own folder delete" on storage.objects;
create policy "storage: own folder delete" on storage.objects
  for delete to authenticated
  using (bucket_id in ('user-photos','clothing-images','fitting-results')
         and (storage.foldername(name))[1] = auth.uid()::text);
