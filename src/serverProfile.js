'use strict';

const fs   = require('fs');
const path = require('path');
const logger = require('./logger');

// ── Collection script ─────────────────────────────────────────────────────────
// Runs as ONE SSH channel (base64-piped to bash) to stay under MaxSessions.
// Every line is `echo "KEY=value"` — output always ends with \n.
const COLLECT_SCRIPT = [
  'echo "CPU_CORES=$(nproc 2>/dev/null || echo 1)"',
  'echo "CPU_MODEL=$(grep \'model name\' /proc/cpuinfo | head -1 | cut -d: -f2 | xargs 2>/dev/null || echo Unknown)"',
  // CPU frequency: try cpuinfo first, then lscpu
  'echo "CPU_FREQ=$(grep -m1 \'cpu MHz\' /proc/cpuinfo 2>/dev/null | awk -F: \'{printf "%.2f", $2/1000}\' || lscpu 2>/dev/null | grep \'CPU MHz\' | awk \'{printf "%.2f", $3/1000}\' || echo 0)"',
  'echo "RAM=$(free -m | awk \'/^Mem:/{print $2, $3, $4, $7}\')"',
  'echo "DISK=$(df -BG / | awk \'NR==2{gsub(/G/,"",$2); gsub(/G/,"",$4); print $2, $4}\')"',
  'echo "OS=$(lsb_release -ds 2>/dev/null || grep -m1 PRETTY_NAME /etc/os-release | cut -d= -f2 | tr -d \'"\' || cat /etc/issue | head -1 || echo Unknown)"',
  'echo "KERNEL=$(uname -r)"',
  'echo "HOSTNAME=$(hostname -f 2>/dev/null || hostname)"',
  'echo "UPTIME=$(awk \'{printf "%.0f", $1}\' /proc/uptime)"',
  // MTU: try multiple common interface names
  'echo "MTU=$(ip link show eth0 2>/dev/null | grep -oP \'(?<=mtu )\\d+\' | head -1 || ip link show ens3 2>/dev/null | grep -oP \'(?<=mtu )\\d+\' | head -1 || ip link show ens18 2>/dev/null | grep -oP \'(?<=mtu )\\d+\' | head -1 || echo 1500)"',
  'echo "LOADAVG=$(awk \'{print $1, $2, $3}\' /proc/loadavg)"',
  'echo "WG_IFACES=$(wg show interfaces 2>/dev/null | xargs || echo)"',
  'echo "AWG_IFACES=$(awg show interfaces 2>/dev/null | xargs || echo)"',
  'echo "WG_PEERS=$(wg show all 2>/dev/null | grep -c \'^peer:\' || echo 0)"',
  'echo "AWG_PEERS=$(awg show all 2>/dev/null | grep -c \'^peer:\' || echo 0)"',
  'echo "OVPN=$(ip link show tun0 2>/dev/null | grep -c tun0 || echo 0)"',
  // WireGuard kernel memory: read from /proc if available
  'echo "WG_MEM=$(cat /proc/net/dev_snmp6/wg0 2>/dev/null | wc -l || echo 0)"',
].join('\n');

/**
 * Parse KEY=value output into an object.
 * Splits on the FIRST '=' only, so values containing '=' are handled correctly.
 */
function _parseKV(stdout) {
  const kv = {};
  for (const line of stdout.split('\n')) {
    const idx = line.indexOf('=');
    if (idx > 0) kv[line.slice(0, idx)] = line.slice(idx + 1);
  }
  return kv;
}

/**
 * Captures a comprehensive snapshot of a VPN server's initial state.
 * Uses exactly 2 SSH channels — safe on any server regardless of MaxSessions.
 */
async function buildServerProfile(targetConn, config, ssh, speedProbe) {
  logger.log('PROBE', 'Building server profile...');

  // ── Channel 1: all system/VPN metrics in one shot ─────────────────────────
  const encoded = Buffer.from(COLLECT_SCRIPT).toString('base64');
  const sysRes  = await ssh.runCommand(
    targetConn,
    `echo '${encoded}' | base64 -d | bash 2>/dev/null`,
    { timeout: 30_000 }
  );

  const kv = _parseKV(sysRes.stdout);

  const cpuCores = parseInt(kv.CPU_CORES, 10) || 1;
  const cpuModel = kv.CPU_MODEL || 'Unknown';

  const [ramTotalMb = 0, ramUsedMb = 0, ramFreeMb = 0, ramAvailableMb = 0] =
    (kv.RAM || '').split(/\s+/).map(Number);

  const [diskTotalGb = 0, diskFreeGb = 0] =
    (kv.DISK || '').split(/\s+/).map(Number);

  const os         = kv.OS       || 'Unknown';
  const kernel     = kv.KERNEL   || 'Unknown';
  const hostname   = kv.HOSTNAME || config.target.ip;
  const uptimeSecs = parseInt(kv.UPTIME, 10) || 0;
  const mtu        = parseInt(kv.MTU,    10) || 1500;

  const [load1m = 0, load5m = 0, load15m = 0] =
    (kv.LOADAVG || '').split(/\s+/).map(parseFloat);

  const wgIfaces  = (kv.WG_IFACES  || '').split(/\s+/).filter(Boolean);
  const awgIfaces = (kv.AWG_IFACES || '').split(/\s+/).filter(Boolean);

  const wgCurrentPeers  = parseInt(kv.WG_PEERS,  10) || 0;
  const awgCurrentPeers = parseInt(kv.AWG_PEERS, 10) || 0;
  const ovpnAvailable   = parseInt(kv.OVPN,       10) > 0;

  // CPU frequency (GHz)
  const cpuFreqRaw = parseFloat(kv.CPU_FREQ || '0');
  const cpuFreqGhz = cpuFreqRaw > 0 ? parseFloat(cpuFreqRaw.toFixed(2)) : null;

  // ── Channel 2: crypto benchmarks (AES-256 + ChaCha20) — ~15s total ────────
  // WireGuard uses ChaCha20-Poly1305; AES-256 is used by OpenVPN/legacy.
  let cryptoAesMbps     = null;
  let cryptoChacha20Mbps = null;
  try {
    const cryptoRes = await ssh.runCommand(
      targetConn,
      // Run both ciphers in one openssl speed call; parse the results
      `openssl speed -elapsed aes-256-cbc chacha20 2>/dev/null | awk '
        /aes-256 cbc/    { aes=$NF }
        /chacha20/       { cha=$NF }
        END {
          gsub(/k/,"",aes); gsub(/k/,"",cha)
          printf "%s %s\\n", aes+0, cha+0
        }'`,
      { timeout: 30_000 }
    );
    const parts = cryptoRes.stdout.trim().split(/\s+/);
    const aesKb = parseFloat(parts[0]);
    const chaKb = parseFloat(parts[1]);
    if (isFinite(aesKb) && aesKb > 0)  cryptoAesMbps      = Math.round(aesKb / 1024);
    if (isFinite(chaKb) && chaKb > 0)  cryptoChacha20Mbps = Math.round(chaKb / 1024);
  } catch (_) { /* non-fatal */ }

  // Per-peer WireGuard memory overhead (empirical: ~5 MB per peer in kernel + userspace)
  const perPeerMemEstimateMb = 5;

  // ── Capacity baselines ─────────────────────────────────────────────────────
  // Use ChaCha20 throughput if available (more relevant for WireGuard).
  // Estimate: each active WG peer needs ~1 Mbps of crypto headroom at moderate traffic.
  const cryptoCapPeers = (cryptoChacha20Mbps ?? cryptoAesMbps)
    ? Math.round((cryptoChacha20Mbps ?? cryptoAesMbps) / 1.0)
    : null;

  const estMaxActivePeersByCpu = cpuCores * 300;

  // RAM capacity: WireGuard peers use ~5 MB each; cap at 80% available RAM
  const estMaxPeersByRam = ramAvailableMb > 0
    ? Math.floor((ramAvailableMb * 0.8) / perPeerMemEstimateMb)
    : null;

  const bwCeilingMbps = speedProbe?.downloadMbps > 0
    ? speedProbe.downloadMbps * 0.8
    : (speedProbe?.nicSpeedMbps ?? 1000) * 0.8;

  // ~1 Mbps per peer at moderate mixed usage
  const estMaxActivePeersByBw    = Math.floor(bwCeilingMbps / 1.0);
  const estMaxRegisteredByBw     = Math.round(estMaxActivePeersByBw / 0.35);

  const candidates = [estMaxActivePeersByCpu, estMaxActivePeersByBw];
  if (estMaxPeersByRam)  candidates.push(estMaxPeersByRam);
  if (cryptoCapPeers)    candidates.push(cryptoCapPeers);

  const estSafeActivePeers = Math.min(...candidates);

  const bindingConstraint =
    estSafeActivePeers === estMaxActivePeersByCpu  ? 'CPU' :
    estSafeActivePeers === estMaxActivePeersByBw   ? 'bandwidth' :
    estSafeActivePeers === estMaxPeersByRam         ? 'RAM' :
    'crypto';

  // ── Assemble ───────────────────────────────────────────────────────────────
  const profile = {
    capturedAt: new Date().toISOString(),

    server: {
      ip:          config.target.ip,
      hostname,
      os,
      kernel,
      uptimeSecs,
      uptimeHuman: _humanUptime(uptimeSecs),
      loadAvg:     { '1m': load1m, '5m': load5m, '15m': load15m },
    },

    hardware: {
      cpuCores,
      cpuModel,
      cpuFreqGhz,
      cryptoAes256Mbps:   cryptoAesMbps,
      cryptoChacha20Mbps,
      perPeerMemEstimateMb,
      ram: {
        totalMb:     ramTotalMb,
        usedMb:      ramUsedMb,
        freeMb:      ramFreeMb,
        availableMb: ramAvailableMb,
        usedPercent: ramTotalMb > 0
          ? parseFloat(((ramUsedMb / ramTotalMb) * 100).toFixed(1))
          : null,
      },
      disk: {
        totalGb: diskTotalGb,
        freeGb:  diskFreeGb,
        usedPercent: diskTotalGb > 0
          ? parseFloat((((diskTotalGb - diskFreeGb) / diskTotalGb) * 100).toFixed(1))
          : null,
      },
    },

    network: {
      mtu,
      nicSpeedMbps:         speedProbe?.nicSpeedMbps  ?? 1000,
      downloadMbps:         speedProbe?.downloadMbps  ?? 0,
      uploadMbps:           speedProbe?.uploadMbps    ?? 0,
      effectiveMbps:        speedProbe?.effectiveMbps ?? 0,
      bandwidthCeilingMbps: parseFloat(bwCeilingMbps.toFixed(1)),
    },

    vpn: {
      wireguard: {
        available:    wgIfaces.length > 0,
        interfaces:   wgIfaces,
        currentPeers: wgCurrentPeers,
        listenPort:   config.target?.wg?.port ?? 51820,
      },
      amneziawg: {
        available:    awgIfaces.length > 0,
        interfaces:   awgIfaces,
        currentPeers: awgCurrentPeers,
        listenPort:   config.target?.awg?.port ?? 51821,
      },
      openvpn: {
        available: ovpnAvailable,
      },
    },

    capacityBaseline: {
      note: 'Static pre-test estimates — load-test report has measured values',
      estMaxActivePeersByCpu,
      estMaxPeersByRam,
      estMaxActivePeersByBandwidth:     estMaxActivePeersByBw,
      estMaxRegisteredUsersByBandwidth: estMaxRegisteredByBw,
      cryptoCapPeers,
      estSafeActivePeers,
      bindingConstraint,
    },
  };

  let cryptoLine = '';
  if (cryptoAesMbps)      cryptoLine += ` | AES-256 ${cryptoAesMbps} Mbps`;
  if (cryptoChacha20Mbps) cryptoLine += ` | ChaCha20 ${cryptoChacha20Mbps} Mbps`;
  if (cpuFreqGhz)         cryptoLine += ` | ${cpuFreqGhz} GHz`;

  logger.log('PROBE', `Hardware : ${cpuCores} cores (${cpuModel})${cryptoLine} | RAM ${ramAvailableMb} MB avail | Disk ${diskFreeGb} GB free | ${os}`);
  logger.log('PROBE', `Network  : DL ${speedProbe?.downloadMbps || 'N/A'} Mbps | UL ${speedProbe?.uploadMbps || 'N/A'} Mbps | ceiling ${bwCeilingMbps.toFixed(0)} Mbps | MTU ${mtu}`);
  logger.log('PROBE', `VPN      : WG ${wgCurrentPeers} peers [${wgIfaces.join(', ') || 'none'}] | AWG ${awgCurrentPeers} peers [${awgIfaces.join(', ') || 'none'}] | OpenVPN ${ovpnAvailable ? 'yes' : 'no'}`);
  logger.log('PROBE', `Capacity : ~${estSafeActivePeers} safe active peers (${bindingConstraint}-bound) | RAM cap ~${estMaxPeersByRam ?? '∞'} peers | ~${estMaxRegisteredByBw} registered @ 35% concurrency`);

  return profile;
}

/**
 * Saves a profile to reports/profiles/ and returns the file path.
 * Timestamp is all-digits only — no dots or dashes in the filename.
 */
function saveProfile(profile, reportDir) {
  const dir = path.join(reportDir, 'profiles');
  fs.mkdirSync(dir, { recursive: true });

  const ip = (profile.server.ip || 'unknown').replace(/\./g, '-');
  const ts = new Date().toISOString().replace(/\D/g, '').slice(0, 14); // "20260512152421"
  const filePath = path.join(dir, `profile_${ip}_${ts}.json`);

  fs.writeFileSync(filePath, JSON.stringify(profile, null, 2));
  logger.log('PROBE', `Server profile saved → ${filePath}`);
  return filePath;
}

function _humanUptime(secs) {
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const parts = [];
  if (d > 0) parts.push(`${d}d`);
  if (h > 0) parts.push(`${h}h`);
  if (m > 0) parts.push(`${m}m`);
  return parts.join(' ') || '< 1m';
}

module.exports = { buildServerProfile, saveProfile };
