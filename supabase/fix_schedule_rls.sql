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
revoke select, insert, update, delete
  on public.distribution_schedules
  from public, anon;
