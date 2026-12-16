# SmarTubig firmware calibration

The firmware now stores calibration points in ESP32 NVS flash. Sensor values are uploaded as `null` until the required two-point calibration is complete. Raw millivolt readings are still uploaded for troubleshooting.

The ESP32 uploads a fresh sample every 2 seconds. The dashboard also refreshes every 2 seconds so the displayed reading is near realtime.

## Safety before powering the ESP32

- The ESP32 ADC pins must never receive more than 3.3 V.
- PH4502C modules are commonly powered from 5 V and their analog `PO` output can exceed 3.3 V. Use a measured voltage divider or a suitable level shifter before GPIO34.
- Common analog turbidity modules can also output more than 3.3 V when powered from 5 V. Use a divider before GPIO32.
- Confirm the divider ratio in the wiring and measure the voltage at the ESP32 pin with a multimeter. Software cannot protect an over-voltage input.
- Use a common ground and keep relay/pump wiring away from the pH probe cable.

## Serial calibration workflow

Open the serial monitor at **115200 baud**. The firmware averages multiple ADC samples and saves each captured point automatically.

### pH (PH4502C)

Use fresh pH 7.00 and pH 4.00 buffer solutions. Rinse the probe between solutions and wait for the reading to stabilize.

The supplied certified NRL sample may be captured as the first field-reference point. Put all probes in that same sample, turn the pump/relays off, and run:

```text
CAL CLEAR
CAL LAB
```

`CAL LAB` records pH 7.58, TDS 376 mg/L, and turbidity 1.9 NTU together with the live voltages measured by the probes. Live one-point reference estimates start immediately; capture a second standard point for a full slope calibration.

```text
CAL PH 7
CAL PH 4
CAL STATUS
```

The pH value is calculated from the two measured voltages, not from the generic 2.5 V/0.18 V defaults. Do not treat the result as water-safety certification without comparison to a calibrated meter.

### Analog TDS

Only use these commands when `TDS_UART_MODE` is `false`. Use a zero/reference solution and a known 707 ppm conductivity/TDS standard at approximately 25 °C:

```text
CAL TDS 0
CAL TDS 707
CAL STATUS
```

If the installed module is the `stsvilik/tds-sensor` UART type, set `TDS_UART_MODE` to `true` and do not use analog TDS calibration commands; that module reports its own ppm and temperature over UART.

### Turbidity

Use a 0 NTU standard and a second known turbidity standard:

```text
CAL TURB 0
CAL TURB 100
CAL STATUS
```

The two-point mapping is useful for this prototype but is not a laboratory-grade NTU curve. For a deployed instrument, use several standards and validate against a reference turbidimeter.

### Reset

```text
CAL CLEAR
```

After clearing or after changing a probe, repeat calibration. The firmware will continue storing raw readings but will not publish uncalibrated pH, TDS, or turbidity values.
