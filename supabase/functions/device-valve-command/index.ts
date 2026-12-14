const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-device-token",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

function getAdminKey(): { key: string | undefined; isLegacy: boolean } {
  const legacyKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacyKey) return { key: legacyKey, isLegacy: true };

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
  if (request.method !== "GET" && request.method !== "POST") {
    return json({ error: "method_not_allowed" }, 405);
  }

  const token = Deno.env.get("DEVICE_INGEST_TOKEN");
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const adminKey = getAdminKey();
  if (!token || !supabaseUrl || !adminKey.key) return json({ error: "device_command_not_configured" }, 503);
  if (request.headers.get("x-device-token") !== token) return json({ error: "unauthorized_device" }, 401);

  const headers: Record<string, string> = {
    apikey: adminKey.key,
    "Content-Type": "application/json",
  };
  if (adminKey.isLegacy) headers.Authorization = `Bearer ${adminKey.key}`;

  if (request.method === "GET") {
    const response = await fetch(
      `${supabaseUrl}/rest/v1/valve_commands?select=id,valve_slug,requested_state&status=eq.pending&order=id.asc&limit=1`,
      { headers },
    );
    if (!response.ok) return json({ error: "command_lookup_failed" }, 502);
    const commands = await response.json() as Array<{
      id: number;
      valve_slug: string;
      requested_state: string;
    }>;
    return json({ command: commands[0] ?? null });
  }

  let body: { id?: unknown };
  try {
    body = await request.json() as { id?: unknown };
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  const commandId = String(body.id ?? "");
  if (!/^\d+$/.test(commandId)) return json({ error: "invalid_command_id" }, 400);

  const response = await fetch(
    `${supabaseUrl}/rest/v1/valve_commands?id=eq.${encodeURIComponent(commandId)}&status=in.(pending,sent)&select=id,valve_slug,requested_state`,
    {
      method: "PATCH",
      headers: { ...headers, Prefer: "return=representation" },
      body: JSON.stringify({ status: "confirmed", confirmed_at: new Date().toISOString() }),
    },
  );
  if (!response.ok) return json({ error: "command_acknowledgement_failed" }, 502);
  const updated = await response.json() as Array<{
    id: number;
    valve_slug: string;
    requested_state: string;
  }>;
  if (!updated.length) return json({ error: "command_not_pending" }, 409);

  // Keep the database's commanded state in sync with the device acknowledgement.
  // This is still not physical feedback, but it prevents an applied command
  // from appearing to wait forever in the dashboard/database.
  const applied = updated[0];
  if (applied.requested_state === "open" || applied.requested_state === "closed") {
    await fetch(
      `${supabaseUrl}/rest/v1/valves?slug=eq.${encodeURIComponent(applied.valve_slug)}`,
      {
        method: "PATCH",
        headers: { ...headers, Prefer: "return=minimal" },
        body: JSON.stringify({ current_state: applied.requested_state, updated_at: new Date().toISOString() }),
      },
    );
  }
  return json({ acknowledged: true, command_id: updated[0].id });
});
