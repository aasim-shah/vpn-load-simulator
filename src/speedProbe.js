'use strict';

const logger = require('./logger');

const TIMEOUT_SECS = 20; // per curl endpoint attempt
const MIN_VALID_BPS = 50_000; // ~0.4 Mbps — discard anything below this as throttled/failed

// Download endpoints tried in order after speedtest-cli fails.
// Cloudflare is last — it throttles datacenter/VPN server IPs to ~1 Mbps.
// The others are neutral CDN/hosting test files that don't discriminate.
const DL_ENDPOINTS = [
  // Hetzner (US-East) — fastest for North America VPS, no throttling
  'https://ash-speed.hetzner.com/100MB.bin',
  // Hetzner (EU) — fallback
  'https://fsn-speed.hetzner.com/100MB.bin',
  // Tele2 (classic public speedtest, neutral)
  'http://speedtest.tele2.net/10MB.zip',
  // Cloudflare — last resort; throttled for datacenter IPs
  'https://speed.cloudflare.com/__down?bytes=26214400',
];

// Upload: pipe urandom into a throwaway endpoint that accepts POST bodies
const UL_ENDPOINT = 'https://ash-speed.hetzner.com/upload.php';

// speedtest-cli: streamed from GitHub — no install needed, python3 is ubiquitous
const SPEEDTEST_CMD =
  `curl -s --max-time 15 https://raw.githubusercontent.com/sivel/speedtest-cli/master/speedtest.py | python3 - --simple 2>/dev/null`;

/**
 * Attempt speedtest-cli via `curl | python3`.
 * Returns { downloadMbps, uploadMbps, pingMs } or null if it fails.
 */
async function trySpeedtestCli(conn, ssh) {
  logger.log('PROBE', 'Trying speedtest-cli (curl | python3)...');
  try {
    const res = await ssh.runCommand(conn, SPEEDTEST_CMD, { timeout: 90_000 });
    const out = res.stdout.trim();

    // Output format:
    //   Ping: 30.744 ms
    //   Download: 4.02 Mbit/s
    //   Upload: 4.43 Mbit/s
    const pingMatch     = out.match(/Ping:\s+([\d.]+)\s*ms/i);
    const downloadMatch = out.match(/Download:\s+([\d.]+)\s*Mbit\/s/i);
    const uploadMatch   = out.match(/Upload:\s+([\d.]+)\s*Mbit\/s/i);

    if (!downloadMatch) {
      logger.warn(`PROBE: speedtest-cli output unrecognised — falling back to curl endpoints`);
      return null;
    }

    const downloadMbps = parseFloat(downloadMatch[1]);
    const uploadMbps   = uploadMatch   ? parseFloat(uploadMatch[1])  : 0;
    const pingMs       = pingMatch     ? parseFloat(pingMatch[1])    : null;

    if (downloadMbps < 0.1) {
      logger.warn(`PROBE: speedtest-cli returned ${downloadMbps} Mbps — too low, falling back`);
      return null;
    }

    logger.log('PROBE', `speedtest-cli: DL ${downloadMbps} Mbps | UL ${uploadMbps} Mbps${pingMs != null ? ` | Ping ${pingMs} ms` : ''}`);
    return { downloadMbps, uploadMbps, pingMs };
  } catch (e) {
    logger.warn(`PROBE: speedtest-cli failed: ${e.message} — falling back to curl endpoints`);
    return null;
  }
}

/**
 * Runs a pre-test speed probe on the TARGET server via SSH.
 *
 * Strategy:
 *   1. speedtest-cli (curl | python3) — most accurate, neutral to datacenter IPs
 *   2. curl download from ranked neutral endpoints (stops at first good result)
 *   3. curl upload via urandom pipe (if speedtest-cli didn't already measure it)
 *   4. Fall back to NIC speed if all endpoints fail
 *
 * Returns { nicSpeedMbps, downloadMbps, uploadMbps, pingMs, effectiveMbps }
 */
async function runSpeedProbe(loadConn, targetConn, config, ssh) {
  // ── 0. Manual override — skip probe entirely ───────────────────────────────
  if (config.capacity?.linkSpeedMbps) {
    const mbps = config.capacity.linkSpeedMbps;
    logger.log('PROBE', `Link speed manually configured: ${mbps} Mbps (LINK_SPEED_MBPS) — skipping probe`);
    return { nicSpeedMbps: mbps, downloadMbps: mbps, uploadMbps: mbps, pingMs: null, effectiveMbps: mbps };
  }

  logger.log('PROBE', 'Running pre-test speed probe on target server...');

  // ── 1. NIC speed ───────────────────────────────────────────────────────────
  const nicRes = await ssh.runCommand(
    targetConn,
    `cat /sys/class/net/eth0/speed 2>/dev/null \
      || cat /sys/class/net/ens3/speed 2>/dev/null \
      || cat /sys/class/net/ens18/speed 2>/dev/null \
      || echo 0`
  );
  const nicRaw       = parseInt(nicRes.stdout.trim(), 10);
  const nicSpeedMbps = nicRaw > 0 ? nicRaw : 1000;

  if (nicRaw <= 0) {
    logger.log('PROBE', `NIC speed unavailable (reported ${nicRaw}) — assuming 1000 Mbps`);
  } else {
    logger.log('PROBE', `NIC speed: ${nicSpeedMbps} Mbps`);
  }

  // ── 2. speedtest-cli (primary method) ─────────────────────────────────────
  const stResult = await trySpeedtestCli(targetConn, ssh);
  if (stResult) {
    const effectiveMbps = stResult.downloadMbps;
    logger.log('PROBE', [
      `NIC: ${nicSpeedMbps} Mbps`,
      `Download: ${stResult.downloadMbps} Mbps`,
      `Upload: ${stResult.uploadMbps > 0 ? stResult.uploadMbps + ' Mbps' : 'N/A'}`,
      stResult.pingMs != null ? `Ping: ${stResult.pingMs} ms` : null,
      `→ Using ${effectiveMbps} Mbps as bandwidth ceiling`,
    ].filter(Boolean).join(' | '));
    return { nicSpeedMbps, ...stResult, effectiveMbps };
  }

  // ── 3. curl download fallback — try each endpoint ─────────────────────────
  let downloadMbps = 0;
  let usedEndpoint = '';

  for (const url of DL_ENDPOINTS) {
    const label = url.replace(/^https?:\/\//, '').split('/')[0];
    logger.log('PROBE', `Download test via ${label}...`);

    const res = await ssh.runCommand(
      targetConn,
      `curl -o /dev/null -s -w "%{speed_download}" --max-time ${TIMEOUT_SECS} "${url}" 2>/dev/null`,
      { timeout: (TIMEOUT_SECS + 10) * 1000 }
    );

    const bps = parseFloat(res.stdout.trim());
    if (isFinite(bps) && bps >= MIN_VALID_BPS) {
      downloadMbps = Math.round((bps * 8) / 1_000_000);
      usedEndpoint = label;
      logger.log('PROBE', `Download: ${downloadMbps} Mbps (via ${label})`);
      break;
    }

    logger.warn(`PROBE: ${label} returned ${Math.round((bps * 8) / 1_000_000) || 0} Mbps — below threshold, trying next endpoint`);
  }

  // ── 4. curl upload fallback ────────────────────────────────────────────────
  let uploadMbps = 0;

  if (downloadMbps > 0) {
    logger.log('PROBE', `Upload test via ${usedEndpoint}...`);

    const upRes = await ssh.runCommand(
      targetConn,
      `dd if=/dev/urandom bs=1048576 count=20 2>/dev/null \
        | curl -o /dev/null -s -w "%{speed_upload}" --max-time ${TIMEOUT_SECS} \
          -T - "${UL_ENDPOINT}" 2>/dev/null`,
      { timeout: (TIMEOUT_SECS + 15) * 1000 }
    );

    const upBps = parseFloat(upRes.stdout.trim());
    if (isFinite(upBps) && upBps >= MIN_VALID_BPS) {
      uploadMbps = Math.round((upBps * 8) / 1_000_000);
      logger.log('PROBE', `Upload: ${uploadMbps} Mbps`);
    } else {
      logger.warn(`PROBE: upload test returned ${Math.round((upBps * 8) / 1_000_000) || 0} Mbps — skipping`);
    }
  }

  if (downloadMbps === 0) {
    logger.warn('PROBE: all download endpoints failed or were throttled — using NIC speed as ceiling');
  }

  const effectiveMbps = downloadMbps > 0 ? downloadMbps : nicSpeedMbps;

  logger.log('PROBE', [
    `NIC: ${nicSpeedMbps} Mbps`,
    `Download: ${downloadMbps > 0 ? downloadMbps + ' Mbps' : 'N/A'}`,
    `Upload: ${uploadMbps   > 0 ? uploadMbps   + ' Mbps' : 'N/A'}`,
    `→ Using ${effectiveMbps} Mbps as bandwidth ceiling`,
  ].join(' | '));

  return { nicSpeedMbps, downloadMbps, uploadMbps, pingMs: null, effectiveMbps };
}

module.exports = { runSpeedProbe };
