# SmarTubig

SmarTubig is a responsive water-tank monitoring and assisted distribution-control prototype for Barangay Hinanggayon, Mogpog, Marinduque. It was developed from the project requirements in the capstone paper.

## Features

- Live tank level and water-quality dashboard from Supabase sensor records
- pH, TDS, and turbidity indicators
- Three independent valve switches with confirmation and browser-local demo state
- Distribution schedules for barangay puroks
- Monitoring history backed by actual device readings
- Responsive glass-style interface for desktop and mobile
- Supabase-ready PostgreSQL schema with row-level security

## Requirements

- Node.js 22.13 or newer
- npm
- A Supabase project for persistent production data

## Run locally

```bash
npm ci
npm run dev
```

Open the local URL printed by the development server, normally `http://localhost:5173`.

To verify a production build:

```bash
npm run build
npm start
```

## Configure Supabase

1. Create a Supabase project.
2. Run [`supabase/schema.sql`](supabase/schema.sql) in the Supabase SQL editor.
3. Create `.env.local` and add your project URL and publishable/anonymous key:

```env
NEXT_PUBLIC_SUPABASE_URL=https://uavseolveawkqxqjztvu.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=sb_publishable_tuCAn0HO5p6q5O0b1rCtCw_jUCvpwCy
```

The dashboard reads the latest 200 rows from `sensor_readings` every 15 seconds and active weekly rows from `distribution_schedules` every minute. Schedule status uses Asia/Manila time; `day_of_week` follows PostgreSQL numbering (Sunday is 0, Saturday is 6). Both screens show an empty or database error state when records are unavailable; they do not substitute sample readings. Sensor records, schedule rows, and valve labels are publicly readable. Schedule changes are enabled without sign-in. For the prototype, guests can submit limited pending valve requests without signing in; requests are not sent to physical hardware.

## Main source files

- `app/page.tsx` — dashboard and interactions
- `app/globals.css` — glass UI and responsive styling
- `lib/supabase.ts` — Supabase REST integration
- `supabase/schema.sql` — database tables, policies, and initial records
- `supabase/functions/ingest-reading/index.ts` — token-authenticated ESP32 ingestion endpoint

## ESP32 firmware

Follow [`firmware/README.md`](firmware/README.md) to configure the ingestion endpoint, set the ESP32 Wi-Fi and device token, calibrate sensors, and upload the integrated sketch. The device and Supabase must both be configured before actual readings appear in the dashboard.

## Current prototype

The private hosted prototype is available at:

<https://smartubig-hinanggayon.maximilianblanda.chatgpt.site>
