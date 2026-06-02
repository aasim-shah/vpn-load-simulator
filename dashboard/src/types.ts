export interface Snapshot {
  timestamp: string;
  rawTimestamp: number;
  cpu: number;
  memUsed: number;
  memTotal: number;
  memPercent: number;
  loadAvg: number;
  wg: { peers: number; active: number; rxBytes: number; txBytes: number; handshakes: number; rxMbps: number; txMbps: number };
  awg: { peers: number; active: number; rxBytes: number; txBytes: number; handshakes: number; rxMbps: number; txMbps: number };
  eth0: { rxBytes: number; txBytes: number; rxMbps: number; txMbps: number };
  packetDrops: number;
  totalPeers: number;
}

export interface LatencyEntry {
  minMs: number;
  avgMs: number;
  maxMs: number;
  jitterMs: number;
  lossPercent: number;
  sampledPeers: number;
}

export interface WaveLatencyEntry {
  waveNum: number;
  totalPeers: number;
  wg: LatencyEntry | null;
  awg: LatencyEntry | null;
}

export interface GradingBreakdown {
  bandwidth: { points: number; max: number; label: string };
  peers: { points: number; max: number; label: string };
  latency: { points: number; max: number; label: string };
  stability: { points: number; max: number; label: string };
}

export interface GamingSuitability {
  suitable: boolean | 'marginal' | null;
  tier: string;
  label: string;
}

export interface Grading {
  score: number;
  grade: 'A' | 'B' | 'C' | 'D' | 'F';
  goNoGo: 'GO' | 'CONDITIONAL' | 'NO-GO';
  breakdown: GradingBreakdown;
  gamingSuitability: GamingSuitability | null;
}

export interface SpeedProbe {
  downloadMbps: number;
  uploadMbps: number;
  pingMs: number;
  nicSpeedMbps: number;
}

export interface HardLimits {
  cpuCeilingPeers: number | null;
  bandwidthCeilingMbps: number;
  rawBandwidthMbps: number;
  nicSpeedMbps: number;
  bindingConstraint: 'CPU' | 'bandwidth';
  peakJitterMs: number | null;
  peakLatencyMs: number | null;
  peakLossPct: number;
}

export interface ProfileEstimate {
  key: string;
  label: string;
  mbpsPerUser: number;
  concurrencyRatio: number;
  concurrentCap: number;
  registeredCap: number;
  monthlyUsers: number | null;
  bottleneck: string;
  suitable: boolean | null;
  suitabilityNote: string | null;
}

export interface CapacityEstimate {
  bandwidthCeilingMbps: number;
  cpuCapPeers: number | null;
  monthlyCapGb: number | null;
  profiles: ProfileEstimate[];
  wg: string;
  combined: string;
}

export interface ReportSummary {
  testDuration: string;
  peers: { wg: number; awg: number; total: number };
  maxStablePeers: number;
  peakCPU: number;
  avgCPU: number;
  peakMemPercent: number;
  wg: { peakThroughputMbps: number; avgThroughputMbps: number; mbpsPerPeer: number; peakPeers: number };
  awg: { peakThroughputMbps: number; avgThroughputMbps: number; mbpsPerPeer: number; peakPeers: number; overheadVsWG: number | null };
  eth0PeakMbps: number;
  packetDropsOccurred: boolean;
  firstDropAt: string | null;
  degradation: { degradedAt: string; peerCountAtDegradation: number; cause: string } | null;
  speedProbe: SpeedProbe | null;
  baselineLatency: LatencyEntry | null;
  latencyUnderLoad: LatencyEntry | null;
  waveLatencyLog: WaveLatencyEntry[];
  grading: Grading;
  hardLimits: HardLimits;
  capacityEstimate: CapacityEstimate;
  recommendation: string;
}

export interface ServerHardware {
  cpuCores: number;
  cpuModel: string;
  cpuFreqGhz: number | null;
  cryptoAes256Mbps: number | null;
  cryptoChacha20Mbps: number | null;
  perPeerMemEstimateMb: number;
  ram: { totalMb: number; usedMb: number; freeMb: number; availableMb: number; usedPercent: number };
  disk: { totalGb: number; freeGb: number; usedPercent: number };
}

export interface ServerInfo {
  ip: string;
  hostname: string;
  os: string;
  kernel: string;
  uptimeSecs: number;
  uptimeHuman: string;
  loadAvg: { '1m': number; '5m': number; '15m': number };
}

export interface ServerNetwork {
  mtu: number;
  nicSpeedMbps: number;
  downloadMbps: number;
  uploadMbps: number;
  effectiveMbps: number;
  bandwidthCeilingMbps: number;
}

export interface VpnStatus {
  wireguard: { available: boolean; interfaces: string[]; currentPeers: number; listenPort: number };
  amneziawg: { available: boolean; interfaces: string[]; currentPeers: number; listenPort: number };
  openvpn: { available: boolean };
}

export interface CapacityBaseline {
  note: string;
  estMaxActivePeersByCpu: number;
  estMaxPeersByRam: number;
  estMaxActivePeersByBandwidth: number;
  estMaxRegisteredUsersByBandwidth: number;
  cryptoCapPeers: number | null;
  estSafeActivePeers: number;
  bindingConstraint: string;
}

export interface ServerProfile {
  capturedAt: string;
  server: ServerInfo;
  hardware: ServerHardware;
  network: ServerNetwork;
  vpn: VpnStatus;
  capacityBaseline: CapacityBaseline;
}

export interface Report {
  serverProfile: ServerProfile | null;
  summary: ReportSummary;
  snapshots: Snapshot[];
  config: {
    target: { ip: string; wgInterface: string; awgInterface: string };
    test: Record<string, unknown>;
    peers: Record<string, unknown>;
    wave: Record<string, unknown>;
    traffic: Record<string, unknown>;
  };
}

export interface Evaluation {
  evaluatedAt: string;
  serverIp: string;
  grade: 'A' | 'B' | 'C' | 'D' | 'F';
  score: number;
  goNoGo: 'GO' | 'CONDITIONAL' | 'NO-GO';
  gradeBreakdown: GradingBreakdown;
  gamingSuitability: GamingSuitability | null;
  maxStablePeers: number;
  hardLimits: HardLimits;
  speedProbe: SpeedProbe;
  latency: { baseline: LatencyEntry | null; underLoad: LatencyEntry | null; waveHistory: WaveLatencyEntry[] };
  stability: { packetDropsOccurred: boolean; firstDropAt: string | null; degradation: unknown; discoverResult: unknown };
  capacityByProfile: ProfileEstimate[];
  hardware: {
    cpuCores: number; cpuModel: string; cpuFreqGhz: number | null;
    cryptoAes256Mbps: number | null; cryptoChacha20Mbps: number | null;
    ramTotalMb: number; ramAvailableMb: number; diskFreeGb: number; perPeerMemEstimateMb: number;
  } | null;
  serverInfo: ServerInfo | null;
  recommendation: string;
}

export interface FileEntry {
  name: string;
  size: number;
  mtime: string;
}
