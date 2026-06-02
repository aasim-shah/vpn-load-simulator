'use strict';

const path = require('path');
const fs   = require('fs');

const { load: loadConfig }       = require('./src/config');
const sshClient                  = require('./src/ssh');
const { WireGuardManager }       = require('./src/protocols/wireguard');
const { AmneziaWGManager }       = require('./src/protocols/amneziawg');
const { WaveController }         = require('./src/waveController');
const { TrafficGenerator }       = require('./src/trafficGenerator');
const { Monitor }                = require('./src/monitor');
const { Report }                 = require('./src/report');
const { runSpeedProbe }          = require('./src/speedProbe');
const { buildServerProfile, saveProfile } = require('./src/serverProfile');
const latencyProbe               = require('./src/latencyProbe');
const logger                     = require('./src/logger');

// ── CLI flag parsing ─────────────────────────────────────────────────────────
const args     = process.argv.slice(2);
const DRY_RUN  = args.includes('--dry-run');
const CLEANUP  = args.includes('--cleanup');
const WG_ONLY  = args.includes('--wg-only');
const AWG_ONLY = args.includes('--awg-only');
const NO_WAVES = args.includes('--no-waves');
const DISCOVER = args.includes('--discover');  // auto-ramp until degradation

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ── Graceful shutdown on Ctrl-C / SIGTERM ────────────────────────────────────
// Track live connections so the signal handler can close them.
let _loadConn   = null;
let _targetConn = null;
let _monitor    = null;
let _trafficGen = null;
let _wgManager  = null;
let _awgManager = null;
let _waveCtrl   = null;
let _shuttingDown = false;

async function _gracefulShutdown(signal) {
  if (_shuttingDown) return;
  _shuttingDown = true;

  logger.warn(`\nReceived ${signal} — initiating graceful teardown...`);

  try { if (_monitor)    _monitor.stop(); } catch (_) {}
  try { if (_trafficGen) await _trafficGen.stopAllTraffic(); } catch (_) {}

  if (_targetConn) {
    try { await sshClient.runCommand(_targetConn, `pkill -f "iperf3 -s" 2>/dev/null; true`); } catch (_) {}
  }

  try { if (_wgManager)  await _wgManager.teardownAllPeers(); }  catch (_) {}
  try { if (_awgManager) await _awgManager.teardownAllPeers(); } catch (_) {}

  try { if (_waveCtrl)   _waveCtrl.clearCache(); } catch (_) {}

  try { if (_loadConn)   _loadConn.dispose(); }   catch (_) {}
  try { if (_targetConn) _targetConn.dispose(); }  catch (_) {}

  logger.log('SYSTEM', '✓ Graceful teardown complete — exiting');
  process.exit(0);
}

process.on('SIGINT',  () => _gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => _gracefulShutdown('SIGTERM'));

async function main() {
  // ── 1. Load and validate config ──────────────────────────────────────────
  logger.log('SYSTEM', 'Loading config...');
  let config = loadConfig();

  // Apply CLI overrides
  if (WG_ONLY || AWG_ONLY) {
    config = Object.freeze({
      ...config,
      test: Object.freeze({
        ...config.test,
        wireguard: WG_ONLY || (!AWG_ONLY && config.test.wireguard),
        amneziawg: AWG_ONLY || (!WG_ONLY && config.test.amneziawg),
      }),
    });
  }

  if (NO_WAVES) {
    config = Object.freeze({
      ...config,
      wave: Object.freeze({ ...config.wave, enabled: false }),
    });
  }

  const wgCount  = config.test.wireguard  ? config.peers.wg  : 0;
  const awgCount = config.test.amneziawg  ? config.peers.awg : 0;

  if (DISCOVER) {
    logger.log('SYSTEM', `✓ DISCOVER MODE — auto-ramp up to ${config.peers.discoverMax} peers (wave size: ${config.wave.size})`);
  } else if (config.wave.enabled && !NO_WAVES) {
    const waves = Math.ceil(Math.max(wgCount, awgCount) / config.wave.size);
    logger.log('SYSTEM', `✓ WireGuard: ${wgCount} peers | AmneziaWG: ${awgCount} peers`);
    logger.log('SYSTEM', `✓ Wave size: ${config.wave.size} per protocol | ${waves} waves total`);
  } else {
    logger.log('SYSTEM', `✓ WireGuard: ${wgCount} peers | AmneziaWG: ${awgCount} peers (no waves)`);
  }
  logger.log('SYSTEM', `✓ Traffic mode: ${config.traffic.mode}`);
  logger.log('SYSTEM', `✓ Test duration: ${config.test.duration}s at full load`);

  if (DRY_RUN) {
    logger.log('SYSTEM', '-- DRY RUN mode: connect + validate only, no changes will be made --');
  }

  // ── 2. Establish SSH connections ──────────────────────────────────────────
  logger.log('SSH', `Connecting to load VPS ${config.load.ip}...`);
  const loadConn = await sshClient.connect(
    config.load.ip, config.load.user, config.load.password, config.load.port
  );
  _loadConn = loadConn;
  logger.log('SSH', `✓ Load VPS connected`);

  logger.log('SSH', `Connecting to target server ${config.target.ip}...`);
  const targetConn = await sshClient.connect(
    config.target.ip, config.target.user, config.target.password, config.target.port
  );
  _targetConn = targetConn;
  logger.log('SSH', `✓ Target server connected`);

  if (DRY_RUN) {
    logger.log('SYSTEM', '✓ Dry run complete — both servers reachable, config valid');
    loadConn.dispose();
    targetConn.dispose();
    return;
  }

  // ── 3. Upload scripts ─────────────────────────────────────────────────────
  const localScriptsDir  = path.join(__dirname, 'scripts');
  const remoteScriptsDir = path.join(config.remote.workDir, 'scripts');

  logger.log('SYSTEM', 'Uploading scripts...');
  await sshClient.uploadDirectory(loadConn, localScriptsDir, remoteScriptsDir);
  await sshClient.runCommand(loadConn, `find ${remoteScriptsDir} -name "*.sh" -exec chmod +x {} \\;`);

  const localMonitorDir  = path.join(localScriptsDir, 'monitor');
  const remoteMonitorDir = path.join(remoteScriptsDir, 'monitor');
  await sshClient.uploadDirectory(targetConn, localMonitorDir, remoteMonitorDir);
  await sshClient.runCommand(targetConn, `find ${remoteMonitorDir} -name "*.sh" -exec chmod +x {} \\;`);

  logger.log('SYSTEM', '✓ Scripts uploaded');

  // ── 4. Initialise protocol managers ──────────────────────────────────────
  const wgManager  = new WireGuardManager(loadConn, targetConn, config);
  const awgManager = new AmneziaWGManager(loadConn, targetConn, config);
  const trafficGen = new TrafficGenerator(loadConn, config);
  const monitor    = new Monitor(targetConn, config);
  const waveCtrl   = new WaveController(wgManager, awgManager, trafficGen, config, monitor, latencyProbe, sshClient);

  // Wire into graceful-shutdown handler
  _wgManager  = wgManager;
  _awgManager = awgManager;
  _trafficGen = trafficGen;
  _monitor    = monitor;
  _waveCtrl   = waveCtrl;

  // ── --cleanup mode ────────────────────────────────────────────────────────
  if (CLEANUP) {
    logger.divider('CLEANUP MODE');
    const cachedPeers = waveCtrl.loadCacheFromDisk();

    if (cachedPeers.wg.length > 0)  wgManager.peers  = cachedPeers.wg;
    if (cachedPeers.awg.length > 0) awgManager.peers = cachedPeers.awg;

    await wgManager.emergencyTeardown();
    await awgManager.emergencyTeardown();
    await trafficGen.stopAllTraffic();
    await wgManager.teardownAllPeers();
    await awgManager.teardownAllPeers();
    waveCtrl.clearCache();

    logger.log('SYSTEM', '✓ Cleanup complete');
    loadConn.dispose();
    targetConn.dispose();
    return;
  }

  // ── 5. Install dependencies on load VPS ──────────────────────────────────
  const installDir = `${config.remote.workDir}/scripts/install`;

  if (config.test.wireguard) {
    logger.log('WG', 'Installing WireGuard on load VPS...');
    const result = await sshClient.runCommand(loadConn, `bash ${installDir}/install_wg.sh`, { timeout: 300_000 });
    if (result.code !== 0) {
      throw new Error(`WireGuard installation failed: ${result.stderr}`);
    }
    logger.log('WG', '✓ WireGuard ready');
  }

  if (config.test.amneziawg) {
    logger.log('AWG', 'Installing AmneziaWG on load VPS...');
    const result = await sshClient.runCommand(loadConn, `bash ${installDir}/install_awg.sh`, { timeout: 600_000 });
    if (result.code !== 0) {
      logger.warn(`AmneziaWG installation failed — disabling AWG test. Error: ${result.stderr.slice(0, 200)}`);
      awgManager.disabled = true;
    } else {
      const available = await awgManager.checkAvailability();
      if (available) logger.log('AWG', '✓ AmneziaWG ready');
    }
  }

  // ── 5b. Start iperf3 servers on target ───────────────────────────────────
  if (config.traffic.mode === 'iperf' || config.traffic.mode === 'both') {
    logger.log('SYSTEM', 'Setting up iperf3 servers on target...');

    const iperfCheck = await sshClient.runCommand(targetConn, `which iperf3 2>/dev/null || echo MISSING`);
    if (iperfCheck.stdout.trim() === 'MISSING') {
      logger.log('SYSTEM', 'iperf3 not found on target — installing...');
      await sshClient.runCommand(targetConn, `apt-get install -y iperf3 2>/dev/null || yum install -y iperf3 2>/dev/null`, { timeout: 120_000 });
    }

    await sshClient.runCommand(targetConn, `pkill -f "iperf3 -s" 2>/dev/null; sleep 1; true`);

    const wgIface   = config.target.wg.interface;
    const wgGateway = `${config.tunnels.wgBase}.1`;
    const wgIfaceIP = await sshClient.runCommand(targetConn, `ip addr show ${wgIface} 2>/dev/null | grep -oP '(?<=inet )\\S+' | head -1 || echo NONE`);
    if (wgIfaceIP.stdout.trim() === 'NONE' || wgIfaceIP.stdout.trim() === '') {
      logger.log('SYSTEM', `wg0 has no IP — assigning ${wgGateway}/24`);
      await sshClient.runCommand(targetConn, `ip addr add ${wgGateway}/24 dev ${wgIface} 2>/dev/null || true`);
    } else {
      logger.log('SYSTEM', `✓ wg0 IP: ${wgIfaceIP.stdout.trim()}`);
    }

    const maxPeers = DISCOVER
      ? config.peers.discoverMax
      : (config.test.wireguard ? config.peers.wg : 0) + (config.test.amneziawg ? config.peers.awg : 0);
    const lastPort = 5200 + maxPeers;
    await sshClient.runCommand(targetConn, `iptables -I INPUT -p tcp --dport 5201:${lastPort} -j ACCEPT 2>/dev/null || true`);

    // Allow ICMP echo on VPN interfaces so tunnel latency probes (ping from peer
    // namespaces to the tunnel gateway) are not silently dropped by iptables.
    const awgIface = config.target.awg.interface;
    await sshClient.runCommand(targetConn, [
      `iptables -I INPUT -p icmp --icmp-type echo-request -i ${wgIface}  -j ACCEPT 2>/dev/null || true`,
      `iptables -I INPUT -p icmp --icmp-type echo-request -i ${awgIface} -j ACCEPT 2>/dev/null || true`,
    ].join(' && '));
    logger.log('SYSTEM', `✓ ICMP allowed on ${wgIface} and ${awgIface} for tunnel latency probes`);

    logger.log('SYSTEM', `Starting ${maxPeers} iperf3 servers (ports 5201–${lastPort}) on target...`);
    await sshClient.runCommand(targetConn, `for port in $(seq 5201 ${lastPort}); do nohup iperf3 -s -p $port > /tmp/iperf3_s_$port.log 2>&1 & done`, { timeout: 60_000 });
    await new Promise(r => setTimeout(r, 2000));
    const countRes = await sshClient.runCommand(targetConn, `pgrep -c -f "iperf3 -s" 2>/dev/null || echo 0`);
    logger.log('SYSTEM', `✓ ${countRes.stdout.trim()} iperf3 server processes running on target`);
  }

  // ── 5c. Speed probe ───────────────────────────────────────────────────────
  let speedProbeResult = null;
  if (config.capacity.speedProbe) {
    try {
      speedProbeResult = await runSpeedProbe(loadConn, targetConn, config, sshClient);
    } catch (e) {
      logger.warn(`Speed probe failed — capacity estimates will use NIC speed only. Error: ${e.message}`);
    }
  } else {
    logger.log('PROBE', 'Speed probe disabled (SPEED_PROBE=false) — skipping');
  }

  // ── 5d. Baseline latency (before any peers) ───────────────────────────────
  let baselineLatency = null;
  try {
    baselineLatency = await latencyProbe.measureBaseline(loadConn, config.target.ip, sshClient);
    waveCtrl.baselineLatency = baselineLatency;
  } catch (e) {
    logger.warn(`Baseline latency measurement failed: ${e.message}`);
  }

  // ── 5e. Build server profile ──────────────────────────────────────────────
  let serverProfile = null;
  try {
    serverProfile = await buildServerProfile(targetConn, config, sshClient, speedProbeResult);
    const reportDir = path.resolve(config.report.path);
    saveProfile(serverProfile, reportDir);
  } catch (e) {
    logger.warn(`Server profile failed — continuing without it. Error: ${e.message}`);
  }

  // ── 6. Capture baselines ──────────────────────────────────────────────────
  if (config.test.wireguard) {
    await wgManager.captureBaseline();
  }
  if (config.test.amneziawg && !awgManager.disabled) {
    await awgManager.captureBaseline();
  }

  // ── 7. Start monitoring ───────────────────────────────────────────────────
  monitor.start();

  // ── 8. Run test waves (or discover mode) ─────────────────────────────────
  let testError     = null;
  let discoverResult = null;

  try {
    if (DISCOVER) {
      // Auto-ramp: find max stable peer count
      discoverResult = await waveCtrl.runDiscoverMode({ maxPeers: config.peers.discoverMax });

      // Stability hold at 80% of max stable peers after discovery
      const holdPeers = Math.round(discoverResult.maxStablePeers * 0.8);
      logger.divider(`STABILITY HOLD — ${config.test.duration}s at ~${holdPeers} peers (80% of max ${discoverResult.maxStablePeers})`);
      logger.log('SYSTEM', `Holding load for ${config.test.duration} seconds...`);
      await sleep(config.test.duration * 1000);
    } else {
      await waveCtrl.runAllWaves();

      // Full-load phase
      const totals = waveCtrl.getTotalPeers();
      logger.divider(`FULL LOAD PHASE — ${config.test.duration}s at ${totals.wg} WG + ${totals.awg} AWG peers`);
      logger.log('SYSTEM', `Holding full load for ${config.test.duration} seconds...`);
      await sleep(config.test.duration * 1000);
    }

  } catch (err) {
    testError = err;
    logger.error(`Test error: ${err.message}`);
    console.error(err.stack);
  } finally {
    // ── 9. Always: teardown ───────────────────────────────────────────────
    monitor.stop();

    logger.divider('TEARDOWN');

    try { await trafficGen.stopAllTraffic(); } catch (e) { logger.warn(`stopAllTraffic: ${e.message}`); }

    if (config.traffic.mode === 'iperf' || config.traffic.mode === 'both') {
      try {
        await sshClient.runCommand(targetConn, `pkill -f "iperf3 -s" 2>/dev/null; true`);
        logger.log('SYSTEM', '✓ iperf3 servers stopped on target');
      } catch (e) { logger.warn(`iperf3 server stop: ${e.message}`); }
    }

    if (config.test.wireguard) {
      try { await wgManager.teardownAllPeers(); } catch (e) { logger.warn(`WG teardown: ${e.message}`); }
    }
    if (config.test.amneziawg && !awgManager.disabled) {
      try { await awgManager.teardownAllPeers(); } catch (e) { logger.warn(`AWG teardown: ${e.message}`); }
    }

    logger.log('SYSTEM', 'Verifying cleanup on target server...');
    try {
      const wgRemaining  = await sshClient.runCommand(targetConn, `wg show ${config.target.wg.interface} 2>/dev/null | grep -c "^peer" || echo 0`);
      const awgRemaining = await sshClient.runCommand(targetConn, `awg show ${config.target.awg.interface} 2>/dev/null | grep -c "^peer" || echo 0`);
      const wgFinal  = parseInt(wgRemaining.stdout.trim(),  10) || 0;
      const awgFinal = parseInt(awgRemaining.stdout.trim(), 10) || 0;
      logger.log('SYSTEM', `${wgFinal  <= wgManager.baselinePeerCount  ? '✓' : '⚠'} WG peers: ${wgFinal} (baseline: ${wgManager.baselinePeerCount})`);
      logger.log('SYSTEM', `${awgFinal <= awgManager.baselinePeerCount ? '✓' : '⚠'} AWG peers: ${awgFinal} (baseline: ${awgManager.baselinePeerCount})`);
    } catch (e) {
      logger.warn(`Verification check failed: ${e.message}`);
    }

    logger.log('SYSTEM', '✓ Cleanup complete');
    waveCtrl.clearCache();

    // ── 10. Generate report ───────────────────────────────────────────────
    try {
      const report = new Report(
        monitor.getSnapshots(),
        wgManager,
        awgManager,
        config,
        speedProbeResult,
        serverProfile,
        {
          waveLatencyLog:  waveCtrl.getWaveLatencyLog(),
          maxStablePeers:  discoverResult?.maxStablePeers ?? null,
          discoverResult:  discoverResult ?? null,
          baselineLatency: baselineLatency ?? null,
        }
      );
      await report.save();
    } catch (e) {
      logger.warn(`Report generation failed: ${e.message}`);
      console.error(e.stack);
    }

    try { loadConn.dispose(); } catch (_) {}
    try { targetConn.dispose(); } catch (_) {}

    if (testError) throw testError;
  }
}

// ── Entry ────────────────────────────────────────────────────────────────────
main().catch(err => {
  logger.error(`Fatal: ${err.message}`);
  if (process.env.DEBUG) console.error(err.stack);
  process.exit(1);
});
