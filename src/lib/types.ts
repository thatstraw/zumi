/**
 * TypeScript mirrors of the Rust types exchanged over Tauri IPC.
 * Keep in sync with src-tauri/src (serde field names noted where they differ).
 */

export type InterfaceKind =
  | "loopback" | "ethernet" | "wireless" | "bond" | "bridge" | "vlan" | "tun" | "tap" | "veth" | "virtual";

/** net::discovery::InterfaceInfo (snake_case fields) */
export interface InterfaceInfo {
  name: string;
  ifindex: number | null;
  oper_state: string;
  carrier: boolean | null;
  kind: InterfaceKind;
  is_physical: boolean;
  mac: string | null;
  ipv4: string[];
  ipv6: string[];
  speed_mbps: number | null;
  duplex: string | null;
  mtu: number | null;
  driver: string | null;
  master: string | null;
  is_bond_member: boolean;
  bond_members: string[];
  bridge_ports: string[];
}

export interface KeyValue { key: string; value: string }

/** net::bonding::BondMember (snake_case) */
export interface BondMember {
  name: string;
  mii_status: string | null;
  speed: string | null;
  duplex: string | null;
  link_failure_count: number | null;
  permanent_hw_addr: string | null;
  aggregator_id: string | null;
  actor_churn_state: string | null;
  partner_churn_state: string | null;
  state: string | null;
  details: KeyValue[];
}

/** net::bonding::BondInfo (snake_case) */
export interface BondInfo {
  name: string;
  driver_version: string | null;
  mode: string | null;
  xmit_hash_policy: string | null;
  mii_status: string | null;
  mii_polling_ms: number | null;
  up_delay_ms: number | null;
  down_delay_ms: number | null;
  currently_active_slave: string | null;
  lacp_active: string | null;
  lacp_rate: string | null;
  min_links: string | null;
  ad_select: string | null;
  active_aggregator_id: string | null;
  active_aggregator: KeyValue[];
  lacp_info: KeyValue[];
  general: KeyValue[];
  members: BondMember[];
  limited_detail: boolean;
  source: string;
}

/** net::stats::Counters (snake_case) */
export interface Counters {
  rx_bytes: number; rx_packets: number; rx_errors: number; rx_dropped: number;
  tx_bytes: number; tx_packets: number; tx_errors: number; tx_dropped: number;
}

export interface IfaceSample {
  name: string;
  present: boolean;
  operState: string | null;
  speedMbps: number | null;
  rxBps: number | null;
  txBps: number | null;
  rxPps: number | null;
  txPps: number | null;
  rxUtil: number | null;
  txUtil: number | null;
  rxErrors: number | null;
  txErrors: number | null;
  rxDropped: number | null;
  txDropped: number | null;
  counters: Counters | null;
  reset: boolean;
}

export interface MonitorSample {
  /** shared timeline, Unix ms (monotonic-derived) */
  t: number;
  elapsedS: number;
  seq: number;
  ifaces: IfaceSample[];
}

export interface MonitorStatus {
  running: boolean;
  interfaces: string[];
  intervalMs: number;
  startedAt: number | null;
  buffered: number;
}

export type Protocol = "tcp" | "udp";
export type Direction = "upload" | "download" | "bidir";

export interface IperfConfig {
  host: string;
  port: number;
  protocol: Protocol;
  durationS: number;
  parallel: number;
  direction: Direction;
  bitrate?: string | null;
  bindAddress?: string | null;
  bindDevice?: string | null;
  intervalS: number;
  omitS?: number | null;
  connectTimeoutMs?: number | null;
}

export interface IperfCapabilities {
  path: string;
  version: string;
  jsonStream: boolean;
  bidir: boolean;
  bindDev: boolean;
  connectTimeout: boolean;
}

export interface SumReport {
  start: number; end: number; seconds: number; bytes: number; bps: number;
  retransmits: number | null; jitterMs: number | null; lostPackets: number | null;
  packets: number | null; lostPercent: number | null; sender: boolean | null;
}

export interface StreamSample {
  socket: number; bps: number; bytes: number; retransmits: number | null; rttUs: number | null;
  sndCwnd: number | null; jitterMs: number | null; lostPackets: number | null; packets: number | null; sender: boolean | null;
}

export interface IntervalReport { sum: SumReport; reverse: SumReport | null; omitted: boolean; streams: StreamSample[] }

export interface Connection { localHost: string; localPort: number; remoteHost: string; remotePort: number }

export interface StartInfo {
  version: string | null; systemInfo: string | null; remoteHost: string | null; remotePort: number | null;
  protocol: string | null; numStreams: number | null; duration: number | null; reverse: boolean; bidir: boolean;
  blksize: number | null; tcpMssDefault: number | null; timestampMs: number | null; connected: Connection[];
}

export interface EndStream { socket: number; sender: SumReport | null; receiver: SumReport | null; udp: SumReport | null }

export interface EndReport {
  sumSent: SumReport | null; sumReceived: SumReport | null; sum: SumReport | null;
  sumSentReverse: SumReport | null; sumReceivedReverse: SumReport | null;
  cpu: { hostTotal: number; remoteTotal: number } | null;
  senderCongestion: string | null; receiverCongestion: string | null; streams: EndStream[];
}

export type Outcome = "completed" | "stopped" | "failed";
export interface ErrorInfo { kind: string; message: string }

export type IperfEvent =
  | { type: "started"; testId: string; t: number; command: string[]; config: IperfConfig; version: string; streaming: boolean }
  | { type: "connected"; testId: string; t: number; info: StartInfo }
  | { type: "interval"; testId: string; tStart: number; tEnd: number; report: IntervalReport }
  | { type: "log"; testId: string; t: number; level: string; message: string }
  | { type: "finished"; testId: string; t: number; tStarted: number; outcome: Outcome; end: EndReport | null; error: ErrorInfo | null; exitCode: number | null };

export interface ActiveTestInfo { testId: string; tStarted: number; config: IperfConfig; stopping: boolean }

export interface TestStartResponse { testId: string; sessionId: string | null; monitor: MonitorStatus }

export interface RecordingStatus {
  active: boolean; id: string | null; label: string | null; startedAt: number | null; samples: number; autoStop: boolean;
}

export interface Marker { t: number; kind: string; label: string }
export interface RecordedInterval { tStart: number; tEnd: number; report: IntervalReport }

export interface IperfRecord {
  testId: string; config: IperfConfig; command: string[]; version: string; streaming: boolean;
  startInfo: StartInfo | null; intervals: RecordedInterval[]; outcome: Outcome | null; end: EndReport | null;
  error: ErrorInfo | null; tStarted: number; tFinished: number | null;
}

export interface SessionData {
  formatVersion: number; appVersion: string; id: string; label: string; notes: string;
  hostname: string | null; kernel: string | null; startedAt: number; endedAt: number | null; intervalMs: number;
  interfaces: string[]; interfaceMeta: InterfaceInfo[]; bonds: BondInfo[]; samples: MonitorSample[];
  iperf: IperfRecord | null; markers: Marker[]; truncated: boolean;
  /** bonding state re-read when the recording ended (absent in older sessions) */
  bondsAtEnd?: BondInfo[];
}

export interface SessionSummary {
  id: string; label: string; notes: string; startedAt: number; endedAt: number | null; interfaces: string[];
  sampleCount: number; iperfHost: string | null; protocol: string | null; direction: string | null;
  parallel: number | null; outcome: Outcome | null; iperfBps: number | null; hashPolicies: string[];
  hashPolicyChanged?: boolean;
}

export interface ServerProfile { id: string; name: string; config: IperfConfig; updatedAt: number }

export interface DependencyStatus { name: string; found: boolean; version: string | null; detail: string | null; installHint: string | null }

export interface SystemStatus {
  appVersion: string; hostname: string | null; kernel: string | null; distro: string | null; distroId: string | null;
  uid: number; iperf3: IperfCapabilities | null; dependencies: DependencyStatus[]; notes: string[];
}

export interface AppErrorPayload { kind: string; message: string }
