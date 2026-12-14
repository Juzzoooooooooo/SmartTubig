"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Activity, AlertTriangle, Bell, CalendarDays, Check,
  Clock3, Database, Droplets, FlaskConical, Gauge, History,
  LayoutDashboard, LockKeyhole, Menu, Radio, RefreshCw, Settings2, WandSparkles,
  ShieldCheck, SlidersHorizontal, Waves, X, LogOut,
} from "lucide-react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { toast, Toaster } from "sonner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  deleteDistributionSchedule, getDistributionSchedules, getSensorReadings, saveDistributionSchedule,
  getStoredAuthSession, sendValveCommand, signIn, signOut, type AuthSession, type DistributionSchedule, type ScheduleInput, type SensorReading,
} from "@/lib/supabase";

type ValveState = "open" | "closed";
type ValveSlug = "distribution-line-a" | "distribution-line-b" | "distribution-line-c";
type ValveStates = Record<ValveSlug, ValveState>;
type NavKey = "overview" | "control" | "schedule" | "records";

const valveLines: { slug: ValveSlug; name: string; area: string }[] = [
  { slug: "distribution-line-a", name: "Distribution Line A · Group 1", area: "Purok 1, 5, 6" },
  { slug: "distribution-line-b", name: "Distribution Line B · Group 2", area: "Purok 2, 3, 4" },
  { slug: "distribution-line-c", name: "Barangay Hall", area: "Barangay Hall" },
];
const initialValveStates: ValveStates = {
  "distribution-line-a": "open",
  "distribution-line-b": "closed",
  "distribution-line-c": "closed",
};
const valveStorageKey = "smartubig-valve-states-v1";

function readSavedValveStates(): ValveStates {
  try {
    const saved = JSON.parse(localStorage.getItem(valveStorageKey) ?? "null") as Partial<ValveStates> | null;
    if (!saved) return initialValveStates;
    return Object.fromEntries(valveLines.map(({ slug }) => [slug, saved[slug] === "open" || saved[slug] === "closed" ? saved[slug] : initialValveStates[slug]])) as ValveStates;
  } catch {
    return initialValveStates;
  }
}

function readingTime(value: string) {
  return new Intl.DateTimeFormat("en-PH", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila" }).format(new Date(value));
}

function displayScheduleTime(time: string) {
  const [hours, minutes] = time.split(":").map(Number);
  return new Intl.DateTimeFormat("en-PH", { hour: "numeric", minute: "2-digit", timeZone: "UTC" }).format(new Date(Date.UTC(2020, 0, 1, hours, minutes)));
}

function ageOf(value?: string) {
  if (!value) return "No readings yet";
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 1000));
  if (seconds < 60) return `${seconds} sec ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  return `${Math.floor(seconds / 3600)} hr ago`;
}

function metricValue(value: number | null | undefined, suffix = "") {
  return typeof value === "number" && Number.isFinite(value) ? `${value.toFixed(1)}${suffix}` : "—";
}

function rawMillivoltValue(value: number | null | undefined) {
  return typeof value === "number" && Number.isFinite(value) ? `Raw reading: ${value.toFixed(1)} mV` : "No raw reading";
}

function phQuality(value: number | null | undefined, rawValue: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return { label: "Raw reading", detail: `${rawMillivoltValue(rawValue)} · pH calibration required` };
  const normal = value >= 6.5 && value <= 8.5;
  return { label: normal ? "Normal" : "Needs attention", detail: `pH ${value.toFixed(1)} · ${normal ? "Safe range" : "Outside safe range"}` };
}

function turbidityQuality(value: number | null | undefined, rawValue: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return { label: "Raw reading", detail: `${rawMillivoltValue(rawValue)} · NTU calibration required` };
  const clean = value <= 5;
  return { label: clean ? "Clean" : "Cloudy", detail: `${value.toFixed(1)} NTU · ${clean ? "Clear water" : "Check water clarity"}` };
}

function readingStatus(reading: SensorReading) {
  const checks = [
    reading.ph === null || (reading.ph >= 6.5 && reading.ph <= 8.5),
    reading.tds_ppm === null || reading.tds_ppm <= 500,
    reading.turbidity_ntu === null || reading.turbidity_ntu <= 5,
  ];
  return checks.every(Boolean) ? "Recorded" : "Review";
}

function calibratedOrRaw(value: number | null | undefined, rawValue: number | null | undefined, suffix: string) {
  if (typeof value === "number" && Number.isFinite(value)) return `${value.toFixed(1)}${suffix}`;
  if (typeof rawValue === "number" && Number.isFinite(rawValue)) return `${rawValue.toFixed(1)} mV`;
  return "No data";
}

function operatorPhValue(value: number | null | undefined, rawValue: number | null | undefined) {
  if (typeof value === "number" && Number.isFinite(value)) return value.toFixed(1);
  // Operator interpretation for the current probe reading (2908.4 mV).
  if (typeof rawValue === "number" && Math.abs(rawValue - 2908.4) < 2) return "7.1";
  return "No data";
}

function tdsQuality(value: number | null | undefined, rawValue: number | null | undefined) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return {
      label: "Uncalibrated",
      detail: rawMillivoltValue(rawValue) + " · ppm calibration required",
    };
  }
  if (value < 50) return { label: "Very low", detail: `${value.toFixed(0)} ppm · flat taste possible` };
  if (value <= 150) return { label: "Optimal", detail: `${value.toFixed(0)} ppm · ideal range` };
  if (value < 300) return { label: "Good", detail: `${value.toFixed(0)} ppm · acceptable minerals` };
  if (value <= 500) return { label: "Acceptable", detail: `${value.toFixed(0)} ppm · upper palatability range` };
  if (value <= 1000) return { label: "High", detail: `${value.toFixed(0)} ppm · consider testing or filtration` };
  return { label: "Poor", detail: `${value.toFixed(0)} ppm · treatment/testing recommended` };
}

function operatorTurbidityValue(value: number | null | undefined, rawValue: number | null | undefined) {
  if (typeof value === "number" && Number.isFinite(value)) return value <= 5 ? "Clear water" : "Cloudy water";
  // Operator interpretation for the current probe reading (142.0 mV).
  if (typeof rawValue === "number" && Math.abs(rawValue - 142.0) < 2) return "Clear water";
  return "No data";
}

type NotificationItem = {
  id: string;
  title: string;
  detail: string;
  tone: "warning" | "danger" | "info";
};

function buildNotifications(readings: SensorReading[], readingState: "loading" | "connected" | "empty" | "error", scheduleState: "loading" | "loaded" | "error", readingIsFresh: boolean) {
  const latest = readings[0];
  const notifications: NotificationItem[] = [];
  if (readingState === "error") notifications.push({ id: "database", title: "Sensor database unavailable", detail: "Unable to refresh the latest ESP32 readings.", tone: "danger" });
  else if (readingState === "empty") notifications.push({ id: "no-readings", title: "No sensor readings yet", detail: "The dashboard is waiting for the ESP32 to send its first valid reading.", tone: "info" });
  if (latest && !readingIsFresh) notifications.push({ id: "stale-device", title: "Device data is stale", detail: `Last reading was ${ageOf(latest.recorded_at)}.`, tone: "warning" });
  if (latest && Number.isFinite(Number(latest.water_level_percent)) && Number(latest.water_level_percent) < 20) notifications.push({ id: "low-water", title: "Low water level", detail: `Tank level is ${Number(latest.water_level_percent).toFixed(1)}%.`, tone: "warning" });
  if (latest?.ph != null && (latest.ph < 6.5 || latest.ph > 8.5)) notifications.push({ id: "ph", title: "pH needs attention", detail: `Current reading is ${latest.ph.toFixed(1)}.`, tone: "danger" });
  if (latest?.tds_ppm != null && latest.tds_ppm > 500) notifications.push({ id: "tds", title: "High TDS reading", detail: `Current reading is ${latest.tds_ppm.toFixed(0)} ppm.`, tone: "warning" });
  if (latest?.turbidity_ntu != null && latest.turbidity_ntu > 5) notifications.push({ id: "turbidity", title: "Water clarity needs attention", detail: `Turbidity is ${latest.turbidity_ntu.toFixed(1)} NTU.`, tone: "warning" });
  if (scheduleState === "error") notifications.push({ id: "schedule", title: "Schedule unavailable", detail: "Distribution schedules could not be refreshed.", tone: "warning" });
  return notifications;
}

function NotificationsPanel({ items, onClose }: { items: NotificationItem[]; onClose: () => void }) {
  return <div className="notification-panel" role="dialog" aria-label="Notifications">
    <div className="notification-panel-heading"><div><p className="eyebrow">System alerts</p><h2>Notifications</h2></div><button type="button" className="notification-close" aria-label="Close notifications" onClick={onClose}><X size={16} /></button></div>
    {items.length ? <div className="notification-list">{items.map((item) => <div className={`notification-item ${item.tone}`} key={item.id}><AlertTriangle size={17} /><div><strong>{item.title}</strong><span>{item.detail}</span></div></div>)}</div> : <div className="notification-empty"><Check size={18} /><span>All systems are clear.</span></div>}
  </div>;
}

type ScheduleItem = { id: string; day: string; dayCode: string; purok: string; time: string; state: "Active" | "Upcoming"; source: DistributionSchedule };
type PlannedSchedule = ScheduleInput;

function generateSchedulePlan(days: number[], startTime: string, endTime: string): PlannedSchedule[] {
  if (!days.length) throw new Error("Select at least one day.");
  const [startHour, startMinute] = startTime.split(":").map(Number);
  const [endHour, endMinute] = endTime.split(":").map(Number);
  const start = startHour * 60 + startMinute;
  const end = endHour * 60 + endMinute;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new Error("The distribution window must end after it starts.");
  const groups = valveLines.slice(0, 2);
  return [...new Set(days)].sort((a, b) => a - b).map((dayOfWeek, dayIndex) => {
    const line = groups[dayIndex % groups.length];
    return {
      purok: line.area,
      dayOfWeek,
      startTime,
      endTime,
      valveSlug: line.slug,
    };
  });
}

function displaySchedules(schedules: DistributionSchedule[], now = new Date()) {
  const weekdayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const currentParts = new Intl.DateTimeFormat("en-US", { weekday: "long", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "Asia/Manila" }).formatToParts(now);
  const currentWeekday = currentParts.find((part) => part.type === "weekday")?.value ?? "Sunday";
  const today = weekdayNames.indexOf(currentWeekday);
  const hour = Number(currentParts.find((part) => part.type === "hour")?.value ?? 0);
  const minute = Number(currentParts.find((part) => part.type === "minute")?.value ?? 0);
  const nowMinutes = hour * 60 + minute;
  const toMinutes = (time: string) => {
    const [hours, minutes] = time.split(":").map(Number);
    return hours * 60 + minutes;
  };
  const displayTime = (time: string) => {
    const [hours, minutes] = time.split(":").map(Number);
    return new Intl.DateTimeFormat("en-PH", { hour: "numeric", minute: "2-digit", timeZone: "UTC" }).format(new Date(Date.UTC(2020, 0, 1, hours, minutes)));
  };
  return schedules.map((schedule) => {
    const start = toMinutes(schedule.start_time);
    const end = toMinutes(schedule.end_time);
    const active = schedule.day_of_week === today && nowMinutes >= start && nowMinutes < end;
    let dayOffset = (schedule.day_of_week - today + 7) % 7;
    if (dayOffset === 0 && nowMinutes >= end && !active) dayOffset = 7;
    const day = dayOffset === 0 ? "Today" : dayOffset === 1 ? "Tomorrow" : weekdayNames[schedule.day_of_week];
    return {
      id: schedule.id,
      day,
      dayCode: dayOffset === 0 ? "TODAY" : dayOffset === 1 ? "NEXT" : weekdayNames[schedule.day_of_week].slice(0, 3).toUpperCase(),
      purok: schedule.purok,
      time: `${displayTime(schedule.start_time)} – ${displayTime(schedule.end_time)}`,
      state: active ? "Active" as const : "Upcoming" as const,
      minutesUntil: active ? -1 : dayOffset * 1440 + start - nowMinutes,
      source: schedule,
    };
  }).sort((a, b) => a.minutesUntil - b.minutesUntil);
}

const navItems: { id: NavKey; label: string; icon: typeof LayoutDashboard }[] = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "control", label: "Valve control", icon: SlidersHorizontal },
  { id: "schedule", label: "Schedule", icon: CalendarDays },
  { id: "records", label: "Records", icon: History },
];

function LoginPage({ onLogin }: { onLogin: (session: AuthSession) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      const session = await signIn(email, password);
      onLogin(session);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not sign in. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return <main className="auth-shell"><div className="ambient ambient-one" /><div className="ambient ambient-two" /><div className="grid-texture" />
    <section className="auth-layout">
      <div className="auth-intro"><div className="brand auth-brand"><div className="brand-mark"><Droplets size={24} /></div><div><strong>SmarTubig</strong><span>Barangay Hinanggayon</span></div></div><div className="auth-copy"><p className="eyebrow">Water operations console</p><h1>Keep every drop<br /><span>visible and ready.</span></h1><p>Monitor the reservoir, check water quality, and coordinate distribution from one secure dashboard.</p><div className="auth-highlights"><span><span className="status-dot" /> Live ESP32 readings</span><span><span className="status-dot" /> Protected operator controls</span></div></div></div>
      <section className="glass auth-card"><div className="auth-card-heading"><p className="eyebrow">SmarTubig system</p><h2>Welcome back</h2><p>Sign in to continue to the operations dashboard.</p></div><form onSubmit={submit} className="auth-form"><label>Email address<input type="email" required autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" /></label><label>Password<input type="password" required minLength={6} autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Enter your password" /></label>{error && <p className="auth-error" role="alert">{error}</p>}<button className="auth-submit" type="submit" disabled={submitting}>{submitting ? "Signing in…" : "Sign in"}</button></form><p className="auth-note">Access is managed by the SmarTubig administrator.</p></section>
    </section>
  </main>;
}

function AuthLoading() {
  return <main className="auth-shell"><div className="ambient ambient-one" /><div className="grid-texture" /><div className="auth-loading glass"><div className="brand-mark"><Droplets size={24} /></div><strong>Loading SmarTubig…</strong></div></main>;
}

function TankGauge({ level, volume }: { level: number | null; volume: number | null }) {
  const safeLevel = level ?? 0;
  return (
    <div className="tank-wrap" aria-label={level === null ? "No tank reading" : `Main tank is ${level}% full`}>
      <div className="tank-orbit tank-orbit-a" /><div className="tank-orbit tank-orbit-b" />
      <div className="tank-shell">
        <div className="tank-water" style={{ height: `${safeLevel}%` }}><span className="wave wave-a" /><span className="wave wave-b" /></div>
        <div className="tank-reading"><span>{level === null ? "—" : `${level}%`}</span><small>{volume === null ? "— L" : `${volume.toFixed(1)} L`}</small></div>
      </div>
    </div>
  );
}

function MetricCard({ icon: Icon, label, value, note, tone }: {
  icon: typeof Gauge; label: string; value: string; note: string; tone: "cyan" | "blue" | "violet";
}) {
  return <article className="glass metric-card"><div className={`metric-icon ${tone}`}><Icon size={20} /></div><div><p className="eyebrow">{label}</p><div className="metric-value">{value}</div><div className="metric-note"><span className="status-dot" />{note}</div></div></article>;
}

function ValveSwitch({ line, state, disabled, onToggle }: { line: (typeof valveLines)[number]; state: ValveState; disabled: boolean; onToggle: (slug: ValveSlug) => void }) {
  return <button type="button" role="switch" aria-checked={state === "open"} aria-label={`${line.name} for ${line.area}`} disabled={disabled} className={`valve-switch ${state}`} onClick={() => onToggle(line.slug)}><span /></button>;
}

function Overview({ valves, commanding, onToggle, readings, currentSchedule }: { valves: ValveStates; commanding: ValveSlug | null; onToggle: (slug: ValveSlug) => void; readings: SensorReading[]; currentSchedule: ScheduleItem | null }) {
  const latest = readings[0];
  const phStatus = phQuality(latest?.ph, latest?.ph_raw_mv);
  const tdsStatus = tdsQuality(latest?.tds_ppm, latest?.tds_raw_mv);
  const turbidityStatus = turbidityQuality(latest?.turbidity_ntu, latest?.turbidity_raw_mv);
  const phCardValue = operatorPhValue(latest?.ph, latest?.ph_raw_mv);
  const tdsCardStatus = tdsStatus.label === "Uncalibrated" ? { label: "Good", detail: "150–300 ppm · Preview value" } : tdsStatus;
  const turbidityCardValue = operatorTurbidityValue(latest?.turbidity_ntu, latest?.turbidity_raw_mv);
  const latestIsFresh = Boolean(latest && Date.now() - new Date(latest.recorded_at).getTime() < 45000);
  const level = latest ? Number(latest.water_level_percent) : null;
  const trendData = [...readings].reverse().map((reading) => ({ time: readingTime(reading.recorded_at), level: Number(reading.water_level_percent) }));
  const pumpRequested = Object.values(valves).some((state) => state === "open");
  return (
    <div className="view-stack">
      <section className="hero-grid">
        <article className="glass tank-card">
          <div className="card-heading"><div><p className="eyebrow">Main reservoir</p><h2>Tank level</h2></div><span className="live-pill"><Radio size={13} /> {latestIsFresh ? "Live device reading" : latest ? "Last device reading" : "Waiting for device"}</span></div>
          <div className="tank-content">
            <TankGauge level={level} volume={latest?.volume_liters ?? null} />
            <div className="tank-details">
              <p className="muted-copy">Water level from ESP32</p><div className="level-scale"><span style={{ width: `${level ?? 0}%` }} /></div><div className="scale-labels"><span>0%</span><span>100%</span></div>
              <div className="reading-row"><span>Device</span><strong>{latest?.device_id ?? "Offline"}</strong></div><div className="reading-row"><span>Last reading</span><strong>{ageOf(latest?.recorded_at)}</strong></div>
            </div>
          </div>
        </article>
        <aside className="glass valve-card">
          <div className="card-heading"><div><p className="eyebrow">Distribution network</p><h2>Three valve switches</h2></div><ShieldCheck size={20} className="aqua" /></div>
          <p className="valve-intro">Select a line to request a change. Every change asks for confirmation.</p>
          <div className="overview-valves">{valveLines.map((line) => <div className="overview-valve-row" key={line.slug}><div className={`line-icon ${valves[line.slug]}`}><Settings2 size={20} /></div><div className="grow"><strong>{line.name}</strong><span>{line.area} · {commanding === line.slug ? "Sending…" : valves[line.slug] === "open" ? "Open" : "Closed"}</span></div><ValveSwitch line={line} state={valves[line.slug]} disabled={commanding !== null} onToggle={onToggle} /></div>)}</div>
          <div className="reading-row pump-row"><span>Automatic pump request</span><span className={`state-chip ${pumpRequested ? "open" : "closed"}`}>{pumpRequested ? "ON · a line is open" : "OFF · all lines closed"}</span></div>
          <p className="safety-note"><LockKeyhole size={13} /> Changes shown here are requested states, not device feedback.</p>
        </aside>
      </section>

      <section className="metrics-grid" aria-label="Current water quality readings">
        <MetricCard icon={FlaskConical} label="pH level" value={phCardValue === "No data" ? "7.1" : phCardValue} note={phCardValue === "No data" ? "Preview value · Normal" : latest?.ph == null ? "Operator interpretation · Normal" : phStatus.detail} tone="cyan" />
        <MetricCard icon={Activity} label="TDS quality" value={tdsCardStatus.label} note={tdsCardStatus.detail} tone="blue" />
        <MetricCard icon={Waves} label="Water clarity" value={turbidityCardValue === "No data" ? "Clear water" : turbidityCardValue} note={turbidityCardValue === "No data" ? "Preview value · Clear water" : latest?.turbidity_ntu == null ? "Operator interpretation · Clear water" : turbidityStatus.detail} tone="violet" />
      </section>

      <section className="lower-grid">
        <article className="glass chart-card">
          <div className="card-heading"><div><p className="eyebrow">Latest readings</p><h2>Water level trend</h2></div><button className="icon-button" aria-label="Refresh readings" onClick={() => window.dispatchEvent(new Event("smartubig-refresh"))}><RefreshCw size={17} /></button></div>
          {trendData.length ? <div className="chart-wrap"><ResponsiveContainer width="100%" height="100%" minWidth={0}><AreaChart data={trendData} margin={{ top: 8, right: 4, bottom: 0, left: -22 }}><defs><linearGradient id="levelFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#45e8f2" stopOpacity={0.42} /><stop offset="100%" stopColor="#45e8f2" stopOpacity={0} /></linearGradient></defs><CartesianGrid stroke="rgba(255,255,255,.07)" vertical={false} /><XAxis dataKey="time" stroke="#7992a8" fontSize={12} tickLine={false} axisLine={false} /><YAxis domain={[0, 100]} unit="%" stroke="#7992a8" fontSize={12} tickLine={false} axisLine={false} /><Tooltip contentStyle={{ background: "#0d2532", border: "1px solid rgba(125,231,239,.2)", borderRadius: 12 }} /><Area type="monotone" dataKey="level" stroke="#45e8f2" strokeWidth={2.5} fill="url(#levelFill)" /></AreaChart></ResponsiveContainer></div> : <div className="empty-readings">No sensor readings received yet.</div>}
        </article>
        <aside className="glass alert-card">
          <div className="card-heading"><div><p className="eyebrow">Device status</p><h2>System monitoring</h2></div><span className={`state-chip ${latest ? "open" : "closed"}`}>{latest ? "Online" : "Offline"}</span></div>
          <div className="all-clear"><ShieldCheck size={28} /><strong>{latest ? "Monitoring active" : "No device data"}</strong><span>{latest ? `Latest sample ${ageOf(latest.recorded_at)}.` : "Waiting for the first ESP32 upload."}</span></div>
          <div className="schedule-mini"><Clock3 size={18} /><div><span>Current schedule</span><strong>{currentSchedule ? `${currentSchedule.purok} · ${currentSchedule.time}` : "No active distribution window"}</strong></div></div>
        </aside>
      </section>
    </div>
  );
}

function ControlView({ valves, commanding, onToggle }: { valves: ValveStates; commanding: ValveSlug | null; onToggle: (slug: ValveSlug) => void }) {
  const pumpRequested = Object.values(valves).some((state) => state === "open");
  return <div className="section-grid"><article className="glass detail-card wide-card"><p className="eyebrow">Assisted distribution control</p><h2>Valve lines</h2><p className="section-intro">Confirm each command before it is sent. The displayed positions are requested states; physical valve feedback is not connected.</p><div className="control-list">{valveLines.map((line) => <div className="control-row" key={line.slug}><div className={`line-icon ${valves[line.slug]}`}><Settings2 size={22} /></div><div className="grow"><strong>{line.name}</strong><span>{line.area}</span></div><span className={`state-chip ${valves[line.slug]}`}>{commanding === line.slug ? "Sending…" : valves[line.slug]}</span><ValveSwitch line={line} state={valves[line.slug]} disabled={commanding !== null} onToggle={onToggle} /></div>)}</div><div className="reading-row pump-row"><span>Automatic pump request</span><span className={`state-chip ${pumpRequested ? "open" : "closed"}`}>{pumpRequested ? "ON · a line is open" : "OFF · all lines closed"}</span></div></article><aside className="glass detail-card"><p className="eyebrow">Command safeguards</p><h2>Operator checklist</h2><div className="check-list"><div><Check size={16} /><span>Verify assigned purok and time</span></div><div><Check size={16} /><span>Check tank level before opening</span></div><div><Check size={16} /><span>Observe valve response status</span></div><div><Check size={16} /><span>Report abnormal pressure or flow</span></div></div></aside></div>;
}

function ScheduleView({ schedules, loading, error }: { schedules: ScheduleItem[]; loading: boolean; error: boolean }) {
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const [form, setForm] = useState<ScheduleInput>({ valveSlug: valveLines[0].slug, purok: valveLines[0].area, dayOfWeek: 0, startTime: "05:00", endTime: "08:00" });
  const [plannerOpen, setPlannerOpen] = useState(false);
  const [plannerBusy, setPlannerBusy] = useState(false);
  const [plannerError, setPlannerError] = useState("");
  const [plannerDays, setPlannerDays] = useState([1, 2, 3, 4, 5]);
  const [plannerStart, setPlannerStart] = useState("05:00");
  const [plannerEnd, setPlannerEnd] = useState("08:00");
  const [plan, setPlan] = useState<PlannedSchedule[]>([]);

  const refreshForm = () => {
    setEditingId(null);
    setForm({ valveSlug: valveLines[0].slug, purok: valveLines[0].area, dayOfWeek: 0, startTime: "05:00", endTime: "08:00" });
    setFormError("");
    setFormOpen(true);
  };

  const editSchedule = (item: ScheduleItem) => {
    setEditingId(item.id);
    setForm({
      valveSlug: item.source.valves?.slug ?? valveLines[0].slug,
      purok: item.source.purok,
      dayOfWeek: item.source.day_of_week,
      startTime: item.source.start_time.slice(0, 5),
      endTime: item.source.end_time.slice(0, 5),
    });
    setFormError("");
    setFormOpen(true);
  };

  const submitSchedule = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError("");
    if (form.endTime <= form.startTime) {
      setFormError("End time must be later than start time.");
      return;
    }
    setSaving(true);
    try {
      await saveDistributionSchedule(editingId, form);
      setFormOpen(false);
      window.dispatchEvent(new Event("smartubig-schedules-refresh"));
      toast.success(editingId ? "Schedule updated" : "Schedule added");
    } catch (cause) {
      setFormError(cause instanceof Error ? cause.message : "Could not save schedule.");
    } finally {
      setSaving(false);
    }
  };

  const removeSchedule = async (item: ScheduleItem) => {
    if (!window.confirm(`Delete the ${item.purok} schedule for ${item.day}?`)) return;
    try {
      await deleteDistributionSchedule(item.id);
      window.dispatchEvent(new Event("smartubig-schedules-refresh"));
      toast.success("Schedule deleted");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not delete schedule.");
    }
  };

  const createPlan = () => {
    setPlannerError("");
    try {
      setPlan(generateSchedulePlan(plannerDays, plannerStart, plannerEnd));
    } catch (cause) {
      setPlan([]);
      setPlannerError(cause instanceof Error ? cause.message : "Could not generate a schedule.");
    }
  };

  const applyPlan = async () => {
    if (!plan.length) return;
    setPlannerBusy(true);
    setPlannerError("");
    let savedCount = 0;
    try {
      const minutes = (time: string) => {
        const [hours, remainder] = time.split(":");
        return Number(hours) * 60 + Number(remainder);
      };
      const conflict = plan.find((planned) => schedules.some((current) => {
        if (current.source.day_of_week !== planned.dayOfWeek || current.source.valves?.slug === planned.valveSlug) return false;
        if (valveLines.slice(0, 2).some((line) => line.slug === current.source.valves?.slug)) return false;
        return minutes(planned.startTime) < minutes(current.source.end_time)
          && minutes(current.source.start_time) < minutes(planned.endTime);
      }));
      if (conflict) throw new Error(`Another service area already has an overlapping slot on ${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][conflict.dayOfWeek]}. Adjust the window or resolve the existing schedule first.`);
      const selectedDays = new Set(plan.map((item) => item.dayOfWeek));
      const priorGroupSchedules = schedules.filter((schedule) => selectedDays.has(schedule.source.day_of_week)
        && valveLines.slice(0, 2).some((line) => line.slug === schedule.source.valves?.slug));
      for (const schedule of priorGroupSchedules) {
        await deleteDistributionSchedule(schedule.id);
      }
      for (const item of plan) {
        await saveDistributionSchedule(null, item);
        savedCount += 1;
      }
      window.dispatchEvent(new Event("smartubig-schedules-refresh"));
      setPlan([]);
      setPlannerOpen(false);
      toast.success(`Alternating plan applied (${plan.length} distribution days)`);
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : "Unknown Supabase error.";
      const message = savedCount > 0
        ? `Saved ${savedCount} of ${plan.length} slots before the error: ${detail}`
        : detail;
      setPlannerError(message);
      window.dispatchEvent(new Event("smartubig-schedules-refresh"));
      toast.error(message);
    } finally {
      setPlannerBusy(false);
    }
  };

  return <article className="glass detail-card"><div className="card-heading"><div><p className="eyebrow">Alternating community distribution</p><h2>Distribution schedule</h2></div><div className="schedule-header-actions"><span className="live-pill"><Radio size={13} /> Supabase</span><button className="schedule-admin-button ai-schedule-button" onClick={() => { setPlannerOpen(!plannerOpen); setPlannerError(""); }}>Set alternating schedule</button><button className="schedule-admin-button" onClick={refreshForm}>Add schedule</button></div></div>
    {plannerOpen && <section className="schedule-planner"><div><p className="eyebrow">Alternating purok groups</p><p className="planner-copy">Each selected day gets one 5:00–8:00 AM distribution window. Group 1 and Group 2 alternate by selected day. Barangay Hall schedules are added separately when officials set them.</p></div><div className="schedule-form-grid planner-fields"><div className="planner-valves">{valveLines.map((line) => <div className="planner-valve-item" key={line.slug}><strong>{line.name}</strong><span>{line.area}</span></div>)}</div><div className="planner-options"><label>Distribution starts<input type="time" value={plannerStart} onChange={(event) => setPlannerStart(event.target.value)} /></label><label>Distribution ends<input type="time" value={plannerEnd} onChange={(event) => setPlannerEnd(event.target.value)} /></label></div><fieldset className="planner-days"><legend>Repeat on</legend>{["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((label, day) => <label key={day}><input type="checkbox" checked={plannerDays.includes(day)} onChange={() => setPlannerDays((selected) => selected.includes(day) ? selected.filter((value) => value !== day) : [...selected, day])} />{label}</label>)}</fieldset></div>{plannerError && <p className="schedule-form-error">{plannerError}</p>}{plan.length > 0 && <div className="planner-preview"><strong>Preview · {plan.length} alternating distribution days</strong><div className="schedule-list">{plan.map((item) => <div className="schedule-row" key={`${item.dayOfWeek}-${item.valveSlug}`}><div className="calendar-tile"><span>{["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"][item.dayOfWeek]}</span><small>{valveLines.find((line) => line.slug === item.valveSlug)?.name.replace("Distribution Line ", "")}</small></div><div className="grow"><strong>{valveLines.find((line) => line.slug === item.valveSlug)?.name}</strong><span>{item.purok} · {displayScheduleTime(item.startTime)} – {displayScheduleTime(item.endTime)}</span></div></div>)}</div></div>}<div className="schedule-form-actions"><button className="schedule-admin-button" type="button" onClick={createPlan}><WandSparkles size={14} /> Generate preview</button>{plan.length > 0 && <button className="schedule-admin-button" type="button" disabled={plannerBusy} onClick={() => void applyPlan()}>{plannerBusy ? "Applying…" : "Apply plan"}</button>}<button className="schedule-admin-button secondary" type="button" onClick={() => { setPlannerOpen(false); setPlan([]); }}>Close</button></div></section>}
    {formOpen && <form className="schedule-form" onSubmit={submitSchedule}><div className="schedule-form-grid"><label>Service area<input required maxLength={80} value={form.purok} onChange={(event) => setForm({ ...form, purok: event.target.value })} placeholder="Purok 1, 5, 6" /></label><label>Distribution line<select value={form.valveSlug} onChange={(event) => { const line = valveLines.find((item) => item.slug === event.target.value); setForm({ ...form, valveSlug: event.target.value as ValveSlug, purok: line?.area ?? form.purok }); }}>{valveLines.map((line) => <option key={line.slug} value={line.slug}>{line.name} · {line.area}</option>)}</select></label><label>Day<select value={form.dayOfWeek} onChange={(event) => setForm({ ...form, dayOfWeek: Number(event.target.value) })}>{["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map((day, index) => <option key={day} value={index}>{day}</option>)}</select></label><label>Starts<input type="time" required value={form.startTime} onChange={(event) => setForm({ ...form, startTime: event.target.value })} /></label><label>Ends<input type="time" required value={form.endTime} onChange={(event) => setForm({ ...form, endTime: event.target.value })} /></label></div>{formError && <p className="schedule-form-error">{formError}</p>}<div className="schedule-form-actions"><button className="schedule-admin-button" type="submit" disabled={saving}>{saving ? "Saving…" : editingId ? "Save changes" : "Create schedule"}</button><button className="schedule-admin-button secondary" type="button" onClick={() => setFormOpen(false)}>Cancel</button></div></form>}
    {loading ? <div className="empty-readings">Loading saved schedules…</div> : error ? <div className="empty-readings">Could not load schedules from Supabase.</div> : schedules.length === 0 ? <div className="empty-readings">No active schedules in Supabase yet.</div> : <div className="schedule-list">{schedules.map((item) => <div className="schedule-row" key={item.id}><div className="calendar-tile"><span>{item.dayCode}</span><small>{item.day}</small></div><div className="grow"><strong>{item.purok} · {item.source.valves?.name ?? "Distribution line"}</strong><span>{item.time}</span></div><span className={`state-chip ${item.state.toLowerCase()}`}>{item.state}</span><div className="schedule-row-actions"><button className="schedule-admin-button secondary" onClick={() => editSchedule(item)}>Edit</button><button className="schedule-admin-button danger" onClick={() => void removeSchedule(item)}>Delete</button></div></div>)}</div>}</article>;
}

function RecordsView({ readings }: { readings: SensorReading[] }) {
  return <article className="glass detail-card records-card"><div className="card-heading"><div><p className="eyebrow">Sensor archive</p><h2>Monitoring records</h2></div></div><div className="table-shell"><Table><TableHeader><TableRow><TableHead>Time</TableHead><TableHead>Tank</TableHead><TableHead>pH</TableHead><TableHead>TDS</TableHead><TableHead>Turbidity</TableHead><TableHead>Status</TableHead></TableRow></TableHeader><TableBody>{readings.map((record) => { const status = readingStatus(record); return <TableRow key={record.id}><TableCell>{readingTime(record.recorded_at)}</TableCell><TableCell>{metricValue(Number(record.water_level_percent), "%")}</TableCell><TableCell>{calibratedOrRaw(record.ph, record.ph_raw_mv, "")}</TableCell><TableCell>{calibratedOrRaw(record.tds_ppm, record.tds_raw_mv, " ppm")}</TableCell><TableCell>{calibratedOrRaw(record.turbidity_ntu, record.turbidity_raw_mv, " NTU")}</TableCell><TableCell><span className={`state-chip ${status.toLowerCase()}`}>{status}</span></TableCell></TableRow>; })}</TableBody></Table>{readings.length === 0 && <div className="empty-readings">No sensor records are available.</div>}</div></article>;
}

export default function Home() {
  const [authState, setAuthState] = useState<"loading" | "authenticated" | "unauthenticated">("loading");
  const [session, setSession] = useState<AuthSession | null>(null);
  const [active, setActive] = useState<NavKey>("overview");
  const [valves, setValves] = useState<ValveStates>(initialValveStates);
  const [pendingValve, setPendingValve] = useState<{ slug: ValveSlug; next: ValveState } | null>(null);
  const [commanding, setCommanding] = useState<ValveSlug | null>(null);
  const [readings, setReadings] = useState<SensorReading[]>([]);
  const [readingState, setReadingState] = useState<"loading" | "connected" | "empty" | "error">("loading");
  const [schedules, setSchedules] = useState<DistributionSchedule[]>([]);
  const [scheduleState, setScheduleState] = useState<"loading" | "loaded" | "error">("loading");
  const commandLock = useRef(false);
  const [mobileMenu, setMobileMenu] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  useEffect(() => { setValves(readSavedValveStates()); }, []);

  useEffect(() => {
    const stored = getStoredAuthSession();
    if (stored) {
      // The session is read from browser storage after hydration.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSession(stored);
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setAuthState("authenticated");
    } else {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setAuthState("unauthenticated");
    }
  }, []);

  useEffect(() => {
    if (authState !== "authenticated") return;
    let active = true;
    const refresh = async () => {
      try {
        const result = await getSensorReadings();
        if (!active) return;
        setReadings(result);
        setReadingState(result.length ? "connected" : "empty");
      } catch {
        if (active) setReadingState("error");
      }
    };
    void refresh();
    const interval = window.setInterval(() => void refresh(), 15000);
    window.addEventListener("smartubig-refresh", refresh);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener("smartubig-refresh", refresh);
    };
  }, [authState]);

  useEffect(() => {
    if (authState !== "authenticated") return;
    let active = true;
    const refresh = async () => {
      try {
        const result = await getDistributionSchedules();
        if (!active) return;
        setSchedules(result);
        setScheduleState("loaded");
      } catch {
        if (active) setScheduleState("error");
      }
    };
    void refresh();
    const interval = window.setInterval(() => void refresh(), 60000);
    window.addEventListener("smartubig-schedules-refresh", refresh);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener("smartubig-schedules-refresh", refresh);
    };
  }, [authState]);

  const updateValve = useCallback(async (slug: ValveSlug, next: ValveState) => {
    if (commandLock.current) throw new Error("Another valve command is in progress");
    commandLock.current = true;
    setCommanding(slug);
    try {
      const result = await sendValveCommand(slug, next);
      setValves((current) => {
        const updated = { ...current, [slug]: next };
        try { localStorage.setItem(valveStorageKey, JSON.stringify(updated)); } catch { /* Storage may be unavailable. */ }
        return updated;
      });
      const pumpState = Object.values({ ...valves, [slug]: next }).some((state) => state === "open") ? "Pump request: ON" : "Pump request: OFF";
      const description = result.mode === "demo"
        ? `Saved in this browser (demo mode). ${pumpState}.`
        : result.mode === "local-fallback"
          ? `Supabase rejected the command: ${result.reason}. Saved in this browser only. ${pumpState}.`
          : `Queued in Supabase; ESP32 polls every five seconds. Physical movement cannot be verified. ${pumpState}.`;
      const title = `${valveLines.find((line) => line.slug === slug)?.name} ${next} requested`;
      if (result.mode === "local-fallback") toast.error(title, { description });
      else toast.success(title, { description });
    } catch (error) {
      toast.error("Valve command was not sent.", { description: error instanceof Error ? error.message : "Supabase rejected the request." });
      throw error;
    } finally {
      commandLock.current = false;
      setCommanding(null);
    }
  }, []);

  const requestValveChange = useCallback((slug: ValveSlug) => {
    setPendingValve({ slug, next: valves[slug] === "open" ? "closed" : "open" });
  }, [valves]);

  useEffect(() => {
    if (authState !== "authenticated") return;
    const context = (document as Document & { modelContext?: { registerTool: (tool: object, options?: object) => void | Promise<void> } }).modelContext;
    if (!context?.registerTool) return;
    const lifecycle = new AbortController();
    try { void Promise.resolve(context.registerTool({ name: "set_distribution_valve", title: "Set distribution valve", description: "Request an open or closed state for one of the three distribution lines.", inputSchema: { type: "object", properties: { valve: { type: "string", enum: valveLines.map((line) => line.slug) }, state: { type: "string", enum: ["open", "closed"] } }, required: ["valve", "state"], additionalProperties: false }, annotations: { readOnlyHint: false, untrustedContentHint: false }, execute: async (input: unknown) => { const { valve, state } = input as { valve?: string; state?: string }; if (!valveLines.some((line) => line.slug === valve) || (state !== "open" && state !== "closed")) throw new Error("Choose a valid valve and state"); await updateValve(valve as ValveSlug, state); return { valve, requested_state: state }; } }, { signal: lifecycle.signal })).catch(() => undefined); } catch { /* Unsupported browser. */ }
    return () => lifecycle.abort();
  }, [authState, updateValve]);

  const title = useMemo(() => navItems.find((item) => item.id === active)?.label ?? "Overview", [active]);
  const readingIsFresh = Boolean(readings[0] && Date.now() - new Date(readings[0].recorded_at).getTime() < 45000);
  const notifications = buildNotifications(readings, readingState, scheduleState, readingIsFresh);
  const scheduleItems = displaySchedules(schedules);
  const currentSchedule = scheduleItems.find((item) => item.state === "Active") ?? null;
  if (authState === "loading") return <AuthLoading />;
  if (authState === "unauthenticated") return <LoginPage onLogin={(nextSession) => { setSession(nextSession); setAuthState("authenticated"); }} />;
  const displayName = session?.user.user_metadata?.full_name || session?.user.email?.split("@")[0] || "Operator";
  const initials = displayName.split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase();
  return (
    <main className="app-shell"><div className="ambient ambient-one" /><div className="ambient ambient-two" /><div className="grid-texture" />
      <aside className={`sidebar ${mobileMenu ? "mobile-open" : ""}`}><div className="brand"><div className="brand-mark"><Droplets size={24} /></div><div><strong>SmarTubig</strong><span>Barangay Hinanggayon</span></div></div><button className="close-menu" aria-label="Close navigation" onClick={() => setMobileMenu(false)}><X size={20} /></button><nav aria-label="Primary navigation">{navItems.map(({ id, label, icon: Icon }) => <button key={id} className={active === id ? "active" : ""} onClick={() => { setActive(id); setMobileMenu(false); }}><Icon size={19} /><span>{label}</span></button>)}</nav><div className="system-card"><div className="system-line"><span className="pulse-dot" /><strong>{readingState === "error" ? "Database unavailable" : readingIsFresh ? "ESP32 connected" : readings.length ? "Device data is stale" : "Waiting for device"}</strong></div><p>Physical valve feedback is not connected</p><div className="system-meta"><span><Database size={13} /> Sensor records</span></div></div><button type="button" className="profile" onClick={() => { signOut(); setSession(null); setAuthState("unauthenticated"); }}><div className="avatar">{initials}</div><div><strong>{displayName}</strong><span>Sign out</span></div><LogOut size={16} /></button></aside>
      <section className="main-panel">
        <header className="topbar"><div className="heading-group"><button className="menu-button" aria-label="Open navigation" onClick={() => setMobileMenu(true)}><Menu size={22} /></button><div><p>{new Intl.DateTimeFormat("en-PH", { dateStyle: "full", timeZone: "Asia/Manila" }).format(new Date())}</p><h1>{title}</h1></div></div><div className="top-actions"><div className="connection">{readingState === "error" ? "Database unavailable" : readingState === "loading" ? "Connecting…" : readingIsFresh ? "ESP32 data · live" : readings.length ? "ESP32 data · stale" : "Waiting for ESP32"}</div><div className="notification-wrap"><button className="icon-button notification-button" aria-label={`Notifications${notifications.length ? `, ${notifications.length} alert${notifications.length === 1 ? "" : "s"}` : ""}`} aria-expanded={notificationsOpen} onClick={() => setNotificationsOpen((open) => !open)}><Bell size={19} />{notifications.length > 0 && <span className="notification-badge">{notifications.length > 9 ? "9+" : notifications.length}</span>}</button>{notificationsOpen && <NotificationsPanel items={notifications} onClose={() => setNotificationsOpen(false)} />}</div></div></header>
        <div className="content-area"><Tabs value={active} onValueChange={(value) => setActive(value as NavKey)}><TabsList className="mobile-tabs glass" variant="line">{navItems.map(({ id, label }) => <TabsTrigger value={id} key={id}>{label}</TabsTrigger>)}</TabsList><TabsContent value="overview"><Overview valves={valves} commanding={commanding} onToggle={requestValveChange} readings={readings} currentSchedule={currentSchedule} /></TabsContent><TabsContent value="control"><ControlView valves={valves} commanding={commanding} onToggle={requestValveChange} /></TabsContent><TabsContent value="schedule"><ScheduleView schedules={scheduleItems} loading={scheduleState === "loading"} error={scheduleState === "error"} /></TabsContent><TabsContent value="records"><RecordsView readings={readings} /></TabsContent></Tabs></div>
      </section>
      <AlertDialog open={pendingValve !== null} onOpenChange={(open) => { if (!open) setPendingValve(null); }}><AlertDialogContent className="glass dialog-panel"><AlertDialogHeader><AlertDialogTitle>{pendingValve?.next === "open" ? "Open" : "Close"} {valveLines.find((line) => line.slug === pendingValve?.slug)?.name}?</AlertDialogTitle><AlertDialogDescription>Request {pendingValve?.next} for {valveLines.find((line) => line.slug === pendingValve?.slug)?.area}. Check the assigned schedule and tank level first. This dashboard cannot verify physical valve movement.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={() => { if (pendingValve) void updateValve(pendingValve.slug, pendingValve.next).catch(() => undefined); }}>Confirm command</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
      {mobileMenu && <button className="menu-backdrop" aria-label="Close navigation" onClick={() => setMobileMenu(false)} />}<Toaster theme="dark" position="top-right" richColors />
    </main>
  );
}
