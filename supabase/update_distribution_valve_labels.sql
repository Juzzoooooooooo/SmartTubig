-- Rename the existing valve labels to match the alternating purok groups.
-- Distribution Line C is reserved for Barangay Hall schedules set by officials.

update public.valves
set name = 'Distribution Line A · Group 1',
    service_area = 'Purok 1, 5, 6'
where slug = 'distribution-line-a';

update public.valves
set name = 'Distribution Line B · Group 2',
    service_area = 'Purok 2, 3, 4'
where slug = 'distribution-line-b';

update public.valves
set name = 'Barangay Hall',
    service_area = 'Barangay Hall'
where slug = 'distribution-line-c';

update public.distribution_schedules as schedules
set purok = valves.service_area
from public.valves as valves
where schedules.valve_id = valves.id
  and valves.slug in ('distribution-line-a', 'distribution-line-b', 'distribution-line-c');
