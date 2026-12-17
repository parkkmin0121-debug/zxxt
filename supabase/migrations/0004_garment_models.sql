-- ZXXT · 사용자 3D 의류 모델(GLB) 저장
alter table public.clothing_items add column if not exists model_3d_meta jsonb;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('clothing-models', 'clothing-models', false, 20971520, array['model/gltf-binary','application/octet-stream'])
on conflict (id) do nothing;

-- 기존 '본인 폴더' 정책에 새 버킷 포함
drop policy if exists "storage: own folder read" on storage.objects;
drop policy if exists "storage: own folder insert" on storage.objects;
drop policy if exists "storage: own folder update" on storage.objects;
drop policy if exists "storage: own folder delete" on storage.objects;
create policy "storage: own folder read" on storage.objects for select to authenticated
  using (bucket_id in ('user-photos','clothing-images','fitting-results','clothing-models')
         and (storage.foldername(name))[1] = auth.uid()::text);
create policy "storage: own folder insert" on storage.objects for insert to authenticated
  with check (bucket_id in ('user-photos','clothing-images','fitting-results','clothing-models')
              and (storage.foldername(name))[1] = auth.uid()::text);
create policy "storage: own folder update" on storage.objects for update to authenticated
  using (bucket_id in ('user-photos','clothing-images','fitting-results','clothing-models')
         and (storage.foldername(name))[1] = auth.uid()::text);
create policy "storage: own folder delete" on storage.objects for delete to authenticated
  using (bucket_id in ('user-photos','clothing-images','fitting-results','clothing-models')
         and (storage.foldername(name))[1] = auth.uid()::text);
