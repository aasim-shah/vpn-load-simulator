import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const app = express();
const PORT = 3001;

app.use(express.json());

// CORS for dev
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  next();
});

// ── Reports ─────────────────────────────────────────────────────────────────
app.get('/api/reports', (req, res) => {
  const dir = path.join(ROOT, 'reports');
  try {
    const files = fs.readdirSync(dir)
      .filter(f => f.endsWith('.json') && !f.startsWith('eval_'))
      .map(f => {
        const stat = fs.statSync(path.join(dir, f));
        return { name: f, size: stat.size, mtime: stat.mtime };
      })
      .sort((a, b) => new Date(b.mtime) - new Date(a.mtime));
    res.json(files);
  } catch (e) {
    res.json([]);
  }
});

app.get('/api/reports/:name', (req, res) => {
  const file = path.join(ROOT, 'reports', req.params.name);
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'Not found' });
  try {
    res.json(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── Evaluations ──────────────────────────────────────────────────────────────
app.get('/api/evaluations', (req, res) => {
  const dir = path.join(ROOT, 'reports', 'evaluations');
  try {
    const files = fs.readdirSync(dir)
      .filter(f => f.endsWith('.json'))
      .map(f => {
        const stat = fs.statSync(path.join(dir, f));
        return { name: f, size: stat.size, mtime: stat.mtime };
      })
      .sort((a, b) => new Date(b.mtime) - new Date(a.mtime));
    res.json(files);
  } catch (e) {
    res.json([]);
  }
});

app.get('/api/evaluations/:name', (req, res) => {
  const file = path.join(ROOT, 'reports', 'evaluations', req.params.name);
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'Not found' });
  try {
    res.json(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── Profiles ─────────────────────────────────────────────────────────────────
app.get('/api/profiles', (req, res) => {
  const dir = path.join(ROOT, 'reports', 'profiles');
  try {
    const files = fs.readdirSync(dir)
      .filter(f => f.endsWith('.json'))
      .map(f => {
        const stat = fs.statSync(path.join(dir, f));
        return { name: f, size: stat.size, mtime: stat.mtime };
      })
      .sort((a, b) => new Date(b.mtime) - new Date(a.mtime));
    res.json(files);
  } catch (e) {
    res.json([]);
  }
});

app.get('/api/profiles/:name', (req, res) => {
  const file = path.join(ROOT, 'reports', 'profiles', req.params.name);
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'Not found' });
  try {
    res.json(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── Snapshots ─────────────────────────────────────────────────────────────────
app.get('/api/snapshots', (req, res) => {
  const dir = path.join(ROOT, 'tmp');
  try {
    const files = fs.readdirSync(dir)
      .filter(f => f.startsWith('snapshots_') && f.endsWith('.json'))
      .map(f => {
        const stat = fs.statSync(path.join(dir, f));
        return { name: f, size: stat.size, mtime: stat.mtime };
      })
      .sort((a, b) => new Date(b.mtime) - new Date(a.mtime));
    res.json(files);
  } catch (e) {
    res.json([]);
  }
});

app.get('/api/snapshots/:name', (req, res) => {
  const file = path.join(ROOT, 'tmp', req.params.name);
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'Not found' });
  try {
    // Snapshots are NDJSON (one JSON object per line)
    const raw = fs.readFileSync(file, 'utf8').trim();
    const lines = raw.split('\n').filter(Boolean);
    const snapshots = lines.map(l => JSON.parse(l));
    res.json(snapshots);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── Settings (.env) ───────────────────────────────────────────────────────────
function parseEnv(raw) {
  const settings = {};
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx === -1) continue;
    const key = trimmed.slice(0, idx).trim();
    const val = trimmed.slice(idx + 1).trim();
    settings[key] = val;
  }
  return settings;
}

function writeEnvFile(envPath, updates) {
  const raw = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
  const lines = raw.split('\n');
  const written = new Set();

  const newLines = lines.map(line => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return line;
    const idx = trimmed.indexOf('=');
    if (idx === -1) return line;
    const key = trimmed.slice(0, idx).trim();
    if (key in updates) {
      written.add(key);
      return `${key}=${updates[key]}`;
    }
    return line;
  });

  // Append any brand-new keys
  for (const [key, val] of Object.entries(updates)) {
    if (!written.has(key)) newLines.push(`${key}=${val}`);
  }

  fs.writeFileSync(envPath, newLines.join('\n'));
}

app.get('/api/settings', (req, res) => {
  const envFile = path.join(ROOT, '.env');
  try {
    const raw = fs.readFileSync(envFile, 'utf8');
    res.json(parseEnv(raw));
  } catch (e) {
    res.json({});
  }
});

app.put('/api/settings', (req, res) => {
  const envFile = path.join(ROOT, '.env');
  try {
    const updates = req.body;
    if (!updates || typeof updates !== 'object') {
      return res.status(400).json({ error: 'Body must be a key-value object' });
    }
    writeEnvFile(envFile, updates);
    res.json({ ok: true, written: Object.keys(updates).length });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── Process runner (SSE streaming) ───────────────────────────────────────────
const ALLOWED_COMMANDS = {
  'start':             { cmd: 'node', args: ['index.js'],                    label: 'Full Load Test' },
  'wg-only':           { cmd: 'node', args: ['index.js', '--wg-only'],       label: 'WireGuard Only' },
  'awg-only':          { cmd: 'node', args: ['index.js', '--awg-only'],      label: 'AmneziaWG Only' },
  'discover':          { cmd: 'node', args: ['index.js', '--discover'],      label: 'Discover Mode' },
  'no-waves':          { cmd: 'node', args: ['index.js', '--no-waves'],      label: 'No Waves (flat load)' },
  'wg-only-no-waves':  { cmd: 'node', args: ['index.js', '--wg-only', '--no-waves'], label: 'WG Only, No Waves' },
  'awg-only-no-waves': { cmd: 'node', args: ['index.js', '--awg-only','--no-waves'], label: 'AWG Only, No Waves' },
  'cleanup':           { cmd: 'node', args: ['index.js', '--cleanup'],       label: 'Cleanup Peers' },
  'dry-run':           { cmd: 'node', args: ['index.js', '--dry-run'],       label: 'Dry Run' },
  'fetch-pubkeys':     { cmd: 'node', args: ['scripts/fetch-pubkeys.js'],    label: 'Fetch Public Keys' },
  'fetch-pubkeys-wg':  { cmd: 'node', args: ['scripts/fetch-pubkeys.js', '--wg-only'],  label: 'Fetch WG Pubkeys' },
  'fetch-pubkeys-awg': { cmd: 'node', args: ['scripts/fetch-pubkeys.js', '--awg-only'], label: 'Fetch AWG Pubkeys' },
};

// Active processes: id → { proc, clients }
const activeProcs = new Map();

app.get('/api/run/commands', (_req, res) => {
  res.json(
    Object.entries(ALLOWED_COMMANDS).map(([id, c]) => ({ id, label: c.label, cmd: `node ${c.args.join(' ')}` }))
  );
});

app.get('/api/run/active', (_req, res) => {
  res.json([...activeProcs.keys()]);
});

// Start a process — returns { runId }
app.post('/api/run/:commandId', (req, res) => {
  const def = ALLOWED_COMMANDS[req.params.commandId];
  if (!def) return res.status(404).json({ error: 'Unknown command' });

  const runId = `${req.params.commandId}-${Date.now()}`;
  const proc  = spawn(def.cmd, def.args, { cwd: ROOT, env: { ...process.env, FORCE_COLOR: '0' } });

  activeProcs.set(runId, { proc, clients: new Set(), exitCode: null, killed: false });

  proc.on('close', code => {
    const entry = activeProcs.get(runId);
    if (entry) {
      entry.exitCode = code;
      entry.clients.forEach(sse => {
        sse.write(`event: exit\ndata: ${code}\n\n`);
        sse.end();
      });
      // Keep 5 min then clean up so late-joining SSE clients still get exit
      setTimeout(() => activeProcs.delete(runId), 5 * 60_000);
    }
  });

  res.json({ runId });
});

// Stream output via SSE
app.get('/api/run/:runId/stream', (req, res) => {
  const entry = activeProcs.get(req.params.runId);
  if (!entry) return res.status(404).json({ error: 'Run not found' });

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const send = (event, data) => res.write(`event: ${event}\ndata: ${data}\n\n`);

  const onStdout = chunk => send('stdout', JSON.stringify(chunk.toString()));
  const onStderr = chunk => send('stderr', JSON.stringify(chunk.toString()));

  entry.proc.stdout.on('data', onStdout);
  entry.proc.stderr.on('data', onStderr);
  entry.clients.add(res);

  if (entry.exitCode !== null) {
    send('exit', entry.exitCode);
    res.end();
    return;
  }

  req.on('close', () => {
    entry.proc.stdout.off('data', onStdout);
    entry.proc.stderr.off('data', onStderr);
    entry.clients.delete(res);
  });
});

// Kill a running process
app.delete('/api/run/:runId', (req, res) => {
  const entry = activeProcs.get(req.params.runId);
  if (!entry) return res.status(404).json({ error: 'Run not found' });
  entry.killed = true;
  entry.proc.kill('SIGTERM');
  setTimeout(() => { try { entry.proc.kill('SIGKILL'); } catch (_) {} }, 5000);
  res.json({ ok: true });
});

app.listen(PORT, () => {
  console.log(`API server running on http://localhost:${PORT}`);
});
