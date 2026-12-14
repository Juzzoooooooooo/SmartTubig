-- SmarTubig Supabase schema. Run this file in the Supabase SQL editor.
create extension if not exists "pgcrypto";

-- Users table mirrors auth.users and exposes email for app-level queries.
-- Passwords are managed exclusively by Supabase Auth (never stored here).
create table if not exists public.users (
  id           uuid primary key references auth.users(id) on delete cascade,
  email        text not null unique,
  created_at   timestamptz not null default now()
);

-- Automatically populate public.users when a new auth user signs up.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer as $$
begin
  insert into public.users (id, email)
  values (new.id, new.email)
  on conflict (id) do update set email = excluded.email;
  insert into public.profiles (id, full_name)
  values (new.id, coalesce(nullif(new.raw_user_meta_data->>'full_name', ''), split_part(new.email, '@', 1)))
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null,
  role text not null default 'operator' check (role in ('administrator','operator','viewer')),
  created_at timestamptz not null default now()
);
create table if not exists public.tanks (
  id uuid primary key default gen_random_uuid(), slug text unique not null, name text not null,
  capacity_liters integer not null check (capacity_liters > 0), location text, is_active boolean not null default true
);
create table if not exists public.sensor_readings (
  id bigint generated always as identity primary key, tank_id uuid not null references public.tanks(id) on delete cascade,
  water_level_percent numeric(5,2) not null check (water_level_percent between 0 and 100), volume_liters numeric(10,2),
  ph numeric(4,2), tds_ppm numeric(8,2), turbidity_ntu numeric(8,2),
  ph_raw_mv numeric(8,2), tds_raw_mv numeric(8,2), turbidity_raw_mv numeric(8,2), device_id text not null,
  recorded_at timestamptz not null default now()
);
create index if not exists sensor_readings_tank_time_idx on public.sensor_readings(tank_id, recorded_at desc);
create table if not exists public.valves (
  id uuid primary key default gen_random_uuid(), slug text unique not null, name text not null, service_area text not null,
  current_state text not null default 'closed' check (current_state in ('open','closed','unknown')), updated_at timestamptz not null default now()
);
create table if not exists public.distribution_schedules (
  id uuid primary key default gen_random_uuid(), valve_id uuid not null references public.valves(id) on delete cascade,
  purok text not null, day_of_week smallint not null check (day_of_week between 0 and 6), start_time time not null,
  end_time time not null, is_active boolean not null default true
);
create table if not exists public.valve_commands (
  id bigint generated always as identity primary key, valve_slug text not null references public.valves(slug),
  requested_state text not null check (requested_state in ('open','closed')), status text not null default 'pending' check (status in ('pending','sent','confirmed','failed')),
  source text not null default 'dashboard', requested_by uuid references auth.users(id), requested_at timestamptz not null default now(), confirmed_at timestamptz
);
create index if not exists valve_commands_pending_idx
  on public.valve_commands (status, id)
  where status in ('pending', 'sent');
create table if not exists public.alerts (
  id bigint generated always as identity primary key, tank_id uuid references public.tanks(id) on delete cascade,
  severity text not null check (severity in ('info','warning','critical')), alert_type text not null, message text not null,
  acknowledged_at timestamptz, acknowledged_by uuid references auth.users(id), created_at timestamptz not null default now()
);

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'administrator'
  );
$$;
revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to authenticated;

alter table public.users enable row level security;
alter table public.profiles enable row level security;
alter table public.tanks enable row level security;
alter table public.sensor_readings enable row level security;
alter table public.valves enable row level security;
alter table public.distribution_schedules enable row level security;
alter table public.valve_commands enable row level security;
alter table public.alerts enable row level security;

drop policy if exists "users read own record" on public.users;
create policy "users read own record" on public.users for select to authenticated using (id = auth.uid());
drop policy if exists "admins read all users" on public.users;
create policy "admins read all users" on public.users for select to authenticated using (
  exists (select 1 from public.profiles where id = auth.uid() and role = 'administrator')
);
drop policy if exists "users read own profile" on public.profiles;
create policy "users read own profile" on public.profiles for select to authenticated using (id = auth.uid());
drop policy if exists "authenticated users read tanks" on public.tanks;
create policy "authenticated users read tanks" on public.tanks for select to authenticated using (true);
drop policy if exists "authenticated users read readings" on public.sensor_readings;
create policy "authenticated users read readings" on public.sensor_readings for select to authenticated using (true);
-- The dashboard currently has no sign-in flow, so sensor readings are public read-only.
drop policy if exists "public read sensor readings" on public.sensor_readings;
create policy "public read sensor readings" on public.sensor_readings for select to anon using (true);
grant select on public.sensor_readings to anon;
drop policy if exists "authenticated users read valves" on public.valves;
create policy "authenticated users read valves" on public.valves for select to authenticated using (true);
drop policy if exists "authenticated users read schedules" on public.distribution_schedules;
create policy "authenticated users read schedules" on public.distribution_schedules for select to authenticated using (true);
drop policy if exists "admins insert schedules" on public.distribution_schedules;
drop policy if exists "admins update schedules" on public.distribution_schedules;
drop policy if exists "admins delete schedules" on public.distribution_schedules;
drop policy if exists "public insert distribution schedules" on public.distribution_schedules;
create policy "public insert distribution schedules" on public.distribution_schedules for insert to anon, authenticated with check (true);
drop policy if exists "public update distribution schedules" on public.distribution_schedules;
create policy "public update distribution schedules" on public.distribution_schedules for update to anon, authenticated using (true) with check (true);
drop policy if exists "public delete distribution schedules" on public.distribution_schedules;
create policy "public delete distribution schedules" on public.distribution_schedules for delete to anon, authenticated using (true);
-- Public access supports schedule display, valve labels, and no-login schedule editing.
drop policy if exists "public read valve schedule labels" on public.valves;
create policy "public read valve schedule labels" on public.valves for select to anon using (true);
drop policy if exists "public read distribution schedules" on public.distribution_schedules;
create policy "public read distribution schedules" on public.distribution_schedules for select to anon using (is_active = true);
grant select on public.valves, public.distribution_schedules to anon;
grant select on public.valves to authenticated;
grant select on public.profiles to authenticated;
grant select on public.distribution_schedules to authenticated;
grant insert, update, delete on public.distribution_schedules to anon, authenticated;
drop policy if exists "authenticated users read alerts" on public.alerts;
create policy "authenticated users read alerts" on public.alerts for select to authenticated using (true);
drop policy if exists "operators issue commands" on public.valve_commands;
create policy "operators issue commands" on public.valve_commands for insert to authenticated with check (
  exists (select 1 from public.profiles where id = auth.uid() and role in ('administrator','operator'))
);
drop policy if exists "public demo valve command requests" on public.valve_commands;
create policy "public demo valve command requests" on public.valve_commands for insert to anon, authenticated with check (
  status = 'pending' and source = 'dashboard' and requested_by is null and confirmed_at is null
);
revoke insert on public.valve_commands from public, anon;
grant insert (valve_slug, requested_state, source) on public.valve_commands to anon, authenticated;
drop policy if exists "users read own commands" on public.valve_commands;
create policy "users read own commands" on public.valve_commands for select to authenticated using (requested_by = auth.uid());

insert into public.tanks (slug,name,capacity_liters,location) values ('main-reservoir','Main Reservoir',23,'Barangay Hinanggayon')
on conflict (slug) do update set capacity_liters = excluded.capacity_liters;
insert into public.valves (slug,name,service_area,current_state) values
  ('distribution-line-a','Distribution Line A · Group 1','Purok 1, 5, 6','open'),
  ('distribution-line-b','Distribution Line B · Group 2','Purok 2, 3, 4','closed'),
  ('distribution-line-c','Barangay Hall','Barangay Hall','closed')
on conflict (slug) do update set name = excluded.name, service_area = excluded.service_area;
