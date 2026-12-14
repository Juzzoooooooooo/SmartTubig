-- Allow guest dashboard users to submit pending valve requests for the prototype.
-- Physical valve hardware does not consume this queue.

drop policy if exists "public demo valve command requests" on public.valve_commands;
create policy "public demo valve command requests"
  on public.valve_commands
  for insert to anon, authenticated
  with check (
    status = 'pending'
    and source = 'dashboard'
    and requested_by is null
    and confirmed_at is null
  );

revoke insert on public.valve_commands from public, anon;
grant insert (valve_slug, requested_state, source)
  on public.valve_commands
  to anon, authenticated;
