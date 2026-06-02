'use strict';

const fs     = require('fs');
const path   = require('path');
const logger = require('./logger');

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

class WaveController {
  constructor(wgManager, awgManager, trafficGen, config, monitor = null, latencyProbe = null, ssh = null) {
    this.wg      = wgManager;
    this.awg     = awgManager;
    this.traffic = trafficGen;
    this.config  = config;
    this.monitor = monitor;       // optional — enables wave health checks
    this.latency = latencyProbe;  // optional — enables per-wave latency measurement
    this.ssh     = ssh;           // required when latencyProbe is set

    this.wgDeployed  = 0;
    this.awgDeployed = 0;

    this.cacheFile = path.join(process.cwd(), 'tmp', 'active_peers.json');
    this._cache    = { wg: [], awg: [] };

    // Tunnel stats accumulated per-wave from traffic batch output
    this._lastTunnelStats = null;

    // Latency history: [{ waveNum, totalPeers, wg: {...}, awg: {...} }]
    this._waveLatencyLog = [];

    // Baseline latency set externally before waves start
    this.baselineLatency = null;
  }

  getTotalPeers() {
    return {
      wg:    this.wgDeployed,
      awg:   this.awgDeployed,
      total: this.wgDeployed + this.awgDeployed,
    };
  }

  getWaveLatencyLog() {
    return this._waveLatencyLog;
  }

  // ── Fixed peer count mode (original behaviour) ────────────────────────────
  async runAllWaves() {
    const cfg       = this.config;
    const wgTotal   = cfg.test.wireguard ? cfg.peers.wg : 0;
    const awgTotal  = cfg.test.amneziawg && !this.awg.disabled ? cfg.peers.awg : 0;
    const waveSize  = cfg.wave.enabled ? cfg.wave.size : Math.max(wgTotal, awgTotal);
    const waveCount = Math.ceil(Math.max(wgTotal, awgTotal) / waveSize);

    logger.log('SYSTEM', `Running ${waveCount} waves — ${waveSize} peers/protocol per wave`);

    for (let wave = 1; wave <= waveCount; wave++) {
      const isLast = wave === waveCount;
      await this._runOneWave(wave, isLast);

      if (wave < waveCount) {
        const extraWait = Math.min(this.config.monitor.interval * 2 * 1000, 20_000);
        const remaining = Math.max(0, cfg.wave.interval * 1000 - extraWait);
        if (remaining > 0) {
          logger.log('WAVE', `Waiting ${Math.round(remaining / 1000)}s before wave ${wave + 1}...`);
          await sleep(remaining);
        }
      }
    }
  }

  // ── Auto-discover mode — ramp until degradation ───────────────────────────
  /**
   * Deploys peers in waves until a degradation condition fires or maxPeers is reached.
   *
   * Degradation conditions (any one stops the ramp):
   *   - CPU (3-sample avg) > 80%
   *   - Load avg > 4.0
   *   - Tunnel latency > 2× baseline
   *   - Packet drops increasing > 5 in one sample
   *
   * Returns { maxStablePeers, peersAtDegradation, degradationCause }
   */
  async runDiscoverMode({ maxPeers = 250 } = {}) {
    const waveSize = this.config.wave.size;
    logger.log('SYSTEM', `DISCOVER MODE — ramping up to ${maxPeers} peers, ${waveSize} per wave`);

    let lastHealthyPeers  = 0;
    let degradationCause  = null;
    let peersAtDegradation = null;
    let waveNum = 0;

    while (this.wgDeployed < maxPeers) {
      waveNum++;

      // Don't exceed the ceiling
      const remaining = maxPeers - this.wgDeployed;
      const batchSize = Math.min(waveSize, remaining);
      if (batchSize <= 0) break;

      // Build and run one wave
      const wgPeerDefs  = this.config.test.wireguard  ? this._buildPeerDefs('wg',  this.wgDeployed,  batchSize) : [];
      const awgPeerDefs = this.config.test.amneziawg && !this.awg.disabled ? this._buildPeerDefs('awg', this.awgDeployed, batchSize) : [];

      const label = `DISCOVER WAVE ${waveNum} — WG: ${this.wgDeployed}→${this.wgDeployed + batchSize}`;
      logger.divider(label);

      this._lastTunnelStats = null;
      await this.runWave(waveNum, wgPeerDefs, awgPeerDefs);

      // Wait for monitor samples to settle
      const settleMs = Math.min(this.config.monitor.interval * 2 * 1000, 20_000);
      await sleep(settleMs);

      // Collect latency and health stats
      const waveLatency = await this._sampleWaveLatency(waveNum);
      const stats = this.monitor ? this.monitor.getAveragedStats(3) : null;

      if (stats) {
        logger.waveHealth(
          `Wave ${waveNum} — WG: ${this.wgDeployed} peers`,
          stats,
          this._lastTunnelStats,
          waveLatency
        );
      }

      // Check degradation
      const degraded = this._checkDegradation(stats, waveLatency);
      if (degraded) {
        peersAtDegradation = this.getTotalPeers().total;
        degradationCause   = degraded;
        logger.warn(`DISCOVER: degradation detected at ${peersAtDegradation} peers — ${degraded}`);
        break;
      }

      lastHealthyPeers = this.wgDeployed;

      // Inter-wave interval
      const remaining2 = Math.max(0, this.config.wave.interval * 1000 - settleMs);
      if (remaining2 > 0 && this.wgDeployed < maxPeers) {
        logger.log('WAVE', `Waiting ${Math.round(remaining2 / 1000)}s before next wave...`);
        await sleep(remaining2);
      }
    }

    if (peersAtDegradation == null) {
      // Hit the ceiling without degrading
      lastHealthyPeers = this.wgDeployed;
      logger.log('DISCOVER', `Reached ceiling of ${maxPeers} peers with no degradation detected`);
    }

    logger.log('DISCOVER', `Max stable peers: ${lastHealthyPeers}${degradationCause ? ` | Degraded at: ${peersAtDegradation} (${degradationCause})` : ''}`);
    return { maxStablePeers: lastHealthyPeers, peersAtDegradation, degradationCause };
  }

  // ── Internal: one wave ────────────────────────────────────────────────────

  async _runOneWave(wave, isLast) {
    const cfg       = this.config;
    const wgTotal   = cfg.test.wireguard ? cfg.peers.wg : 0;
    const awgTotal  = cfg.test.amneziawg && !this.awg.disabled ? cfg.peers.awg : 0;
    const waveSize  = cfg.wave.enabled ? cfg.wave.size : Math.max(wgTotal, awgTotal);

    const wgStart  = this.wgDeployed;
    const awgStart = this.awgDeployed;
    const wgEnd    = Math.min(wgStart + waveSize, wgTotal);
    const awgEnd   = Math.min(awgStart + waveSize, awgTotal);

    const wgBatchCount  = wgEnd  - wgStart;
    const awgBatchCount = awgEnd - awgStart;

    const label = `WAVE ${wave} — WG: ${wgStart}→${wgEnd} | AWG: ${awgStart}→${awgEnd}${isLast ? ' (FINAL WAVE)' : ''}`;
    logger.divider(label);

    const wgPeerDefs  = this._buildPeerDefs('wg',  wgStart,  wgBatchCount);
    const awgPeerDefs = this._buildPeerDefs('awg', awgStart, awgBatchCount);

    this._lastTunnelStats = null;
    await this.runWave(wave, wgPeerDefs, awgPeerDefs);

    // Wait one extra monitor interval for fresh averaged stats
    const extraWait = Math.min(this.config.monitor.interval * 2 * 1000, 20_000);
    await sleep(extraWait);

    // Per-wave latency measurement
    const waveLatency = await this._sampleWaveLatency(wave);

    const waveLabel = `Wave ${wave} — WG: ${this.wgDeployed}${awgTotal > 0 ? ` | AWG: ${this.awgDeployed}` : ''} peers`;
    const stats = this.monitor ? this.monitor.getAveragedStats(3) : null;

    if (stats) {
      logger.waveHealth(waveLabel, stats, this._lastTunnelStats, waveLatency);
    } else {
      logger.log('WAVE', `✓ Complete — WG: ${this.wgDeployed} | AWG: ${this.awgDeployed} | Total: ${this.getTotalPeers().total}`);
      logger.warn('No monitor data yet — skipping health check (monitor may still be warming up)');
    }
  }

  async runWave(waveNumber, wgPeerDefs, awgPeerDefs) {
    const mode = this.config.test.mode;

    const [wgKeys, awgKeys] = await Promise.all([
      wgPeerDefs.length  > 0 && this.config.test.wireguard  ? this.wg.generateKeypairs(wgPeerDefs.length)  : Promise.resolve([]),
      awgPeerDefs.length > 0 && this.config.test.amneziawg && !this.awg.disabled ? this.awg.generateKeypairs(awgPeerDefs.length) : Promise.resolve([]),
    ]);

    const wgFull  = wgPeerDefs.map((p, i)  => ({ ...p, ...wgKeys[i]  }));
    const awgFull = awgPeerDefs.map((p, i) => ({ ...p, ...awgKeys[i] }));

    if (mode === 'simultaneous') {
      await Promise.all([
        wgFull.length  > 0 ? this._deployProtocol('wg',  wgFull)  : Promise.resolve(),
        awgFull.length > 0 ? this._deployProtocol('awg', awgFull) : Promise.resolve(),
      ]);
    } else {
      if (wgFull.length  > 0) await this._deployProtocol('wg',  wgFull);
      if (awgFull.length > 0) await this._deployProtocol('awg', awgFull);
    }
  }

  async _deployProtocol(proto, peerDefs) {
    const manager = proto === 'wg' ? this.wg : this.awg;

    await manager.deployPeerBatch(peerDefs);

    const activePeers = peerDefs.filter(p => {
      const tracked = manager.getPeers().find(x => x.id === p.id);
      return tracked && tracked.status === 'active';
    });

    let tunnelStats = null;
    if (activePeers.length > 0) {
      tunnelStats = await this.traffic.startTrafficBatch(proto, activePeers);
    }

    if (tunnelStats) {
      if (!this._lastTunnelStats) {
        this._lastTunnelStats = { started: 0, up: 0, down: 0 };
      }
      this._lastTunnelStats.started += tunnelStats.started;
      this._lastTunnelStats.up      += tunnelStats.up;
      this._lastTunnelStats.down    += tunnelStats.down;
    }

    if (proto === 'wg')  this.wgDeployed  += activePeers.length;
    if (proto === 'awg') this.awgDeployed += activePeers.length;

    this._cache[proto].push(...activePeers);
    this._persistCache();
  }

  // ── Latency sampling ──────────────────────────────────────────────────────

  async _sampleWaveLatency(waveNum) {
    if (!this.latency || !this.ssh) return null;

    const entry = { waveNum, totalPeers: this.getTotalPeers().total, wg: null, awg: null };

    // Sample WG peers
    if (this.config.test.wireguard && this._cache.wg.length > 0) {
      const wgGateway = `${this.config.tunnels.wgBase}.1`;
      entry.wg = await this.latency.measureTunnelLatency(
        this.wg.loadConn,
        this._cache.wg,
        wgGateway,
        'wg',
        this.ssh
      );
    }

    // Sample AWG peers
    if (this.config.test.amneziawg && !this.awg.disabled && this._cache.awg.length > 0) {
      const awgGateway = `${this.config.tunnels.awgBase}.1`;
      entry.awg = await this.latency.measureTunnelLatency(
        this.awg.loadConn,
        this._cache.awg,
        awgGateway,
        'awg',
        this.ssh
      );
    }

    if (entry.wg || entry.awg) {
      this._waveLatencyLog.push(entry);
    }

    // Return the primary (WG) latency for the health check display
    return entry.wg || entry.awg || null;
  }

  // ── Degradation check (discover mode) ────────────────────────────────────

  _checkDegradation(stats, waveLatency) {
    if (!stats) return null;

    if (stats.cpu > 80) {
      return `CPU ${stats.cpu.toFixed(1)}% > 80% (3-sample avg)`;
    }

    if (stats.loadAvg > 4.0) {
      return `Load avg ${stats.loadAvg.toFixed(2)} > 4.0`;
    }

    if (stats.packetDrops > (stats._prevDrops ?? 0) + 50) {
      return `Packet drops spiking (${stats._prevDrops} → ${stats.packetDrops})`;
    }

    // Latency more than 2× baseline
    if (waveLatency?.avgMs && this.baselineLatency?.avgMs) {
      const ratio = waveLatency.avgMs / this.baselineLatency.avgMs;
      if (ratio > 2) {
        return `Tunnel latency ${waveLatency.avgMs.toFixed(0)}ms > 2× baseline (${this.baselineLatency.avgMs.toFixed(0)}ms)`;
      }
    }

    return null;
  }

  // ── Peer definition builder ───────────────────────────────────────────────

  _buildPeerDefs(proto, startIndex, count) {
    const base = proto === 'wg'
      ? this.config.tunnels.wgBase
      : this.config.tunnels.awgBase;

    const defs = [];
    for (let i = 0; i < count; i++) {
      const peerNum = startIndex + i + 1;
      const octet   = peerNum + 1;
      if (octet > 254) throw new Error(`Tunnel IP pool exhausted for ${proto} (peer ${peerNum})`);

      defs.push({
        id:       `${peerNum}`,
        tunnelIP: `${base}.${octet}`,
      });
    }
    return defs;
  }

  // ── Cache persistence ────────────────────────────────────────────────────

  _persistCache() {
    try {
      fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true });
      fs.writeFileSync(this.cacheFile, JSON.stringify(this._cache, null, 2));
    } catch (e) {
      logger.warn(`Could not write peer cache: ${e.message}`);
    }
  }

  loadCacheFromDisk() {
    try {
      if (fs.existsSync(this.cacheFile)) {
        this._cache = JSON.parse(fs.readFileSync(this.cacheFile, 'utf8'));
        logger.log('SYSTEM', `Loaded peer cache: WG ${this._cache.wg.length} | AWG ${this._cache.awg.length}`);
        return this._cache;
      }
    } catch (e) {
      logger.warn(`Could not read peer cache: ${e.message}`);
    }
    return { wg: [], awg: [] };
  }

  clearCache() {
    try {
      if (fs.existsSync(this.cacheFile)) fs.unlinkSync(this.cacheFile);
    } catch (e) {
      // ignore
    }
    this._cache = { wg: [], awg: [] };
  }
}

module.exports = { WaveController };
