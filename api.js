'use strict';

const path    = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { createJob, getJob, listJobs } = require('./src/db');
const { runJob } = require('./src/jobRunner');

const app  = express();
const PORT = process.env.API_PORT || 3000;
const API_KEY = process.env.API_KEY;

app.use(express.json());

// ── CORS ──────────────────────────────────────────────────────────────────────
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Api-Key');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// ── Auth middleware ───────────────────────────────────────────────────────────
app.use((req, res, next) => {
  if (!API_KEY) return next(); // no key configured → open (dev mode)
  const provided = req.headers['x-api-key'];
  if (!provided || provided !== API_KEY) {
    return res.status(401).json({ error: 'Invalid or missing X-Api-Key header' });
  }
  next();
});

// ── POST /jobs ────────────────────────────────────────────────────────────────
// Required: targetIp, targetUser, targetPassword
// Optional: mode (discover|wg-only|awg-only|both), wgPeerCount, awgPeerCount,
//           testDuration, trafficMode, waveSize,
//           loadVpsIp, loadVpsUser, loadVpsPassword (override env defaults)
app.post('/jobs', (req, res) => {
  const { targetIp, targetUser, targetPassword } = req.body;

  if (!targetIp || !targetUser) {
    return res.status(400).json({ error: 'targetIp and targetUser are required' });
  }

  const VALID_MODES = ['discover', 'wg-only', 'awg-only', 'both'];
  const mode = req.body.mode || 'both';
  if (!VALID_MODES.includes(mode)) {
    return res.status(400).json({ error: `mode must be one of: ${VALID_MODES.join(', ')}` });
  }

  const jobId = uuidv4();
  createJob(jobId, { mode, targetIp });

  // Fire-and-forget — job runs in background
  runJob(jobId, req.body);

  res.status(202).json({ jobId, status: 'running', mode, targetIp });
});

// ── GET /jobs ─────────────────────────────────────────────────────────────────
app.get('/jobs', (_req, res) => {
  res.json(listJobs());
});

// ── GET /jobs/:id ─────────────────────────────────────────────────────────────
app.get('/jobs/:id', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found' });

  const { report: _r, ...meta } = job;
  meta.logs = job.logs ? job.logs.split('\n').filter(Boolean) : [];
  res.json(meta);
});

// ── GET /jobs/:id/report ──────────────────────────────────────────────────────
app.get('/jobs/:id/report', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  if (job.status !== 'done') return res.status(425).json({ error: 'Report not ready', status: job.status });
  if (!job.report) return res.status(404).json({ error: 'Report file not found' });

  try {
    res.json(JSON.parse(job.report));
  } catch (_) {
    res.type('text').send(job.report);
  }
});

app.listen(PORT, () => {
  console.log(`VPN load-simulator API listening on port ${PORT}`);
  if (!API_KEY) console.warn('WARNING: API_KEY not set — endpoint is unprotected');
});
