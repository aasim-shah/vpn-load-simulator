'use strict';

const ssh    = require('./ssh');
const logger = require('./logger');

class TrafficGenerator {
  constructor(loadConn, config) {
    this.loadConn = loadConn;
    this.config   = config;

    const workDir = config.remote.workDir;
    this.scripts = {
      batch: `${workDir}/scripts/traffic/start_traffic_batch.sh`,
      ping:  `${workDir}/scripts/traffic/ping_peer.sh`,
      iperf: `${workDir}/scripts/traffic/iperf_peer.sh`,
    };
  }

  /**
   * Start traffic for all peers in one SSH call using the batch script.
   * This avoids the per-peer SSH channel limit (OpenSSH default MaxSessions=10).
   *
   * protocol = 'wg' | 'awg'
   * peers    = [{ id, tunnelIP }]
   */
  async startTrafficBatch(protocol, peers) {
    if (peers.length === 0) return;

    const base = protocol === 'wg'
      ? this.config.tunnels.wgBase
      : this.config.tunnels.awgBase;
    const gatewayIP = `${base}.1`;

    const namespaces = peers.map(p => `${protocol}_ns_${p.id}`);
    const mode       = this.config.traffic.mode;
    const interval   = this.config.traffic.pingInterval;
    const bw         = this.config.traffic.iperfBandwidth;

    // AWG peers get ports offset by wgPeerCount so WG and AWG never share an iperf3 server
    const portOffset = protocol === 'awg' ? this.config.peers.wg : 0;

    logger.log(protocol.toUpperCase(), `Starting ${mode} traffic for ${peers.length} peers...`);

    // All namespaces passed as arguments to a single script — one SSH channel
    const nsArgs = namespaces.join(' ');
    // Timeout: 90s handshake-wait + 30s retry + parallel verify + iperf3 launch + margin
    const result = await ssh.runCommand(
      this.loadConn,
      `bash ${this.scripts.batch} ${mode} ${gatewayIP} ${interval} ${bw} ${portOffset} ${nsArgs}`,
      { timeout: 420_000 }
    );

    if (!result.stdout.includes('TRAFFIC_BATCH_STARTED')) {
      logger.warn(`Traffic batch may not have started: ${result.stdout.trim().slice(0, 200)}`);
    }

    // Log per-tunnel warnings and parse summary counts from script output
    // Script outputs lines like:  WARN:wg_ns_3:no_handshake
    // and a final line like:      TRAFFIC_BATCH_STARTED:25_started_24_tunnels_up_1_down
    let tunnelStats = null;
    for (const line of result.stdout.split('\n')) {
      if (line.startsWith('WARN:')) {
        logger.warn(`Traffic: ${line}`);
      } else if (line.startsWith('IPERF_STATUS:')) {
        logger.log(protocol.toUpperCase(), `iperf3 status — ${line.slice('IPERF_STATUS:'.length)}`);
      } else if (line.startsWith('TRAFFIC_BATCH_STARTED:')) {
        const m = line.match(/(\d+)_started_(\d+)_tunnels_up_(\d+)_down/);
        if (m) {
          tunnelStats = {
            started: parseInt(m[1], 10),
            up:      parseInt(m[2], 10),
            down:    parseInt(m[3], 10),
          };
          logger.log(protocol.toUpperCase(),
            `Tunnel check: ${tunnelStats.up}/${tunnelStats.started} up` +
            (tunnelStats.down > 0 ? `, ${tunnelStats.down} with no handshake` : ' ✓')
          );
        }
      }
    }
    return tunnelStats;
  }

  /**
   * Start traffic for a single peer (used when calling peer-by-peer if needed).
   */
  async startTraffic(protocol, peerId, targetIP) {
    const ns   = `${protocol}_ns_${peerId}`;
    const mode = this.config.traffic.mode;

    if (mode === 'ping' || mode === 'both') {
      await this.startPing(ns, targetIP);
    }
    if (mode === 'iperf' || mode === 'both') {
      await this.startIperf(ns, targetIP);
    }
  }

  async startPing(namespace, targetIP) {
    const result = await ssh.runCommand(
      this.loadConn,
      `bash ${this.scripts.ping} ${namespace} ${targetIP} ${this.config.traffic.pingInterval}`
    );
    if (!result.stdout.includes('PING_STARTED')) {
      logger.warn(`Ping may not have started in ${namespace}: ${result.stdout.trim()}`);
    }
  }

  async startIperf(namespace, targetIP) {
    const result = await ssh.runCommand(
      this.loadConn,
      `bash ${this.scripts.iperf} ${namespace} ${targetIP} ${this.config.traffic.iperfBandwidth}`
    );
    if (!result.stdout.includes('IPERF_STARTED')) {
      logger.warn(`iperf3 may not have started in ${namespace}: ${result.stdout.trim()}`);
    }
  }

  /**
   * Kill all tracked ping and iperf processes on the load VPS.
   */
  async stopAllTraffic() {
    logger.log('SYSTEM', 'Stopping all traffic processes on load VPS...');
    // Kill by name (fast, works for any number of peers), then clean up PID files
    await ssh.runCommand(
      this.loadConn,
      `pkill -f "iperf3 -c" 2>/dev/null; pkill -f "ping -" 2>/dev/null; rm -f /tmp/ping_*.pid /tmp/iperf_*.pid; true`,
      { timeout: 30_000 }
    );
    // Safety net: kill by name inside any remaining namespaces
    await ssh.runCommand(
      this.loadConn,
      `for NS in $(ip netns list 2>/dev/null | awk '{print $1}'); do ip netns exec $NS pkill -f ping 2>/dev/null || true; ip netns exec $NS pkill -f iperf3 2>/dev/null || true; done`,
      { timeout: 60_000 }
    );
  }
}

module.exports = { TrafficGenerator };
