'use strict';

// ANSI color codes — no external dependencies
const C = {
  reset:   '\x1b[0m',
  bold:    '\x1b[1m',
  green:   '\x1b[32m',
  cyan:    '\x1b[36m',
  magenta: '\x1b[35m',
  yellow:  '\x1b[33m',
  gray:    '\x1b[90m',
  white:   '\x1b[37m',
  red:     '\x1b[31m',
  bgRed:   '\x1b[41m',
};

const PREFIX_COLORS = {
  'WG':      C.green,
  'AWG':     C.cyan,
  'WAVE':    C.magenta,
  'MONITOR': C.yellow,
  'SSH':     C.gray,
  'SYSTEM':  C.white,
  'ERROR':   C.red + C.bold,
  'WARN':    C.yellow + C.bold,
};

function timestamp() {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function log(prefix, msg) {
  const color = PREFIX_COLORS[prefix] || C.white;
  const tag = `[${prefix}]`.padEnd(10);
  process.stdout.write(`${C.gray}${timestamp()}${C.reset} ${color}${tag}${C.reset} ${msg}\n`);
}

function warn(msg) {
  log('WARN', msg);
}

function error(msg) {
  log('ERROR', msg);
}

function divider(label) {
  const line = '━'.repeat(50);
  process.stdout.write(`\n${C.magenta}${line}${C.reset}\n`);
  if (label) {
    process.stdout.write(`${C.bold}${label}${C.reset}\n`);
    process.stdout.write(`${C.magenta}${line}${C.reset}\n`);
  }
}

// Live metrics row — shown every MONITOR_INTERVAL seconds
function metricsRow(snapshot) {
  const cpu    = parseFloat(snapshot.cpu) || 0;
  const drops  = parseInt(snapshot.packetDrops) || 0;
  const prev   = snapshot._prevDrops || 0;

  let rowColor;
  if (cpu > 80 || drops > prev + 10) rowColor = C.red;
  else if (cpu > 60 || drops > 0)    rowColor = C.yellow;
  else                                rowColor = C.green;

  const time     = timestamp();
  const memPct   = snapshot.memPercent ? `${snapshot.memPercent.toFixed(0)}%` : '?%';
  const wgActive = snapshot.wg  ? `${snapshot.wg.active}/${snapshot.wg.peers}`   : '0/0';
  const awgActive= snapshot.awg ? `${snapshot.awg.active}/${snapshot.awg.peers}` : '0/0';
  const wgMbps   = snapshot.wg  ? `${((snapshot.wg.rxMbps  || 0) + (snapshot.wg.txMbps  || 0)).toFixed(1)}` : '0.0';
  const awgMbps  = snapshot.awg ? `${((snapshot.awg.rxMbps || 0) + (snapshot.awg.txMbps || 0)).toFixed(1)}` : '0.0';
  const ethMbps  = snapshot.eth0? `${((snapshot.eth0.rxMbps|| 0) + (snapshot.eth0.txMbps|| 0)).toFixed(1)}` : '0.0';

  process.stdout.write(
    `${C.gray}${time}${C.reset} ${rowColor}` +
    `  ${String(cpu.toFixed(0) + '%').padEnd(5)} ` +
    `  ${memPct.padEnd(5)} ` +
    `  ${wgActive.padEnd(10)} ` +
    `  ${wgMbps.padEnd(8)} ` +
    `  ${awgActive.padEnd(11)} ` +
    `  ${awgMbps.padEnd(9)} ` +
    `  ${ethMbps.padEnd(9)} ` +
    `  ${drops}` +
    `${C.reset}\n`
  );
}

function metricsHeader() {
  const header =
    `${'TIME'.padEnd(8)}  ${'CPU'.padEnd(5)}  ${'MEM%'.padEnd(5)}  ${'WG act/tot'.padEnd(10)}  ${'WG_Mbps'.padEnd(8)}  ${'AWG act/tot'.padEnd(11)}  ${'AWG_Mbps'.padEnd(9)}  ${'ETH_Mbps'.padEnd(9)}  DROPS`;
  const underline = '─'.repeat(header.length);
  process.stdout.write(`${C.bold}${header}${C.reset}\n${C.gray}${underline}${C.reset}\n`);
}

/**
 * Print a per-wave health summary box.
 *
 * stats       = output of monitor.getAveragedStats()
 * waveLabel   = e.g. "Wave 1 — 25 WG peers"
 * tunnelStats = { started, up, down } from traffic batch output
 * latency     = { avgMs, jitterMs, lossPercent } from latencyProbe (optional)
 */
function waveHealth(waveLabel, stats, tunnelStats, latency = null) {
  const line  = '─'.repeat(52);
  const thick = '━'.repeat(52);

  function statusIcon(ok)  { return ok ? `${C.green}✓${C.reset}` : `${C.red}✗${C.reset}`; }
  function warnIcon(ok)    { return ok ? `${C.green}✓${C.reset}` : `${C.yellow}⚠${C.reset}`; }

  // Thresholds
  const cpuOk   = stats.cpu        < 60;
  const cpuWarn = stats.cpu        < 80;
  const memOk   = stats.memPercent < 75;
  const memWarn = stats.memPercent < 90;
  const loadOk  = stats.loadAvg    < 2.0;
  const loadWarn= stats.loadAvg    < 4.0;

  const wgPeers  = stats.wg.peers;
  const wgActive = stats.wg.active;
  const wgPct    = wgPeers > 0 ? Math.round((wgActive / wgPeers) * 100) : 0;
  const tunnelOk = !tunnelStats || tunnelStats.down === 0;
  const activeOk = wgPct >= 90;

  const wgMbps  = (stats.wg.rxMbps  + stats.wg.txMbps).toFixed(2);
  const ethMbps = (stats.eth0.rxMbps + stats.eth0.txMbps).toFixed(2);
  const newDrops= stats.packetDrops - (stats._prevDrops || 0);

  // Overall verdict — use delta drops, not cumulative (server starts with non-zero drops)
  const healthy =
    (cpuOk || cpuWarn) &&
    (memOk || memWarn) &&
    (loadOk || loadWarn) &&
    newDrops < 5 &&
    activeOk;

  const verdict = healthy
    ? `${C.bold}${C.green}✓ HEALTHY — safe to continue${C.reset}`
    : `${C.bold}${C.yellow}⚠ DEGRADED — review before next wave${C.reset}`;

  process.stdout.write(`\n${C.cyan}${thick}${C.reset}\n`);
  process.stdout.write(`${C.bold}${C.cyan}  WAVE HEALTH CHECK — ${waveLabel}${C.reset}\n`);
  process.stdout.write(`${C.cyan}${thick}${C.reset}\n`);

  // Tunnel connectivity
  if (tunnelStats) {
    const tIcon = statusIcon(tunnelStats.down === 0);
    process.stdout.write(
      `  Tunnels up:    ${tIcon} ${tunnelStats.up}/${tunnelStats.started}` +
      (tunnelStats.down > 0 ? `  ${C.red}(${tunnelStats.down} failed to handshake)${C.reset}` : '') +
      '\n'
    );
  }

  // WG active peers
  const aIcon = warnIcon(activeOk);
  process.stdout.write(`  Active peers:  ${aIcon} ${wgActive}/${wgPeers} (${wgPct}% handshaked)\n`);

  process.stdout.write(`${C.gray}  ${line}${C.reset}\n`);

  // CPU
  const cpuColor = cpuOk ? C.green : cpuWarn ? C.yellow : C.red;
  process.stdout.write(
    `  CPU:           ${cpuColor}${stats.cpu.toFixed(1)}%${C.reset}` +
    `  ${cpuOk ? '✓ OK' : cpuWarn ? '⚠ moderate' : '✗ HIGH'}\n`
  );

  // Memory
  const memColor = memOk ? C.green : memWarn ? C.yellow : C.red;
  process.stdout.write(
    `  RAM:           ${memColor}${stats.memPercent.toFixed(1)}%${C.reset}` +
    `  ${memOk ? '✓ OK' : memWarn ? '⚠ moderate' : '✗ HIGH'}\n`
  );

  // Load average
  const loadColor = loadOk ? C.green : loadWarn ? C.yellow : C.red;
  process.stdout.write(
    `  Load avg:      ${loadColor}${stats.loadAvg.toFixed(2)}${C.reset}` +
    `  ${loadOk ? '✓ OK' : loadWarn ? '⚠ elevated' : '✗ HIGH'}\n`
  );

  process.stdout.write(`${C.gray}  ${line}${C.reset}\n`);

  // Throughput
  const activeTraffic = parseFloat(wgMbps) > 0.01;
  const trafIcon = activeTraffic ? `${C.green}✓ Active${C.reset}` : `${C.yellow}⚠ Idle${C.reset}`;
  process.stdout.write(`  WG throughput: ${wgMbps} Mbps  ${trafIcon}\n`);
  process.stdout.write(`  ETH0 total:    ${ethMbps} Mbps\n`);

  // Drops
  const dropColor = newDrops === 0 ? C.green : C.red;
  process.stdout.write(
    `  Packet drops:  ${dropColor}${newDrops > 0 ? `+${newDrops} new` : 'none'}${C.reset}  ` +
    `(cumulative: ${stats.packetDrops})\n`
  );

  // Latency (if measured)
  if (latency) {
    const latColor = latency.avgMs <= 50 ? C.green : latency.avgMs <= 100 ? C.yellow : C.red;
    const lossColor = latency.lossPercent === 0 ? C.green : latency.lossPercent < 1 ? C.yellow : C.red;
    process.stdout.write(`${C.gray}  ${line}${C.reset}\n`);
    process.stdout.write(
      `  Tunnel RTT:    ${latColor}${latency.avgMs.toFixed(1)}ms avg${C.reset}` +
      `  jitter ${latency.jitterMs.toFixed(1)}ms` +
      `  loss ${lossColor}${latency.lossPercent}%${C.reset}` +
      `  (${latency.sampledPeers} peers sampled)\n`
    );
  }

  if (stats.sampleCount !== undefined) {
    process.stdout.write(`${C.gray}  Averaged over ${stats.sampleCount} snapshot(s)${C.reset}\n`);
  }

  process.stdout.write(`${C.cyan}${thick}${C.reset}\n`);
  process.stdout.write(`  ${verdict}\n`);
  process.stdout.write(`${C.cyan}${thick}${C.reset}\n\n`);
}

// Print a simple table with headers and rows
function table(headers, rows) {
  const colWidths = headers.map((h, i) =>
    Math.max(h.length, ...rows.map(r => String(r[i] || '').length))
  );

  const headerLine = headers.map((h, i) => h.padEnd(colWidths[i])).join('  ');
  const divLine = colWidths.map(w => '─'.repeat(w)).join('──');

  process.stdout.write(`${C.bold}${headerLine}${C.reset}\n`);
  process.stdout.write(`${C.gray}${divLine}${C.reset}\n`);

  for (const row of rows) {
    const line = row.map((cell, i) => String(cell || '').padEnd(colWidths[i])).join('  ');
    process.stdout.write(`${line}\n`);
  }
}

module.exports = { log, warn, error, divider, metricsRow, metricsHeader, waveHealth, table, C };
