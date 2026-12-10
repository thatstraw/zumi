/**
 * DEVELOPMENT-ONLY mock backend.
 *
 * Lets the UI be developed in a plain browser (`npm run dev:mock`) without
 * Tauri or network traffic. It is imported only when
 * `import.meta.env.DEV && VITE_ZUMI_MOCK === "1"`, so it never ships in a
 * production build. All data produced here is synthetic and clearly labelled
 * "MOCK" in the UI.
 */
import type { Backend } from "./api";
import type {
  BondInfo, IfaceSample, InterfaceInfo, IperfConfig, IperfEvent, MonitorSample, MonitorStatus, RecordingStatus,
  ServerProfile, SessionData, SessionSummary, SystemStatus,
} from "./types";

type Cb = (p: unknown) => void;

function iface(name: string, extra: Partial<InterfaceInfo>): InterfaceInfo {
  return {
    name, ifindex: 1, oper_state: "up", carrier: true, kind: "ethernet", is_physical: true, mac: "02:00:00:00:00:01",
    ipv4: [], ipv6: [], speed_mbps: 1000, duplex: "full", mtu: 1500, driver: "mock", master: null, is_bond_member: false,
    bond_members: [], bridge_ports: [], ...extra,
  };
}

const IFACES: InterfaceInfo[] = [
  iface("bond0", { ifindex: 10, kind: "bond", is_physical: false, ipv4: ["10.20.40.5/24"], speed_mbps: 2000, driver: null, bond_members: ["eth-a", "eth-b"] }),
  iface("eth-a", { ifindex: 2, master: "bond0", is_bond_member: true, driver: "mock-pci" }),
  iface("eth-b", { ifindex: 3, master: "bond0", is_bond_member: true, driver: "mock-usb" }),
  iface("wlan-x", { ifindex: 4, kind: "wireless", speed_mbps: null, duplex: null, ipv4: ["192.168.1.30/24"] }),
  iface("br-lab", { ifindex: 5, kind: "bridge", is_physical: false, speed_mbps: null, bridge_ports: ["tap-1"] }),
  iface("tap-1", { ifindex: 6, kind: "tap", is_physical: false, master: "br-lab", speed_mbps: 10 }),
  iface("lo", { ifindex: 1, kind: "loopback", is_physical: false, oper_state: "unknown", ipv4: ["127.0.0.1/8"], speed_mbps: null, mac: "00:00:00:00:00:00" }),
];

const BOND: BondInfo = {
  name: "bond0", driver_version: "mock", mode: "IEEE 802.3ad Dynamic link aggregation", xmit_hash_policy: "layer3+4 (1)",
  mii_status: "up", mii_polling_ms: 100, up_delay_ms: 0, down_delay_ms: 0, currently_active_slave: null, lacp_active: "on",
  lacp_rate: "fast", min_links: "0", ad_select: "stable", active_aggregator_id: "1", active_aggregator: [], lacp_info: [],
  general: [], limited_detail: true, source: "MOCK",
  members: ["eth-a", "eth-b"].map((n) => ({
    name: n, mii_status: "up", speed: "1000 Mbps", duplex: "full", link_failure_count: 0, permanent_hw_addr: "02:00:00:00:00:0" + n.slice(-1),
    aggregator_id: "1", actor_churn_state: "none", partner_churn_state: "none", state: null, details: [],
  })),
};

export function createMockBackend(): Backend {
  const listeners = new Map<string, Set<Cb>>();
  const emit = (e: string, p: unknown) => listeners.get(e)?.forEach((cb) => cb(p));
  let monitor: MonitorStatus = { running: false, interfaces: [], intervalMs: 1000, startedAt: null, buffered: 0 };
  let timer: ReturnType<typeof setInterval> | null = null;
  let seq = 0;
  const buffer: MonitorSample[] = [];
  let test: { id: string; cfg: IperfConfig; t0: number } | null = null;
  let recording: RecordingStatus = { active: false, id: null, label: null, startedAt: null, samples: 0, autoStop: false };
  const sessions: SessionData[] = [];
  const profiles: ServerProfile[] = [];
  const settings: Record<string, unknown> = {};

  const testLoad = () => {
    if (!test) return 0;
    const el = (Date.now() - test.t0) / 1000;
    if (el < 0.5 || el > test.cfg.durationS) return 0;
    return Math.min(1, el / 1.5) * (test.cfg.protocol === "udp" ? 0.4 : 0.94);
  };

  const tick = () => {
    const load = testLoad();
    const t = Date.now();
    const ifaces: IfaceSample[] = monitor.interfaces.map((name) => {
      const info = IFACES.find((i) => i.name === name);
      const jitter = () => 0.9 + Math.random() * 0.2;
      let tx = 2e5 * Math.random();
      let rx = 4e5 * Math.random();
      // Synthetic distribution: hashing pins 3 of 4 flows on eth-a.
      if (name === "eth-a") tx += load * 0.75 * 1e9 * jitter();
      if (name === "eth-b") tx += load * 0.25 * 1e9 * jitter();
      if (name === "bond0") tx += load * 1e9 * jitter();
      if (name === "wlan-x") rx += 3e6 * Math.random();
      if (name.startsWith("eth") || name === "bond0") rx += load * 0.02 * 1e9;
      const sp = info?.speed_mbps ?? null;
      return {
        name, present: !!info, operState: info?.oper_state ?? null, speedMbps: sp, rxBps: rx, txBps: tx, rxPps: rx / 12000, txPps: tx / 12000,
        rxUtil: sp ? (rx / (sp * 1e6)) * 100 : null, txUtil: sp ? (tx / (sp * 1e6)) * 100 : null,
        rxErrors: 0, txErrors: 0, rxDropped: Math.random() < 0.02 ? 1 : 0, txDropped: 0, counters: null, reset: false,
      };
    });
    const s: MonitorSample = { t, elapsedS: monitor.intervalMs / 1000, seq: seq++, ifaces };
    buffer.push(s);
    if (buffer.length > 3600) buffer.shift();
    if (recording.active) recording = { ...recording, samples: recording.samples + 1 };
    emit("monitor://sample", s);
  };

  const startMonitor = (ifs: string[], ms?: number) => {
    monitor = { ...monitor, running: true, interfaces: ifs, intervalMs: ms ?? monitor.intervalMs, startedAt: monitor.startedAt ?? Date.now() };
    if (timer) clearInterval(timer);
    timer = setInterval(tick, monitor.intervalMs);
    emit("monitor://state", monitor);
    return monitor;
  };

  const runTest = (cfg: IperfConfig) => {
    const id = crypto.randomUUID();
    test = { id, cfg, t0: Date.now() };
    const ev = (e: IperfEvent) => emit("iperf://event", e);
    ev({ type: "started", testId: id, t: Date.now(), command: ["iperf3", "--client", cfg.host, "(mock)"], config: cfg, version: "MOCK", streaming: true });
    let n = 0;
    const iv = setInterval(() => {
      n++;
      if (!test || test.id !== id) return clearInterval(iv);
      if (n === 1) {
        ev({ type: "connected", testId: id, t: Date.now(), info: { version: "mock", systemInfo: null, remoteHost: cfg.host, remotePort: cfg.port, protocol: cfg.protocol.toUpperCase(), numStreams: cfg.parallel, duration: cfg.durationS, reverse: cfg.direction === "download", bidir: cfg.direction === "bidir", blksize: 131072, tcpMssDefault: 1448, timestampMs: Date.now(), connected: [] } });
      }
      const bps = testLoad() * 1e9 * (0.97 + Math.random() * 0.03);
      const streams = Array.from({ length: cfg.parallel }, (_, i) => ({ socket: 5 + i, bps: bps / cfg.parallel, bytes: bps / 8 / cfg.parallel, retransmits: Math.random() < 0.3 ? 1 : 0, rttUs: 400, sndCwnd: 300000, jitterMs: null, lostPackets: null, packets: null, sender: true }));
      const t = Date.now();
      ev({ type: "interval", testId: id, tStart: t - 1000, tEnd: t, report: { sum: { start: n - 1, end: n, seconds: 1, bytes: bps / 8, bps, retransmits: streams.reduce((a, s) => a + (s.retransmits ?? 0), 0), jitterMs: null, lostPackets: null, packets: null, lostPercent: null, sender: true }, reverse: null, omitted: false, streams } });
      if (n >= cfg.durationS) {
        clearInterval(iv);
        test = null;
        const sum = { start: 0, end: n, seconds: n, bytes: 0, bps: 0.93e9, retransmits: 12, jitterMs: null, lostPackets: null, packets: null, lostPercent: null, sender: true };
        ev({ type: "finished", testId: id, t: Date.now(), tStarted: t - n * 1000, outcome: "completed", end: { sumSent: sum, sumReceived: { ...sum, bps: 0.928e9 }, sum: null, sumSentReverse: null, sumReceivedReverse: null, cpu: { hostTotal: 12.5, remoteTotal: 30.1 }, senderCongestion: "cubic", receiverCongestion: "cubic", streams: [] }, error: null, exitCode: 0 });
        if (recording.active && recording.autoStop) setTimeout(() => finishRecording(), 2000);
      }
    }, 1000);
    return id;
  };

  const finishRecording = (): SessionSummary | null => {
    if (!recording.active) return null;
    const startedAt = recording.startedAt!;
    const samples = buffer.filter((s) => s.t >= startedAt);
    const data: SessionData = {
      formatVersion: 1, appVersion: "mock", id: recording.id!, label: recording.label!, notes: "", hostname: "mock", kernel: null,
      startedAt, endedAt: Date.now(), intervalMs: monitor.intervalMs, interfaces: monitor.interfaces,
      interfaceMeta: IFACES.filter((i) => monitor.interfaces.includes(i.name)), bonds: [BOND], samples, iperf: null, markers: [], truncated: false,
    };
    sessions.unshift(data);
    recording = { active: false, id: null, label: null, startedAt: null, samples: 0, autoStop: false };
    emit("recording://state", recording);
    const sum = summary(data);
    emit("session://saved", sum);
    return sum;
  };

  const summary = (d: SessionData): SessionSummary => ({
    id: d.id, label: d.label, notes: d.notes, startedAt: d.startedAt, endedAt: d.endedAt, interfaces: d.interfaces, sampleCount: d.samples.length,
    iperfHost: null, protocol: null, direction: null, parallel: null, outcome: null, iperfBps: null, hashPolicies: ["bond0: layer3+4 (1)"],
  });

  const handlers: Record<string, (a: Record<string, any>) => unknown> = {
    system_status: (): SystemStatus => ({
      appVersion: "0.1.0-mock", hostname: "mock-host", kernel: "mock", distro: "MOCK BACKEND (development only)", distroId: "fedora", uid: 1000,
      iperf3: { path: "/usr/bin/iperf3", version: "MOCK", jsonStream: true, bidir: true, bindDev: true, connectTimeout: true },
      dependencies: [{ name: "iperf3", found: true, version: "MOCK", detail: "mock backend", installHint: null }], notes: ["Mock backend: all data is synthetic."],
    }),
    list_interfaces: () => IFACES,
    list_bonds: () => [BOND],
    monitor_start: (a) => startMonitor(a.interfaces, a.intervalMs),
    monitor_stop: () => {
      if (timer) clearInterval(timer);
      timer = null;
      monitor = { ...monitor, running: false, startedAt: null };
      emit("monitor://state", monitor);
      return monitor;
    },
    monitor_set_interfaces: (a) => {
      monitor = { ...monitor, interfaces: a.interfaces };
      emit("monitor://state", monitor);
      return monitor;
    },
    monitor_set_interval: (a) => (monitor.running ? startMonitor(monitor.interfaces, a.intervalMs) : (monitor = { ...monitor, intervalMs: a.intervalMs })),
    monitor_status: () => monitor,
    monitor_buffer: () => buffer,
    test_start: (a) => {
      if (test) throw { kind: "busy", message: "An iPerf3 test is already running." };
      if (a.req.interfaces.length) startMonitor(a.req.interfaces, a.req.intervalMs);
      let sessionId: string | null = null;
      if (a.req.record && !recording.active) {
        sessionId = crypto.randomUUID();
        recording = { active: true, id: sessionId, label: a.req.label || `${a.req.config.protocol.toUpperCase()} → ${a.req.config.host}`, startedAt: Date.now(), samples: 0, autoStop: true };
        emit("recording://state", recording);
      }
      return { testId: runTest(a.req.config), sessionId, monitor };
    },
    test_stop: () => {
      if (!test) return false;
      const id = test.id;
      test = null;
      emit("iperf://event", { type: "finished", testId: id, t: Date.now(), tStarted: Date.now(), outcome: "stopped", end: null, error: null, exitCode: 0 });
      if (recording.autoStop) setTimeout(() => finishRecording(), 1500);
      return true;
    },
    test_status: () => (test ? { testId: test.id, tStarted: test.t0, config: test.cfg, stopping: false } : null),
    recording_start: (a) => {
      recording = { active: true, id: crypto.randomUUID(), label: a.label, startedAt: Date.now(), samples: 0, autoStop: false };
      emit("recording://state", recording);
      return recording;
    },
    recording_stop: () => finishRecording(),
    recording_status: () => recording,
    recording_marker: () => undefined,
    sessions_list: () => sessions.map(summary),
    session_get: (a) => {
      const s = sessions.find((x) => x.id === a.id);
      if (!s) throw { kind: "not_found", message: "Session not found" };
      return s;
    },
    session_update: (a) => {
      const s = sessions.find((x) => x.id === a.id);
      if (s) Object.assign(s, { label: a.label, notes: a.notes });
    },
    session_delete: (a) => {
      const i = sessions.findIndex((x) => x.id === a.id);
      if (i >= 0) sessions.splice(i, 1);
    },
    session_import: () => null,
    profiles_list: () => profiles,
    profile_save: (a) => {
      const p = { ...a.profile, id: a.profile.id || crypto.randomUUID(), updatedAt: Date.now() };
      const i = profiles.findIndex((x) => x.id === p.id);
      if (i >= 0) profiles[i] = p;
      else profiles.push(p);
      return p;
    },
    profile_delete: (a) => {
      const i = profiles.findIndex((x) => x.id === a.id);
      if (i >= 0) profiles.splice(i, 1);
    },
    settings_get: () => settings,
    setting_set: (a) => {
      settings[a.key] = a.value;
    },
    export_session: () => null,
    export_live_csv: () => null,
    save_chart: () => null,
  };

  // Seed ~90 s of synthetic history, including a finished 4-stream test, so
  // the UI has something to render immediately during development.
  {
    const now = Date.now();
    monitor = { running: true, interfaces: ["eth-a", "eth-b"], intervalMs: 1000, startedAt: now - 90_000, buffered: 0 };
    const realNow = Date.now;
    for (let k = 90; k >= 1; k--) {
      const t = now - k * 1000;
      Date.now = () => t;
      if (k === 70) test = { id: "seed", cfg: { host: "10.20.40.1", port: 5201, protocol: "tcp", durationS: 40, parallel: 4, direction: "upload", intervalS: 1 }, t0: t };
      if (k === 29) test = null;
      tick();
    }
    Date.now = realNow;
    timer = setInterval(tick, 1000);
  }

  return {
    mock: true,
    async invoke<T>(cmd: string, args: Record<string, unknown> = {}) {
      const h = handlers[cmd];
      if (!h) throw { kind: "internal", message: `mock: unknown command ${cmd}` };
      return h(args as Record<string, any>) as T;
    },
    async listen<T>(event: string, cb: (p: T) => void) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(cb as Cb);
      return () => listeners.get(event)?.delete(cb as Cb);
    },
  };
}
