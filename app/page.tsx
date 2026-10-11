"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity, AlertTriangle, Bell, CalendarDays, Check, ChevronDown,
  Clock3, Database, Droplets, FlaskConical, Gauge, History,
  LayoutDashboard, LockKeyhole, Menu, Radio, RefreshCw, Settings2,
  ShieldCheck, SlidersHorizontal, Waves, X,
} from "lucide-react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { toast, Toaster } from "sonner";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { sendValveCommand } from "@/lib/supabase";

type ValveState = "open" | "closed";
type ValveSlug = "distribution-line-a" | "distribution-line-b" | "distribution-line-c";
type ValveStates = Record<ValveSlug, ValveState>;
type NavKey = "overview" | "control" | "schedule" | "records";

const valveLines: { slug: ValveSlug; name: string; area: string }[] = [
  { slug: "distribution-line-a", name: "Distribution Line A", area: "Purok 3" },
  { slug: "distribution-line-b", name: "Distribution Line B", area: "Purok 1 & 2" },
  { slug: "distribution-line-c", name: "Distribution Line C", area: "Purok 4–6" },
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

const trendData = [
  { time: "06:00", level: 78 }, { time: "08:00", level: 74 },
  { time: "10:00", level: 69 }, { time: "12:00", level: 64 },
  { time: "14:00", level: 61 }, { time: "16:00", level: 58 },
  { time: "Now", level: 62 },
];

const records = [
  { time: "4:32 PM", level: "62%", ph: "7.2", tds: "184 ppm", turbidity: "1.8 NTU", status: "Normal" },
  { time: "4:17 PM", level: "61%", ph: "7.2", tds: "186 ppm", turbidity: "1.8 NTU", status: "Normal" },
  { time: "4:02 PM", level: "60%", ph: "7.1", tds: "185 ppm", turbidity: "1.9 NTU", status: "Normal" },
  { time: "3:47 PM", level: "59%", ph: "7.2", tds: "183 ppm", turbidity: "2.1 NTU", status: "Review" },
];

const schedules = [
  { day: "Today", purok: "Purok 3", time: "3:00 PM – 6:00 PM", state: "Active" },
  { day: "Tuesday", purok: "Purok 4", time: "6:00 AM – 9:00 AM", state: "Upcoming" },
  { day: "Wednesday", purok: "Purok 5", time: "6:00 AM – 9:00 AM", state: "Upcoming" },
  { day: "Thursday", purok: "Purok 6", time: "6:00 AM – 9:00 AM", state: "Upcoming" },
];

const navItems: { id: NavKey; label: string; icon: typeof LayoutDashboard }[] = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "control", label: "Valve control", icon: SlidersHorizontal },
  { id: "schedule", label: "Schedule", icon: CalendarDays },
  { id: "records", label: "Records", icon: History },
];

function TankGauge({ level }: { level: number }) {
  return (
    <div className="tank-wrap" aria-label={`Main tank is ${level}% full`}>
      <div className="tank-orbit tank-orbit-a" /><div className="tank-orbit tank-orbit-b" />
      <div className="tank-shell">
        <div className="tank-water" style={{ height: `${level}%` }}><span className="wave wave-a" /><span className="wave wave-b" /></div>
        <div className="tank-reading"><span>{level}%</span><small>2,480 L</small></div>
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

function Overview({ valves, commanding, onToggle }: { valves: ValveStates; commanding: ValveSlug | null; onToggle: (slug: ValveSlug) => void }) {
  const [alertVisible, setAlertVisible] = useState(true);
  return (
    <div className="view-stack">
      <section className="hero-grid">
        <article className="glass tank-card">
          <div className="card-heading"><div><p className="eyebrow">Main reservoir</p><h2>Tank level</h2></div><span className="live-pill"><Radio size={13} /> Demo reading</span></div>
          <div className="tank-content">
            <TankGauge level={62} />
            <div className="tank-details">
              <p className="muted-copy">Safe operating range</p><div className="level-scale"><span style={{ width: "62%" }} /></div><div className="scale-labels"><span>0 L</span><span>4,000 L</span></div>
              <div className="reading-row"><span>Ultrasonic sensor</span><strong>Online</strong></div><div className="reading-row"><span>Last reading</span><strong>8 sec ago</strong></div>
            </div>
          </div>
        </article>
        <aside className="glass valve-card">
          <div className="card-heading"><div><p className="eyebrow">Distribution network</p><h2>Three valve switches</h2></div><ShieldCheck size={20} className="aqua" /></div>
          <p className="valve-intro">Select a line to open or close it. Every change asks for confirmation.</p>
          <div className="overview-valves">{valveLines.map((line) => <div className="overview-valve-row" key={line.slug}><div className={`line-icon ${valves[line.slug]}`}><Settings2 size={20} /></div><div className="grow"><strong>{line.name}</strong><span>{line.area} · {commanding === line.slug ? "Sending…" : valves[line.slug] === "open" ? "Open" : "Closed"}</span></div><ValveSwitch line={line} state={valves[line.slug]} disabled={commanding !== null} onToggle={onToggle} /></div>)}</div>
          <p className="safety-note"><LockKeyhole size={13} /> Changes shown here are requested states, not device feedback.</p>
        </aside>
      </section>

      <section className="metrics-grid" aria-label="Current water quality readings">
        <MetricCard icon={FlaskConical} label="pH level" value="7.2" note="Within 6.5–8.5 range" tone="cyan" />
        <MetricCard icon={Activity} label="Total dissolved solids" value="184 ppm" note="Good indicator" tone="blue" />
        <MetricCard icon={Waves} label="Turbidity" value="1.8 NTU" note="Clear condition" tone="violet" />
      </section>

      <section className="lower-grid">
        <article className="glass chart-card">
          <div className="card-heading"><div><p className="eyebrow">Last 12 hours</p><h2>Water level trend</h2></div><button className="icon-button" aria-label="Refresh chart" onClick={() => toast.success("Readings refreshed")}><RefreshCw size={17} /></button></div>
          <div className="chart-wrap"><ResponsiveContainer width="100%" height="100%" minWidth={0}><AreaChart data={trendData} margin={{ top: 8, right: 4, bottom: 0, left: -22 }}><defs><linearGradient id="levelFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#45e8f2" stopOpacity={0.42} /><stop offset="100%" stopColor="#45e8f2" stopOpacity={0} /></linearGradient></defs><CartesianGrid stroke="rgba(255,255,255,.07)" vertical={false} /><XAxis dataKey="time" stroke="#7992a8" fontSize={12} tickLine={false} axisLine={false} /><YAxis domain={[40, 90]} stroke="#7992a8" fontSize={12} tickLine={false} axisLine={false} /><Tooltip contentStyle={{ background: "#0d2532", border: "1px solid rgba(125,231,239,.2)", borderRadius: 12 }} /><Area type="monotone" dataKey="level" stroke="#45e8f2" strokeWidth={2.5} fill="url(#levelFill)" /></AreaChart></ResponsiveContainer></div>
        </article>
        <aside className="glass alert-card">
          <div className="card-heading"><div><p className="eyebrow">Attention</p><h2>System alerts</h2></div><span className="alert-count">{alertVisible ? 1 : 0}</span></div>
          {alertVisible ? <div className="alert-item"><div className="alert-icon"><AlertTriangle size={20} /></div><div><strong>Turbidity change detected</strong><p>Reading briefly reached 2.1 NTU. Observe the next sample.</p><span>45 minutes ago</span></div><button aria-label="Acknowledge alert" onClick={() => { setAlertVisible(false); toast.success("Alert acknowledged"); }}><Check size={17} /></button></div> : <div className="all-clear"><ShieldCheck size={28} /><strong>All clear</strong><span>No unacknowledged alerts.</span></div>}
          <div className="schedule-mini"><Clock3 size={18} /><div><span>Current schedule</span><strong>Purok 3 until 6:00 PM</strong></div></div>
        </aside>
      </section>
    </div>
  );
}

function ControlView({ valves, commanding, onToggle }: { valves: ValveStates; commanding: ValveSlug | null; onToggle: (slug: ValveSlug) => void }) {
  return <div className="section-grid"><article className="glass detail-card wide-card"><p className="eyebrow">Assisted distribution control</p><h2>Valve lines</h2><p className="section-intro">Confirm each command before it is sent. The displayed positions are requested states; physical valve feedback is not connected.</p><div className="control-list">{valveLines.map((line) => <div className="control-row" key={line.slug}><div className={`line-icon ${valves[line.slug]}`}><Settings2 size={22} /></div><div className="grow"><strong>{line.name}</strong><span>{line.area}</span></div><span className={`state-chip ${valves[line.slug]}`}>{commanding === line.slug ? "Sending…" : valves[line.slug]}</span><ValveSwitch line={line} state={valves[line.slug]} disabled={commanding !== null} onToggle={onToggle} /></div>)}</div></article><aside className="glass detail-card"><p className="eyebrow">Command safeguards</p><h2>Operator checklist</h2><div className="check-list"><div><Check size={16} /><span>Verify assigned purok and time</span></div><div><Check size={16} /><span>Check tank level before opening</span></div><div><Check size={16} /><span>Observe valve response status</span></div><div><Check size={16} /><span>Report abnormal pressure or flow</span></div></div></aside></div>;
}

function ScheduleView() {
  return <article className="glass detail-card"><div className="card-heading"><div><p className="eyebrow">Alternating service plan</p><h2>Distribution schedule</h2></div><Button variant="outline" onClick={() => toast.info("Schedule editor ready for Supabase connection")}>Edit schedule</Button></div><div className="schedule-list">{schedules.map((item) => <div className="schedule-row" key={item.day}><div className="calendar-tile"><span>{item.day === "Today" ? "03" : item.day.slice(0, 2)}</span><small>{item.day}</small></div><div className="grow"><strong>{item.purok}</strong><span>{item.time}</span></div><span className={`state-chip ${item.state.toLowerCase()}`}>{item.state}</span></div>)}</div></article>;
}

function RecordsView() {
  return <article className="glass detail-card records-card"><div className="card-heading"><div><p className="eyebrow">Sensor archive</p><h2>Monitoring records</h2></div><Button variant="outline" onClick={() => toast.success("CSV export prepared")}>Export CSV</Button></div><div className="table-shell"><Table><TableHeader><TableRow><TableHead>Time</TableHead><TableHead>Tank</TableHead><TableHead>pH</TableHead><TableHead>TDS</TableHead><TableHead>Turbidity</TableHead><TableHead>Status</TableHead></TableRow></TableHeader><TableBody>{records.map((record) => <TableRow key={record.time}><TableCell>{record.time}</TableCell><TableCell>{record.level}</TableCell><TableCell>{record.ph}</TableCell><TableCell>{record.tds}</TableCell><TableCell>{record.turbidity}</TableCell><TableCell><span className={`state-chip ${record.status.toLowerCase()}`}>{record.status}</span></TableCell></TableRow>)}</TableBody></Table></div></article>;
}

export default function Home() {
  const [active, setActive] = useState<NavKey>("overview");
  const [valves, setValves] = useState<ValveStates>(initialValveStates);
  const [pendingValve, setPendingValve] = useState<{ slug: ValveSlug; next: ValveState } | null>(null);
  const [commanding, setCommanding] = useState<ValveSlug | null>(null);
  const commandLock = useRef(false);
  const [mobileMenu, setMobileMenu] = useState(false);
  useEffect(() => { setValves(readSavedValveStates()); }, []);

  const updateValve = useCallback(async (slug: ValveSlug, next: ValveState) => {
    if (commandLock.current) throw new Error("Another valve command is in progress");
    commandLock.current = true;
    setCommanding(slug);
    try {
      const mode = await sendValveCommand(slug, next);
      setValves((current) => {
        const updated = { ...current, [slug]: next };
        try { localStorage.setItem(valveStorageKey, JSON.stringify(updated)); } catch { /* Storage may be unavailable. */ }
        return updated;
      });
      toast.success(`${valveLines.find((line) => line.slug === slug)?.name} ${next} requested`, { description: mode === "demo" ? "Saved in this browser (demo mode)" : "Command recorded in Supabase; device response is not verified" });
    } catch (error) {
      toast.error("Valve command failed. The switch was not changed.");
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
    const context = (document as Document & { modelContext?: { registerTool: (tool: object, options?: object) => void | Promise<void> } }).modelContext;
    if (!context?.registerTool) return;
    const lifecycle = new AbortController();
    try { void Promise.resolve(context.registerTool({ name: "set_distribution_valve", title: "Set distribution valve", description: "Request an open or closed state for one of the three distribution lines.", inputSchema: { type: "object", properties: { valve: { type: "string", enum: valveLines.map((line) => line.slug) }, state: { type: "string", enum: ["open", "closed"] } }, required: ["valve", "state"], additionalProperties: false }, annotations: { readOnlyHint: false, untrustedContentHint: false }, execute: async (input: unknown) => { const { valve, state } = input as { valve?: string; state?: string }; if (!valveLines.some((line) => line.slug === valve) || (state !== "open" && state !== "closed")) throw new Error("Choose a valid valve and state"); await updateValve(valve as ValveSlug, state); return { valve, requested_state: state }; } }, { signal: lifecycle.signal })).catch(() => undefined); } catch { /* Unsupported browser. */ }
    return () => lifecycle.abort();
  }, [updateValve]);

  const title = useMemo(() => navItems.find((item) => item.id === active)?.label ?? "Overview", [active]);
  return (
    <main className="app-shell"><div className="ambient ambient-one" /><div className="ambient ambient-two" /><div className="grid-texture" />
      <aside className={`sidebar ${mobileMenu ? "mobile-open" : ""}`}><div className="brand"><div className="brand-mark"><Droplets size={24} /></div><div><strong>SmarTubig</strong><span>Barangay Hinanggayon</span></div></div><button className="close-menu" aria-label="Close navigation" onClick={() => setMobileMenu(false)}><X size={20} /></button><nav aria-label="Primary navigation">{navItems.map(({ id, label, icon: Icon }) => <button key={id} className={active === id ? "active" : ""} onClick={() => { setActive(id); setMobileMenu(false); }}><Icon size={19} /><span>{label}</span></button>)}</nav><div className="system-card"><div className="system-line"><span className="pulse-dot" /><strong>Dashboard ready</strong></div><p>Physical valve feedback is not connected</p><div className="system-meta"><span><Database size={13} /> Demo readings</span></div></div><div className="profile"><div className="avatar">LM</div><div><strong>Laurence Medenilla</strong><span>Administrator</span></div><ChevronDown size={16} /></div></aside>
      <section className="main-panel"><header className="topbar"><div className="heading-group"><button className="menu-button" aria-label="Open navigation" onClick={() => setMobileMenu(true)}><Menu size={22} /></button><div><p>{new Intl.DateTimeFormat("en-PH", { dateStyle: "full", timeZone: "Asia/Manila" }).format(new Date())}</p><h1>{title}</h1></div></div><div className="top-actions"><div className="connection">Demo readings</div><button className="icon-button notification-button" aria-label="Notifications"><Bell size={19} /><span /></button></div></header><div className="content-area"><Tabs value={active} onValueChange={(value) => setActive(value as NavKey)}><TabsList className="mobile-tabs glass" variant="line">{navItems.map(({ id, label }) => <TabsTrigger value={id} key={id}>{label}</TabsTrigger>)}</TabsList><TabsContent value="overview"><Overview valves={valves} commanding={commanding} onToggle={requestValveChange} /></TabsContent><TabsContent value="control"><ControlView valves={valves} commanding={commanding} onToggle={requestValveChange} /></TabsContent><TabsContent value="schedule"><ScheduleView /></TabsContent><TabsContent value="records"><RecordsView /></TabsContent></Tabs></div></section>
      <AlertDialog open={pendingValve !== null} onOpenChange={(open) => { if (!open) setPendingValve(null); }}><AlertDialogContent className="glass dialog-panel"><AlertDialogHeader><AlertDialogTitle>{pendingValve?.next === "open" ? "Open" : "Close"} {valveLines.find((line) => line.slug === pendingValve?.slug)?.name}?</AlertDialogTitle><AlertDialogDescription>Request {pendingValve?.next} for {valveLines.find((line) => line.slug === pendingValve?.slug)?.area}. Check the assigned schedule and tank level first. This dashboard cannot verify physical valve movement.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={() => { if (pendingValve) void updateValve(pendingValve.slug, pendingValve.next).catch(() => undefined); }}>Confirm command</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
      {mobileMenu && <button className="menu-backdrop" aria-label="Close navigation" onClick={() => setMobileMenu(false)} />}<Toaster theme="dark" position="top-right" richColors />
    </main>
  );
}
