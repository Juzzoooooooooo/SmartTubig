-- Apply this to an existing SmarTubig Supabase project.
-- It speeds up lookup of commands waiting for the ESP32 and is safe to run
-- more than once.

create index if not exists valve_commands_pending_idx
  on public.valve_commands (status, id)
  where status in ('pending', 'sent');

-- Preserve real ADC readings even before probe calibration is complete.
alter table public.sensor_readings add column if not exists ph_raw_mv numeric(8,2);
alter table public.sensor_readings add column if not exists tds_raw_mv numeric(8,2);
alter table public.sensor_readings add column if not exists turbidity_raw_mv numeric(8,2);

