const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-device-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

type ReadingPayload = {
  device_id?: unknown;
  tank_slug?: unknown;
  water_level_percent?: unknown;
  volume_liters?: unknown;
  ph?: unknown;
  tds_ppm?: unknown;
  turbidity_ntu?: unknown;
  ph_raw_mv?: unknown;
  tds_raw_mv?: unknown;
  turbidity_raw_mv?: unknown;
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

function optionalNumber(value: unknown, min: number, max: number): number | null | undefined {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) return undefined;
  return value;
}

function getAdminKey(): { key: string | undefined; isLegacy: boolean } {
  const legacyKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacyKey) return { key: legacyKey, isLegacy: true };

  // Supabase projects may expose the newer single secret-key variable instead
  // of the legacy service-role JWT. Secret keys are sent as `apikey` only;
  // unlike the legacy JWT, they must not be copied into an Authorization
  // header as a Bearer token.
  const secretKey = Deno.env.get("SUPABASE_SECRET_KEY");
  if (secretKey) return { key: secretKey, isLegacy: false };

  const secretKeysJson = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (!secretKeysJson) return { key: undefined, isLegacy: false };
  try {
    const secretKeys = JSON.parse(secretKeysJson) as Record<string, unknown>;
    const defaultKey = secretKeys.default;
    return {
      key: typeof defaultKey === "string" ? defaultKey : undefined,
      isLegacy: false,
    };
  } catch {
    return { key: undefined, isLegacy: false };
  }
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const token = Deno.env.get("DEVICE_INGEST_TOKEN");
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const adminKey = getAdminKey();
  if (!token || !supabaseUrl || !adminKey.key) return json({ error: "ingestion_not_configured" }, 503);
  if (request.headers.get("x-device-token") !== token) return json({ error: "unauthorized_device" }, 401);

  let payload: ReadingPayload;
  try {
    payload = await request.json() as ReadingPayload;
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  if (payload.device_id !== "smartubig-esp32-01" || payload.tank_slug !== "main-reservoir") {
    return json({ error: "unknown_device_or_tank" }, 400);
  }
  const level = optionalNumber(payload.water_level_percent, 0, 100);
  const volume = optionalNumber(payload.volume_liters, 0, 1000000);
  const ph = optionalNumber(payload.ph, 0, 14);
  const tds = optionalNumber(payload.tds_ppm, 0, 1000000);
  const turbidity = optionalNumber(payload.turbidity_ntu, 0, 1000000);
  // Raw millivolt fields are optional for compatibility with older firmware,
  // but when provided they are stored as the actual sensor measurements.
  const phRaw = payload.ph_raw_mv === undefined ? null : optionalNumber(payload.ph_raw_mv, 0, 3300);
  const tdsRaw = payload.tds_raw_mv === undefined ? null : optionalNumber(payload.tds_raw_mv, 0, 3300);
  const turbidityRaw = payload.turbidity_raw_mv === undefined ? null : optionalNumber(payload.turbidity_raw_mv, 0, 3300);
  if (level === undefined || level === null || volume === undefined || ph === undefined || tds === undefined || turbidity === undefined
      || phRaw === undefined || tdsRaw === undefined || turbidityRaw === undefined) {
    return json({ error: "invalid_sensor_values" }, 400);
  }

  const headers = {
    apikey: adminKey.key,
    "Content-Type": "application/json",
  };
  if (adminKey.isLegacy) {
    Object.assign(headers, { Authorization: `Bearer ${adminKey.key}` });
  }
  const tanksResponse = await fetch(
    `${supabaseUrl}/rest/v1/tanks?select=id&slug=eq.main-reservoir&is_active=eq.true&limit=1`,
    { headers },
  );
  if (!tanksResponse.ok) return json({ error: "tank_lookup_failed" }, 502);
  const tanks = await tanksResponse.json() as { id: string }[];
  if (!tanks[0]) return json({ error: "tank_not_found" }, 404);

  const insertResponse = await fetch(`${supabaseUrl}/rest/v1/sensor_readings`, {
    method: "POST",
    headers: { ...headers, Prefer: "return=minimal" },
    body: JSON.stringify({
      tank_id: tanks[0].id,
      water_level_percent: level,
      volume_liters: volume,
      ph,
      tds_ppm: tds,
      turbidity_ntu: turbidity,
      ph_raw_mv: phRaw,
      tds_raw_mv: tdsRaw,
      turbidity_raw_mv: turbidityRaw,
      device_id: payload.device_id,
    }),
  });
  if (!insertResponse.ok) return json({ error: "reading_insert_failed" }, 502);
  return json({ accepted: true });
});
