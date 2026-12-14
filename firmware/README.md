# SmarTubig ESP32 firmware

## Integrated firmware

[`smartubig/smartubig.ino`](smartubig/smartubig.ino) runs the ultrasonic level sensor and pH, TDS, and turbidity analog probes on one ESP32. It uploads each valid tank-level sample over HTTPS, polls dashboard valve commands every second, reads the active distribution schedule from Supabase every five seconds, and requests the scheduled valve state. Philippine time is synchronized with NTP.

## Enable real readings

1. Run [`../supabase/schema.sql`](../supabase/schema.sql) in the Supabase SQL editor and configure the dashboard's `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` in `.env.local`.
2. Install and link the Supabase CLI to this project. Generate a long random device token and set it as a Supabase Function secret. Use the same token in `smartubig/secrets.h`, then deploy both device endpoints:

   ```sh
   supabase secrets set DEVICE_INGEST_TOKEN=your-long-random-token
   supabase functions deploy ingest-reading --no-verify-jwt
   supabase functions deploy device-valve-command --no-verify-jwt
   ```

   Both functions check `x-device-token` and use the server-side admin key Supabase supplies to Edge Functions. Do not set that built-in key yourself or copy it into the ESP32 sketch. The command endpoint returns queued valve requests to the ESP32 and records a firmware acknowledgement; it cannot verify physical valve movement.
3. Copy `smartubig/secrets.example.h` to `smartubig/secrets.h`. Enter the 2.4 GHz Wi-Fi credentials, the same device token, the Supabase anon/publishable key, and the trusted CA certificate PEM for the Supabase HTTPS endpoint. Use only the public anon/publishable key in the firmware; never put the service-role key there. `secrets.h` is git-ignored. Keep TLS verification enabled.
4. Measure the installed tank's empty and full ultrasonic distances and usable capacity. Update the tank geometry constants in the sketch. If a reading is below `TANK_FULL_DISTANCE_CM`, the firmware clamps it to 100% and prints a calibration warning. Calibrate each analog probe using its reference solutions; enter the measured millivolts and values, then set the corresponding `*_CALIBRATED` flag to `true`. Until calibrated, water-quality fields stay null.
5. Install the ArduinoJson library, then upload the integrated sketch. At 115200 baud, the serial monitor shows readable Wi-Fi, Supabase schedule API, sensor, and upload statuses. `Supabase connection: OK` confirms the schedule API responded; `Supabase upload: SUCCESS` confirms a sensor reading was accepted. Uploads are skipped when the water-level distance is invalid. Type `STATUS` to see Wi-Fi and the latest Supabase check. The dashboard polls for new readings every 15 seconds.

The SQL policies allow public read access to sensor readings, valve labels, and active distribution schedules so the dashboard and firmware can display and follow them. The ingestion function is public at the HTTP layer but rejects requests without the private device token. Replace the example project's URLs in the sketch if using a different Supabase project.

| Function | ESP32 GPIO |
| --- | --- |
| Ultrasonic trigger / echo | 22 / 23 |
| pH analog output | 34 |
| TDS analog output | 35 |
| Turbidity analog output | 32 |
| Valve relay A / B / C | 25 / 26 / 27 (outputs disabled by default) |
| Water pump relay | 19 (output disabled by default; follows valve state) |

The automatic schedule maps Distribution Line A to Purok 1, 5, and 6; Distribution Line B to Purok 2, 3, and 4; and Distribution Line C to Barangay Hall. It reads today's active rows from `distribution_schedules` every five seconds, using PostgreSQL weekday numbering (Sunday 0) and Philippine local time. Group rotation and Hall times come from the schedule rows in Supabase. If the clock is not synchronized, the schedule request fails, or conflicting valve rows overlap, the firmware requests all valves closed. Dashboard commands are polled every second and acknowledged after the firmware applies their requested states. They remain in effect outside an active schedule; an active schedule takes priority. Manual `VALVE` commands are disabled while `ENABLE_SCHEDULE_AUTOMATION` is true; `STATUS` remains available.

Open the integrated sketch in Arduino IDE, select an ESP32 board and port, and upload it. In Serial Monitor, select **115200 baud** and send:

```text
STATUS
```

The pump is automatic: it turns on while any commanded valve is open and turns off when all commanded valves are closed. Schedule automation is enabled in the sketch, but valve and pump GPIO outputs remain disabled by default. The firmware will report scheduled states without actuating relays until `ENABLE_VALVE_OUTPUTS` is set to `true`; set `ENABLE_PUMP_OUTPUT` to `true` only if the pump should follow valve state. Confirm relay wiring, active level, GPIO suitability, valve/pump drivers, and the plumbing's safe state before enabling outputs. Do not drive a solenoid or motor directly from an ESP32 pin. The code has no valve or pump feedback sensors, so reported states are commanded states, not proof that the hardware physically moved. Set `ENABLE_SCHEDULE_AUTOMATION` to `false` only to restore manual serial valve commands.

The integrated sketch is set for an 18 L aquarium with approximately 26 cm of usable water depth and a 4 cm low-water mark. It is configured for an HC-SR04 ultrasonic sensor with a typical 2 cm minimum range. Measure from the sensor face to the water at both empty and full and adjust the distance constants if the installed positions differ. Distances below the configured full distance are treated as a full tank and clamped to 100%; invalid ultrasonic echoes produce a null level and are not uploaded. The HC-SR04 echo output may be 5 V, so use a level shifter or resistor divider before connecting it to the ESP32. TDS currently has no temperature compensation.

## Standalone sensor sketches

Each folder contains one independent Arduino `.ino` sketch for an ESP32. Open and flash one sketch at a time. They do not depend on, or include, one another.

| Project | Sensor | ESP32 pins | Serial output |
| --- | --- | --- | --- |
| [`ph.ino`](ph/ph.ino) | pH probe and analog interface | ADC1 GPIO 34 | raw mV, calibrated pH |
| [`tds.ino`](tds/tds.ino) | TDS probe and analog interface | ADC1 GPIO 35 | raw mV, calibrated ppm |
| [`turbidity.ino`](turbidity/turbidity.ino) | Turbidity probe and analog interface | ADC1 GPIO 32 | raw mV, calibrated NTU |

The standalone probe programs print one JSON reading every two seconds at 115200 baud. These sketches are useful for wiring and calibration; use the integrated sketch above to run the ultrasonic sensor and all three probes together.

## Upload one sensor

Install the ESP32 board package in Arduino IDE. Open the `.ino` file for the sensor you want, select your ESP32 board and port, then click **Upload**. Open Serial Monitor at **115200 baud** to see the readings. The sketch folder and `.ino` filename match, as required by Arduino IDE. Flashing another sketch replaces the program on that ESP32. To run all four at once, use four ESP32 boards or combine their code in a future integrated firmware.

## Set up the hardware

1. Confirm the actual ESP32 board, sensor module, and pin wiring. The pins above are example assignments and can be changed at the top of each `.ino` file.
2. Keep **every ESP32 input at 3.3 V or below**. A 5 V ultrasonic echo needs a level shifter or resistor divider. Analog probe interface outputs may also need attenuation or a divider. Never connect an unknown sensor output directly to an ESP32 pin.
3. For water level, measure the ultrasonic distance to the water at empty and full and set `TANK_EMPTY_DISTANCE_CM`, `TANK_FULL_DISTANCE_CM`, and `TANK_CAPACITY_LITERS` in the integrated sketch.
4. For each analog sensor, first use the `raw_mv` output to measure two known reference samples. Enter their voltage and known pH, ppm, or NTU values in that sensor's code, then set `CALIBRATED` to `true`. Until then the calculated field is `null`, so placeholder calibration cannot be mistaken for a real reading.
5. Recalibrate the probes as required by their hardware. The linear two-point conversion is a starting point; TDS in particular changes with water temperature, so add temperature compensation if needed. Water quality readings are indicators and do not replace laboratory testing.
