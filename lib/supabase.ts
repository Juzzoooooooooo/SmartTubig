type ValveState = "open" | "closed";

export type SensorReading = {
  id: number;
  water_level_percent: number;
  volume_liters: number | null;
  ph: number | null;
  tds_ppm: number | null;
  turbidity_ntu: number | null;
  ph_raw_mv: number | null;
  tds_raw_mv: number | null;
  turbidity_raw_mv: number | null;
  device_id: string;
  recorded_at: string;
};

export type DistributionSchedule = {
  id: string;
  purok: string;
  day_of_week: number;
  start_time: string;
  end_time: string;
  valves: { slug: string; name: string; service_area: string } | null;
};

export type ScheduleInput = {
  valveSlug: string;
  purok: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
};

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);

async function supabaseRequest(path: string, init: RequestInit = {}) {
  if (!supabaseUrl || !supabaseAnonKey) return null;
  const response = await fetch(`${supabaseUrl}${path}`, {
    ...init,
    headers: {
      apikey: supabaseAnonKey,
      Authorization: `Bearer ${supabaseAnonKey}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
      ...init.headers,
    },
  });
  if (!response.ok) {
    const responseText = await response.text();
    let detail = responseText;
    try {
      const payload = JSON.parse(responseText) as { message?: string; details?: string; hint?: string };
      detail = [payload.message, payload.details, payload.hint].filter(Boolean).join(" — ");
    } catch {
      // Keep the response text when Supabase does not return a JSON error.
    }
    throw new Error(detail
      ? `Supabase ${response.status}: ${detail.slice(0, 300)}`
      : `Supabase request failed (${response.status})`);
  }
  if (response.status === 204) return null;
  const responseText = await response.text();
  return responseText.trim() ? JSON.parse(responseText) : null;
}

export async function getSensorReadings(limit = 200): Promise<SensorReading[]> {
  if (!isSupabaseConfigured) throw new Error("Supabase is not configured");
  let rows: unknown;
  try {
    rows = await supabaseRequest(
      `/rest/v1/sensor_readings?select=id,water_level_percent,volume_liters,ph,tds_ppm,turbidity_ntu,ph_raw_mv,tds_raw_mv,turbidity_raw_mv,device_id,recorded_at&order=recorded_at.desc&limit=${limit}`,
      { cache: "no-store" },
    );
  } catch (rawColumnsError) {
    // Keep existing deployments working until the raw-column migration is run.
    // Without this fallback, one missing optional column hides the water level too.
    try {
      rows = await supabaseRequest(
        `/rest/v1/sensor_readings?select=id,water_level_percent,volume_liters,ph,tds_ppm,turbidity_ntu,device_id,recorded_at&order=recorded_at.desc&limit=${limit}`,
        { cache: "no-store" },
      );
    } catch {
      throw rawColumnsError;
    }
  }
  if (!Array.isArray(rows)) throw new Error("Unexpected sensor readings response");
  return rows as SensorReading[];
}

export async function getDistributionSchedules(): Promise<DistributionSchedule[]> {
  if (!isSupabaseConfigured) throw new Error("Supabase is not configured");
  const rows = await supabaseRequest(
    "/rest/v1/distribution_schedules?select=id,purok,day_of_week,start_time,end_time,valves(slug,name,service_area)&is_active=eq.true&order=day_of_week.asc,start_time.asc",
    { cache: "no-store" },
  );
  if (!Array.isArray(rows)) throw new Error("Unexpected schedules response");
  return rows as DistributionSchedule[];
}

async function scheduleWriteRequest(path: string, init: RequestInit = {}) {
  if (!supabaseUrl || !supabaseAnonKey) throw new Error("Supabase is not configured");
  const response = await fetch(`${supabaseUrl}${path}`, {
    ...init,
    headers: {
      apikey: supabaseAnonKey,
      Authorization: `Bearer ${supabaseAnonKey}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
      ...init.headers,
    },
    cache: "no-store",
  });
  const responseText = response.status === 204 ? "" : await response.text();
  if (!response.ok) {
    let detail = responseText;
    try {
      const payload = JSON.parse(responseText) as { message?: string; details?: string; hint?: string };
      detail = [payload.message, payload.details, payload.hint].filter(Boolean).join(" — ");
    } catch {
      // Keep the response text when Supabase does not return a JSON error.
    }
    throw new Error(detail
      ? `Supabase ${response.status}: ${detail.slice(0, 350)}`
      : `Supabase request failed (${response.status}). Check the schema and permissions.`);
  }
  return responseText ? JSON.parse(responseText) : null;
}

export async function saveDistributionSchedule(id: string | null, input: ScheduleInput) {
  const valves = await scheduleWriteRequest(`/rest/v1/valves?select=id&slug=eq.${encodeURIComponent(input.valveSlug)}&limit=1`) as { id: string }[];
  if (!valves[0]) throw new Error("The selected distribution line was not found.");
  const payload = {
    valve_id: valves[0].id,
    purok: input.purok.trim(),
    day_of_week: input.dayOfWeek,
    start_time: input.startTime,
    end_time: input.endTime,
    is_active: true,
  };
  return scheduleWriteRequest(id
    ? `/rest/v1/distribution_schedules?id=eq.${encodeURIComponent(id)}`
    : "/rest/v1/distribution_schedules", {
      method: id ? "PATCH" : "POST",
      body: JSON.stringify(payload),
    });
}

export async function deleteDistributionSchedule(id: string) {
  await scheduleWriteRequest(`/rest/v1/distribution_schedules?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
}

export type ValveCommandResult =
  | { mode: "supabase" | "demo" }
  | { mode: "local-fallback"; reason: string };

export async function sendValveCommand(valveSlug: string, state: ValveState): Promise<ValveCommandResult> {
  if (!isSupabaseConfigured) {
    return { mode: "demo" };
  }
  try {
    await supabaseRequest("/rest/v1/valve_commands", {
      method: "POST",
      body: JSON.stringify({ valve_slug: valveSlug, requested_state: state, source: "dashboard" }),
      headers: { Prefer: "return=minimal" },
    });
    return { mode: "supabase" };
  } catch (cause) {
    // Keep the demo switch usable, but preserve the server reason for the UI.
    return { mode: "local-fallback", reason: cause instanceof Error ? cause.message : "Unknown Supabase error" };
  }
}
