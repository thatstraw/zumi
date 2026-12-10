/**
 * Typed IPC surface. Every backend call goes through here.
 *
 * In production this always talks to the Rust backend. A mock backend
 * exists for UI development without generating traffic. It is loaded only
 * when Vite is in dev mode AND VITE_ZUMI_MOCK=1. Production builds replace
 * `import.meta.env.DEV` with `false` and the mock module is tree-shaken
 * away entirely.
 */
import type {
  ActiveTestInfo, AppErrorPayload, BondInfo, InterfaceInfo, IperfConfig, MonitorSample, MonitorStatus,
  RecordingStatus, ServerProfile, SessionData, SessionSummary, SystemStatus, TestStartResponse,
} from "./types";

export type Unlisten = () => void;

export interface Backend {
  invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  listen<T>(event: string, cb: (payload: T) => void): Promise<Unlisten>;
  readonly mock: boolean;
}

let backendPromise: Promise<Backend> | null = null;

function loadBackend(): Promise<Backend> {
  if (import.meta.env.DEV && import.meta.env.VITE_ZUMI_MOCK === "1") {
    return import("./mock").then((m) => m.createMockBackend());
  }
  return Promise.all([import("@tauri-apps/api/core"), import("@tauri-apps/api/event")]).then(([core, ev]) => ({
    mock: false,
    invoke: <T,>(cmd: string, args?: Record<string, unknown>) => core.invoke<T>(cmd, args),
    listen: async <T,>(event: string, cb: (p: T) => void) => {
      const un = await ev.listen<T>(event, (e) => cb(e.payload));
      return un;
    },
  }));
}

export function backend(): Promise<Backend> {
  if (!backendPromise) backendPromise = loadBackend();
  return backendPromise;
}

export class ApiError extends Error {
  kind: string;
  constructor(p: AppErrorPayload | string) {
    const payload = typeof p === "string" ? { kind: "internal", message: p } : p;
    super(payload.message);
    this.kind = payload.kind;
  }
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const b = await backend();
  try {
    return await b.invoke<T>(cmd, args);
  } catch (e) {
    if (e && typeof e === "object" && "message" in e) throw new ApiError(e as AppErrorPayload);
    throw new ApiError(String(e));
  }
}

export const EVENTS = {
  sample: "monitor://sample",
  monitorState: "monitor://state",
  iperf: "iperf://event",
  interfaces: "interfaces://changed",
  recording: "recording://state",
  sessionSaved: "session://saved",
} as const;

export async function on<T>(event: string, cb: (p: T) => void): Promise<Unlisten> {
  return (await backend()).listen<T>(event, cb);
}

export type ConnectionProfile = { uuid: string; options: Record<string, string> | null; settings: Record<string, string> };

export const api = {
  systemStatus: () => call<SystemStatus>("system_status"),
  listInterfaces: () => call<InterfaceInfo[]>("list_interfaces"),
  listBonds: () => call<BondInfo[]>("list_bonds"),
  getConnectionProfile: (ifname: string) => call<ConnectionProfile>("get_connection_profile", { ifname }),
  applyConnectionProfile: (ifname: string, original: ConnectionProfile, settings: ConnectionProfile["settings"], options: ConnectionProfile["options"]) =>
    call<void>("apply_connection_profile", { ifname, original, settings, options }),

  monitorStart: (interfaces: string[], intervalMs?: number) => call<MonitorStatus>("monitor_start", { interfaces, intervalMs }),
  monitorStop: () => call<MonitorStatus>("monitor_stop"),
  monitorSetInterfaces: (interfaces: string[]) => call<MonitorStatus>("monitor_set_interfaces", { interfaces }),
  monitorSetInterval: (intervalMs: number) => call<MonitorStatus>("monitor_set_interval", { intervalMs }),
  monitorStatus: () => call<MonitorStatus>("monitor_status"),
  monitorBuffer: (since?: number) => call<MonitorSample[]>("monitor_buffer", { since }),

  testStart: (req: { config: IperfConfig; interfaces: string[]; intervalMs?: number; record: boolean; label?: string; notes?: string }) =>
    call<TestStartResponse>("test_start", { req }),
  testStop: () => call<boolean>("test_stop"),
  testStatus: () => call<ActiveTestInfo | null>("test_status"),

  recordingStart: (label: string, notes?: string) => call<RecordingStatus>("recording_start", { label, notes }),
  recordingStop: () => call<SessionSummary | null>("recording_stop"),
  recordingStatus: () => call<RecordingStatus>("recording_status"),
  recordingMarker: (label: string) => call<void>("recording_marker", { label }),

  sessionsList: () => call<SessionSummary[]>("sessions_list"),
  sessionGet: (id: string) => call<SessionData>("session_get", { id }),
  sessionUpdate: (id: string, label: string, notes: string) => call<void>("session_update", { id, label, notes }),
  sessionDelete: (id: string) => call<void>("session_delete", { id }),
  sessionImport: () => call<SessionSummary | null>("session_import"),

  profilesList: () => call<ServerProfile[]>("profiles_list"),
  profileSave: (profile: ServerProfile) => call<ServerProfile>("profile_save", { profile }),
  profileDelete: (id: string) => call<void>("profile_delete", { id }),

  settingsGet: () => call<Record<string, unknown>>("settings_get"),
  settingSet: (key: string, value: unknown) => call<void>("setting_set", { key, value }),

  exportSession: (id: string, format: "json" | "csv" | "iperf_csv") => call<string | null>("export_session", { id, format }),
  exportLiveCsv: () => call<string | null>("export_live_csv"),
  saveChart: (defaultName: string, format: "png" | "svg", data: string) => call<string | null>("save_chart", { defaultName, format, data }),
};

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}
