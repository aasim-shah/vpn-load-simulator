'use strict';

const fs     = require('fs');
const path   = require('path');
const ssh    = require('./ssh');
const logger = require('./logger');

class Monitor {
  constructor(targetConn, config) {
    this.targetConn = targetConn;
    this.config     = config;
    this.snapshots  = [];
    this._timer     = null;
    this._prevSnapshot = null;

    this._snapshotFile = path.join(
      process.cwd(),
      'tmp',
      `snapshots_${Date.now()}.json`
    );
    fs.mkdirSync(path.dirname(this._snapshotFile), { recursive: true });

    const workDir = config.remote.workDir;
    this.collectScript = `${workDir}/scripts/monitor/collect_stats.sh`;
  }

  start() {
    logger.log('MONITOR', `Started — collecting every ${this.config.monitor.interval}s`);
    logger.metricsHeader();

    const intervalMs = this.config.monitor.interval * 1000;
    this._timer = setInterval(async () => {
      try {
        const snap = await this.collectSnapshot();
        if (snap) this.printLiveRow(snap);
      } catch (e) {
        logger.warn(`Monitor collection failed: ${e.message}`);
      }
    }, intervalMs);
  }

  stop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    logger.log('MONITOR', `Stopped — ${this.snapshots.length} snapshots collected`);
  }

  getLatestSnapshot() {
    return this.snapshots.length > 0 ? this.snapshots[this.snapshots.length - 1] : null;
  }

  /**
   * Average stats over the last N snapshots (or all if fewer exist).
   * Returns the same shape as a snapshot, with averaged numeric fields.
   */
  getAveragedStats(lastN = 3) {
    if (this.snapshots.length === 0) return null;
    const window = this.snapshots.slice(-lastN);
    const avg = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;

    return {
      cpu:        avg(window.map(s => s.cpu)),
      memPercent: avg(window.map(s => s.memPercent)),
      loadAvg:    avg(window.map(s => s.loadAvg)),
      wg: {
        peers:      window[window.length - 1].wg.peers,
        active:     window[window.length - 1].wg.active,
        rxMbps:     avg(window.map(s => s.wg.rxMbps)),
        txMbps:     avg(window.map(s => s.wg.txMbps)),
      },
      awg: {
        peers:      window[window.length - 1].awg.peers,
        active:     window[window.length - 1].awg.active,
        rxMbps:     avg(window.map(s => s.awg.rxMbps)),
        txMbps:     avg(window.map(s => s.awg.txMbps)),
      },
      eth0: {
        rxMbps:     avg(window.map(s => s.eth0.rxMbps)),
        txMbps:     avg(window.map(s => s.eth0.txMbps)),
      },
      packetDrops: window[window.length - 1].packetDrops,
      _prevDrops:  window[0].packetDrops,
      sampleCount: window.length,
    };
  }

  async collectSnapshot() {
    const iface    = this.config.target.wg.interface;
    const awgIface = this.config.target.awg.interface;

    const result = await ssh.runCommand(
      this.targetConn,
      `bash ${this.collectScript} ${iface} ${awgIface} eth0`
    );

    const line = result.stdout.trim().split('\n').pop();
    if (!line || !line.includes('|')) {
      logger.warn(`Monitor: unexpected output: ${line}`);
      return null;
    }

    const parts = line.split('|');
    if (parts.length < 17) {
      logger.warn(`Monitor: short output (${parts.length} fields): ${line}`);
      return null;
    }

    const [
      timestamp, cpu, memUsed, memTotal, loadAvg,
      wgPeers, wgActive, wgRx, wgTx, wgHandshakes,
      awgPeers, awgActive, awgRx, awgTx,
      ethRx, ethTx, drops
    ] = parts.map(p => p.trim());

    const memUsedN  = parseInt(memUsed,  10) || 0;
    const memTotalN = parseInt(memTotal, 10) || 1;
    const memPercent = (memUsedN / memTotalN) * 100;

    const prev    = this._prevSnapshot;
    const elapsed = prev ? (parseInt(timestamp) - prev.rawTimestamp) : this.config.monitor.interval;

    function deltaMbps(curr, prevVal) {
      const delta = Math.max(0, parseInt(curr, 10) - parseInt(prevVal || 0, 10));
      return (delta * 8) / (elapsed * 1_000_000);
    }

    const snap = {
      timestamp:    new Date(parseInt(timestamp) * 1000).toISOString(),
      rawTimestamp: parseInt(timestamp),
      cpu:          parseFloat(cpu)     || 0,
      memUsed:      memUsedN,
      memTotal:     memTotalN,
      memPercent:   parseFloat(memPercent.toFixed(1)),
      loadAvg:      parseFloat(loadAvg) || 0,
      wg: {
        peers:      parseInt(wgPeers,      10) || 0,
        active:     parseInt(wgActive,     10) || 0,
        rxBytes:    parseInt(wgRx,         10) || 0,
        txBytes:    parseInt(wgTx,         10) || 0,
        handshakes: parseInt(wgHandshakes, 10) || 0,
        rxMbps: prev ? deltaMbps(wgRx, prev.wg.rxBytes) : 0,
        txMbps: prev ? deltaMbps(wgTx, prev.wg.txBytes) : 0,
      },
      awg: {
        peers:   parseInt(awgPeers,  10) || 0,
        active:  parseInt(awgActive, 10) || 0,
        rxBytes: parseInt(awgRx,     10) || 0,
        txBytes: parseInt(awgTx,     10) || 0,
        rxMbps:  prev ? deltaMbps(awgRx, prev.awg.rxBytes) : 0,
        txMbps:  prev ? deltaMbps(awgTx, prev.awg.txBytes) : 0,
      },
      eth0: {
        rxBytes: parseInt(ethRx, 10) || 0,
        txBytes: parseInt(ethTx, 10) || 0,
        rxMbps:  prev ? deltaMbps(ethRx, prev.eth0.rxBytes) : 0,
        txMbps:  prev ? deltaMbps(ethTx, prev.eth0.txBytes) : 0,
      },
      packetDrops: parseInt(drops, 10) || 0,
      totalPeers:  (parseInt(wgPeers, 10) || 0) + (parseInt(awgPeers, 10) || 0),
    };

    snap._prevDrops = prev ? prev.packetDrops : 0;

    this._prevSnapshot = snap;
    this.snapshots.push(snap);
    this._appendSnapshot(snap);

    return snap;
  }

  getSnapshots() {
    return this.snapshots;
  }

  detectDegradation() {
    if (this.snapshots.length < 3) return null;

    for (let i = 2; i < this.snapshots.length; i++) {
      const snap = this.snapshots[i];
      const prev = this.snapshots[i - 1];

      if (snap.cpu > 85) {
        return {
          degradedAt: snap.timestamp,
          peerCountAtDegradation: snap.totalPeers,
          cause: `CPU exceeded 85% (was ${snap.cpu.toFixed(1)}%)`,
        };
      }

      // Require 50+ drop spike sustained across 2 consecutive samples to avoid
      // false positives from background OS counter noise (7-drop spikes are normal).
      if (i >= 3) {
        const prev2 = this.snapshots[i - 2];
        if (
          snap.packetDrops > prev.packetDrops + 50 &&
          prev.packetDrops > prev2.packetDrops + 50
        ) {
          return {
            degradedAt: snap.timestamp,
            peerCountAtDegradation: snap.totalPeers,
            cause: `Packet drops spiking (${prev2.packetDrops} → ${prev.packetDrops} → ${snap.packetDrops})`,
          };
        }
      }

      // Throughput plateau: 3 consecutive samples flat while peer count grew.
      // Requires i >= 5 so that snapshots[i-5] is always a valid index.
      if (i >= 5) {
        const s0 = this.snapshots[i - 2];
        const s1 = this.snapshots[i - 1];
        const s2 = snap;
        // Use combined RX+TX so single-direction traffic doesn't trigger this.
        const ethMbps = [s0, s1, s2].map(s => s.eth0.rxMbps + s.eth0.txMbps);
        const maxMbps = Math.max(...ethMbps);
        const minMbps = Math.min(...ethMbps);
        // Only flag plateau if there was meaningful traffic (> 1 Mbps) and it stopped growing
        if (maxMbps > 1 && (maxMbps - minMbps) / maxMbps < 0.05 && snap.totalPeers > 0) {
          const peersBefore = this.snapshots[i - 5].totalPeers;
          if (snap.totalPeers > peersBefore + 10) {
            return {
              degradedAt: snap.timestamp,
              peerCountAtDegradation: snap.totalPeers,
              cause: `Throughput plateaued at ${maxMbps.toFixed(1)} Mbps despite ${snap.totalPeers - peersBefore} new peers`,
            };
          }
        }
      }
    }
    return null;
  }

  printLiveRow(snapshot) {
    logger.metricsRow(snapshot);
  }

  _appendSnapshot(snap) {
    try {
      fs.appendFileSync(this._snapshotFile, JSON.stringify(snap) + '\n');
    } catch (e) {
      // non-fatal
    }
  }
}

module.exports = { Monitor };
