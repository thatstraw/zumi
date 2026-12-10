import { create } from "zustand";
import { api, errorMessage, EVENTS, on, backend } from "@/lib/api";
import type {
  BondInfo, EndReport, ErrorInfo, IfaceSample, InterfaceInfo, IperfConfig, IperfEvent, IntervalReport, Marker,
  MonitorSample, MonitorStatus, Outcome, RecordingStatus, ServerProfile, SessionSummary, StartInfo, SystemStatus,
} from "@/lib/types";
import type { RateUnit } from "@/lib/units";

/** Frontend sample buffer cap (matches backend ring buffer: 1 h at 1 s). */
export const MAX_SAMPLES = 3600;
export const SERIES_SLOTS = 8;

export type Theme = "dark" | "light";
export type Page = "dashboard" | "interfaces" | "tests" | "sessions" | "settings";
export type TestStatus = "starting" | "running" | "stopping" | Outcome;

export interface TestView {
  testId: string;
  config: IperfConfig;
  command: string[];
  version: string;
  streaming: boolean;
  status: TestStatus;
  tStarted: number;
  tConnected: number | null;
  tFinished: number | null;
  info: StartInfo | null;
  intervals: { tStart: number; tEnd: number; report: IntervalReport }[];
  end: EndReport | null;
  error: ErrorInfo | null;
  log: { t: number; level: string; message: string }[];
}

export interface Prefs {
  theme: Theme;
  unit: RateUnit;
  windowS: number;
  intervalMs: number;
  /** "combined": all interfaces on shared TX and RX charts; "split": one panel per interface */
  layout: "combined" | "split";
  yMax: number | null;
  recordTests: boolean;
}

export interface Toast { id: number; kind: "info" | "error" | "success"; title: string; body?: string }

export const DEFAULT_CONFIG: IperfConfig = {
  host: "",
  port: 5201,
  protocol: "tcp",
  durationS: 10,
  parallel: 4,
  direction: "upload",
  bitrate: "",
  bindAddress: "",
  bindDevice: "",
  intervalS: 1,
  omitS: 0,
  connectTimeoutMs: 5000,
};

const DEFAULT_PREFS: Prefs = { theme: "dark", unit: "auto", windowS: 60, intervalMs: 1000, layout: "combined", yMax: null, recordTests: true };

interface State {
  ready: boolean;
  mock: boolean;
  page: Page;
  /** Bumped on every navigation, so pages can reset sub-views (e.g. an open session). */
  navSeq: number;
  system: SystemStatus | null;
  interfaces: InterfaceInfo[];
  meta: Map<string, InterfaceInfo>;
  bonds: BondInfo[];
  selected: string[];
  hidden: string[];
  colorSlots: Record<string, number>;
  monitor: MonitorStatus;
  samples: MonitorSample[];
  latest: Map<string, IfaceSample>;
  /** chart follow mode; false while the user is zoomed into history */
  follow: boolean;
  test: TestView | null;
  markers: Marker[];
  recording: RecordingStatus;
  prefs: Prefs;
  config: IperfConfig;
  profiles: ServerProfile[];
  lastSaved: SessionSummary | null;
  toasts: Toast[];
  busy: Record<string, boolean>;

  init(): Promise<void>;
  setPage(p: Page): void;
  refreshInterfaces(): Promise<void>;
  refreshSystem(): Promise<void>;
  toggleSelected(name: string, on?: boolean): void;
  setSelected(names: string[]): void;
  toggleHidden(name: string): void;
  colorOf(name: string): string;
  startMonitor(): Promise<void>;
  stopMonitor(): Promise<void>;
  setPrefs(p: Partial<Prefs>): void;
  setConfig(c: Partial<IperfConfig>): void;
  startTest(opts?: { label?: string; notes?: string }): Promise<void>;
  stopTest(): Promise<void>;
  startRecording(label: string): Promise<void>;
  stopRecording(): Promise<void>;
  loadProfiles(): Promise<void>;
  saveProfile(name: string, id?: string): Promise<void>;
  deleteProfile(id: string): Promise<void>;
  applyProfile(p: ServerProfile): void;
  setFollow(f: boolean): void;
  toast(t: Omit<Toast, "id">): void;
  dismiss(id: number): void;
}

let toastSeq = 1;
let initStarted = false;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function persist(key: string, value: unknown) {
  // Debounced write to the backend settings table.
  const pending = ((persist as unknown as { q?: Record<string, unknown> }).q ??= {});
  pending[key] = value;
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    const q = { ...pending };
    for (const k of Object.keys(pending)) delete pending[k];
    for (const [k, v] of Object.entries(q)) api.settingSet(k, v).catch(() => {});
  }, 400);
}

function applyTheme(t: Theme) {
  document.documentElement.classList.toggle("dark", t === "dark");
  document.documentElement.style.colorScheme = t;
}

function assignSlots(names: string[], slots: Record<string, number>): Record<string, number> {
  // Colour follows the interface, never its position in the list. A new
  // interface takes the lowest free slot and keeps it while selected.
  const next = { ...slots };
  for (const n of names) {
    if (next[n] != null) continue;
    const used = new Set(names.filter((x) => next[x] != null).map((x) => next[x]));
    let s = 0;
    while (used.has(s) && s < SERIES_SLOTS - 1) s++;
    next[n] = s;
  }
  return next;
}

export const useApp = create<State>((set, get) => ({
  ready: false,
  mock: false,
  page: "dashboard",
  navSeq: 0,
  system: null,
  interfaces: [],
  meta: new Map(),
  bonds: [],
  selected: [],
  hidden: [],
  colorSlots: {},
  monitor: { running: false, interfaces: [], intervalMs: 1000, startedAt: null, buffered: 0 },
  samples: [],
  latest: new Map(),
  follow: true,
  test: null,
  markers: [],
  recording: { active: false, id: null, label: null, startedAt: null, samples: 0, autoStop: false },
  prefs: DEFAULT_PREFS,
  config: DEFAULT_CONFIG,
  profiles: [],
  lastSaved: null,
  toasts: [],
  busy: {},

  async init() {
    // Guard against double invocation (React StrictMode) registering listeners twice.
    if (initStarted) return;
    initStarted = true;
    const b = await backend();
    set({ mock: b.mock });

    // Settings first so theme and selection apply before the first paint of data.
    try {
      const s = await api.settingsGet();
      const prefs = { ...DEFAULT_PREFS, ...((s.prefs as Partial<Prefs>) ?? {}) };
      const config = { ...DEFAULT_CONFIG, ...((s.config as Partial<IperfConfig>) ?? {}) };
      const selected = Array.isArray(s.selected) ? (s.selected as string[]) : [];
      set({ prefs, config, selected, colorSlots: assignSlots(selected, (s.colorSlots as Record<string, number>) ?? {}) });
    } catch {
      /* first run */
    }
    applyTheme(get().prefs.theme);

    await on<MonitorSample>(EVENTS.sample, (s) => {
      const samples = get().samples;
      const next = samples.length >= MAX_SAMPLES ? samples.slice(samples.length - MAX_SAMPLES + 1) : samples.slice();
      next.push(s);
      set({ samples: next, latest: new Map(s.ifaces.map((i) => [i.name, i])) });
    });
    await on<MonitorStatus>(EVENTS.monitorState, (m) => set({ monitor: m }));
    await on<IperfEvent>(EVENTS.iperf, (e) => handleIperf(e, set, get));
    await on<InterfaceInfo[]>(EVENTS.interfaces, (list) => {
      setInterfaces(list, set, get);
      api.listBonds().then((bonds) => set({ bonds })).catch(() => {});
    });
    await on<RecordingStatus>(EVENTS.recording, (r) => set({ recording: r }));
    await on<SessionSummary>(EVENTS.sessionSaved, (s) => {
      set({ lastSaved: s });
      get().toast({ kind: "success", title: "Session saved", body: s.label });
    });

    await Promise.all([get().refreshInterfaces(), get().refreshSystem(), get().loadProfiles()]);
    // Re-attach to backend state (e.g. after a webview reload).
    try {
      const [monitor, buf, rec, active] = await Promise.all([api.monitorStatus(), api.monitorBuffer(), api.recordingStatus(), api.testStatus()]);
      set({ monitor, samples: buf.slice(-MAX_SAMPLES), recording: rec });
      if (active) {
        set({
          test: {
            testId: active.testId, config: active.config, command: [], version: "", streaming: true, status: active.stopping ? "stopping" : "running",
            tStarted: active.tStarted, tConnected: null, tFinished: null, info: null, intervals: [], end: null, error: null, log: [],
          },
        });
      }
    } catch {
      /* ignore */
    }
    set({ ready: true });
  },

  setPage(page) {
    set({ page, navSeq: get().navSeq + 1 });
  },

  async refreshInterfaces() {
    try {
      const [list, bonds] = await Promise.all([api.listInterfaces(), api.listBonds()]);
      setInterfaces(list, set, get);
      set({ bonds });
    } catch (e) {
      get().toast({ kind: "error", title: "Interface discovery failed", body: errorMessage(e) });
    }
  },

  async refreshSystem() {
    try {
      set({ system: await api.systemStatus() });
    } catch (e) {
      get().toast({ kind: "error", title: "System check failed", body: errorMessage(e) });
    }
  },

  toggleSelected(name, onFlag) {
    const sel = get().selected;
    const has = sel.includes(name);
    const want = onFlag ?? !has;
    if (want === has) return;
    get().setSelected(want ? [...sel, name] : sel.filter((n) => n !== name));
  },

  setSelected(names) {
    const colorSlots = assignSlots(names, Object.fromEntries(Object.entries(get().colorSlots).filter(([k]) => names.includes(k))));
    set({ selected: names, colorSlots, hidden: get().hidden.filter((h) => names.includes(h)) });
    persist("selected", names);
    persist("colorSlots", colorSlots);
    if (get().monitor.running) {
      if (names.length) api.monitorSetInterfaces(names).catch((e) => get().toast({ kind: "error", title: "Could not update monitoring", body: errorMessage(e) }));
    }
  },

  toggleHidden(name) {
    const h = get().hidden;
    set({ hidden: h.includes(name) ? h.filter((x) => x !== name) : [...h, name] });
  },

  colorOf(name) {
    const slot = get().colorSlots[name] ?? 0;
    return `var(--series-${(slot % SERIES_SLOTS) + 1})`;
  },

  async startMonitor() {
    const { selected, prefs } = get();
    if (!selected.length) {
      get().toast({ kind: "info", title: "Select interfaces first", body: "Choose one or more interfaces to monitor." });
      return;
    }
    set({ busy: { ...get().busy, monitor: true } });
    try {
      set({ monitor: await api.monitorStart(selected, prefs.intervalMs), follow: true });
    } catch (e) {
      get().toast({ kind: "error", title: "Could not start monitoring", body: errorMessage(e) });
    } finally {
      set({ busy: { ...get().busy, monitor: false } });
    }
  },

  async stopMonitor() {
    try {
      set({ monitor: await api.monitorStop() });
    } catch (e) {
      get().toast({ kind: "error", title: "Could not stop monitoring", body: errorMessage(e) });
    }
  },

  setPrefs(p) {
    const prefs = { ...get().prefs, ...p };
    set({ prefs });
    if (p.theme) applyTheme(p.theme);
    if (p.intervalMs && get().monitor.running) api.monitorSetInterval(p.intervalMs).catch(() => {});
    persist("prefs", prefs);
  },

  setConfig(c) {
    const config = { ...get().config, ...c };
    set({ config });
    persist("config", config);
  },

  async startTest(opts) {
    const { config, selected, prefs } = get();
    if (!config.host.trim()) {
      get().toast({ kind: "error", title: "Server required", body: "Enter the iPerf3 server address." });
      return;
    }
    set({ busy: { ...get().busy, test: true } });
    try {
      const clean: IperfConfig = {
        ...config,
        host: config.host.trim(),
        bitrate: config.bitrate?.trim() || null,
        bindAddress: config.bindAddress?.trim() || null,
        bindDevice: config.bindDevice?.trim() || null,
        omitS: config.omitS || null,
      };
      const res = await api.testStart({ config: clean, interfaces: selected, intervalMs: prefs.intervalMs, record: prefs.recordTests, label: opts?.label, notes: opts?.notes });
      set({ monitor: res.monitor, follow: true });
    } catch (e) {
      get().toast({ kind: "error", title: "Test not started", body: errorMessage(e) });
    } finally {
      set({ busy: { ...get().busy, test: false } });
    }
  },

  async stopTest() {
    const t = get().test;
    if (t && (t.status === "running" || t.status === "starting")) set({ test: { ...t, status: "stopping" } });
    await api.testStop().catch(() => {});
  },

  async startRecording(label) {
    try {
      set({ recording: await api.recordingStart(label) });
    } catch (e) {
      get().toast({ kind: "error", title: "Recording not started", body: errorMessage(e) });
    }
  },

  async stopRecording() {
    try {
      await api.recordingStop();
      set({ recording: await api.recordingStatus() });
    } catch (e) {
      get().toast({ kind: "error", title: "Could not save recording", body: errorMessage(e) });
    }
  },

  async loadProfiles() {
    try {
      set({ profiles: await api.profilesList() });
    } catch {
      /* ignore */
    }
  },

  async saveProfile(name, id) {
    const c = get().config;
    try {
      await api.profileSave({
        id: id ?? "",
        name,
        updatedAt: 0,
        config: { ...c, host: c.host.trim(), bitrate: c.bitrate || null, bindAddress: c.bindAddress || null, bindDevice: c.bindDevice || null, omitS: c.omitS || null },
      });
      await get().loadProfiles();
      get().toast({ kind: "success", title: "Profile saved", body: name });
    } catch (e) {
      get().toast({ kind: "error", title: "Profile not saved", body: errorMessage(e) });
    }
  },

  async deleteProfile(id) {
    await api.profileDelete(id).catch(() => {});
    await get().loadProfiles();
  },

  applyProfile(p) {
    get().setConfig({ ...DEFAULT_CONFIG, ...p.config, bitrate: p.config.bitrate ?? "", bindAddress: p.config.bindAddress ?? "", bindDevice: p.config.bindDevice ?? "", omitS: p.config.omitS ?? 0 });
  },

  setFollow(follow) {
    set({ follow });
  },

  toast(t) {
    const id = toastSeq++;
    set({ toasts: [...get().toasts.slice(-3), { ...t, id }] });
    setTimeout(() => get().dismiss(id), t.kind === "error" ? 8000 : 4000);
  },

  dismiss(id) {
    set({ toasts: get().toasts.filter((t) => t.id !== id) });
  },
}));

type Set = (p: Partial<State>) => void;
type Get = () => State;

function setInterfaces(list: InterfaceInfo[], set: Set, get: Get) {
  const meta = new Map(list.map((i) => [i.name, i]));
  set({ interfaces: list, meta });
  // Interfaces that disappeared stay selected (they may come back, e.g. a USB
  // NIC being replugged); the UI shows them as missing.
  if (!get().selected.length && list.length) {
    // First run: preselect physical members of the first bond, else physical NICs that are up.
    const bond = list.find((i) => i.kind === "bond" && i.bond_members.length);
    const pick = bond ? bond.bond_members.filter((m) => meta.has(m)) : list.filter((i) => i.is_physical && i.oper_state === "up").map((i) => i.name).slice(0, 4);
    if (pick.length) get().setSelected(pick);
  }
}

function handleIperf(e: IperfEvent, set: Set, get: Get) {
  const cur = get().test;
  switch (e.type) {
    case "started": {
      set({
        test: {
          testId: e.testId, config: e.config, command: e.command, version: e.version, streaming: e.streaming, status: "starting",
          tStarted: e.t, tConnected: null, tFinished: null, info: null, intervals: [], end: null, error: null, log: [],
        },
        markers: [...get().markers.slice(-10), { t: e.t, kind: "test_start", label: "Test start" }],
      });
      break;
    }
    case "connected":
      if (cur?.testId === e.testId) set({ test: { ...cur, status: cur.status === "stopping" ? "stopping" : "running", tConnected: e.t, info: e.info } });
      break;
    case "interval":
      if (cur?.testId === e.testId) {
        set({ test: { ...cur, status: cur.status === "starting" ? "running" : cur.status, intervals: [...cur.intervals, { tStart: e.tStart, tEnd: e.tEnd, report: e.report }] } });
      }
      break;
    case "log":
      if (cur?.testId === e.testId) set({ test: { ...cur, log: [...cur.log.slice(-199), { t: e.t, level: e.level, message: e.message }] } });
      break;
    case "finished": {
      if (cur?.testId === e.testId) set({ test: { ...cur, status: e.outcome, tFinished: e.t, end: e.end, error: e.error } });
      set({ markers: [...get().markers.slice(-10), { t: e.t, kind: "test_end", label: `Test ${e.outcome}` }] });
      if (e.outcome === "failed" && e.error) get().toast({ kind: "error", title: "iPerf3 test failed", body: e.error.message });
      break;
    }
  }
}

export function isTestActive(t: TestView | null): boolean {
  return !!t && (t.status === "starting" || t.status === "running" || t.status === "stopping");
}
