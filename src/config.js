'use strict';

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

function requireEnv(key) {
  const val = process.env[key];
  if (!val || val.trim() === '') {
    throw new Error(`Missing required env var: ${key}`);
  }
  return val.trim();
}

function optionalEnv(key, defaultVal) {
  const val = process.env[key];
  return (val && val.trim() !== '') ? val.trim() : defaultVal;
}

function parsePositiveInt(key, val) {
  const n = parseInt(val, 10);
  if (isNaN(n) || n <= 0) throw new Error(`${key} must be a positive integer, got: ${val}`);
  return n;
}

function parseFloat2(key, val) {
  const n = parseFloat(val);
  if (isNaN(n)) throw new Error(`${key} must be a number, got: ${val}`);
  return n;
}

function validateIP(key, val) {
  // Accept hostname or IPv4 — just check it's non-empty and doesn't have spaces
  if (!val || val.includes(' ')) throw new Error(`${key} must be a valid IP or hostname`);
  return val;
}

function validateEnum(key, val, allowed) {
  if (!allowed.includes(val)) {
    throw new Error(`${key} must be one of [${allowed.join(', ')}], got: ${val}`);
  }
  return val;
}

function parseBool(key, val) {
  if (val === 'true') return true;
  if (val === 'false') return false;
  throw new Error(`${key} must be 'true' or 'false', got: ${val}`);
}

function load() {
  // ── Target VPN server ──────────────────────────────────────────
  const TARGET_SERVER_IP   = validateIP('TARGET_SERVER_IP',   requireEnv('TARGET_SERVER_IP'));
  const TARGET_SSH_USER    = requireEnv('TARGET_SSH_USER');
  const TARGET_SSH_PASSWORD = optionalEnv('TARGET_SSH_PASSWORD', '');
  const TARGET_SSH_PORT    = parsePositiveInt('TARGET_SSH_PORT', optionalEnv('TARGET_SSH_PORT', '22'));

  const TARGET_WG_INTERFACE   = optionalEnv('TARGET_WG_INTERFACE', 'wg0');
  const TARGET_WG_PORT        = parsePositiveInt('TARGET_WG_PORT', optionalEnv('TARGET_WG_PORT', '51820'));
  const TARGET_WG_PUBKEY      = optionalEnv('TARGET_WG_PUBKEY', '');

  const TARGET_AWG_INTERFACE          = optionalEnv('TARGET_AWG_INTERFACE', 'awg0');
  const TARGET_AWG_PORT               = parsePositiveInt('TARGET_AWG_PORT', optionalEnv('TARGET_AWG_PORT', '51821'));
  const TARGET_AWG_PUBKEY             = optionalEnv('TARGET_AWG_PUBKEY', '');
  const TARGET_AWG_JUNK_PACKET_COUNT  = parsePositiveInt('TARGET_AWG_JUNK_PACKET_COUNT', optionalEnv('TARGET_AWG_JUNK_PACKET_COUNT', '4'));
  const TARGET_AWG_JUNK_PACKET_MIN_SIZE = parsePositiveInt('TARGET_AWG_JUNK_PACKET_MIN_SIZE', optionalEnv('TARGET_AWG_JUNK_PACKET_MIN_SIZE', '40'));
  const TARGET_AWG_JUNK_PACKET_MAX_SIZE = parsePositiveInt('TARGET_AWG_JUNK_PACKET_MAX_SIZE', optionalEnv('TARGET_AWG_JUNK_PACKET_MAX_SIZE', '70'));
  const TARGET_AWG_S1 = optionalEnv('TARGET_AWG_S1', '');
  const TARGET_AWG_S2 = optionalEnv('TARGET_AWG_S2', '');
  const TARGET_AWG_H1 = optionalEnv('TARGET_AWG_H1', '');
  const TARGET_AWG_H2 = optionalEnv('TARGET_AWG_H2', '');
  const TARGET_AWG_H3 = optionalEnv('TARGET_AWG_H3', '');
  const TARGET_AWG_H4 = optionalEnv('TARGET_AWG_H4', '');

  // ── Load VPS ───────────────────────────────────────────────────
  const LOAD_VPS_IP       = validateIP('LOAD_VPS_IP', requireEnv('LOAD_VPS_IP'));
  const LOAD_VPS_USER     = requireEnv('LOAD_VPS_USER');
  const LOAD_VPS_PASSWORD = optionalEnv('LOAD_VPS_PASSWORD', '');
  const LOAD_VPS_PORT     = parsePositiveInt('LOAD_VPS_PORT', optionalEnv('LOAD_VPS_PORT', '22'));

  // ── Protocol selection ─────────────────────────────────────────
  const TEST_WIREGUARD = parseBool('TEST_WIREGUARD', optionalEnv('TEST_WIREGUARD', 'true'));
  const TEST_AMNEZIAWG = parseBool('TEST_AMNEZIAWG', optionalEnv('TEST_AMNEZIAWG', 'true'));
  const TEST_MODE = validateEnum('TEST_MODE', optionalEnv('TEST_MODE', 'simultaneous'), ['simultaneous', 'sequential']);

  // ── Peer counts ────────────────────────────────────────────────
  const WG_PEER_COUNT  = parsePositiveInt('WG_PEER_COUNT',  optionalEnv('WG_PEER_COUNT',  '100'));
  const AWG_PEER_COUNT = parsePositiveInt('AWG_PEER_COUNT', optionalEnv('AWG_PEER_COUNT', '100'));

  // ── Discover mode ──────────────────────────────────────────────
  // Maximum peers to deploy before stopping auto-ramp (safety ceiling).
  const DISCOVER_MAX_PEERS = parsePositiveInt('DISCOVER_MAX_PEERS', optionalEnv('DISCOVER_MAX_PEERS', '250'));

  // ── Wave settings ──────────────────────────────────────────────
  const WAVE_MODE     = parseBool('WAVE_MODE', optionalEnv('WAVE_MODE', 'true'));
  const WAVE_SIZE     = parsePositiveInt('WAVE_SIZE',     optionalEnv('WAVE_SIZE',     '25'));
  const WAVE_INTERVAL = parsePositiveInt('WAVE_INTERVAL', optionalEnv('WAVE_INTERVAL', '60'));

  // ── Traffic generation ─────────────────────────────────────────
  const TRAFFIC_MODE           = validateEnum('TRAFFIC_MODE', optionalEnv('TRAFFIC_MODE', 'ping'), ['ping', 'iperf', 'both']);
  const PING_INTERVAL          = parsePositiveInt('PING_INTERVAL', optionalEnv('PING_INTERVAL', '1'));
  const IPERF_BANDWIDTH_PER_PEER = optionalEnv('IPERF_BANDWIDTH_PER_PEER', '2M');

  // ── Test duration ──────────────────────────────────────────────
  const TEST_DURATION = parsePositiveInt('TEST_DURATION', optionalEnv('TEST_DURATION', '300'));

  // ── Monitoring ─────────────────────────────────────────────────
  const MONITOR_INTERVAL = parsePositiveInt('MONITOR_INTERVAL', optionalEnv('MONITOR_INTERVAL', '10'));

  // ── Tunnel IP pools ────────────────────────────────────────────
  const WG_TUNNEL_BASE  = optionalEnv('WG_TUNNEL_BASE',  '10.8.0');
  const AWG_TUNNEL_BASE = optionalEnv('AWG_TUNNEL_BASE', '10.9.0');

  // ── Remote paths ───────────────────────────────────────────────
  const REMOTE_WORK_DIR = optionalEnv('REMOTE_WORK_DIR', '/opt/vpn-loadtest');

  // ── Capacity / bandwidth config ─────────────────────────────────
  // Monthly bandwidth allowance from your VPS provider in TB (e.g. 1 for
  // DigitalOcean's 1 TB plan). Leave blank to omit monthly budget estimates.
  const MONTHLY_BANDWIDTH_TB_RAW = optionalEnv('MONTHLY_BANDWIDTH_TB', '');
  const MONTHLY_BANDWIDTH_TB = MONTHLY_BANDWIDTH_TB_RAW !== ''
    ? (() => {
        const n = parseFloat(MONTHLY_BANDWIDTH_TB_RAW);
        if (isNaN(n) || n <= 0) throw new Error(`MONTHLY_BANDWIDTH_TB must be a positive number, got: ${MONTHLY_BANDWIDTH_TB_RAW}`);
        return n;
      })()
    : null;

  // Set to false to skip the pre-test speed probe entirely.
  const SPEED_PROBE = parseBool('SPEED_PROBE', optionalEnv('SPEED_PROBE', 'true'));

  // Manually set the server's link speed in Mbps (e.g. 200 for a 200 Mbps port).
  // When provided, the curl speed test is skipped — useful for production servers
  // under load where the curl test would measure leftover headroom, not the real ceiling.
  // Leave blank to auto-measure.
  const LINK_SPEED_MBPS_RAW = optionalEnv('LINK_SPEED_MBPS', '');
  const LINK_SPEED_MBPS = LINK_SPEED_MBPS_RAW !== ''
    ? (() => {
        const n = parseFloat(LINK_SPEED_MBPS_RAW);
        if (isNaN(n) || n <= 0) throw new Error(`LINK_SPEED_MBPS must be a positive number, got: ${LINK_SPEED_MBPS_RAW}`);
        return n;
      })()
    : null;

  // ── Report ─────────────────────────────────────────────────────
  const SAVE_REPORT     = parseBool('SAVE_REPORT', optionalEnv('SAVE_REPORT', 'true'));
  const REPORT_PATH     = optionalEnv('REPORT_PATH', './reports');
  const REPORT_FORMAT   = validateEnum('REPORT_FORMAT', optionalEnv('REPORT_FORMAT', 'both'), ['json', 'text', 'both']);

  // Validate that at least one protocol is enabled
  if (!TEST_WIREGUARD && !TEST_AMNEZIAWG) {
    throw new Error('At least one of TEST_WIREGUARD or TEST_AMNEZIAWG must be true');
  }

  // Warn about missing pubkeys — these are populated dynamically from the server
  // but can be pre-filled for faster startup
  const config = Object.freeze({
    target: {
      ip: TARGET_SERVER_IP,
      user: TARGET_SSH_USER,
      password: TARGET_SSH_PASSWORD,
      port: TARGET_SSH_PORT,
      wg: {
        interface: TARGET_WG_INTERFACE,
        port: TARGET_WG_PORT,
        pubkey: TARGET_WG_PUBKEY,
      },
      awg: {
        interface: TARGET_AWG_INTERFACE,
        port: TARGET_AWG_PORT,
        pubkey: TARGET_AWG_PUBKEY,
        jc:   TARGET_AWG_JUNK_PACKET_COUNT,
        jmin: TARGET_AWG_JUNK_PACKET_MIN_SIZE,
        jmax: TARGET_AWG_JUNK_PACKET_MAX_SIZE,
        s1:   TARGET_AWG_S1,
        s2:   TARGET_AWG_S2,
        h1:   TARGET_AWG_H1,
        h2:   TARGET_AWG_H2,
        h3:   TARGET_AWG_H3,
        h4:   TARGET_AWG_H4,
      },
    },
    load: {
      ip:       LOAD_VPS_IP,
      user:     LOAD_VPS_USER,
      password: LOAD_VPS_PASSWORD,
      port:     LOAD_VPS_PORT,
    },
    test: {
      wireguard:  TEST_WIREGUARD,
      amneziawg:  TEST_AMNEZIAWG,
      mode:       TEST_MODE,
      duration:   TEST_DURATION,
    },
    peers: {
      wg:  WG_PEER_COUNT,
      awg: AWG_PEER_COUNT,
      discoverMax: DISCOVER_MAX_PEERS,
    },
    wave: {
      enabled:  WAVE_MODE,
      size:     WAVE_SIZE,
      interval: WAVE_INTERVAL,
    },
    traffic: {
      mode:             TRAFFIC_MODE,
      pingInterval:     PING_INTERVAL,
      iperfBandwidth:   IPERF_BANDWIDTH_PER_PEER,
    },
    monitor: {
      interval: MONITOR_INTERVAL,
    },
    tunnels: {
      wgBase:  WG_TUNNEL_BASE,
      awgBase: AWG_TUNNEL_BASE,
    },
    remote: {
      workDir: REMOTE_WORK_DIR,
    },
    report: {
      save:   SAVE_REPORT,
      path:   REPORT_PATH,
      format: REPORT_FORMAT,
    },
    capacity: {
      monthlyBandwidthTb: MONTHLY_BANDWIDTH_TB,
      speedProbe:         SPEED_PROBE,
      linkSpeedMbps:      LINK_SPEED_MBPS,
    },
  });

  return config;
}

module.exports = { load };
