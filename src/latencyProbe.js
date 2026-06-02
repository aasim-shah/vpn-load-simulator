'use strict';

const logger = require('./logger');

const PING_COUNT    = 5;    // 5 samples is enough for jitter/avg accuracy
const PING_INTERVAL = 0.2;  // 200ms between pings — full probe takes ~1s not 10s

/**
 * Parse the output of `ping -c N -q` into structured stats.
 * Handles both Linux and macOS ping formats.
 *
 * Returns null if the output can't be parsed.
 */
function parsePingOutput(stdout) {
  if (!stdout) return null;

  // Packet loss line: "10 packets transmitted, 9 received, 10% packet loss"
  const lossMatch = stdout.match(/(\d+)%\s+packet loss/);
  const lossPercent = lossMatch ? parseFloat(lossMatch[1]) : 0;

  // RTT line (Linux): "rtt min/avg/max/mdev = 8.123/10.456/14.789/1.345 ms"
  // RTT line (macOS): "round-trip min/avg/max/stddev = 8.123/10.456/14.789/1.345 ms"
  const rttMatch = stdout.match(/(?:rtt|round-trip)\s+min\/avg\/max\/(?:mdev|stddev)\s*=\s*([\d.]+)\/([\d.]+)\/([\d.]+)\/([\d.]+)/);
  if (!rttMatch) return null;

  return {
    minMs:       parseFloat(rttMatch[1]),
    avgMs:       parseFloat(rttMatch[2]),
    maxMs:       parseFloat(rttMatch[3]),
    jitterMs:    parseFloat(rttMatch[4]),
    lossPercent,
  };
}

/**
 * Measure raw network latency from the load VPS to the target server's public IP.
 * Run once before any peers are deployed — establishes the unloaded baseline.
 *
 * Returns { minMs, avgMs, maxMs, jitterMs, lossPercent } or null on failure.
 */
async function measureBaseline(loadConn, targetPublicIP, ssh) {
  logger.log('LATENCY', `Baseline ping: load VPS → ${targetPublicIP} (${PING_COUNT} packets)...`);

  try {
    const res = await ssh.runCommand(
      loadConn,
      `ping -c ${PING_COUNT} -i ${PING_INTERVAL} -q ${targetPublicIP} 2>/dev/null`,
      { timeout: (PING_COUNT * 2 + 5) * 1000 }
    );

    const stats = parsePingOutput(res.stdout);
    if (!stats) {
      logger.warn(`LATENCY: could not parse baseline ping output — skipping`);
      return null;
    }

    logger.log('LATENCY', `Baseline: avg ${stats.avgMs.toFixed(1)}ms | jitter ${stats.jitterMs.toFixed(1)}ms | loss ${stats.lossPercent}%`);
    return stats;
  } catch (e) {
    logger.warn(`LATENCY: baseline measurement failed: ${e.message}`);
    return null;
  }
}

/**
 * Measure tunnel latency from inside peer namespaces to the VPN server's tunnel IP.
 * Samples up to maxSamples active peers and averages their results.
 *
 * peerSample  — array of peer objects with { id, tunnelIP } (from WaveController)
 * tunnelGateway — server's tunnel IP visible from inside the peer (e.g. "10.8.0.1")
 * protocol    — 'wg' or 'awg' (determines namespace name prefix)
 *
 * Returns { minMs, avgMs, maxMs, jitterMs, lossPercent, sampledPeers } or null.
 */
async function measureTunnelLatency(loadConn, peerSample, tunnelGateway, protocol, ssh, maxSamples = 10) {
  if (!peerSample || peerSample.length === 0) return null;

  // Pick up to maxSamples peers at evenly-spaced intervals
  const step      = Math.max(1, Math.floor(peerSample.length / maxSamples));
  const sampled   = [];
  for (let i = 0; i < peerSample.length && sampled.length < maxSamples; i += step) {
    sampled.push(peerSample[i]);
  }

  const prefix = protocol === 'wg' ? 'wg_ns' : 'awg_ns';

  logger.log('LATENCY', `Tunnel ping via ${sampled.length} ${protocol.toUpperCase()} peers → ${tunnelGateway}...`);

  const results = [];
  for (const peer of sampled) {
    const ns = `${prefix}_${peer.id}`;
    try {
      const res = await ssh.runCommand(
        loadConn,
        `ip netns exec ${ns} ping -c ${PING_COUNT} -i ${PING_INTERVAL} -q ${tunnelGateway} 2>/dev/null`,
        { timeout: (PING_COUNT * 2 + 5) * 1000 }
      );
      const stats = parsePingOutput(res.stdout);
      if (stats) {
        results.push(stats);
      } else {
        logger.warn(`LATENCY: no RTT data from ${ns} → ${tunnelGateway} (tunnel down or ICMP blocked)`);
      }
    } catch (e) {
      logger.warn(`LATENCY: ping from ${ns} failed: ${e.message}`);
    }
  }

  if (results.length === 0) {
    logger.warn(`LATENCY: all tunnel ping samples failed`);
    return null;
  }

  const avg = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;

  const merged = {
    minMs:        parseFloat(Math.min(...results.map(r => r.minMs)).toFixed(2)),
    avgMs:        parseFloat(avg(results.map(r => r.avgMs)).toFixed(2)),
    maxMs:        parseFloat(Math.max(...results.map(r => r.maxMs)).toFixed(2)),
    jitterMs:     parseFloat(avg(results.map(r => r.jitterMs)).toFixed(2)),
    lossPercent:  parseFloat(avg(results.map(r => r.lossPercent)).toFixed(1)),
    sampledPeers: results.length,
  };

  logger.log('LATENCY', `Tunnel: avg ${merged.avgMs}ms | jitter ${merged.jitterMs}ms | loss ${merged.lossPercent}% (${merged.sampledPeers} peers sampled)`);
  return merged;
}

module.exports = { measureBaseline, measureTunnelLatency, parsePingOutput };
