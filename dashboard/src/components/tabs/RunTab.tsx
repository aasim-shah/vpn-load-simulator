import { useState, useEffect, useRef, useCallback } from 'react';
import {
  Play, Square, Terminal, CheckCircle2, XCircle, Loader2,
  ChevronDown, ChevronUp, Trash2, Info,
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '../ui/card';

// ── Types ─────────────────────────────────────────────────────────────────────

interface CommandDef {
  id: string;
  label: string;
  cmd: string;
}

interface LogLine {
  type: 'stdout' | 'stderr' | 'system';
  text: string;
  ts: number;
}

type RunStatus = 'idle' | 'running' | 'success' | 'error' | 'killed';

interface RunState {
  runId: string;
  status: RunStatus;
  exitCode: number | null;
  logs: LogLine[];
  startedAt: number;
}

// ── Command definitions and grouping ─────────────────────────────────────────

const COMMAND_GROUPS = [
  {
    label: 'Load Tests',
    description: 'Run the full benchmarking engine against the target server',
    color: 'blue' as const,
    ids: ['start', 'wg-only', 'awg-only', 'no-waves', 'wg-only-no-waves', 'awg-only-no-waves', 'discover'],
  },
  {
    label: 'Utilities',
    description: 'Cleanup and key management',
    color: 'purple' as const,
    ids: ['cleanup', 'dry-run', 'fetch-pubkeys', 'fetch-pubkeys-wg', 'fetch-pubkeys-awg'],
  },
];

const COMMAND_DESCRIPTIONS: Record<string, string> = {
  'start':             'Full test — both WireGuard and AmneziaWG, wave ramp, full report',
  'wg-only':           'WireGuard only — skip AmneziaWG peers entirely',
  'awg-only':          'AmneziaWG only — skip WireGuard peers entirely',
  'discover':          'Auto-ramp until degradation is detected — finds the capacity ceiling',
  'no-waves':          'Add all peers at once, no gradual ramp',
  'wg-only-no-waves':  'WireGuard only, flat load (no wave ramp)',
  'awg-only-no-waves': 'AmneziaWG only, flat load (no wave ramp)',
  'cleanup':           'Remove all VPN peers from the target server (safe teardown)',
  'dry-run':           'Validate config and SSH connectivity without running the test',
  'fetch-pubkeys':     'SSH into both servers and print their WG + AWG public keys',
  'fetch-pubkeys-wg':  'Fetch WireGuard public key from target server',
  'fetch-pubkeys-awg': 'Fetch AmneziaWG public key from target server',
};

const COLOR_MAP = {
  blue:   { btn: 'bg-blue-700 hover:bg-blue-600 text-white', border: 'border-blue-800/40' },
  purple: { btn: 'bg-purple-800 hover:bg-purple-700 text-white', border: 'border-purple-800/40' },
};

// ── ANSI stripping ────────────────────────────────────────────────────────────
function stripAnsi(str: string): string {
  // eslint-disable-next-line no-control-regex
  return str.replace(/\x1b\[[0-9;]*[mGKHF]/g, '');
}

// ── Single command card ───────────────────────────────────────────────────────

interface CommandCardProps {
  def: CommandDef;
  color: 'blue' | 'purple';
  activeRunIds: Set<string>;
  onRun: (id: string) => void;
}

function CommandCard({ def, color, activeRunIds, onRun }: CommandCardProps) {
  const isRunning = [...activeRunIds].some(rid => rid.startsWith(def.id + '-'));
  const styles = COLOR_MAP[color];

  return (
    <div className={`rounded-lg border bg-card p-3 flex items-start justify-between gap-3 ${isRunning ? styles.border : 'border-border'}`}>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 mb-0.5">
          <span className="font-medium text-sm">{def.label}</span>
          {isRunning && (
            <span className="flex items-center gap-1 text-xs text-yellow-400">
              <Loader2 className="h-3 w-3 animate-spin" /> running
            </span>
          )}
        </div>
        <div className="text-xs text-muted-foreground">{COMMAND_DESCRIPTIONS[def.id] ?? def.cmd}</div>
        <code className="text-xs text-muted-foreground/50 mt-0.5 block">{def.cmd}</code>
      </div>
      <button
        onClick={() => onRun(def.id)}
        disabled={isRunning}
        className={`shrink-0 flex items-center gap-1.5 text-xs px-3 h-8 rounded-md transition-colors disabled:opacity-40 font-medium ${styles.btn}`}
      >
        {isRunning ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
        {isRunning ? 'Running' : 'Run'}
      </button>
    </div>
  );
}

// ── Run output panel ──────────────────────────────────────────────────────────

interface RunPanelProps {
  run: RunState;
  commandLabel: string;
  onKill: (runId: string) => void;
  onClear: (runId: string) => void;
}

function statusIcon(status: RunStatus) {
  if (status === 'running') return <Loader2 className="h-4 w-4 animate-spin text-yellow-400" />;
  if (status === 'success') return <CheckCircle2 className="h-4 w-4 text-emerald-400" />;
  if (status === 'error')   return <XCircle className="h-4 w-4 text-red-400" />;
  if (status === 'killed')  return <Square className="h-4 w-4 text-orange-400" />;
  return null;
}

function elapsed(startedAt: number) {
  const s = Math.round((Date.now() - startedAt) / 1000);
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${s % 60}s`;
}

function RunPanel({ run, commandLabel, onKill, onClear }: RunPanelProps) {
  const [expanded, setExpanded] = useState(true);
  const [elapsed_, setElapsed] = useState('0s');
  const bottomRef = useRef<HTMLDivElement>(null);
  const shouldAutoScroll = useRef(true);
  const scrollAreaRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const id = setInterval(() => setElapsed(elapsed(run.startedAt)), 1000);
    return () => clearInterval(id);
  }, [run.startedAt]);

  useEffect(() => {
    if (shouldAutoScroll.current) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [run.logs]);

  const handleScroll = () => {
    const el = scrollAreaRef.current;
    if (!el) return;
    shouldAutoScroll.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
  };

  const statusColor = {
    running: 'border-yellow-700/40',
    success: 'border-emerald-700/40',
    error:   'border-red-700/40',
    killed:  'border-orange-700/40',
    idle:    'border-border',
  }[run.status];

  return (
    <div className={`rounded-lg border bg-card overflow-hidden ${statusColor}`}>
      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-border/60">
        <div className="flex items-center gap-2 min-w-0">
          {statusIcon(run.status)}
          <span className="font-medium text-sm truncate">{commandLabel}</span>
          <span className="text-xs text-muted-foreground font-mono shrink-0">
            {run.status === 'running' ? elapsed_ : run.status}
            {run.exitCode !== null && ` · exit ${run.exitCode}`}
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {run.status === 'running' && (
            <button
              onClick={() => onKill(run.runId)}
              className="flex items-center gap-1 text-xs px-2.5 h-7 rounded border border-red-700/60 text-red-400 hover:bg-red-950/40 transition-colors"
            >
              <Square className="h-3 w-3" /> Stop
            </button>
          )}
          <button
            onClick={() => onClear(run.runId)}
            title="Clear"
            className="h-7 w-7 flex items-center justify-center rounded border border-border text-muted-foreground hover:text-foreground hover:bg-muted/30 transition-colors"
          >
            <Trash2 className="h-3 w-3" />
          </button>
          <button
            onClick={() => setExpanded(x => !x)}
            className="h-7 w-7 flex items-center justify-center rounded border border-border text-muted-foreground hover:text-foreground hover:bg-muted/30 transition-colors"
          >
            {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {/* Log output */}
      {expanded && (
        <div
          ref={scrollAreaRef}
          onScroll={handleScroll}
          className="h-72 overflow-y-auto bg-zinc-950 font-mono text-xs leading-relaxed p-3 space-y-0.5"
        >
          {run.logs.length === 0 && (
            <div className="text-muted-foreground/50 italic">Waiting for output…</div>
          )}
          {run.logs.map((line, i) => (
            <div
              key={i}
              className={
                line.type === 'stderr'  ? 'text-red-400/90' :
                line.type === 'system'  ? 'text-muted-foreground/60 italic' :
                'text-zinc-200'
              }
            >
              {line.text}
            </div>
          ))}
          <div ref={bottomRef} />
        </div>
      )}
    </div>
  );
}

// ── Main RunTab ───────────────────────────────────────────────────────────────

export function RunTab() {
  const [commands, setCommands] = useState<CommandDef[]>([]);
  const [runs, setRuns]         = useState<Map<string, RunState>>(new Map());
  const esRefs                  = useRef<Map<string, EventSource>>(new Map());

  useEffect(() => {
    fetch('/api/run/commands').then(r => r.json()).then(setCommands);
  }, []);

  const addLog = useCallback((runId: string, type: LogLine['type'], raw: string) => {
    const lines = stripAnsi(raw).split('\n');
    setRuns(prev => {
      const next = new Map(prev);
      const run  = next.get(runId);
      if (!run) return prev;
      const newLines: LogLine[] = lines
        .filter(l => l.length > 0)
        .map(text => ({ type, text, ts: Date.now() }));
      next.set(runId, { ...run, logs: [...run.logs, ...newLines] });
      return next;
    });
  }, []);

  const handleRun = useCallback(async (commandId: string) => {
    const res  = await fetch(`/api/run/${commandId}`, { method: 'POST' });
    const body = await res.json();
    if (!res.ok || !body.runId) { alert(body.error ?? 'Failed to start'); return; }

    const { runId } = body;
    const def = commands.find(c => c.id === commandId);

    setRuns(prev => {
      const next = new Map(prev);
      next.set(runId, {
        runId,
        status: 'running',
        exitCode: null,
        logs: [{ type: 'system', text: `▶ Started: ${def?.cmd ?? commandId}`, ts: Date.now() }],
        startedAt: Date.now(),
      });
      return next;
    });

    const es = new EventSource(`/api/run/${runId}/stream`);
    esRefs.current.set(runId, es);

    es.addEventListener('stdout', e => addLog(runId, 'stdout', JSON.parse(e.data)));
    es.addEventListener('stderr', e => addLog(runId, 'stderr', JSON.parse(e.data)));
    es.addEventListener('exit',   e => {
      const code = parseInt(e.data, 10);
      setRuns(prev => {
        const next = new Map(prev);
        const run  = next.get(runId);
        if (!run) return prev;
        next.set(runId, {
          ...run,
          status: code === 0 ? 'success' : run.status === 'killed' ? 'killed' : 'error',
          exitCode: code,
          logs: [...run.logs, { type: 'system', text: `■ Process exited with code ${code}`, ts: Date.now() }],
        });
        return next;
      });
      es.close();
      esRefs.current.delete(runId);
    });
  }, [commands, addLog]);

  const handleKill = useCallback(async (runId: string) => {
    setRuns(prev => {
      const next = new Map(prev);
      const run  = next.get(runId);
      if (run) next.set(runId, { ...run, status: 'killed' });
      return next;
    });
    await fetch(`/api/run/${runId}`, { method: 'DELETE' });
    esRefs.current.get(runId)?.close();
    esRefs.current.delete(runId);
  }, []);

  const handleClear = useCallback((runId: string) => {
    esRefs.current.get(runId)?.close();
    esRefs.current.delete(runId);
    setRuns(prev => { const next = new Map(prev); next.delete(runId); return next; });
  }, []);

  const activeRunIds = new Set(
    [...runs.values()].filter(r => r.status === 'running').map(r => r.runId)
  );

  const runList = [...runs.values()].sort((a, b) => b.startedAt - a.startedAt);

  const getLabel = (runId: string) => {
    const cmdId = runId.replace(/-\d+$/, '');
    return commands.find(c => c.id === cmdId)?.label ?? cmdId;
  };

  return (
    <div className="space-y-6">
      {/* Info banner */}
      <div className="flex items-start gap-2 text-xs text-muted-foreground rounded-lg border border-border/50 bg-muted/20 px-4 py-3">
        <Info className="h-3.5 w-3.5 shrink-0 mt-0.5 text-blue-400" />
        <span>
          Commands run in the project root (<code className="font-mono text-xs">vpn-load-simulator/</code>)
          using the current <code>.env</code> settings. Configure the target and load servers in the{' '}
          <strong>Settings</strong> tab before running a test.
        </span>
      </div>

      {/* Command groups */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {COMMAND_GROUPS.map(group => {
          const groupCmds = commands.filter(c => group.ids.includes(c.id));
          if (groupCmds.length === 0) return null;
          return (
            <Card key={group.label}>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Terminal className="h-4 w-4 text-primary" />
                  {group.label}
                </CardTitle>
                <CardDescription>{group.description}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                {groupCmds.map(def => (
                  <CommandCard
                    key={def.id}
                    def={def}
                    color={group.color}
                    activeRunIds={activeRunIds}
                    onRun={handleRun}
                  />
                ))}
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* Output panels */}
      {runList.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold flex items-center gap-2">
              <Terminal className="h-4 w-4 text-primary" />
              Output
              {activeRunIds.size > 0 && (
                <span className="text-xs bg-yellow-900/60 text-yellow-400 border border-yellow-700 rounded-full px-2 py-0.5">
                  {activeRunIds.size} running
                </span>
              )}
            </h3>
            {runList.some(r => r.status !== 'running') && (
              <button
                onClick={() => runList.filter(r => r.status !== 'running').forEach(r => handleClear(r.runId))}
                className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1"
              >
                <Trash2 className="h-3 w-3" /> Clear finished
              </button>
            )}
          </div>
          {runList.map(run => (
            <RunPanel
              key={run.runId}
              run={run}
              commandLabel={getLabel(run.runId)}
              onKill={handleKill}
              onClear={handleClear}
            />
          ))}
        </div>
      )}
    </div>
  );
}
