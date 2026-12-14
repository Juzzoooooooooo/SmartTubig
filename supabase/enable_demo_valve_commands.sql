-- Require an authenticated operator before submitting a valve request.

drop policy if exists "public demo valve command requests" on public.valve_commands;
drop policy if exists "operators issue commands" on public.valve_commands;
create policy "operators issue commands"
  on public.valve_commands
  for insert to authenticated
  with check (
    exists (
      select 1 from public.profiles
      where id = auth.uid() and role in ('administrator', 'operator')
    )
  );

revoke insert on public.valve_commands from public, anon;
grant insert (valve_slug, requested_state, source)
  on public.valve_commands
  to authenticated;
