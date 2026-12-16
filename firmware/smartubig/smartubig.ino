#include <Arduino.h>
#include <ArduinoJson.h>
#include <cstring>
#include <stdlib.h>
#include <HardwareSerial.h>
#include <HTTPClient.h>
#include <math.h>
#include <Preferences.h>
#include <time.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include "secrets.h"

// SmarTubig integrated ESP32 firmware.
// Set tank geometry and sensor calibration from measurements before deployment.
// All ESP32 inputs must stay at or below 3.3 V.

namespace Config {
constexpr char FIRMWARE_VERSION[] = "smartubig-live-1.0";
constexpr char DEVICE_ID[] = "smartubig-esp32-01";
constexpr char INGEST_URL[] = "https://uavseolveawkqxqjztvu.supabase.co/functions/v1/ingest-reading";
constexpr char DEVICE_COMMAND_URL[] = "https://uavseolveawkqxqjztvu.supabase.co/functions/v1/device-valve-command";
constexpr char SCHEDULES_URL[] = "https://uavseolveawkqxqjztvu.supabase.co/rest/v1/distribution_schedules";
constexpr char TIME_ZONE[] = "PHT-8";
constexpr const char *SUPABASE_ANON_KEY = Secrets::SUPABASE_ANON_KEY;
constexpr const char *WIFI_SSID = Secrets::WIFI_SSID;
constexpr const char *WIFI_PASSWORD = Secrets::WIFI_PASSWORD;
constexpr const char *DEVICE_INGEST_TOKEN = Secrets::DEVICE_INGEST_TOKEN;
constexpr const char *SUPABASE_ROOT_CA = Secrets::SUPABASE_ROOT_CA;
constexpr uint32_t SERIAL_BAUD = 115200;
// Keep the device and dashboard responsive. The dashboard polls at the same
// cadence, so the worst-case device-to-dashboard delay is roughly two seconds
// plus network/request time.
constexpr uint32_t SAMPLE_INTERVAL_MS = 2000;
// Keep database-driven valve changes responsive. A one-minute schedule poll
// could leave a valve closed for almost a full minute after a schedule start.
constexpr uint32_t SCHEDULE_REFRESH_INTERVAL_MS = 5000;
constexpr uint32_t DEVICE_COMMAND_POLL_INTERVAL_MS = 1000;
constexpr uint32_t CLOCK_SYNC_RETRY_INTERVAL_MS = 10000;
constexpr time_t MIN_VALID_EPOCH = 1704067200;
constexpr float ULTRASONIC_MIN_RANGE_CM = 2.0f; // HC-SR04 typical minimum range

constexpr uint8_t TRIG_PIN = 22;
constexpr uint8_t ECHO_PIN = 23;
constexpr uint8_t PH_PIN = 34;
constexpr uint8_t TDS_PIN = 35;
constexpr uint8_t TURBIDITY_PIN = 32;
// The linked stsvilik sensor is a UART TDS module, not an analog probe.
// Keep analog mode as the safe default for the existing GPIO35 wiring.
constexpr bool TDS_UART_MODE = false;
constexpr uint8_t TDS_UART_RX_PIN = TDS_PIN;
constexpr int8_t TDS_UART_TX_PIN = -1;
constexpr uint32_t TDS_UART_BAUD = 9600;

// Aquarium geometry calibrated from the observed ~14 cm distance at half full.
// Re-measure these two distances if the ultrasonic sensor is moved.
constexpr float TANK_EMPTY_DISTANCE_CM = 28.0f;
constexpr float TANK_FULL_DISTANCE_CM = 2.0f;
constexpr float TANK_CAPACITY_LITERS = 18.0f;
constexpr float TANK_MIN_WATER_HEIGHT_CM = 4.0f;

// The PH4502C default formula is only a starting point. Do not trust it for
// field readings: use CAL PH 7 and CAL PH 4 with real buffer solutions.
constexpr bool PH4502C_MODE = true;
constexpr uint8_t ADC_SAMPLE_COUNT = 32;
constexpr uint8_t CALIBRATION_SAMPLE_COUNT = 8;
// Certified laboratory reference sample from the supplied NRL water report.
// CAL LAB captures the actual sensor voltages while this sample is present;
// these are target values, not simulated readings.
constexpr float LAB_REFERENCE_PH = 7.58f;
constexpr float LAB_REFERENCE_TDS_PPM = 376.0f;
constexpr float LAB_REFERENCE_TURBIDITY_NTU = 1.9f;
// Keep simulated quality values disabled for field measurements.
constexpr bool DEMO_WATER_QUALITY = false;
constexpr float DEMO_PH = 7.1f;
constexpr float DEMO_TDS_PPM = 220.0f;
constexpr float DEMO_TURBIDITY_NTU = 1.5f;

// Relay wiring is board-specific. Keep false until pins and active level are verified.
constexpr bool ENABLE_VALVE_OUTPUTS = true;
constexpr bool ENABLE_PUMP_OUTPUT = true;
constexpr bool ENABLE_SCHEDULE_AUTOMATION = true;
// The valve relay inputs are active-low. The pump relay on GPIO19 is wired
// with the opposite polarity: GPIO19 HIGH = pump ON, LOW = pump OFF.
// Keep the pump/valve wiring on COM-NO so the load is physically off when
// the relay is not energized.
constexpr bool RELAY_ACTIVE_LOW = true;
constexpr bool PUMP_RELAY_ACTIVE_LOW = false;
constexpr uint8_t VALVE_A_PIN = 25;
constexpr uint8_t VALVE_B_PIN = 26;
constexpr uint8_t VALVE_C_PIN = 27;
constexpr uint8_t WATER_PUMP_PIN = 19;
}

struct Valve {
  const char *slug;
  uint8_t pin;
  bool open;
  bool commanded;
};

Valve valves[] = {
    {"distribution-line-a", Config::VALVE_A_PIN, false, false},
    {"distribution-line-b", Config::VALVE_B_PIN, false, false},
    {"distribution-line-c", Config::VALVE_C_PIN, false, false},
};
constexpr size_t VALVE_COUNT = sizeof(valves) / sizeof(valves[0]);
uint32_t lastSampleAt = 0;
uint32_t lastScheduleRefreshAt = 0;
uint32_t lastDeviceCommandPollAt = 0;
String serialLine;
bool pumpOn = false;
bool pumpCommanded = false;
bool manualOverrideActive = false;
bool supabaseApiChecked = false;
bool supabaseApiReachable = false;
HardwareSerial tdsUart(2);

struct TdsUartReading {
  float ppm = NAN;
  float temperatureC = NAN;
  bool valid = false;
};

struct TwoPointCalibration {
  bool point1Set = false;
  float point1Mv = NAN;
  float point1Value = NAN;
  bool point2Set = false;
  float point2Mv = NAN;
  float point2Value = NAN;
};

struct CalibrationState {
  TwoPointCalibration ph;
  TwoPointCalibration tds;
  TwoPointCalibration turbidity;
};

enum class SensorCalibrationModel : uint8_t {
  Ph,
  Tds,
  Turbidity,
};

TdsUartReading lastTdsUartReading;
CalibrationState calibration;

bool isSupabaseCaConfigured() {
  return std::strstr(Config::SUPABASE_ROOT_CA, "-----BEGIN CERTIFICATE-----") != nullptr &&
      std::strstr(Config::SUPABASE_ROOT_CA, "PASTE_TRUSTED_CA_CERTIFICATE_PEM_HERE") == nullptr;
}

float readMillivolts(uint8_t pin) {
  uint32_t total = 0;
  for (uint8_t i = 0; i < Config::ADC_SAMPLE_COUNT; ++i) {
    const int32_t sample = analogReadMilliVolts(pin);
    total += static_cast<uint32_t>(sample > 0 ? sample : 0);
    delay(5);
  }
  return total / static_cast<float>(Config::ADC_SAMPLE_COUNT);
}

float readStableMillivolts(uint8_t pin) {
  float total = 0.0f;
  for (uint8_t i = 0; i < Config::CALIBRATION_SAMPLE_COUNT; ++i) {
    total += readMillivolts(pin);
    delay(250);
  }
  return total / static_cast<float>(Config::CALIBRATION_SAMPLE_COUNT);
}

float calibratedValue(float mv, const TwoPointCalibration &points,
                      SensorCalibrationModel model) {
  if (!isfinite(mv) || !points.point1Set || !isfinite(points.point1Mv) ||
      !isfinite(points.point1Value)) return NAN;

  if (points.point2Set && isfinite(points.point2Mv) && isfinite(points.point2Value) &&
      fabsf(points.point2Mv - points.point1Mv) >= 1.0f) {
    return points.point1Value + (mv - points.point1Mv) *
        (points.point2Value - points.point1Value) /
        (points.point2Mv - points.point1Mv);
  }

  // A certified lab sample gives one live reference point. Keep the reading
  // live immediately after CAL LAB while a second standard point is pending.
  // pH uses the PH4502C's nominal 180 mV/pH slope; analog TDS/turbidity use a
  // one-point proportional estimate. Two-point calibration supersedes this.
  if (model == SensorCalibrationModel::Ph) {
    return points.point1Value + (points.point1Mv - mv) / 180.0f;
  }
  if (fabsf(points.point1Mv) < 1.0f) return NAN;
  return points.point1Value * mv / points.point1Mv;
}

void loadTwoPointCalibration(Preferences &prefs, const char *prefix,
                             TwoPointCalibration &points) {
  char key[20];
  snprintf(key, sizeof(key), "%s1set", prefix);
  points.point1Set = prefs.getBool(key, false);
  snprintf(key, sizeof(key), "%s1mv", prefix);
  points.point1Mv = prefs.getFloat(key, NAN);
  snprintf(key, sizeof(key), "%s1val", prefix);
  points.point1Value = prefs.getFloat(key, NAN);
  snprintf(key, sizeof(key), "%s2set", prefix);
  points.point2Set = prefs.getBool(key, false);
  snprintf(key, sizeof(key), "%s2mv", prefix);
  points.point2Mv = prefs.getFloat(key, NAN);
  snprintf(key, sizeof(key), "%s2val", prefix);
  points.point2Value = prefs.getFloat(key, NAN);
}

void saveTwoPointCalibration(Preferences &prefs, const char *prefix,
                             const TwoPointCalibration &points) {
  char key[20];
  snprintf(key, sizeof(key), "%s1set", prefix);
  prefs.putBool(key, points.point1Set);
  snprintf(key, sizeof(key), "%s1mv", prefix);
  prefs.putFloat(key, points.point1Mv);
  snprintf(key, sizeof(key), "%s1val", prefix);
  prefs.putFloat(key, points.point1Value);
  snprintf(key, sizeof(key), "%s2set", prefix);
  prefs.putBool(key, points.point2Set);
  snprintf(key, sizeof(key), "%s2mv", prefix);
  prefs.putFloat(key, points.point2Mv);
  snprintf(key, sizeof(key), "%s2val", prefix);
  prefs.putFloat(key, points.point2Value);
}

void loadCalibration() {
  Preferences prefs;
  prefs.begin("calibration", true);
  loadTwoPointCalibration(prefs, "ph", calibration.ph);
  loadTwoPointCalibration(prefs, "tds", calibration.tds);
  loadTwoPointCalibration(prefs, "turb", calibration.turbidity);
  prefs.end();
}

void saveCalibration() {
  Preferences prefs;
  prefs.begin("calibration", false);
  saveTwoPointCalibration(prefs, "ph", calibration.ph);
  saveTwoPointCalibration(prefs, "tds", calibration.tds);
  saveTwoPointCalibration(prefs, "turb", calibration.turbidity);
  prefs.end();
}

void clearCalibration() {
  calibration = CalibrationState{};
  Preferences prefs;
  prefs.begin("calibration", false);
  prefs.clear();
  prefs.end();
}

bool calibrationComplete(const TwoPointCalibration &points) {
  return points.point1Set && points.point2Set &&
      fabsf(points.point2Mv - points.point1Mv) >= 1.0f;
}

void printCalibration(const char *name, const TwoPointCalibration &points) {
  Serial.print(name);
  Serial.print(F(": "));
  if (!points.point1Set && !points.point2Set) {
    Serial.println(F("not set"));
    return;
  }
  Serial.printf("P1 %.2f mV = %.2f, P2 %.2f mV = %.2f, %s\n",
      points.point1Mv, points.point1Value, points.point2Mv, points.point2Value,
      calibrationComplete(points) ? "READY" : "LAB REF LIVE - add second point for full calibration");
}

bool storeCalibrationPoint(TwoPointCalibration &points, float value, float mv) {
  if (!points.point1Set || fabsf(points.point1Value - value) < 0.01f) {
    points.point1Set = true;
    points.point1Mv = mv;
    points.point1Value = value;
    return true;
  }
  if (!points.point2Set || fabsf(points.point2Value - value) < 0.01f) {
    points.point2Set = true;
    points.point2Mv = mv;
    points.point2Value = value;
    return true;
  }
  Serial.println(F("Calibration already has two different points. Use CAL CLEAR first."));
  return false;
}

void printCalibrationStatus() {
  Serial.println(F("--- Sensor calibration ---"));
  printCalibration("pH", calibration.ph);
  if (Config::TDS_UART_MODE) Serial.println(F("TDS: UART module reports its own calibrated ppm."));
  else printCalibration("TDS", calibration.tds);
  printCalibration("Turbidity", calibration.turbidity);
  Serial.println(F("Commands: CAL LAB, CAL PH 7, CAL PH 4, CAL TDS 0, CAL TDS 707, CAL TURB 0, CAL TURB 100, CAL STATUS, CAL CLEAR"));
}

void sendTdsUartCommand(uint8_t command) {
  // Protocol used by the linked UART sensor library:
  // AA, length(05), command, checksum, 55.
  const uint8_t message[5] = {0xAA, 0x05, command,
      static_cast<uint8_t>(0x51 - command), 0x55};
  tdsUart.write(message, sizeof(message));
  tdsUart.flush();
}

TdsUartReading readTdsUart() {
  static uint8_t frame[11] = {};
  static uint8_t index = 0;
  static bool receiving = false;
  TdsUartReading result = lastTdsUartReading;

  while (tdsUart.available()) {
    const uint8_t value = static_cast<uint8_t>(tdsUart.read());
    if (!receiving) {
      if (value == 0xAA) {
        frame[0] = value;
        index = 1;
        receiving = true;
      }
      continue;
    }

    if (value == 0x55) {
      if (index >= 9) {
        const uint16_t ppm = (static_cast<uint16_t>(frame[4]) << 8) | frame[5];
        const uint8_t temperature = frame[8];
        if (ppm <= 2000 && temperature <= 99) {
          result.ppm = static_cast<float>(ppm);
          result.temperatureC = static_cast<float>(temperature);
          result.valid = true;
          lastTdsUartReading = result;
        }
      }
      receiving = false;
      index = 0;
      continue;
    }

    if (index < sizeof(frame)) frame[index++] = value;
    else {
      receiving = false;
      index = 0;
    }
  }
  return result;
}

TdsUartReading sampleTdsUart() {
  if (!Config::TDS_UART_MODE) return {};
  // PASSIVE request: ask the module for one fresh report.
  sendTdsUartCommand(0x02);
  const uint32_t startedAt = millis();
  TdsUartReading result = lastTdsUartReading;
  while (millis() - startedAt < 150) {
    result = readTdsUart();
    delay(2);
  }
  return result;
}

float readDistanceCm() {
  // A single missed echo should not erase the water-level reading.
  for (uint8_t attempt = 0; attempt < 3; ++attempt) {
    digitalWrite(Config::TRIG_PIN, LOW);
    delayMicroseconds(2);
    digitalWrite(Config::TRIG_PIN, HIGH);
    delayMicroseconds(10);
    digitalWrite(Config::TRIG_PIN, LOW);
    const unsigned long echoUs = pulseInLong(Config::ECHO_PIN, HIGH, 30000UL);
    if (echoUs) return echoUs * 0.0343f / 2.0f;
    delay(25);
  }
  Serial.printf("Ultrasonic: no echo on TRIG GPIO %u / ECHO GPIO %u. Check 5V VCC, common GND, wiring, and the ECHO level divider.\n",
      Config::TRIG_PIN, Config::ECHO_PIN);
  return NAN;
}

void uploadReading(float level, float volume, float ph, float tds, float turbidity,
                   float phMv, float tdsMv, float turbidityMv) {
  if (!isSupabaseCaConfigured()) {
    Serial.println(F("Supabase upload: FAILED - trusted TLS certificate is missing."));
    return;
  }
  if (WiFi.status() != WL_CONNECTED) {
    WiFi.reconnect();
    const uint32_t startedAt = millis();
    while (WiFi.status() != WL_CONNECTED && millis() - startedAt < 5000) delay(100);
  }
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println(F("Supabase upload: SKIPPED - Wi-Fi is disconnected."));
    return;
  }

  char levelText[20], volumeText[20], phText[20], tdsText[20], turbidityText[20];
  char phRawText[20], tdsRawText[20], turbidityRawText[20];
  snprintf(levelText, sizeof(levelText), "%.2f", level);
  snprintf(volumeText, sizeof(volumeText), "%.2f", volume);
  if (isfinite(ph) && ph >= 0 && ph <= 14) snprintf(phText, sizeof(phText), "%.2f", ph); else strcpy(phText, "null");
  if (isfinite(tds) && tds >= 0) snprintf(tdsText, sizeof(tdsText), "%.2f", tds); else strcpy(tdsText, "null");
  if (isfinite(turbidity) && turbidity >= 0) snprintf(turbidityText, sizeof(turbidityText), "%.2f", turbidity); else strcpy(turbidityText, "null");
  if (isfinite(phMv)) snprintf(phRawText, sizeof(phRawText), "%.2f", phMv); else strcpy(phRawText, "null");
  if (isfinite(tdsMv)) snprintf(tdsRawText, sizeof(tdsRawText), "%.2f", tdsMv); else strcpy(tdsRawText, "null");
  if (isfinite(turbidityMv)) snprintf(turbidityRawText, sizeof(turbidityRawText), "%.2f", turbidityMv); else strcpy(turbidityRawText, "null");

  char body[560];
  const int bodyLength = snprintf(body, sizeof(body),
      "{\"device_id\":\"%s\",\"tank_slug\":\"main-reservoir\","
      "\"water_level_percent\":%s,\"volume_liters\":%s,\"ph\":%s,"
      "\"tds_ppm\":%s,\"turbidity_ntu\":%s,"
      "\"ph_raw_mv\":%s,\"tds_raw_mv\":%s,\"turbidity_raw_mv\":%s}",
      Config::DEVICE_ID,
      levelText, volumeText, phText, tdsText, turbidityText,
      phRawText, tdsRawText, turbidityRawText);
  if (bodyLength < 0 || static_cast<size_t>(bodyLength) >= sizeof(body)) {
    Serial.println(F("Supabase upload: FAILED - request body was truncated."));
    return;
  }

  WiFiClientSecure tls;
  tls.setCACert(Config::SUPABASE_ROOT_CA);
  HTTPClient http;
  if (!http.begin(tls, Config::INGEST_URL)) {
    Serial.println(F("Supabase upload: FAILED - could not start HTTPS connection."));
    return;
  }
  http.addHeader("Content-Type", "application/json");
  // Publishable keys are opaque API keys: send them as `apikey` only.
  http.addHeader("apikey", Config::SUPABASE_ANON_KEY);
  http.addHeader("x-device-token", Config::DEVICE_INGEST_TOKEN);
  const int status = http.POST(reinterpret_cast<uint8_t *>(body), bodyLength);
  const String responseBody = http.getString();
  if (status >= 200 && status < 300) {
    Serial.printf("Supabase upload: SUCCESS (HTTP %d). Reading was accepted.\n", status);
  } else {
    const String transportError = http.errorToString(status);
    char tlsError[128] = {};
    const int tlsErrorCode = tls.lastError(tlsError, sizeof(tlsError));
    Serial.printf("Supabase upload: FAILED (HTTP/error %d). %s; TLS %d: %s; response: %s\n",
        status, transportError.c_str(), tlsErrorCode, tlsError,
        responseBody.substring(0, 180).c_str());
    if (responseBody.indexOf("ingestion_not_configured") >= 0) {
      Serial.println(F("Fix: set DEVICE_INGEST_TOKEN and SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SECRET_KEY) in Supabase, then redeploy ingest-reading."));
    } else if (responseBody.indexOf("unauthorized_device") >= 0) {
      Serial.println(F("Fix: DEVICE_INGEST_TOKEN in firmware does not match the Supabase function secret."));
    }
  }
  http.end();
}

void printNullable(float value, uint8_t decimals = 2) {
  if (isfinite(value)) Serial.print(value, decimals);
  else Serial.print(F("N/A"));
}

bool relayPinLevel(bool on, bool activeLow) {
  return on ? !activeLow : activeLow;
}

void initializeRelayPin(uint8_t pin, bool activeLow) {
  // Set the output latch to the safe/off level before switching the GPIO to
  // OUTPUT. This prevents the low-level boot state from briefly energizing an
  // active-low relay during reset.
  const uint8_t offLevel = relayPinLevel(false, activeLow) ? HIGH : LOW;
  digitalWrite(pin, offLevel);
  pinMode(pin, OUTPUT);
  digitalWrite(pin, offLevel);
}

const char *tdsQualityLabel(float ppm) {
  if (ppm < 50.0f) return "Very low";
  if (ppm <= 150.0f) return "Optimal";
  if (ppm <= 300.0f) return "Good";
  if (ppm <= 500.0f) return "Acceptable";
  if (ppm <= 1000.0f) return "High";
  return "Poor";
}

void writeValve(Valve &valve, bool open) {
  valve.open = open;
  valve.commanded = true;
  if (Config::ENABLE_VALVE_OUTPUTS) {
    const bool pinHigh = relayPinLevel(open, Config::RELAY_ACTIVE_LOW);
    digitalWrite(valve.pin, pinHigh ? HIGH : LOW);
  }
}

void printValveState(const Valve &valve) {
  Serial.print(F("Valve "));
  Serial.print(valve.slug);
  Serial.print(F(": "));
  if (valve.commanded) Serial.print(valve.open ? F("OPEN") : F("CLOSED"));
  else Serial.print(F("UNKNOWN"));
  if (!Config::ENABLE_VALVE_OUTPUTS) Serial.print(F(" (relay output disabled)"));
  Serial.println();
}

void setPump(bool on) {
  pumpOn = on;
  pumpCommanded = true;
  if (Config::ENABLE_PUMP_OUTPUT) {
    const bool pinHigh = relayPinLevel(on, Config::PUMP_RELAY_ACTIVE_LOW);
    digitalWrite(Config::WATER_PUMP_PIN, pinHigh ? HIGH : LOW);
  }
}

void updatePumpFromValves() {
  bool anyValveOpen = false;
  for (const Valve &valve : valves) {
    if (valve.commanded && valve.open) {
      anyValveOpen = true;
      break;
    }
  }
  setPump(anyValveOpen);
}

int parseScheduleTime(const char *value) {
  if (!value || strlen(value) < 5 || value[2] != ':') return -1;
  if (value[0] < '0' || value[0] > '9' || value[1] < '0' || value[1] > '9' ||
      value[3] < '0' || value[3] > '9' || value[4] < '0' || value[4] > '9') return -1;
  const int hour = (value[0] - '0') * 10 + value[1] - '0';
  const int minute = (value[3] - '0') * 10 + value[4] - '0';
  if (hour > 23 || minute > 59) return -1;
  return hour * 60 + minute;
}

Valve *findValve(const char *slug) {
  for (Valve &valve : valves) {
    if (slug && strcmp(slug, valve.slug) == 0) return &valve;
  }
  return nullptr;
}

void applyDashboardValveCommand(Valve &valve, bool open) {
  writeValve(valve, open);
  manualOverrideActive = true;
  printValveState(valve);
  updatePumpFromValves();
  Serial.printf("Dashboard command applied in firmware: %s %s.\n",
      valve.slug, open ? "OPEN" : "CLOSED");
  if (!Config::ENABLE_VALVE_OUTPUTS) {
    Serial.println(F("Physical valve output remains disabled; firmware state only."));
  }
  if (!Config::ENABLE_PUMP_OUTPUT) {
    Serial.printf("Pump request: %s (relay output disabled).\n", pumpOn ? "ON" : "OFF");
  }
}

void pollDeviceCommand() {
  if (WiFi.status() != WL_CONNECTED) return;
  if (!isSupabaseCaConfigured()) {
    Serial.println(F("Device command poll: skipped - trusted TLS certificate is missing."));
    return;
  }

  WiFiClientSecure tls;
  tls.setCACert(Config::SUPABASE_ROOT_CA);
  HTTPClient http;
  if (!http.begin(tls, Config::DEVICE_COMMAND_URL)) {
    Serial.println(F("Device command poll: failed to start HTTPS request."));
    return;
  }
  http.addHeader("x-device-token", Config::DEVICE_INGEST_TOKEN);
  const int status = http.GET();
  const String responseBody = http.getString();
  http.end();
  if (status != 200) {
    Serial.printf("Device command poll: FAILED (HTTP %d): %s\n",
        status, responseBody.substring(0, 140).c_str());
    return;
  }

  DynamicJsonDocument document(768);
  const DeserializationError parseError = deserializeJson(document, responseBody);
  if (parseError || !document["command"].is<JsonObject>()) return;

  JsonObject command = document["command"].as<JsonObject>();
  const uint64_t commandId = command["id"].as<uint64_t>();
  const char *slug = command["valve_slug"] | "";
  const char *requestedState = command["requested_state"] | "";
  Valve *valve = findValve(slug);
  if (commandId == 0 || !valve ||
      (strcmp(requestedState, "open") != 0 && strcmp(requestedState, "closed") != 0)) {
    Serial.printf("Device command poll: invalid command received (id %llu).\n",
        static_cast<unsigned long long>(commandId));
    return;
  }

  applyDashboardValveCommand(*valve, strcmp(requestedState, "open") == 0);

  char acknowledgement[48];
  const int acknowledgementLength = snprintf(acknowledgement, sizeof(acknowledgement),
      "{\"id\":%llu}", static_cast<unsigned long long>(commandId));
  if (acknowledgementLength < 0 || static_cast<size_t>(acknowledgementLength) >= sizeof(acknowledgement)) {
    Serial.println(F("Device command acknowledgement: failed to encode command id."));
    return;
  }

  WiFiClientSecure ackTls;
  ackTls.setCACert(Config::SUPABASE_ROOT_CA);
  HTTPClient ackHttp;
  if (!ackHttp.begin(ackTls, Config::DEVICE_COMMAND_URL)) {
    Serial.println(F("Device command acknowledgement: HTTPS initialization failed."));
    return;
  }
  ackHttp.addHeader("Content-Type", "application/json");
  ackHttp.addHeader("x-device-token", Config::DEVICE_INGEST_TOKEN);
  const int ackStatus = ackHttp.POST(
      reinterpret_cast<uint8_t *>(acknowledgement), acknowledgementLength);
  const String ackBody = ackHttp.getString();
  ackHttp.end();
  if (ackStatus >= 200 && ackStatus < 300) {
    Serial.printf("Dashboard command #%llu acknowledged by ESP32 firmware. Physical movement is not verified.\n",
        static_cast<unsigned long long>(commandId));
  } else {
    Serial.printf("Device command acknowledgement: FAILED (HTTP %d): %s\n",
        ackStatus, ackBody.substring(0, 140).c_str());
  }
}

void closeAllValves(const char *reason) {
  manualOverrideActive = false;
  for (Valve &valve : valves) {
    writeValve(valve, false);
    printValveState(valve);
  }
  updatePumpFromValves();
  Serial.printf("Schedule: FAILED (%s). All valves commanded CLOSED.\n", reason);
}

bool refreshScheduledValves() {
  if (!isSupabaseCaConfigured()) {
    closeAllValves("supabase_ca_missing");
    return false;
  }
  if (WiFi.status() != WL_CONNECTED) {
    WiFi.reconnect();
    const uint32_t startedAt = millis();
    while (WiFi.status() != WL_CONNECTED && millis() - startedAt < 5000) delay(100);
  }
  if (WiFi.status() != WL_CONNECTED) {
    closeAllValves("wifi_disconnected");
    return false;
  }

  const time_t epoch = time(nullptr);
  if (epoch < Config::MIN_VALID_EPOCH) {
    closeAllValves("clock_not_synced");
    return false;
  }
  struct tm localTime;
  if (!getLocalTime(&localTime, 1000)) {
    closeAllValves("clock_not_synced");
    return false;
  }

  char url[256];
  const int urlLength = snprintf(url, sizeof(url),
      "%s?select=day_of_week,start_time,end_time,valves(slug)&is_active=eq.true&day_of_week=eq.%d&order=start_time.asc&limit=100",
      Config::SCHEDULES_URL, localTime.tm_wday);
  if (urlLength < 0 || static_cast<size_t>(urlLength) >= sizeof(url)) {
    closeAllValves("schedule_url_too_long");
    return false;
  }

  WiFiClientSecure tls;
  tls.setCACert(Config::SUPABASE_ROOT_CA);
  HTTPClient http;
  if (!http.begin(tls, url)) {
    closeAllValves("https_init_failed");
    return false;
  }
  // New sb_publishable_* keys are opaque API keys, not JWTs. They must be
  // sent as apikey only; putting one in Authorization: Bearer causes 401.
  http.addHeader("apikey", Config::SUPABASE_ANON_KEY);
  http.addHeader("Accept", "application/json");
  const int status = http.GET();
  supabaseApiChecked = true;
  supabaseApiReachable = status >= 200 && status < 300;
  if (status < 200 || status >= 300) {
    const String transportError = http.errorToString(status);
    const String responseBody = http.getString();
    char tlsError[128] = {};
    const int tlsErrorCode = tls.lastError(tlsError, sizeof(tlsError));
    Serial.printf("Supabase schedule check: FAILED (HTTP/error %d). %s; response: %s; TLS %d: %s\n",
        status, transportError.c_str(), responseBody.substring(0, 180).c_str(),
        tlsErrorCode, tlsError);
    if (status == 401) {
      if (responseBody.indexOf("42501") >= 0 || responseBody.indexOf("permission denied") >= 0) {
        Serial.println(F("Fix: run supabase/fix_schedule_rls.sql in the Supabase SQL Editor to allow anon read-only schedule access."));
      } else {
        Serial.println(F("Fix: copy the current Supabase publishable/anon key into secrets.h; send it as apikey only."));
      }
    }
    http.end();
    closeAllValves("schedule_fetch_failed");
    return false;
  }

  const String response = http.getString();
  http.end();
  Serial.printf("Supabase connection: OK (schedule API HTTP %d).\n", status);
  DynamicJsonDocument document(12288);
  const DeserializationError parseError = deserializeJson(document, response);
  if (parseError || !document.is<JsonArray>()) {
    Serial.println(F("Supabase schedule check: FAILED - response was not valid schedule data."));
    closeAllValves("invalid_schedule_response");
    return false;
  }

  const int nowMinutes = localTime.tm_hour * 60 + localTime.tm_min;
  Valve *activeValve = nullptr;
  bool scheduleConflict = false;
  for (JsonObject row : document.as<JsonArray>()) {
    if (!row["valves"].is<JsonObject>() || !row["start_time"].is<const char *>() ||
        !row["end_time"].is<const char *>()) {
      closeAllValves("invalid_schedule_row");
      return false;
    }
    JsonObject valveObject = row["valves"].as<JsonObject>();
    const char *slug = valveObject["slug"] | "";
    const int start = parseScheduleTime(row["start_time"] | "");
    const int end = parseScheduleTime(row["end_time"] | "");
    if (start < 0 || end <= start) {
      closeAllValves("invalid_schedule_time");
      return false;
    }
    if (nowMinutes < start || nowMinutes >= end) continue;

    Valve *scheduledValve = findValve(slug);
    if (!scheduledValve) {
      closeAllValves("unknown_scheduled_valve");
      return false;
    }
    if (activeValve && activeValve != scheduledValve) scheduleConflict = true;
    activeValve = scheduledValve;
  }

  if (scheduleConflict) {
    closeAllValves("overlapping_valve_schedules");
    return false;
  }

  if (activeValve) {
    manualOverrideActive = false;
  } else if (manualOverrideActive) {
    updatePumpFromValves();
    Serial.printf("Schedule: no active schedule; retaining dashboard valve request (%02d:%02d).\n",
        localTime.tm_hour, localTime.tm_min);
    return true;
  }

  for (Valve &valve : valves) {
    const bool shouldOpen = activeValve == &valve;
    if (!valve.commanded || valve.open != shouldOpen) {
      writeValve(valve, shouldOpen);
      printValveState(valve);
    }
  }
  updatePumpFromValves();
  if (activeValve) {
    Serial.printf("Schedule: active now (day %d, %02d:%02d) - %s.\n",
        localTime.tm_wday, localTime.tm_hour, localTime.tm_min, activeValve->slug);
  } else {
    Serial.printf("Schedule: no valve is scheduled now (day %d, %02d:%02d).\n",
        localTime.tm_wday, localTime.tm_hour, localTime.tm_min);
  }
  return true;
}

void refreshScheduleIfDue() {
  if (!Config::ENABLE_SCHEDULE_AUTOMATION) return;
  const uint32_t now = millis();
  const uint32_t refreshInterval = WiFi.status() == WL_CONNECTED && time(nullptr) < Config::MIN_VALID_EPOCH
      ? Config::CLOCK_SYNC_RETRY_INTERVAL_MS
      : Config::SCHEDULE_REFRESH_INTERVAL_MS;
  if (now - lastScheduleRefreshAt < refreshInterval) return;
  lastScheduleRefreshAt = now;
  refreshScheduledValves();
}

void pollDeviceCommandIfDue() {
  const uint32_t now = millis();
  if (now - lastDeviceCommandPollAt < Config::DEVICE_COMMAND_POLL_INTERVAL_MS) return;
  lastDeviceCommandPollAt = now;
  pollDeviceCommand();
}

bool waitForClockSync(uint32_t timeoutMs) {
  const uint32_t startedAt = millis();
  while (millis() - startedAt < timeoutMs) {
    if (time(nullptr) >= Config::MIN_VALID_EPOCH) return true;
    delay(250);
  }
  return time(nullptr) >= Config::MIN_VALID_EPOCH;
}

bool handleCalibrationCommand(const String &line) {
  if (line == "cal status") {
    printCalibrationStatus();
    return true;
  }
  if (line == "cal clear") {
    clearCalibration();
    Serial.println(F("All sensor calibration points cleared from ESP32 flash."));
    return true;
  }
  if (line == "cal lab") {
    const bool alreadyHasPoint = calibration.ph.point1Set || calibration.ph.point2Set ||
        calibration.tds.point1Set || calibration.tds.point2Set ||
        calibration.turbidity.point1Set || calibration.turbidity.point2Set;
    if (alreadyHasPoint) {
      Serial.println(F("CAL LAB requires empty calibration. Use CAL CLEAR first."));
      return true;
    }
    Serial.println(F("Certified lab reference: pH 7.58, TDS 376.00 ppm, turbidity 1.90 NTU."));
    Serial.println(F("Place all analog probes in the same certified sample and wait until stable."));
    Serial.println(F("Sampling all probes for about 10 seconds; keep pump and relays OFF."));
    const float phMv = readStableMillivolts(Config::PH_PIN);
    const float tdsMv = Config::TDS_UART_MODE ? NAN : readStableMillivolts(Config::TDS_PIN);
    const float turbidityMv = readStableMillivolts(Config::TURBIDITY_PIN);
    storeCalibrationPoint(calibration.ph, Config::LAB_REFERENCE_PH, phMv);
    if (isfinite(tdsMv)) storeCalibrationPoint(calibration.tds, Config::LAB_REFERENCE_TDS_PPM, tdsMv);
    storeCalibrationPoint(calibration.turbidity, Config::LAB_REFERENCE_TURBIDITY_NTU, turbidityMv);
    saveCalibration();
    Serial.printf("LAB reference captured: pH %.2f mV = %.2f; TDS %.2f mV = %.2f; turbidity %.2f mV = %.2f.\n",
        phMv, Config::LAB_REFERENCE_PH, tdsMv, Config::LAB_REFERENCE_TDS_PPM,
        turbidityMv, Config::LAB_REFERENCE_TURBIDITY_NTU);
    Serial.println(F("Live reference values are now active. Add second points for full calibration: CAL PH 4 (or 10), CAL TDS 707, CAL TURB 100."));
    printCalibrationStatus();
    return true;
  }
  if (!line.startsWith("cal ")) return false;

  String args = line.substring(4);
  args.trim();
  const int separator = args.indexOf(' ');
  String sensor = separator >= 0 ? args.substring(0, separator) : args;
  String valueText = separator >= 0 ? args.substring(separator + 1) : "";
  sensor.trim();
  valueText.trim();

  // Accept both `CAL PH 7` and the shorter `CAL PH7` form.
  if (sensor == "ph7") { sensor = "ph"; valueText = "7"; }
  if (sensor == "ph4") { sensor = "ph"; valueText = "4"; }
  if (sensor == "ph10") { sensor = "ph"; valueText = "10"; }

  if (sensor != "ph" && sensor != "tds" && sensor != "turb" && sensor != "turbidity") {
    Serial.println(F("Use: CAL PH 7 | CAL PH 4 | CAL TDS 0 | CAL TDS 707 | CAL TURB 0 | CAL TURB 100"));
    return true;
  }
  if (!valueText.length()) {
    Serial.println(F("Calibration point value is required."));
    return true;
  }
  char *valueEnd = nullptr;
  const float knownValue = strtof(valueText.c_str(), &valueEnd);
  const bool validNumber = valueEnd != valueText.c_str() && *valueEnd == '\0';
  const bool validValue = validNumber && isfinite(knownValue) &&
      (sensor == "ph" ? knownValue >= 0.0f && knownValue <= 14.0f
                       : sensor == "tds" ? knownValue >= 0.0f && knownValue <= 2000.0f
                                         : knownValue >= 0.0f && knownValue <= 4000.0f);
  if (!validValue) {
    Serial.println(F("Calibration value is outside the allowed range."));
    return true;
  }
  if (sensor == "tds" && Config::TDS_UART_MODE) {
    Serial.println(F("TDS calibration is not used in UART mode; the module reports factory-calibrated ppm."));
    return true;
  }

  uint8_t pin = Config::PH_PIN;
  TwoPointCalibration *points = &calibration.ph;
  const char *label = "pH";
  if (sensor == "tds") {
    pin = Config::TDS_PIN;
    points = &calibration.tds;
    label = "TDS";
  } else if (sensor == "turb" || sensor == "turbidity") {
    pin = Config::TURBIDITY_PIN;
    points = &calibration.turbidity;
    label = "turbidity";
  }

  Serial.printf("Place the %s sensor in the known %.2f solution and wait for a stable reading.\n",
      label, knownValue);
  Serial.println(F("Sampling for about 4 seconds..."));
  const float mv = readStableMillivolts(pin);
  Serial.printf("Captured %s calibration point: %.2f mV = %.2f\n", label, mv, knownValue);
  if (storeCalibrationPoint(*points, knownValue, mv)) {
    saveCalibration();
    printCalibration(label, *points);
  }
  return true;
}

void handleSerialCommand(String line) {
  line.trim();
  if (!line.length()) return;
  line.toLowerCase();
  if (handleCalibrationCommand(line)) return;
  if (line == "status") {
    Serial.println(F("--- Current device status ---"));
    Serial.print(F("Firmware: "));
    Serial.println(Config::FIRMWARE_VERSION);
    Serial.printf("Wi-Fi: %s\n", WiFi.status() == WL_CONNECTED ? "CONNECTED" : "DISCONNECTED");
    if (WiFi.status() == WL_CONNECTED) {
      Serial.print(F("IP address: "));
      Serial.println(WiFi.localIP());
    }
    Serial.print(F("Supabase API (last check): "));
    if (WiFi.status() != WL_CONNECTED) Serial.println(F("NOT REACHABLE - Wi-Fi is disconnected."));
    else if (!supabaseApiChecked) Serial.println(F("NOT CHECKED YET."));
    else Serial.println(supabaseApiReachable ? F("CONNECTED") : F("CONNECTION FAILED - see error above."));
    for (Valve &valve : valves) printValveState(valve);
    Serial.print(F("Pump: "));
    if (pumpCommanded) Serial.print(pumpOn ? F("ON") : F("OFF"));
    else Serial.print(F("UNKNOWN"));
    if (!Config::ENABLE_PUMP_OUTPUT) Serial.print(F(" (relay output disabled)"));
    Serial.println();
    printCalibrationStatus();
    return;
  }

  // Format: VALVE <distribution-line-a|b|c> <open|closed>
  if (!line.startsWith("valve ")) {
    Serial.println(F("Pump is automatic. Use STATUS to see the current state."));
    return;
  }
  if (Config::ENABLE_SCHEDULE_AUTOMATION) {
    Serial.println(F("Manual valve commands are disabled while schedule automation is on."));
    return;
  }
  const int firstSpace = line.indexOf(' ', 6);
  if (firstSpace < 0) {
    Serial.println(F("Invalid command. Use: VALVE <distribution-line-a|b|c> <open|closed>"));
    return;
  }
  const String slug = line.substring(6, firstSpace);
  const String state = line.substring(firstSpace + 1);
  if (state != "open" && state != "closed") {
    Serial.println(F("Invalid state. Use OPEN or CLOSED."));
    return;
  }
  for (Valve &valve : valves) {
    if (slug == valve.slug) {
      writeValve(valve, state == "open");
      printValveState(valve);
      updatePumpFromValves();
      Serial.print(F("Pump commanded: "));
      Serial.print(pumpOn ? F("ON") : F("OFF"));
      if (!Config::ENABLE_PUMP_OUTPUT) Serial.print(F(" (relay output disabled)"));
      Serial.println();
      return;
    }
  }
  Serial.println(F("Unknown valve. Use distribution-line-a, distribution-line-b, or distribution-line-c."));
}

void readSerialCommands() {
  while (Serial.available()) {
    const char c = static_cast<char>(Serial.read());
    if (c == '\n' || c == '\r') {
      if (serialLine.length()) handleSerialCommand(serialLine);
      serialLine = "";
    } else if (serialLine.length() < 120) {
      serialLine += c;
    } else {
      serialLine = "";
      Serial.println(F("Command too long; command cleared."));
    }
  }
}

void publishReading() {
  const float distanceCm = readDistanceCm();
  const bool validGeometry = Config::TANK_EMPTY_DISTANCE_CM > Config::TANK_FULL_DISTANCE_CM;
  const bool validDistance = validGeometry && isfinite(distanceCm) &&
      distanceCm >= Config::ULTRASONIC_MIN_RANGE_CM &&
      distanceCm <= Config::TANK_EMPTY_DISTANCE_CM + 5.0f;
  float levelPercent = NAN;
  float waterHeightCm = NAN;
  float volumeLiters = NAN;
  if (validDistance) {
    waterHeightCm = constrain(Config::TANK_EMPTY_DISTANCE_CM - distanceCm,
        0.0f, Config::TANK_EMPTY_DISTANCE_CM - Config::TANK_FULL_DISTANCE_CM);
    levelPercent = 100.0f * waterHeightCm /
        (Config::TANK_EMPTY_DISTANCE_CM - Config::TANK_FULL_DISTANCE_CM);
    volumeLiters = Config::TANK_CAPACITY_LITERS * levelPercent / 100.0f;
    if (distanceCm < Config::TANK_FULL_DISTANCE_CM) {
      Serial.printf("WARNING: ultrasonic distance %.2f cm is below configured full distance %.2f cm; level is clamped to 100%%. Re-measure tank geometry.\n",
          distanceCm, Config::TANK_FULL_DISTANCE_CM);
    }
  }

  const bool waterQualityActive = validDistance &&
      waterHeightCm >= Config::TANK_MIN_WATER_HEIGHT_CM;
  float phMv = NAN;
  float tdsMv = NAN;
  float tds = NAN;
  float tdsTemperatureC = NAN;
  float ph = NAN;
  float turbidityMv = NAN;
  float turbidity = NAN;
  if (waterQualityActive) {
    phMv = readMillivolts(Config::PH_PIN);
    if (Config::TDS_UART_MODE) {
      const TdsUartReading uartReading = sampleTdsUart();
      if (uartReading.valid) {
        tds = uartReading.ppm;
        tdsTemperatureC = uartReading.temperatureC;
      }
    } else {
      tdsMv = readMillivolts(Config::TDS_PIN);
    }
    turbidityMv = readMillivolts(Config::TURBIDITY_PIN);
    // A PH4502C's 14.8/2.5 V/0.18 V defaults are not a field calibration.
    // CAL LAB enables a live one-point reference; a second standard improves slope.
    ph = calibratedValue(phMv, calibration.ph, SensorCalibrationModel::Ph);
    turbidity = calibratedValue(turbidityMv, calibration.turbidity, SensorCalibrationModel::Turbidity);
    if (Config::TDS_UART_MODE) {
      // UART TDS modules already report ppm and do not use the analog model.
    } else {
      tds = calibratedValue(tdsMv, calibration.tds, SensorCalibrationModel::Tds);
    }
    if (isfinite(ph) && (ph < 0.0f || ph > 14.0f)) ph = NAN;
    if (isfinite(tds) && (tds < 0.0f || tds > 2000.0f)) tds = NAN;
    if (isfinite(turbidity) && (turbidity < 0.0f || turbidity > 4000.0f)) turbidity = NAN;
    if (Config::DEMO_WATER_QUALITY) {
      ph = Config::DEMO_PH;
      tds = Config::DEMO_TDS_PPM;
      turbidity = Config::DEMO_TURBIDITY_NTU;
      Serial.println(F("WATER QUALITY: SIMULATED DEMO DATA (not for real water-safety decisions)"));
    }
  } else {
    Serial.println(F("WATER QUALITY: PAUSED - tank empty or below minimum water height."));
  }

  Serial.println(F("--- Sensor readings ---"));
  Serial.print(F("Ultrasonic distance: ")); printNullable(distanceCm); Serial.println(F(" cm"));
  if (isfinite(levelPercent)) {
    Serial.print(F("Water depth: ")); printNullable(waterHeightCm); Serial.println(F(" cm"));
    if (waterHeightCm < Config::TANK_MIN_WATER_HEIGHT_CM) {
      Serial.printf("LOW WATER: below %.1f cm minimum.\n", Config::TANK_MIN_WATER_HEIGHT_CM);
    }
    Serial.print(F("Water level: ")); printNullable(levelPercent); Serial.println(F("%"));
    Serial.print(F("Water volume: ")); printNullable(volumeLiters); Serial.println(F(" L"));
  } else {
    if (isfinite(distanceCm) && distanceCm < Config::ULTRASONIC_MIN_RANGE_CM) {
      Serial.printf("Water level: N/A (distance %.2f cm is below the HC-SR04 minimum range of %.2f cm; check sensor wiring and mounting)\n",
          distanceCm, Config::ULTRASONIC_MIN_RANGE_CM);
    } else {
      Serial.printf("Water level: N/A (expected distance %.2f to %.2f cm; check sensor/wiring/mounting)\n",
          Config::TANK_FULL_DISTANCE_CM, Config::TANK_EMPTY_DISTANCE_CM);
    }
  }
  if (!waterQualityActive) {
    Serial.println(F("pH: PAUSED"));
  } else if (Config::DEMO_WATER_QUALITY) {
    Serial.printf("pH: %.2f (SIMULATED)\n", ph);
  } else if (isfinite(ph)) {
    Serial.print(F("pH: ")); Serial.println(ph, 2);
  } else {
    Serial.print(F("pH raw reading: ")); printNullable(phMv, 1); Serial.println(F(" mV (two-point calibration required: CAL PH 7 and CAL PH 4)"));
  }
  if (!waterQualityActive) {
    Serial.println(F("TDS: PAUSED"));
  } else if (Config::DEMO_WATER_QUALITY) {
    Serial.printf("TDS: %.2f ppm (SIMULATED)\n", tds);
  } else if (isfinite(tds)) {
    Serial.print(F("TDS: ")); Serial.print(tds, 2); Serial.print(F(" ppm ("));
    Serial.print(tdsQualityLabel(tds));
    if (isfinite(tdsTemperatureC)) {
      Serial.print(F(") @ ")); Serial.print(tdsTemperatureC, 0); Serial.println(F(" C"));
    } else {
      Serial.println(F(")"));
    }
  } else {
    Serial.print(F("TDS raw reading: ")); printNullable(tdsMv, 1); Serial.println(F(" mV (calibration required for ppm)"));
  }
  if (!waterQualityActive) {
    Serial.println(F("Turbidity: PAUSED"));
  } else if (Config::DEMO_WATER_QUALITY) {
    Serial.printf("Turbidity: %.2f NTU (SIMULATED)\n", turbidity);
  } else if (isfinite(turbidity)) {
    Serial.print(F("Turbidity: ")); Serial.print(turbidity, 2); Serial.println(F(" NTU"));
  } else {
    Serial.print(F("Turbidity raw reading: ")); printNullable(turbidityMv, 1); Serial.println(F(" mV (calibration required for NTU)"));
  }
  for (Valve &valve : valves) printValveState(valve);
  Serial.print(F("Pump: "));
  if (pumpCommanded) Serial.print(pumpOn ? F("ON") : F("OFF"));
  else Serial.print(F("UNKNOWN"));
  if (!Config::ENABLE_PUMP_OUTPUT) Serial.print(F(" (relay output disabled)"));
  Serial.println();
  if (isfinite(levelPercent)) {
    if (!waterQualityActive) {
      Serial.println(F("Supabase upload: sending water level; quality fields are null."));
    } else if (Config::DEMO_WATER_QUALITY) {
      Serial.println(F("Supabase upload: sending water level only; demo quality values are not uploaded."));
    }
    const float uploadPh = Config::DEMO_WATER_QUALITY ? NAN : ph;
    const float uploadTds = Config::DEMO_WATER_QUALITY ? NAN : tds;
    const float uploadTurbidity = Config::DEMO_WATER_QUALITY ? NAN : turbidity;
    uploadReading(levelPercent, volumeLiters, uploadPh, uploadTds, uploadTurbidity,
        phMv, tdsMv, turbidityMv);
  } else {
    Serial.println(F("Supabase upload: SKIPPED - water level is invalid; no reading sent."));
  }
}

void setup() {
  Serial.begin(Config::SERIAL_BAUD);
  Serial.println();
  Serial.println(F("=== SmarTubig ESP32 ==="));
  Serial.print(F("Firmware: "));
  Serial.println(Config::FIRMWARE_VERSION);
  Serial.println(F("Serial speed: 115200 baud | Type STATUS for current device status."));

  // Configure all relay outputs before Wi-Fi, NTP, or any blocking startup
  // work. Leaving these GPIOs floating during boot can pulse an active-low
  // relay and unexpectedly energize a valve or pump.
  if (Config::ENABLE_VALVE_OUTPUTS) {
    for (Valve &valve : valves) {
      initializeRelayPin(valve.pin, Config::RELAY_ACTIVE_LOW);
      writeValve(valve, false);
    }
  }
  if (Config::ENABLE_PUMP_OUTPUT) {
    initializeRelayPin(Config::WATER_PUMP_PIN, Config::PUMP_RELAY_ACTIVE_LOW);
    setPump(false);
  }

  loadCalibration();
  printCalibrationStatus();
  WiFi.mode(WIFI_STA);
  WiFi.begin(Config::WIFI_SSID, Config::WIFI_PASSWORD);
  const uint32_t wifiStartedAt = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - wifiStartedAt < 10000) delay(250);
  if (WiFi.status() == WL_CONNECTED) {
    Serial.print(F("Wi-Fi: CONNECTED. IP address: "));
    Serial.println(WiFi.localIP());
  } else {
    Serial.println(F("Wi-Fi: NOT CONNECTED. Check 2.4 GHz network name and password."));
  }
  configTzTime(Config::TIME_ZONE, "pool.ntp.org", "time.google.com");
  const bool clockSynced = WiFi.status() == WL_CONNECTED && waitForClockSync(15000);
  Serial.printf("Clock: %s (Philippine time, %s).\n",
      clockSynced ? "SYNCHRONIZED" : "NOT SYNCHRONIZED", Config::TIME_ZONE);
  pinMode(Config::TRIG_PIN, OUTPUT);
  digitalWrite(Config::TRIG_PIN, LOW);
  pinMode(Config::ECHO_PIN, INPUT_PULLDOWN);
  Serial.printf("Ultrasonic input: TRIG GPIO %u, ECHO GPIO %u (use a level divider if ECHO is 5V).\n",
      Config::TRIG_PIN, Config::ECHO_PIN);
  analogReadResolution(12);
  analogSetPinAttenuation(Config::PH_PIN, ADC_11db);
  if (Config::TDS_UART_MODE) {
    tdsUart.begin(Config::TDS_UART_BAUD, SERIAL_8N1,
        Config::TDS_UART_RX_PIN, Config::TDS_UART_TX_PIN);
    // Disable active reporting; publishReading() requests one report per sample.
    sendTdsUartCommand(0x00);
    Serial.printf("TDS input: UART on RX GPIO %d at %lu baud.\n",
        Config::TDS_UART_RX_PIN, static_cast<unsigned long>(Config::TDS_UART_BAUD));
  } else {
    analogSetPinAttenuation(Config::TDS_PIN, ADC_11db);
    Serial.printf("TDS input: analog ADC on GPIO %d.\n", Config::TDS_PIN);
  }
  analogSetPinAttenuation(Config::TURBIDITY_PIN, ADC_11db);

  updatePumpFromValves();
  lastScheduleRefreshAt = millis() - Config::SCHEDULE_REFRESH_INTERVAL_MS;
  refreshScheduleIfDue();
  lastDeviceCommandPollAt = millis() - Config::DEVICE_COMMAND_POLL_INTERVAL_MS;
  publishReading();
  lastSampleAt = millis();
}

void loop() {
  readSerialCommands();
  refreshScheduleIfDue();
  pollDeviceCommandIfDue();
  const uint32_t now = millis();
  if (now - lastSampleAt >= Config::SAMPLE_INTERVAL_MS) {
    lastSampleAt = now;
    publishReading();
  }
}
