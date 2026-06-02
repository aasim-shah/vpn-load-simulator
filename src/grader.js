'use strict';

/**
 * VPN Server Grader
 *
 * Scores a server on 4 dimensions (100 pts total) → letter grade + go/no-go.
 * Additionally computes a gaming suitability assessment (not part of the score).
 *
 * Inputs:
 *   speedProbe       — { downloadMbps, uploadMbps, pingMs }
 *   maxStablePeers   — peak stable peer count (from test or discover mode)
 *   latencyUnderLoad — { avgMs, jitterMs, lossPercent } at peak peer count (or null)
 *   stability        — { dropsOccurred, degradationReached, degradationPct, lossPercent }
 *
 * Output: { score, grade, goNoGo, breakdown, gamingSuitability }
 */

// ── Bandwidth (30 pts) ────────────────────────────────────────────────────────
function scoreBandwidth(downloadMbps) {
  if (downloadMbps >= 1000) return { points: 30, label: 'Exceptional (≥1 Gbps)' };
  if (downloadMbps >= 500)  return { points: 30, label: 'Excellent (≥500 Mbps)' };
  if (downloadMbps >= 200)  return { points: 27, label: 'Very Good (200–499 Mbps)' };
  if (downloadMbps >= 100)  return { points: 24, label: 'Good (100–199 Mbps)' };
  if (downloadMbps >= 25)   return { points: 18, label: 'Acceptable (25–99 Mbps)' };
  if (downloadMbps >= 5)    return { points: 10, label: 'Limited (5–24 Mbps)' };
  return                           { points:  0, label: 'Poor (<5 Mbps)' };
}

// ── Peer capacity (30 pts) ────────────────────────────────────────────────────
function scorePeers(maxStablePeers) {
  if (maxStablePeers >= 500) return { points: 30, label: 'Exceptional (≥500 peers)' };
  if (maxStablePeers >= 200) return { points: 30, label: 'Excellent (≥200 peers)' };
  if (maxStablePeers >= 100) return { points: 24, label: 'Good (100–199 peers)' };
  if (maxStablePeers >= 50)  return { points: 18, label: 'Acceptable (50–99 peers)' };
  if (maxStablePeers >= 10)  return { points: 10, label: 'Limited (10–49 peers)' };
  return                            { points:  0, label: 'Poor (<10 peers)' };
}

// ── Latency under load (20 pts) ───────────────────────────────────────────────
// Measured through VPN tunnel at peak peer count.
function scoreLatency(avgMs) {
  if (avgMs == null) return { points: 10, label: 'Unknown (no tunnel latency data — partial credit)' };
  if (avgMs <= 10)   return { points: 20, label: `Excellent (≤10ms tunnel avg)` };
  if (avgMs <= 20)   return { points: 20, label: `Excellent (≤20ms tunnel avg)` };
  if (avgMs <= 50)   return { points: 16, label: `Good (≤50ms tunnel avg)` };
  if (avgMs <= 100)  return { points: 12, label: `Acceptable (≤100ms tunnel avg)` };
  if (avgMs <= 200)  return { points:  6, label: `Poor (≤200ms tunnel avg)` };
  return                    { points:  0, label: `Bad (>200ms tunnel avg)` };
}

// ── Stability (20 pts) ────────────────────────────────────────────────────────
// degradationPct = what fraction of the tested peer count held before degradation.
function scoreStability({ dropsOccurred, degradationReached, degradationPct = 100, lossPercent = 0 }) {
  if (lossPercent > 5) {
    return { points: 0, label: `Critically unstable (${lossPercent.toFixed(1)}% packet loss)` };
  }
  if (lossPercent > 1) {
    return { points: 5, label: `Unstable (${lossPercent.toFixed(1)}% packet loss under load)` };
  }
  if (degradationReached && degradationPct < 50) {
    return { points: 3, label: `Early degradation (at ${Math.round(degradationPct)}% of max tested peers)` };
  }
  if (degradationReached && degradationPct < 80) {
    return { points: 8, label: `Moderate degradation (at ${Math.round(degradationPct)}% of max peers)` };
  }
  if (degradationReached) {
    return { points: 13, label: `Degradation at high load (${Math.round(degradationPct)}% of peers)` };
  }
  if (dropsOccurred && lossPercent > 0.1) {
    return { points: 15, label: `Minor drops with marginal loss (${lossPercent.toFixed(1)}%)` };
  }
  if (dropsOccurred) {
    return { points: 17, label: 'Minor packet drops (no sustained degradation)' };
  }
  return { points: 20, label: 'Fully stable — no drops, no degradation' };
}

// ── Gaming suitability (not scored — informational only) ──────────────────────
// WireGuard-based VPN tunnels for online gaming require:
//   - Jitter < 10ms (< 5ms = excellent)
//   - Latency < 50ms through tunnel (< 20ms = excellent)
//   - Packet loss < 0.1%
function scoreGaming(jitterMs, latencyMs, lossPct) {
  if (jitterMs == null) {
    return { suitable: null, tier: 'unknown', label: 'No tunnel latency data — cannot assess gaming suitability' };
  }

  const loss = lossPct ?? 0;

  if (jitterMs <= 5 && latencyMs <= 20 && loss === 0) {
    return {
      suitable: true, tier: 'excellent',
      label: `Excellent — jitter ${jitterMs.toFixed(1)}ms, ${latencyMs.toFixed(0)}ms latency, 0% loss`,
    };
  }
  if (jitterMs <= 10 && latencyMs <= 50 && loss <= 0.1) {
    return {
      suitable: true, tier: 'good',
      label: `Good — jitter ${jitterMs.toFixed(1)}ms, ${latencyMs.toFixed(0)}ms latency`,
    };
  }
  if (jitterMs <= 20 && latencyMs <= 100 && loss <= 1.0) {
    return {
      suitable: 'marginal', tier: 'marginal',
      label: `Marginal — jitter ${jitterMs.toFixed(1)}ms (fast-paced games may suffer)`,
    };
  }

  const reasons = [];
  if (jitterMs > 20)     reasons.push(`jitter ${jitterMs.toFixed(1)}ms > 20ms`);
  if (latencyMs > 100)   reasons.push(`latency ${latencyMs.toFixed(0)}ms > 100ms`);
  if (loss > 1.0)        reasons.push(`loss ${loss.toFixed(1)}% > 1%`);

  return {
    suitable: false, tier: 'poor',
    label: `Poor for gaming — ${reasons.join(', ')}`,
  };
}

// ── Grade & Go/No-Go ──────────────────────────────────────────────────────────
function scoreToGrade(score) {
  if (score >= 90) return 'A';
  if (score >= 75) return 'B';
  if (score >= 60) return 'C';
  if (score >= 45) return 'D';
  return 'F';
}

function gradeToGoNoGo(grade) {
  if (grade === 'A' || grade === 'B') return 'GO';
  if (grade === 'C') return 'CONDITIONAL';
  return 'NO-GO';
}

/**
 * @param {object|null} speedProbe       { downloadMbps, uploadMbps, pingMs }
 * @param {number}      maxStablePeers   highest peer count without degradation
 * @param {object|null} latencyUnderLoad { avgMs, jitterMs, lossPercent } or null
 * @param {object}      stability        { dropsOccurred, degradationReached, degradationPct, lossPercent }
 * @returns {{ score, grade, goNoGo, breakdown, gamingSuitability }}
 */
function gradeServer(speedProbe, maxStablePeers, latencyUnderLoad, stability) {
  const bw     = scoreBandwidth(speedProbe?.downloadMbps ?? 0);
  const peers  = scorePeers(maxStablePeers ?? 0);
  const lat    = scoreLatency(latencyUnderLoad?.avgMs ?? null);
  const stable = scoreStability(stability ?? {});

  const score  = bw.points + peers.points + lat.points + stable.points;
  const grade  = scoreToGrade(score);
  const goNoGo = gradeToGoNoGo(grade);

  const gaming = scoreGaming(
    latencyUnderLoad?.jitterMs   ?? null,
    latencyUnderLoad?.avgMs      ?? null,
    latencyUnderLoad?.lossPercent ?? 0,
  );

  return {
    score,
    grade,
    goNoGo,
    breakdown: {
      bandwidth: { points: bw.points,     max: 30, label: bw.label },
      peers:     { points: peers.points,  max: 30, label: peers.label },
      latency:   { points: lat.points,    max: 20, label: lat.label },
      stability: { points: stable.points, max: 20, label: stable.label },
    },
    gamingSuitability: gaming,
  };
}

module.exports = { gradeServer };
