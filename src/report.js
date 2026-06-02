'use strict';

const fs   = require('fs');
const path = require('path');
const logger = require('./logger');
const { gradeServer } = require('./grader');

// Traffic profiles — actual bandwidth + QoS requirements per use case.
// maxJitterMs / maxLatencyMs / maxLossPct: hard limits; missing = no QoS constraint.
// concurrencyRatio: fraction of registered users active simultaneously at peak hour.
// Varies by use case — gamers cluster in evenings, VoIP calls are short, etc.
const TRAFFIC_PROFILES = [
  { key: 'gaming',   label: 'Online gaming',                mbpsPerUser:  3.0, monthlyGbPerUser:   30, concurrencyRatio: 0.25, maxJitterMs: 10,  maxLatencyMs:  50, maxLossPct: 0.1 },
  { key: 'voip',     label: 'VoIP / video calling',         mbpsPerUser:  1.5, monthlyGbPerUser:   15, concurrencyRatio: 0.12, maxJitterMs: 20,  maxLatencyMs: 100, maxLossPct: 1.0 },
  { key: 'light',    label: 'Light browsing / messaging',   mbpsPerUser:  0.5, monthlyGbPerUser:    5, concurrencyRatio: 0.10 },
  { key: 'hd',       label: 'HD streaming (1080p)',          mbpsPerUser:  5.0, monthlyGbPerUser:   50, concurrencyRatio: 0.18 },
  { key: '4k',       label: '4K streaming',                  mbpsPerUser: 15.0, monthlyGbPerUser:  150, concurrencyRatio: 0.18 },
  { key: '8k',       label: '8K streaming',                  mbpsPerUser: 50.0, monthlyGbPerUser:  500, concurrencyRatio: 0.12 },
  { key: 'download', label: 'Heavy downloads / P2P',         mbpsPerUser: 50.0, monthlyGbPerUser:  500, concurrencyRatio: 0.25 },
  { key: 'mixed',    label: 'Mixed realistic (recommended)', mbpsPerUser:  8.0, monthlyGbPerUser:   80, concurrencyRatio: 0.35 },
];

/**
 * Assess whether a traffic profile's QoS requirements are met by measured tunnel metrics.
 * Returns { suitable: true|false|null, reason: string|null }
 *   true  — all requirements met (reason = measured values for confirmation)
 *   false — one or more requirements violated (reason = what failed)
 *   null  — profile has QoS requirements but no latency data was collected
 */
function _profileSuitability(profile, peakLatMs, peakJitterMs, peakLossPct, hasData) {
  const hasQosReqs = profile.maxJitterMs || profile.maxLatencyMs || profile.maxLossPct;
  if (!hasQosReqs) return { suitable: true, reason: null };
  if (!hasData)    return { suitable: null, reason: 'no tunnel latency data collected' };

  const violations = [];
  if (profile.maxJitterMs  && peakJitterMs > profile.maxJitterMs)
    violations.push(`jitter ${peakJitterMs.toFixed(1)}ms > ${profile.maxJitterMs}ms limit`);
  if (profile.maxLatencyMs && peakLatMs    > profile.maxLatencyMs)
    violations.push(`latency ${peakLatMs.toFixed(0)}ms > ${profile.maxLatencyMs}ms limit`);
  if (profile.maxLossPct   && peakLossPct  > profile.maxLossPct)
    violations.push(`loss ${peakLossPct.toFixed(1)}% > ${profile.maxLossPct}% limit`);

  if (violations.length > 0) return { suitable: false, reason: violations.join(', ') };

  // All QoS met — include measured values as proof
  const proof = [];
  if (profile.maxJitterMs  && peakJitterMs  != null) proof.push(`jitter ${peakJitterMs.toFixed(1)}ms`);
  if (profile.maxLatencyMs && peakLatMs     != null) proof.push(`latency ${peakLatMs.toFixed(0)}ms`);
  if (profile.maxLossPct   && peakLossPct   != null) proof.push(`loss ${peakLossPct.toFixed(1)}%`);
  return { suitable: true, reason: proof.length > 0 ? proof.join(', ') : null };
}

class Report {
  constructor(snapshots, wgManager, awgManager, config, speedProbe = null, serverProfile = null, options = {}) {
    this.snapshots     = snapshots;
    this.wg            = wgManager;
    this.awg           = awgManager;
    this.config        = config;
    this.speedProbe    = speedProbe;
    this.serverProfile = serverProfile;

    this.waveLatencyLog  = options.waveLatencyLog  ?? [];
    this.maxStablePeers  = options.maxStablePeers  ?? null;
    this.discoverResult  = options.discoverResult  ?? null;
    this.baselineLatency = options.baselineLatency ?? null;

    this.startTime = snapshots.length > 0 ? new Date(snapshots[0].timestamp) : new Date();
    this.endTime   = snapshots.length > 0 ? new Date(snapshots[snapshots.length - 1].timestamp) : new Date();
  }

  generateSummary() {
    const snaps = this.snapshots;
    if (snaps.length === 0) return { error: 'No snapshots collected' };

    const durationMs  = this.endTime - this.startTime;
    const durationMin = (durationMs / 60_000).toFixed(1);

    const cpuValues = snaps.map(s => s.cpu);
    const peakCPU   = Math.max(...cpuValues);
    const avgCPU    = cpuValues.reduce((a, b) => a + b, 0) / cpuValues.length;
    const peakMem   = Math.max(...snaps.map(s => s.memPercent));

    // WG throughput stats
    const wgSnaps    = snaps.filter(s => s.wg.peers > 0);
    const wgRxValues = wgSnaps.map(s => s.wg.rxMbps + s.wg.txMbps);
    const wgPeakMbps = wgRxValues.length > 0 ? Math.max(...wgRxValues) : 0;
    const wgAvgMbps  = wgRxValues.length > 0 ? wgRxValues.reduce((a, b) => a + b, 0) / wgRxValues.length : 0;
    const wgPeakPeers    = Math.max(...snaps.map(s => s.wg.peers), 0);
    const wgMbpsPerPeer  = wgPeakPeers > 0 ? wgAvgMbps / wgPeakPeers : 0;

    // AWG throughput stats
    const awgSnaps    = snaps.filter(s => s.awg.peers > 0);
    const awgRxValues = awgSnaps.map(s => s.awg.rxMbps + s.awg.txMbps);
    const awgPeakMbps = awgRxValues.length > 0 ? Math.max(...awgRxValues) : 0;
    const awgAvgMbps  = awgRxValues.length > 0 ? awgRxValues.reduce((a, b) => a + b, 0) / awgRxValues.length : 0;
    const awgPeakPeers   = Math.max(...snaps.map(s => s.awg.peers), 0);
    const awgMbpsPerPeer = awgPeakPeers > 0 ? awgAvgMbps / awgPeakPeers : 0;

    const overheadVsWG = wgMbpsPerPeer > 0
      ? ((awgMbpsPerPeer / wgMbpsPerPeer - 1) * 100)
      : null;

    // eth0 peak
    const ethPeakMbps = Math.max(...snaps.map(s => s.eth0.rxMbps + s.eth0.txMbps), 0);

    // Packet drops
    const baselineDrops  = snaps[0]?.packetDrops ?? 0;
    const maxDrops       = Math.max(...snaps.map(s => Math.max(0, s.packetDrops - baselineDrops)), 0);
    const firstDropSnap  = snaps.find(s => s.packetDrops > baselineDrops);

    // Latency under load — peak wave latency (highest peer count = most stress)
    const peakWaveLatency   = this._peakWaveLatency();
    const peakJitterMs      = peakWaveLatency?.jitterMs   ?? null;
    const peakLatencyMs     = peakWaveLatency?.avgMs       ?? null;
    const peakLossPct       = peakWaveLatency?.lossPercent ?? 0;
    const hasLatencyData    = peakWaveLatency !== null;

    // Degradation detection
    const degradation = this._detectDegradation(snaps);

    // ── Capacity estimates ─────────────────────────────────────────────────────

    // CPU capacity ceiling: extrapolate from peak observed CPU and peer count
    const totalTestedPeers = wgPeakPeers + awgPeakPeers;
    const cpuCapPeers = peakCPU > 0
      ? Math.round(totalTestedPeers * (80 / peakCPU))
      : Infinity;

    const downloadMbps    = this.speedProbe?.downloadMbps  ?? 0;
    const nicSpeedMbps    = this.speedProbe?.nicSpeedMbps  ?? 1000;
    const rawBwMbps       = downloadMbps > 0 ? downloadMbps : nicSpeedMbps;
    const effectiveBwMbps = rawBwMbps * 0.80;

    const monthlyCapGb = this.config.capacity?.monthlyBandwidthTb != null
      ? this.config.capacity.monthlyBandwidthTb * 1000
      : null;

    const cpuCap = cpuCapPeers === Infinity ? null : cpuCapPeers;

    const profileEstimates = TRAFFIC_PROFILES.map(profile => {
      const bwActiveCap   = Math.floor(effectiveBwMbps / profile.mbpsPerUser);
      const cpuBound      = cpuCap ?? bwActiveCap;   // if no CPU ceiling, BW is binding
      const concurrentCap = Math.min(cpuBound, bwActiveCap);
      const registeredCap = Math.round(concurrentCap / profile.concurrencyRatio);
      const monthlyUsers  = monthlyCapGb != null
        ? Math.floor(monthlyCapGb / profile.monthlyGbPerUser)
        : null;
      const bottleneck    = bwActiveCap <= cpuBound ? 'bandwidth' : 'CPU';
      const suit          = _profileSuitability(profile, peakLatencyMs, peakJitterMs, peakLossPct, hasLatencyData);

      return {
        key: profile.key, label: profile.label, mbpsPerUser: profile.mbpsPerUser,
        concurrencyRatio: profile.concurrencyRatio,
        concurrentCap, registeredCap, monthlyUsers, bottleneck,
        suitable: suit.suitable, suitabilityNote: suit.reason,
      };
    });

    const mixedProfile  = profileEstimates.find(p => p.key === 'mixed');
    const wgCapLow  = Math.round((mixedProfile?.concurrentCap ?? 0) * 0.9);
    const wgCapHigh = Math.round((mixedProfile?.concurrentCap ?? 0) * 1.1);

    // Hard limits (measured, not estimated)
    const bwActiveMixed   = Math.floor(effectiveBwMbps / 8.0);  // mixed profile
    const bindingConstraint = cpuCap != null && cpuCap <= bwActiveMixed ? 'CPU' : 'bandwidth';

    const hardLimits = {
      cpuCeilingPeers:      cpuCap,
      bandwidthCeilingMbps: parseFloat(effectiveBwMbps.toFixed(2)),
      rawBandwidthMbps:     parseFloat(rawBwMbps.toFixed(2)),
      nicSpeedMbps,
      bindingConstraint,
      peakJitterMs:         peakJitterMs !== null ? parseFloat(peakJitterMs.toFixed(2)) : null,
      peakLatencyMs:        peakLatencyMs !== null ? parseFloat(peakLatencyMs.toFixed(1)) : null,
      peakLossPct,
    };

    // ── Grading ────────────────────────────────────────────────────────────────
    const effectivePeers     = this.maxStablePeers ?? wgPeakPeers + awgPeakPeers;
    const degradationReached = !!(degradation || this.discoverResult?.degradationCause);
    const degradationPct     = degradationReached && effectivePeers > 0
      ? ((this.discoverResult?.peersAtDegradation ?? degradation?.peerCountAtDegradation ?? effectivePeers) / effectivePeers) * 100
      : 100;

    const grading = gradeServer(
      this.speedProbe,
      effectivePeers,
      peakWaveLatency,
      { dropsOccurred: maxDrops > 0, degradationReached, degradationPct, lossPercent: peakLossPct }
    );

    // ── Recommendation ─────────────────────────────────────────────────────────
    let recommendation;
    if (degradation) {
      recommendation = `Performance degraded at ${degradation.peerCountAtDegradation} peers. Cause: ${degradation.cause}. Consider reducing peer counts or upgrading server resources.`;
    } else if (peakCPU < 50) {
      recommendation = `Server has significant headroom at current tested load. Peak CPU was only ${peakCPU.toFixed(0)}%. Safe to increase peer counts or use this server for higher loads.`;
    } else if (peakCPU < 70) {
      recommendation = `Server is handling load well with moderate CPU usage (${peakCPU.toFixed(0)}%). Monitor trends as peer counts grow.`;
    } else {
      recommendation = `Server is approaching CPU capacity (${peakCPU.toFixed(0)}%). Consider distributing load across additional servers before scaling further.`;
    }

    if (overheadVsWG !== null && Math.abs(overheadVsWG) > 5) {
      const dir = overheadVsWG > 0 ? 'heavier' : 'lighter';
      recommendation += ` AmneziaWG adds ${Math.abs(overheadVsWG).toFixed(1)}% ${dir} per-peer overhead vs WireGuard.`;
    }

    if (grading.gamingSuitability?.suitable === false) {
      recommendation += ` NOTE: Server is NOT suitable for gaming workloads (${grading.gamingSuitability.label}).`;
    } else if (grading.gamingSuitability?.suitable === true && grading.gamingSuitability.tier === 'excellent') {
      recommendation += ` Excellent for latency-sensitive workloads (gaming, VoIP).`;
    }

    return {
      testDuration: `${durationMin} minutes`,
      peers: { wg: wgPeakPeers, awg: awgPeakPeers, total: wgPeakPeers + awgPeakPeers },
      maxStablePeers: effectivePeers,
      peakCPU:         parseFloat(peakCPU.toFixed(1)),
      avgCPU:          parseFloat(avgCPU.toFixed(1)),
      peakMemPercent:  parseFloat(peakMem.toFixed(1)),
      wg:  { peakThroughputMbps: parseFloat(wgPeakMbps.toFixed(2)), avgThroughputMbps: parseFloat(wgAvgMbps.toFixed(2)), mbpsPerPeer: parseFloat(wgMbpsPerPeer.toFixed(3)), peakPeers: wgPeakPeers },
      awg: { peakThroughputMbps: parseFloat(awgPeakMbps.toFixed(2)), avgThroughputMbps: parseFloat(awgAvgMbps.toFixed(2)), mbpsPerPeer: parseFloat(awgMbpsPerPeer.toFixed(3)), peakPeers: awgPeakPeers, overheadVsWG: overheadVsWG !== null ? parseFloat(overheadVsWG.toFixed(1)) : null },
      eth0PeakMbps:         parseFloat(ethPeakMbps.toFixed(2)),
      packetDropsOccurred:  maxDrops > 0,
      firstDropAt:          firstDropSnap ? firstDropSnap.timestamp : null,
      degradation,
      speedProbe:           this.speedProbe ?? null,
      baselineLatency:      this.baselineLatency ?? null,
      latencyUnderLoad:     peakWaveLatency,
      waveLatencyLog:       this.waveLatencyLog,
      grading,
      hardLimits,
      capacityEstimate: {
        bandwidthCeilingMbps: parseFloat(effectiveBwMbps.toFixed(2)),
        cpuCapPeers:          cpuCap,
        monthlyCapGb,
        profiles:             profileEstimates,
        wg:       `~${wgCapLow}–${wgCapHigh} concurrent peers (mixed-use estimate)`,
        combined: `~${wgCapLow}–${wgCapHigh} concurrent peers (mixed-use estimate)`,
      },
      recommendation,
    };
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  _peakWaveLatency() {
    if (!this.waveLatencyLog || this.waveLatencyLog.length === 0) return null;
    const last = this.waveLatencyLog[this.waveLatencyLog.length - 1];
    return last.wg || last.awg || null;
  }

  _detectDegradation(snaps) {
    for (let i = 2; i < snaps.length; i++) {
      const s    = snaps[i];
      const prev = snaps[i - 1];

      if (s.cpu > 85) {
        return { degradedAt: s.timestamp, peerCountAtDegradation: s.totalPeers, cause: `CPU ${s.cpu.toFixed(1)}% > 85%` };
      }

      // Require 50+ drop spike sustained across 2 consecutive samples.
      // Single-sample spikes of a few dozen drops are normal OS background noise.
      if (i >= 3) {
        const prev2 = snaps[i - 2];
        if (s.packetDrops > prev.packetDrops + 50 && prev.packetDrops > prev2.packetDrops + 50) {
          return { degradedAt: s.timestamp, peerCountAtDegradation: s.totalPeers, cause: `Packet drops spiking (${prev2.packetDrops} → ${prev.packetDrops} → ${s.packetDrops})` };
        }
      }
    }
    return null;
  }

  // ── Evaluation report (permanent per-server record) ───────────────────────

  generateEvaluationReport() {
    const summary = this.generateSummary();
    const target  = this.config.target;
    const hw      = this.serverProfile?.hardware ?? null;

    return {
      evaluatedAt:    new Date().toISOString(),
      serverIp:       target.ip,
      grade:          summary.grading.grade,
      score:          summary.grading.score,
      goNoGo:         summary.grading.goNoGo,
      gradeBreakdown: summary.grading.breakdown,
      gamingSuitability: summary.grading.gamingSuitability ?? null,

      maxStablePeers: summary.maxStablePeers,

      hardLimits: summary.hardLimits,

      speedProbe: {
        downloadMbps: this.speedProbe?.downloadMbps ?? null,
        uploadMbps:   this.speedProbe?.uploadMbps   ?? null,
        pingMs:       this.speedProbe?.pingMs        ?? null,
        nicSpeedMbps: this.speedProbe?.nicSpeedMbps  ?? null,
      },

      latency: {
        baseline:    this.baselineLatency ?? null,
        underLoad:   summary.latencyUnderLoad ?? null,
        waveHistory: this.waveLatencyLog,
      },

      stability: {
        packetDropsOccurred: summary.packetDropsOccurred,
        firstDropAt:         summary.firstDropAt,
        degradation:         summary.degradation,
        discoverResult:      this.discoverResult ?? null,
      },

      capacityByProfile: summary.capacityEstimate.profiles.map(p => ({
        key:             p.key,
        label:           p.label,
        mbpsPerUser:     p.mbpsPerUser,
        concurrencyRatio: p.concurrencyRatio,
        concurrentCap:   p.concurrentCap,
        registeredCap:   p.registeredCap,
        monthlyUsers:    p.monthlyUsers,
        bottleneck:      p.bottleneck,
        suitable:        p.suitable,
        suitabilityNote: p.suitabilityNote,
      })),

      hardware: hw ? {
        cpuCores:           hw.cpuCores,
        cpuModel:           hw.cpuModel,
        cpuFreqGhz:         hw.cpuFreqGhz ?? null,
        cryptoAes256Mbps:   hw.cryptoAes256Mbps,
        cryptoChacha20Mbps: hw.cryptoChacha20Mbps ?? null,
        ramTotalMb:         hw.ram?.totalMb      ?? null,
        ramAvailableMb:     hw.ram?.availableMb  ?? null,
        diskFreeGb:         hw.disk?.freeGb      ?? null,
        perPeerMemEstimateMb: hw.perPeerMemEstimateMb ?? null,
      } : null,

      serverInfo: this.serverProfile?.server ?? null,
      recommendation: summary.recommendation,
    };
  }

  // ── Text report ───────────────────────────────────────────────────────────

  generateTextReport() {
    const summary = this.generateSummary();
    const date = new Date().toLocaleString('en-US', {
      year: 'numeric', month: 'long', day: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });

    const line = '━'.repeat(72);
    const thin = '─'.repeat(72);
    let out = '';

    out += `${line}\n`;
    out += `VPN SERVER EVALUATION REPORT — ${date}\n`;
    out += `${line}\n\n`;

    // Grade block
    out += _gradeBlock(summary.grading);
    out += '\n';

    out += `Test Duration:     ${summary.testDuration}\n`;
    out += `Peers Tested:      WireGuard: ${summary.peers.wg} | AmneziaWG: ${summary.peers.awg} | Total: ${summary.peers.total}\n`;
    if (summary.maxStablePeers != null) {
      out += `Max Stable Peers:  ${summary.maxStablePeers}`;
      if (this.discoverResult?.degradationCause) {
        out += ` (degraded at ${this.discoverResult.peersAtDegradation}: ${this.discoverResult.degradationCause})`;
      }
      out += '\n';
    }
    out += '\n';

    // ── Server Capacity Card ───────────────────────────────────────────────
    const hl = summary.hardLimits;
    const sp = summary.speedProbe;
    out += `${line}\n`;
    out += `  SERVER CAPACITY CARD — ${this.config.target.ip}\n`;
    out += `${line}\n`;

    const cpuCeilStr = hl.cpuCeilingPeers != null
      ? `~${hl.cpuCeilingPeers} concurrent peers`
      : 'not bottleneck at tested load';
    const bwParts = [];
    if (sp?.downloadMbps > 0) bwParts.push(`measured: ${sp.downloadMbps} Mbps`);
    if (sp?.nicSpeedMbps)     bwParts.push(`NIC: ${sp.nicSpeedMbps} Mbps`);
    const bwDetail = bwParts.length > 0 ? `  (${bwParts.join(' | ')})` : '';

    out += `  CPU ceiling:     ${cpuCeilStr}  (at 80% utilization)\n`;
    out += `  Bandwidth cap:   ${hl.bandwidthCeilingMbps} Mbps effective${bwDetail}\n`;

    if (summary.capacityEstimate.monthlyCapGb != null) {
      const tb = (summary.capacityEstimate.monthlyCapGb / 1000).toFixed(1);
      out += `  Monthly budget:  ${tb} TB  (${summary.capacityEstimate.monthlyCapGb.toLocaleString()} GB)\n`;
    }

    if (hl.peakJitterMs !== null) {
      out += `  Tunnel quality:  jitter ${hl.peakJitterMs.toFixed(1)}ms`;
      if (hl.peakLatencyMs != null) out += ` | latency ${hl.peakLatencyMs.toFixed(0)}ms`;
      out += ` | loss ${hl.peakLossPct}%`;
      if (summary.grading.gamingSuitability) {
        const gs = summary.grading.gamingSuitability;
        const icon = gs.suitable === true ? '✓' : gs.suitable === 'marginal' ? '⚠' : '✗';
        out += `  |  Gaming: ${icon} ${gs.tier?.toUpperCase() ?? 'N/A'}`;
      }
      out += '\n';
    }

    out += `  Max tested:      ${summary.maxStablePeers} peers`;
    if (summary.degradation) {
      out += `  — degraded at ${summary.degradation.peerCountAtDegradation} (${summary.degradation.cause})`;
    } else {
      out += `  — no degradation detected at this load`;
    }
    out += '\n';

    out += `  Binding limit:   ${hl.bindingConstraint}`;
    if (hl.bindingConstraint === 'CPU') {
      out += `  — upgrade CPU or add servers to support more peers`;
    } else {
      out += `  — upgrade bandwidth plan to support more simultaneous traffic`;
    }
    out += '\n';
    out += `${line}\n\n`;

    // ── Server hardware profile ────────────────────────────────────────────
    if (this.serverProfile) {
      const p  = this.serverProfile;
      const hw = p.hardware;
      const nw = p.network;
      const vp = p.vpn;
      const cb = p.capacityBaseline;

      out += `Server Profile  (captured ${p.capturedAt})\n`;
      out += `  Host:    ${p.server.hostname} (${p.server.ip})  |  ${p.server.os}  |  kernel ${p.server.kernel}\n`;
      out += `  Uptime:  ${p.server.uptimeHuman}  |  Load avg ${p.server.loadAvg['1m']} / ${p.server.loadAvg['5m']} / ${p.server.loadAvg['15m']}\n`;

      let cpuLine = `  CPU:     ${hw.cpuCores} cores — ${hw.cpuModel}`;
      if (hw.cpuFreqGhz)          cpuLine += `  @ ${hw.cpuFreqGhz} GHz`;
      if (hw.cryptoAes256Mbps)    cpuLine += `  |  AES-256 ~${hw.cryptoAes256Mbps} Mbps`;
      if (hw.cryptoChacha20Mbps)  cpuLine += `  |  ChaCha20 ~${hw.cryptoChacha20Mbps} Mbps`;
      out += cpuLine + '\n';

      out += `  RAM:     ${hw.ram.availableMb} MB available / ${hw.ram.totalMb} MB total  (${hw.ram.usedPercent}% used)`;
      if (hw.perPeerMemEstimateMb) out += `  |  ~${hw.perPeerMemEstimateMb} MB per WG peer`;
      out += '\n';

      out += `  Disk:    ${hw.disk.freeGb} GB free / ${hw.disk.totalGb} GB total  (${hw.disk.usedPercent}% used)\n`;
      out += `  Network: DL ${nw.downloadMbps || 'N/A'} Mbps | UL ${nw.uploadMbps || 'N/A'} Mbps | NIC ${nw.nicSpeedMbps} Mbps | MTU ${nw.mtu} | ceiling ${nw.bandwidthCeilingMbps} Mbps\n`;
      out += `  VPN:     WG [${vp.wireguard.interfaces.join(', ') || 'none'}] ${vp.wireguard.currentPeers} peers`;
      out += `  |  AWG [${vp.amneziawg.interfaces.join(', ') || 'none'}] ${vp.amneziawg.currentPeers} peers`;
      out += `  |  OpenVPN ${vp.openvpn.available ? 'active' : 'not detected'}\n`;
      out += `  Pre-test estimates (static, before load test):\n`;
      out += `    CPU-bound:  ~${cb.estMaxActivePeersByCpu} active peers max\n`;
      out += `    BW-bound:   ~${cb.estMaxActivePeersByBandwidth} active / ~${cb.estMaxRegisteredUsersByBandwidth} registered (35% concurrency)\n`;
      out += `    Safe limit: ~${cb.estSafeActivePeers} active peers  [binding: ${cb.bindingConstraint}]\n`;
      out += '\n';
    }

    // ── Protocol comparison ────────────────────────────────────────────────
    out += `Protocol Comparison:\n`;
    out += `${'Protocol'.padEnd(12)}  ${'Peak Mbps'.padEnd(11)}  ${'Avg Mbps'.padEnd(10)}  ${'Per Peer'.padEnd(11)}  Overhead vs WG\n`;
    out += `${thin}\n`;
    const awgOverhead = summary.awg.overheadVsWG !== null
      ? (summary.awg.overheadVsWG > 0 ? `+${summary.awg.overheadVsWG}% heavier` : `${summary.awg.overheadVsWG}% lighter`)
      : 'N/A';
    out += `${'WireGuard'.padEnd(12)}  ${String(summary.wg.peakThroughputMbps).padEnd(11)}  ${String(summary.wg.avgThroughputMbps).padEnd(10)}  ${(summary.wg.mbpsPerPeer + ' Mbps').padEnd(11)}  baseline\n`;
    out += `${'AmneziaWG'.padEnd(12)}  ${String(summary.awg.peakThroughputMbps).padEnd(11)}  ${String(summary.awg.avgThroughputMbps).padEnd(10)}  ${(summary.awg.mbpsPerPeer + ' Mbps').padEnd(11)}  ${awgOverhead}\n\n`;

    // ── Live stats at peak ─────────────────────────────────────────────────
    out += `Server Stats at Peak Load (${summary.peers.total} total peers):\n`;
    out += `  CPU:           ${summary.peakCPU}% peak / ${summary.avgCPU}% avg\n`;
    out += `  Memory:        ${summary.peakMemPercent}% peak\n`;
    out += `  eth0 total:    ${summary.eth0PeakMbps} Mbps peak\n`;
    out += `  Packet drops:  ${summary.packetDropsOccurred ? `YES — first at ${summary.firstDropAt}` : 'NONE ✓'}\n`;
    out += '\n';

    out += `Degradation point: ${summary.degradation
      ? `${summary.degradation.cause} at ${summary.degradation.peerCountAtDegradation} peers`
      : 'Not reached at tested peer counts'}\n\n`;

    // ── Latency table ──────────────────────────────────────────────────────
    if (this.waveLatencyLog.length > 0) {
      out += `Latency History (per wave):\n`;
      if (this.baselineLatency) {
        out += `  Baseline (no VPN):  avg ${this.baselineLatency.avgMs.toFixed(1)}ms | jitter ${this.baselineLatency.jitterMs.toFixed(1)}ms | loss ${this.baselineLatency.lossPercent}%\n`;
      }
      out += `  ${'Peers'.padEnd(8)}  ${'Avg RTT'.padEnd(10)}  ${'Min'.padEnd(8)}  ${'Max'.padEnd(8)}  ${'Jitter'.padEnd(10)}  ${'Loss%'.padEnd(8)}  Protocol\n`;
      out += `  ${'─'.repeat(68)}\n`;
      for (const entry of this.waveLatencyLog) {
        const lat   = entry.wg || entry.awg;
        const proto = entry.wg ? 'WG' : 'AWG';
        if (!lat) continue;
        out += `  ${String(entry.totalPeers).padEnd(8)}`;
        out += `  ${(lat.avgMs.toFixed(1) + 'ms').padEnd(10)}`;
        out += `  ${(lat.minMs != null ? lat.minMs.toFixed(1) + 'ms' : 'N/A').padEnd(8)}`;
        out += `  ${(lat.maxMs != null ? lat.maxMs.toFixed(1) + 'ms' : 'N/A').padEnd(8)}`;
        out += `  ${(lat.jitterMs.toFixed(1) + 'ms').padEnd(10)}`;
        out += `  ${String(lat.lossPercent + '%').padEnd(8)}`;
        out += `  ${proto}\n`;
      }
      out += '\n';
    }

    // ── Capacity table by profile ──────────────────────────────────────────
    out += `Capacity by Use-Case  (per-profile concurrency rates: 10–35% of registered users active at peak hour)\n`;
    const cw = [32, 10, 11, 12, 12, 11, 0];
    const hdr = [
      'Profile'.padEnd(cw[0]),
      'Mbps/user'.padEnd(cw[1]),
      'Concurrent'.padEnd(cw[2]),
      'Registered'.padEnd(cw[3]),
      'Monthly'.padEnd(cw[4]),
      'Limit'.padEnd(cw[5]),
      'Suitable?',
    ];
    out += `  ${hdr.join('  ')}\n`;
    out += `  ${'─'.repeat(cw.slice(0, -1).reduce((a, b) => a + b, 0) + (hdr.length - 1) * 2)}\n`;

    for (const p of summary.capacityEstimate.profiles) {
      const monthly = p.monthlyUsers != null ? `~${p.monthlyUsers.toLocaleString()}` : 'N/A';
      let suitStr;
      if (p.suitable === null)  suitStr = `N/A (${p.suitabilityNote})`;
      else if (p.suitable)      suitStr = p.suitabilityNote ? `YES ✓ (${p.suitabilityNote})` : `YES ✓`;
      else                      suitStr = `NO — ${p.suitabilityNote}`;

      const row = [
        p.label.padEnd(cw[0]),
        `${p.mbpsPerUser}`.padEnd(cw[1]),
        `~${p.concurrentCap}`.padEnd(cw[2]),
        `~${p.registeredCap}`.padEnd(cw[3]),
        monthly.padEnd(cw[4]),
        p.bottleneck.padEnd(cw[5]),
        suitStr,
      ];
      out += `  ${row.join('  ')}\n`;
    }
    out += `\n`;
    out += `  CPU ceiling:  ~${summary.capacityEstimate.cpuCapPeers ?? '∞'} concurrent peers (80% CPU limit)\n`;
    out += `  BW ceiling:   ~${summary.capacityEstimate.bandwidthCeilingMbps} Mbps effective`;
    if (sp?.downloadMbps > 0) out += ` (measured: ${sp.downloadMbps} Mbps | NIC: ${sp.nicSpeedMbps} Mbps)`;
    out += '\n';
    if (summary.capacityEstimate.monthlyCapGb != null) {
      out += `  Monthly cap:  ${summary.capacityEstimate.monthlyCapGb.toLocaleString()} GB = ${(summary.capacityEstimate.monthlyCapGb / 1000).toFixed(1)} TB\n`;
    }
    out += '\n';

    out += `Recommendation:\n${summary.recommendation}\n\n`;

    // ── Metrics log ────────────────────────────────────────────────────────
    out += `${line}\n`;
    out += `METRICS LOG  (${this.snapshots.length} snapshots, ${this.config.monitor.interval}s interval)\n`;
    out += `${line}\n`;
    out += `${'TIME'.padEnd(24)}  ${'CPU%'.padEnd(6)}  ${'MEM%'.padEnd(6)}  ${'WG_P'.padEnd(5)}  ${'WG_Mbps'.padEnd(8)}  ${'AWG_P'.padEnd(6)}  ${'AWG_Mbps'.padEnd(9)}  ${'ETH_Mbps'.padEnd(9)}  DROPS\n`;
    out += `${thin}\n`;
    for (const s of this.snapshots) {
      const time = new Date(s.timestamp).toISOString().replace('T', ' ').slice(0, 19);
      out += `${time}  `;
      out += `${String(s.cpu.toFixed(1) + '%').padEnd(6)}  `;
      out += `${String(s.memPercent.toFixed(0) + '%').padEnd(6)}  `;
      out += `${String(s.wg.peers).padEnd(5)}  `;
      out += `${String((s.wg.rxMbps + s.wg.txMbps).toFixed(1)).padEnd(8)}  `;
      out += `${String(s.awg.peers).padEnd(6)}  `;
      out += `${String((s.awg.rxMbps + s.awg.txMbps).toFixed(1)).padEnd(9)}  `;
      out += `${String((s.eth0.rxMbps + s.eth0.txMbps).toFixed(1)).padEnd(9)}  `;
      out += `${s.packetDrops}\n`;
    }

    return out;
  }

  // ── JSON report ───────────────────────────────────────────────────────────

  generateJSONReport() {
    return {
      serverProfile: this.serverProfile ?? null,
      summary:       this.generateSummary(),
      snapshots:     this.snapshots,
      config: {
        target:  { ip: this.config.target.ip, wgInterface: this.config.target.wg.interface, awgInterface: this.config.target.awg.interface },
        test:    this.config.test,
        peers:   this.config.peers,
        wave:    this.config.wave,
        traffic: this.config.traffic,
      },
    };
  }

  // ── Save to disk + print to console ───────────────────────────────────────

  async save() {
    const summary = this.generateSummary();

    if (summary.error) {
      logger.warn(`Report: ${summary.error} — no metrics to display`);
      return;
    }

    const date = new Date().toLocaleString('en-US', {
      year: 'numeric', month: 'long', day: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });

    logger.divider(`VPN SERVER EVALUATION — ${date}`);

    // Grade banner
    _printGradeBanner(summary.grading, this.config.target.ip);

    console.log(`Test Duration:     ${summary.testDuration}`);
    console.log(`Peers Tested:      WireGuard: ${summary.peers.wg} | AmneziaWG: ${summary.peers.awg} | Total: ${summary.peers.total}`);
    if (summary.maxStablePeers != null) {
      console.log(`Max Stable Peers:  ${summary.maxStablePeers}${this.discoverResult?.degradationCause ? ` (capped by: ${this.discoverResult.degradationCause})` : ''}`);
    }
    console.log('');

    // ── Capacity Card ──────────────────────────────────────────────────────
    const hl  = summary.hardLimits;
    const sp  = summary.speedProbe;
    const C   = logger.C;
    const RST = C.reset;

    console.log(`${C.bold}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${RST}`);
    console.log(`${C.bold}  SERVER CAPACITY CARD — ${this.config.target.ip}${RST}`);
    console.log(`${C.bold}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${RST}`);

    const cpuCeilStr = hl.cpuCeilingPeers != null ? `~${hl.cpuCeilingPeers} concurrent peers` : `not bottleneck (>tested load)`;
    const bwBits = [];
    if (sp?.downloadMbps > 0) bwBits.push(`measured: ${sp.downloadMbps} Mbps`);
    if (sp?.nicSpeedMbps)     bwBits.push(`NIC: ${sp.nicSpeedMbps} Mbps`);
    console.log(`  CPU ceiling:    ${C.cyan}${cpuCeilStr}${RST}  (at 80% utilization)`);
    console.log(`  Bandwidth cap:  ${C.cyan}${hl.bandwidthCeilingMbps} Mbps effective${RST}${bwBits.length ? `  (${bwBits.join(' | ')})` : ''}`);

    if (summary.capacityEstimate.monthlyCapGb != null) {
      const tb = (summary.capacityEstimate.monthlyCapGb / 1000).toFixed(1);
      console.log(`  Monthly budget: ${C.cyan}${tb} TB${RST}  (${summary.capacityEstimate.monthlyCapGb.toLocaleString()} GB allocated)`);
    }

    if (hl.peakJitterMs !== null) {
      const gs = summary.grading.gamingSuitability;
      const gColor = gs?.suitable === true ? C.green : gs?.suitable === 'marginal' ? C.yellow : gs?.suitable === false ? C.red : C.gray;
      const gStr   = gs ? `  |  Gaming: ${gColor}${gs.tier?.toUpperCase() ?? 'N/A'}${RST}` : '';
      console.log(`  Tunnel quality: jitter ${hl.peakJitterMs.toFixed(1)}ms | latency ${hl.peakLatencyMs?.toFixed(0) ?? 'N/A'}ms | loss ${hl.peakLossPct}%${gStr}`);
    }

    const bindColor = hl.bindingConstraint === 'CPU' ? C.yellow : C.cyan;
    console.log(`  Binding limit:  ${bindColor}${hl.bindingConstraint}${RST}`);
    console.log(`${'━'.repeat(72)}`);
    console.log('');

    // ── Server profile ─────────────────────────────────────────────────────
    if (this.serverProfile) {
      const p  = this.serverProfile;
      const hw = p.hardware;
      const nw = p.network;
      const vp = p.vpn;
      const cb = p.capacityBaseline;
      console.log(`Server Profile  (${p.server.ip} — ${p.capturedAt})`);
      console.log(`  ${p.server.os} | kernel ${p.server.kernel} | uptime ${p.server.uptimeHuman}`);
      let cpuLine = `  CPU  : ${hw.cpuCores} cores — ${hw.cpuModel}`;
      if (hw.cpuFreqGhz)          cpuLine += `  @ ${hw.cpuFreqGhz} GHz`;
      if (hw.cryptoAes256Mbps)    cpuLine += `  |  AES-256 ~${hw.cryptoAes256Mbps} Mbps`;
      if (hw.cryptoChacha20Mbps)  cpuLine += `  |  ChaCha20 ~${hw.cryptoChacha20Mbps} Mbps`;
      console.log(cpuLine);
      console.log(`  RAM  : ${hw.ram.availableMb} MB avail / ${hw.ram.totalMb} MB total${hw.perPeerMemEstimateMb ? `  (~${hw.perPeerMemEstimateMb} MB/peer est.)` : ''}`);
      console.log(`  Disk : ${hw.disk.freeGb} GB free / ${hw.disk.totalGb} GB total`);
      console.log(`  Net  : DL ${nw.downloadMbps || 'N/A'} Mbps | UL ${nw.uploadMbps || 'N/A'} Mbps | ceiling ${nw.bandwidthCeilingMbps} Mbps`);
      console.log(`  VPN  : WG ${vp.wireguard.currentPeers} peers | AWG ${vp.amneziawg.currentPeers} peers | OpenVPN ${vp.openvpn.available ? 'yes' : 'no'}`);
      console.log(`  Safe : ~${cb.estSafeActivePeers} active peers  [${cb.bindingConstraint}-bound]  →  ~${cb.estMaxRegisteredUsersByBandwidth} registered users @ 35% concurrency`);
      console.log('');
    }

    // ── Protocol comparison ────────────────────────────────────────────────
    console.log('Protocol Comparison:');
    logger.table(
      ['Protocol', 'Peak Mbps', 'Avg Mbps', 'Per Peer', 'Overhead vs WG'],
      [
        ['WireGuard', summary.wg.peakThroughputMbps, summary.wg.avgThroughputMbps, summary.wg.mbpsPerPeer + ' Mbps', 'baseline'],
        ['AmneziaWG', summary.awg.peakThroughputMbps, summary.awg.avgThroughputMbps, summary.awg.mbpsPerPeer + ' Mbps',
          summary.awg.overheadVsWG !== null
            ? (summary.awg.overheadVsWG > 0 ? `+${summary.awg.overheadVsWG}% heavier` : `${summary.awg.overheadVsWG}% lighter`)
            : 'N/A'],
      ]
    );

    console.log('');
    console.log(`Server Stats at Peak Load (${summary.peers.total} total peers):`);
    console.log(`  CPU:          ${summary.peakCPU}% peak / ${summary.avgCPU}% avg`);
    console.log(`  Memory:       ${summary.peakMemPercent}% peak`);
    console.log(`  eth0:         ${summary.eth0PeakMbps} Mbps peak`);
    console.log(`  Packet drops: ${summary.packetDropsOccurred ? `YES — first at ${summary.firstDropAt}` : 'NONE ✓'}`);
    console.log(`  Load avg:     ${this.snapshots[this.snapshots.length - 1]?.loadAvg ?? 'N/A'}`);
    console.log('');
    console.log(`Degradation point: ${summary.degradation
      ? `${summary.degradation.cause} at ${summary.degradation.peerCountAtDegradation} peers`
      : 'Not reached at tested peer counts'}`);
    console.log('');

    // ── Latency table ──────────────────────────────────────────────────────
    if (this.waveLatencyLog.length > 0) {
      console.log('Latency History (per wave):');
      if (this.baselineLatency) {
        console.log(`  Baseline (no VPN): avg ${this.baselineLatency.avgMs.toFixed(1)}ms | jitter ${this.baselineLatency.jitterMs.toFixed(1)}ms | loss ${this.baselineLatency.lossPercent}%`);
      }
      logger.table(
        ['Peers', 'Avg RTT', 'Jitter', 'Loss%', 'Proto'],
        this.waveLatencyLog
          .filter(e => e.wg || e.awg)
          .map(e => {
            const lat = e.wg || e.awg;
            return [e.totalPeers, lat.avgMs.toFixed(1) + 'ms', lat.jitterMs.toFixed(1) + 'ms', lat.lossPercent + '%', e.wg ? 'WG' : 'AWG'];
          })
      );
      console.log('');
    }

    // ── Capacity table ─────────────────────────────────────────────────────
    console.log(`Capacity by Use-Case  (per-profile concurrency: 10–35% at peak hour):`);
    const cw = [32, 10, 11, 12, 12, 11, 0];
    const hdr = [
      'Profile'.padEnd(cw[0]),
      'Mbps/user'.padEnd(cw[1]),
      'Concurrent'.padEnd(cw[2]),
      'Registered'.padEnd(cw[3]),
      'Monthly'.padEnd(cw[4]),
      'Limit'.padEnd(cw[5]),
      'Suitable?',
    ];
    console.log(`  ${hdr.join('  ')}`);
    console.log(`  ${'─'.repeat(cw.slice(0, -1).reduce((a, b) => a + b, 0) + (hdr.length - 1) * 2)}`);

    for (const p of summary.capacityEstimate.profiles) {
      const monthly = p.monthlyUsers != null ? `~${p.monthlyUsers.toLocaleString()}` : 'N/A';
      let suitStr;
      let suitColor;
      if (p.suitable === null) {
        suitStr   = `N/A — ${p.suitabilityNote}`;
        suitColor = C.gray;
      } else if (p.suitable) {
        suitStr   = p.suitabilityNote ? `YES ✓  (${p.suitabilityNote})` : `YES ✓`;
        suitColor = C.green;
      } else {
        suitStr   = `NO — ${p.suitabilityNote}`;
        suitColor = C.red;
      }
      const row = [
        p.label.padEnd(cw[0]),
        `${p.mbpsPerUser}`.padEnd(cw[1]),
        `~${p.concurrentCap}`.padEnd(cw[2]),
        `~${p.registeredCap}`.padEnd(cw[3]),
        monthly.padEnd(cw[4]),
        p.bottleneck.padEnd(cw[5]),
      ];
      console.log(`  ${row.join('  ')}  ${suitColor}${suitStr}${C.reset}`);
    }
    console.log('');
    console.log(`  CPU ceiling:  ~${summary.capacityEstimate.cpuCapPeers ?? '∞'} concurrent peers at 80% CPU`);
    console.log(`  BW ceiling:   ~${summary.capacityEstimate.bandwidthCeilingMbps} Mbps effective`);
    if (sp?.downloadMbps > 0) console.log(`                (measured: ${sp.downloadMbps} Mbps | NIC: ${sp.nicSpeedMbps} Mbps)`);
    if (summary.capacityEstimate.monthlyCapGb != null) {
      console.log(`  Monthly cap:  ${summary.capacityEstimate.monthlyCapGb.toLocaleString()} GB`);
    }
    console.log('');
    console.log('Recommendation:');
    console.log(summary.recommendation);

    // ── Save to disk ────────────────────────────────────────────────────────
    if (!this.config.report.save) return;

    const dir = path.resolve(this.config.report.path);
    fs.mkdirSync(dir, { recursive: true });

    const ts       = new Date().toISOString().replace(/[:\-T]/g, '').slice(0, 15);
    const baseName = `report_${ts}`;
    const savedFiles = [];

    if (this.config.report.format === 'text' || this.config.report.format === 'both') {
      const txtPath = path.join(dir, `${baseName}.txt`);
      fs.writeFileSync(txtPath, this.generateTextReport());
      savedFiles.push(txtPath);
    }

    if (this.config.report.format === 'json' || this.config.report.format === 'both') {
      const jsonPath = path.join(dir, `${baseName}.json`);
      fs.writeFileSync(jsonPath, JSON.stringify(this.generateJSONReport(), null, 2));
      savedFiles.push(jsonPath);
    }

    // Permanent evaluation record
    const evalDir  = path.join(dir, 'evaluations');
    fs.mkdirSync(evalDir, { recursive: true });
    const evalPath = path.join(evalDir, `eval_${this.config.target.ip.replace(/\./g, '-')}_${ts}.json`);
    fs.writeFileSync(evalPath, JSON.stringify(this.generateEvaluationReport(), null, 2));
    savedFiles.push(evalPath);

    logger.divider('');
    for (const f of savedFiles) console.log(`  Report saved: ${f}`);
  }
}

// ── Grade display helpers (module-private) ────────────────────────────────────

const GRADE_COLORS = {
  A: '\x1b[32m',
  B: '\x1b[32m',
  C: '\x1b[33m',
  D: '\x1b[31m',
  F: '\x1b[31m',
};
const GONOGO_COLORS = {
  'GO':          '\x1b[32m',
  'CONDITIONAL': '\x1b[33m',
  'NO-GO':       '\x1b[31m',
};
const RESET = '\x1b[0m';

function _printGradeBanner(grading, serverIp) {
  const color   = GRADE_COLORS[grading.grade]   ?? '';
  const ngColor = GONOGO_COLORS[grading.goNoGo] ?? '';
  const line    = '━'.repeat(72);

  console.log(line);
  console.log(`  SERVER EVALUATION — ${serverIp}`);
  console.log(line);
  console.log(`  Grade: ${color}${grading.grade}${RESET}  (${grading.score}/100)      Decision: ${ngColor}${grading.goNoGo}${RESET}`);
  console.log(line);

  const b = grading.breakdown;
  console.log(`  Bandwidth  ${b.bandwidth.points}/${b.bandwidth.max}  — ${b.bandwidth.label}`);
  console.log(`  Peers      ${b.peers.points}/${b.peers.max}  — ${b.peers.label}`);
  console.log(`  Latency    ${b.latency.points}/${b.latency.max}  — ${b.latency.label}`);
  console.log(`  Stability  ${b.stability.points}/${b.stability.max}  — ${b.stability.label}`);

  if (grading.gamingSuitability) {
    const gs = grading.gamingSuitability;
    const gColor = gs.suitable === true ? '\x1b[32m'
      : gs.suitable === 'marginal'       ? '\x1b[33m'
      : gs.suitable === false            ? '\x1b[31m'
      :                                    '\x1b[90m';
    console.log(`  Gaming     ${gColor}${gs.tier?.toUpperCase() ?? 'UNKNOWN'}${RESET}  — ${gs.label}`);
  }

  console.log(line);
  console.log('');
}

function _gradeBlock(grading) {
  const line = '━'.repeat(72);
  let out = '';
  out += `${line}\n`;
  out += `  Grade: ${grading.grade}  (${grading.score}/100)      Decision: ${grading.goNoGo}\n`;
  out += `${line}\n`;
  const b = grading.breakdown;
  out += `  Bandwidth  ${b.bandwidth.points}/${b.bandwidth.max}  — ${b.bandwidth.label}\n`;
  out += `  Peers      ${b.peers.points}/${b.peers.max}  — ${b.peers.label}\n`;
  out += `  Latency    ${b.latency.points}/${b.latency.max}  — ${b.latency.label}\n`;
  out += `  Stability  ${b.stability.points}/${b.stability.max}  — ${b.stability.label}\n`;
  if (grading.gamingSuitability) {
    const gs = grading.gamingSuitability;
    out += `  Gaming     ${gs.tier?.toUpperCase() ?? 'UNKNOWN'}  — ${gs.label}\n`;
  }
  out += `${line}\n`;
  return out;
}

module.exports = { Report };
