-- Allow authenticated dashboard users to manage distribution schedules.
-- Run this in the Supabase SQL Editor for the project used by the dashboard.

drop policy if exists "public insert distribution schedules" on public.distribution_schedules;
create policy "public insert distribution schedules"
  on public.distribution_schedules
  for insert to authenticated
  with check (true);

drop policy if exists "public update distribution schedules" on public.distribution_schedules;
create policy "public update distribution schedules"
  on public.distribution_schedules
  for update to authenticated
  using (true)
  with check (true);

drop policy if exists "public delete distribution schedules" on public.distribution_schedules;
create policy "public delete distribution schedules"
  on public.distribution_schedules
  for delete to authenticated
  using (true);

grant select, insert, update, delete
  on public.distribution_schedules
  to authenticated;

-- The ESP32 reads schedules through PostgREST with the Supabase anon key.
-- It only needs public read access to schedule rows and valve slugs; it must
-- not be able to create, edit, or delete schedules or valve records.
drop policy if exists "public read valve schedule labels" on public.valves;
create policy "public read valve schedule labels"
  on public.valves
  for select to anon
  using (true);

drop policy if exists "public read distribution schedules" on public.distribution_schedules;
create policy "public read distribution schedules"
  on public.distribution_schedules
  for select to anon
  using (true);

grant select on public.valves, public.distribution_schedules to anon;
revoke insert, update, delete
  on public.valves, public.distribution_schedules
  from public, anon;
