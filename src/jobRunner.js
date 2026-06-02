'use strict';

const { spawn } = require('child_process');
const path      = require('path');
const fs        = require('fs');
const { updateJob, appendLog } = require('./db');

function buildEnv(body) {
  const env = { ...process.env };

  // Target server — required
  env.TARGET_SERVER_IP    = body.targetIp;
  env.TARGET_SSH_USER     = body.targetUser;
  env.TARGET_SSH_PASSWORD = body.targetPassword || '';
  env.TARGET_SSH_PORT     = String(body.targetPort || 22);

  // Load VPS — optional per-request overrides, fall back to API server's env
  if (body.loadVpsIp)       env.LOAD_VPS_IP       = body.loadVpsIp;
  if (body.loadVpsUser)     env.LOAD_VPS_USER     = body.loadVpsUser;
  if (body.loadVpsPassword) env.LOAD_VPS_PASSWORD = body.loadVpsPassword;

  // Optional simulation overrides
  if (body.wgPeerCount  != null) env.WG_PEER_COUNT  = String(body.wgPeerCount);
  if (body.awgPeerCount != null) env.AWG_PEER_COUNT = String(body.awgPeerCount);
  if (body.testDuration != null) env.TEST_DURATION  = String(body.testDuration);
  if (body.trafficMode)          env.TRAFFIC_MODE   = body.trafficMode;
  if (body.waveSize     != null) env.WAVE_SIZE       = String(body.waveSize);

  return env;
}

function modeToFlags(mode) {
  switch (mode) {
    case 'discover': return ['--discover'];
    case 'wg-only':  return ['--wg-only'];
    case 'awg-only': return ['--awg-only'];
    default:         return [];
  }
}

function findReport(reportDir) {
  try {
    const files = fs.readdirSync(reportDir)
      .filter(f => f.endsWith('.json') && f.startsWith('report_'))
      .sort();
    if (files.length === 0) return null;
    return fs.readFileSync(path.join(reportDir, files[files.length - 1]), 'utf8');
  } catch (_) {
    return null;
  }
}

function runJob(jobId, body) {
  const env        = buildEnv(body);
  const flags      = modeToFlags(body.mode || 'both');
  const reportDir  = path.join(__dirname, '..', 'reports', jobId);
  const indexPath  = path.join(__dirname, '..', 'index.js');

  // Per-job report directory so we can find the report after completion
  env.REPORT_PATH = reportDir;
  fs.mkdirSync(reportDir, { recursive: true });

  updateJob(jobId, { status: 'running', started_at: Date.now() });

  const child = spawn(process.execPath, [indexPath, ...flags], {
    env,
    cwd: path.join(__dirname, '..'),
  });

  function captureLine(chunk) {
    for (const line of chunk.toString().split('\n')) {
      if (line.trim()) appendLog(jobId, line);
    }
  }

  child.stdout.on('data', captureLine);
  child.stderr.on('data', captureLine);

  child.on('error', err => {
    updateJob(jobId, { status: 'failed', finished_at: Date.now(), error: err.message });
  });

  child.on('close', code => {
    if (code === 0) {
      const report = findReport(reportDir);
      updateJob(jobId, { status: 'done', finished_at: Date.now(), report });
    } else {
      updateJob(jobId, { status: 'failed', finished_at: Date.now(), error: `Process exited with code ${code}` });
    }
  });
}

module.exports = { runJob };
