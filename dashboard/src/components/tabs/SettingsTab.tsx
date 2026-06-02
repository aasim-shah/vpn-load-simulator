import { useState, useEffect, useCallback } from 'react';
import { Eye, EyeOff, Save, RotateCcw, CheckCircle2, AlertCircle, Settings } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '../ui/card';

// ── Field metadata ────────────────────────────────────────────────────────────

const SECRET_KEYS = new Set([
  'TARGET_SSH_PASSWORD','TARGET_WG_PUBKEY','TARGET_AWG_PUBKEY',
  'LOAD_VPS_PASSWORD',
]);

const BOOL_KEYS = new Set([
  'TEST_WIREGUARD','TEST_AMNEZIAWG','WAVE_MODE','SPEED_PROBE','SAVE_REPORT',
]);

const NUMBER_KEYS = new Set([
  'TARGET_SSH_PORT','LOAD_VPS_PORT',
  'WG_PEER_COUNT','AWG_PEER_COUNT',
  'WAVE_SIZE','WAVE_INTERVAL',
  'PING_INTERVAL','TEST_DURATION','MONITOR_INTERVAL',
  'TARGET_AWG_JUNK_PACKET_COUNT','TARGET_AWG_JUNK_PACKET_MIN_SIZE','TARGET_AWG_JUNK_PACKET_MAX_SIZE',
  'TARGET_AWG_S1','TARGET_AWG_S2',
  'TARGET_AWG_H1','TARGET_AWG_H2','TARGET_AWG_H3','TARGET_AWG_H4',
  'MONTHLY_BANDWIDTH_TB',
]);

const SELECT_KEYS: Record<string, string[]> = {
  TEST_MODE:      ['simultaneous', 'sequential'],
  TRAFFIC_MODE:   ['ping', 'iperf', 'both'],
  REPORT_FORMAT:  ['both', 'json', 'text'],
};

const FIELD_DESCRIPTIONS: Record<string, string> = {
  TARGET_SERVER_IP:               'IP address of the VPN server being benchmarked',
  TARGET_SSH_USER:                'SSH username for the target server',
  TARGET_SSH_PASSWORD:            'SSH password for the target server',
  TARGET_SSH_PORT:                'SSH port (default 22)',
  TARGET_WG_INTERFACE:            'WireGuard interface name on target (e.g. wg0)',
  TARGET_WG_PORT:                 'WireGuard listen port (default 51820)',
  TARGET_WG_PUBKEY:               'WireGuard public key of the target server',
  TARGET_AWG_INTERFACE:           'AmneziaWG interface name on target (e.g. awg0)',
  TARGET_AWG_PORT:                'AmneziaWG listen port (default 51821)',
  TARGET_AWG_PUBKEY:              'AmneziaWG public key of the target server',
  TARGET_AWG_JUNK_PACKET_COUNT:  'AWG obfuscation: number of junk packets',
  TARGET_AWG_JUNK_PACKET_MIN_SIZE: 'AWG obfuscation: min junk packet size (bytes)',
  TARGET_AWG_JUNK_PACKET_MAX_SIZE: 'AWG obfuscation: max junk packet size (bytes)',
  LOAD_VPS_IP:                    'IP address of the load-generating VPS',
  LOAD_VPS_USER:                  'SSH username for the load VPS',
  LOAD_VPS_PASSWORD:              'SSH password for the load VPS',
  LOAD_VPS_PORT:                  'SSH port for the load VPS',
  TEST_WIREGUARD:                 'Include WireGuard in the test',
  TEST_AMNEZIAWG:                 'Include AmneziaWG in the test',
  TEST_MODE:                      'Run protocols simultaneously or sequentially',
  WG_PEER_COUNT:                  'Number of WireGuard peers to add',
  AWG_PEER_COUNT:                 'Number of AmneziaWG peers to add',
  WAVE_MODE:                      'Ramp peers in waves instead of all at once',
  WAVE_SIZE:                      'Peers added per wave per protocol',
  WAVE_INTERVAL:                  'Seconds to wait between waves',
  TRAFFIC_MODE:                   'Traffic type: ping, iperf, or both',
  PING_INTERVAL:                  'Seconds between ping measurements',
  IPERF_BANDWIDTH_PER_PEER:      'iperf3 target bandwidth per peer (e.g. 2M)',
  TEST_DURATION:                  'Seconds at full load after all waves complete',
  MONITOR_INTERVAL:               'Seconds between metric snapshots on target',
  WG_TUNNEL_BASE:                 'Base subnet for WireGuard tunnel IPs (e.g. 10.8.0)',
  AWG_TUNNEL_BASE:                'Base subnet for AWG tunnel IPs (e.g. 10.9.0)',
  REMOTE_WORK_DIR:                'Working directory on the remote load VPS',
  MONTHLY_BANDWIDTH_TB:           'Monthly bandwidth allowance in TB (for capacity estimates)',
  SPEED_PROBE:                    'Run iperf3 saturation test before load test',
  SAVE_REPORT:                    'Save reports to disk after the test',
  REPORT_PATH:                    'Directory to save reports (relative to project root)',
  REPORT_FORMAT:                  'Output format: json, text, or both',
};

const GROUPS: { label: string; description: string; keys: string[] }[] = [
  {
    label: 'Target VPN Server',
    description: 'The server being benchmarked — SSH access and WireGuard / AmneziaWG configuration',
    keys: [
      'TARGET_SERVER_IP','TARGET_SSH_USER','TARGET_SSH_PASSWORD','TARGET_SSH_PORT',
      'TARGET_WG_INTERFACE','TARGET_WG_PORT','TARGET_WG_PUBKEY',
      'TARGET_AWG_INTERFACE','TARGET_AWG_PORT','TARGET_AWG_PUBKEY',
      'TARGET_AWG_JUNK_PACKET_COUNT','TARGET_AWG_JUNK_PACKET_MIN_SIZE','TARGET_AWG_JUNK_PACKET_MAX_SIZE',
    ],
  },
  {
    label: 'Load Test VPS',
    description: 'The server that generates fake peers and traffic',
    keys: ['LOAD_VPS_IP','LOAD_VPS_USER','LOAD_VPS_PASSWORD','LOAD_VPS_PORT'],
  },
  {
    label: 'Protocol Selection',
    description: 'Which protocols to include and how to run them',
    keys: ['TEST_WIREGUARD','TEST_AMNEZIAWG','TEST_MODE'],
  },
  {
    label: 'Peer Counts',
    description: 'Maximum peers to create per protocol',
    keys: ['WG_PEER_COUNT','AWG_PEER_COUNT'],
  },
  {
    label: 'Wave Settings',
    description: 'Ramp-up behaviour — add peers in waves to catch the degradation threshold',
    keys: ['WAVE_MODE','WAVE_SIZE','WAVE_INTERVAL'],
  },
  {
    label: 'Traffic Generation',
    description: 'What traffic to run through the tunnels',
    keys: ['TRAFFIC_MODE','PING_INTERVAL','IPERF_BANDWIDTH_PER_PEER'],
  },
  {
    label: 'Test Duration & Monitoring',
    description: 'How long to hold full load and how frequently to collect metrics',
    keys: ['TEST_DURATION','MONITOR_INTERVAL'],
  },
  {
    label: 'Tunnel IP Pools',
    description: 'Subnet bases for virtual peer tunnel addresses',
    keys: ['WG_TUNNEL_BASE','AWG_TUNNEL_BASE','REMOTE_WORK_DIR'],
  },
  {
    label: 'Capacity & Bandwidth',
    description: 'Monthly budget for user-capacity projections',
    keys: ['MONTHLY_BANDWIDTH_TB','SPEED_PROBE'],
  },
  {
    label: 'Report',
    description: 'How and where to save test results',
    keys: ['SAVE_REPORT','REPORT_PATH','REPORT_FORMAT'],
  },
];

// ── Field components ──────────────────────────────────────────────────────────

interface FieldProps {
  fieldKey: string;
  value: string;
  original: string;
  onChange: (key: string, val: string) => void;
}

function FieldInput({ fieldKey, value, original, onChange }: FieldProps) {
  const [showSecret, setShowSecret] = useState(false);
  const isSecret  = SECRET_KEYS.has(fieldKey);
  const isBool    = BOOL_KEYS.has(fieldKey);
  const isNumber  = NUMBER_KEYS.has(fieldKey);
  const selectOpts= SELECT_KEYS[fieldKey];
  const isDirty   = value !== original;

  const inputCls = `w-full rounded-md border bg-card text-sm px-3 h-9 font-mono focus:outline-none focus:ring-1 focus:ring-primary transition-colors ${
    isDirty ? 'border-yellow-600/60 bg-yellow-950/20' : 'border-border'
  }`;

  if (isBool) {
    return (
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => onChange(fieldKey, value === 'true' ? 'false' : 'true')}
          className={`relative inline-flex h-5 w-9 shrink-0 rounded-full border-2 transition-colors focus:outline-none ${
            value === 'true' ? 'bg-primary border-primary' : 'bg-muted border-border'
          }`}
        >
          <span className={`pointer-events-none inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
            value === 'true' ? 'translate-x-4' : 'translate-x-0'
          }`} />
        </button>
        <span className={`text-sm font-mono ${value === 'true' ? 'text-emerald-400' : 'text-muted-foreground'}`}>
          {value}
        </span>
        {isDirty && <span className="text-xs text-yellow-500">was: {original || 'empty'}</span>}
      </div>
    );
  }

  if (selectOpts) {
    return (
      <div className="flex items-center gap-2">
        <select
          value={value}
          onChange={e => onChange(fieldKey, e.target.value)}
          className={`${inputCls} cursor-pointer`}
        >
          {selectOpts.map(o => <option key={o} value={o}>{o}</option>)}
        </select>
        {isDirty && <span className="text-xs text-yellow-500 whitespace-nowrap">was: {original}</span>}
      </div>
    );
  }

  if (isSecret) {
    return (
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <input
            type={showSecret ? 'text' : 'password'}
            value={value}
            onChange={e => onChange(fieldKey, e.target.value)}
            className={`${inputCls} pr-10`}
            placeholder="(empty)"
            autoComplete="off"
          />
          <button
            type="button"
            onClick={() => setShowSecret(x => !x)}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            tabIndex={-1}
          >
            {showSecret ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          </button>
        </div>
        {isDirty && <span className="text-xs text-yellow-500 whitespace-nowrap">changed</span>}
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2">
      <input
        type={isNumber ? 'number' : 'text'}
        value={value}
        onChange={e => onChange(fieldKey, e.target.value)}
        className={inputCls}
        placeholder="(empty)"
      />
      {isDirty && <span className="text-xs text-yellow-500 whitespace-nowrap">was: {original || 'empty'}</span>}
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export function SettingsTab() {
  const [original, setOriginal]     = useState<Record<string, string>>({});
  const [current,  setCurrent]      = useState<Record<string, string>>({});
  const [loading,  setLoading]      = useState(true);
  const [saving,   setSaving]       = useState(false);
  const [status,   setStatus]       = useState<'idle' | 'saved' | 'error'>('idle');
  const [errorMsg, setErrorMsg]     = useState('');

  const load = useCallback(async () => {
    const data = await fetch('/api/settings').then(r => r.json()).catch(() => ({}));
    setOriginal(data);
    setCurrent(data);
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleChange = (key: string, val: string) => {
    setCurrent(prev => ({ ...prev, [key]: val }));
    setStatus('idle');
  };

  const dirtyKeys = Object.keys(current).filter(k => current[k] !== original[k]);
  const hasDirty  = dirtyKeys.length > 0;

  const handleSave = async () => {
    setSaving(true);
    setStatus('idle');
    try {
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(current),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? 'Save failed');
      setOriginal({ ...current });
      setStatus('saved');
      setTimeout(() => setStatus('idle'), 3000);
    } catch (e: unknown) {
      setErrorMsg(e instanceof Error ? e.message : 'Unknown error');
      setStatus('error');
    } finally {
      setSaving(false);
    }
  };

  const handleReset = () => {
    setCurrent({ ...original });
    setStatus('idle');
  };

  if (loading) return <div className="text-muted-foreground text-sm p-4">Loading settings…</div>;

  // Collect keys not in any group
  const groupedKeys = new Set(GROUPS.flatMap(g => g.keys));
  const extraKeys   = Object.keys(current).filter(k => !groupedKeys.has(k));
  const allGroups   = extraKeys.length > 0
    ? [...GROUPS, { label: 'Other', description: 'Additional configuration keys', keys: extraKeys }]
    : GROUPS;

  return (
    <div className="space-y-5">
      {/* Header / save bar */}
      <div className="sticky top-14 z-40 flex items-center justify-between gap-4 rounded-lg border bg-card/95 backdrop-blur-sm px-4 py-3 shadow-sm">
        <div className="flex items-center gap-3">
          <Settings className="h-4 w-4 text-primary" />
          <span className="font-semibold text-sm">Environment Configuration</span>
          {hasDirty && (
            <span className="text-xs bg-yellow-900/60 text-yellow-400 border border-yellow-700 rounded-full px-2 py-0.5">
              {dirtyKeys.length} unsaved change{dirtyKeys.length !== 1 ? 's' : ''}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {status === 'saved' && (
            <span className="flex items-center gap-1 text-xs text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5" /> Saved
            </span>
          )}
          {status === 'error' && (
            <span className="flex items-center gap-1 text-xs text-red-400">
              <AlertCircle className="h-3.5 w-3.5" /> {errorMsg}
            </span>
          )}
          <button
            onClick={handleReset}
            disabled={!hasDirty || saving}
            className="flex items-center gap-1.5 text-xs px-3 h-8 rounded-md border border-border text-muted-foreground hover:text-foreground hover:bg-muted/30 disabled:opacity-40 transition-colors"
          >
            <RotateCcw className="h-3 w-3" /> Reset
          </button>
          <button
            onClick={handleSave}
            disabled={!hasDirty || saving}
            className="flex items-center gap-1.5 text-xs px-3 h-8 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-40 transition-colors font-medium"
          >
            <Save className="h-3 w-3" />
            {saving ? 'Saving…' : 'Save to .env'}
          </button>
        </div>
      </div>

      {/* Groups */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {allGroups.map(group => {
          const rows = group.keys.filter(k => k in current);
          if (rows.length === 0) return null;
          const groupDirty = rows.filter(k => current[k] !== original[k]).length;
          return (
            <Card key={group.label} className={groupDirty > 0 ? 'border-yellow-700/40' : ''}>
              <CardHeader className="pb-3 pt-4 px-4">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-sm">{group.label}</CardTitle>
                  {groupDirty > 0 && (
                    <span className="text-xs text-yellow-500">{groupDirty} changed</span>
                  )}
                </div>
                <CardDescription className="text-xs">{group.description}</CardDescription>
              </CardHeader>
              <CardContent className="px-4 pb-4 pt-0 space-y-3">
                {rows.map(k => (
                  <div key={k}>
                    <label className="block text-xs font-mono text-muted-foreground mb-1">{k}</label>
                    {FIELD_DESCRIPTIONS[k] && (
                      <p className="text-xs text-muted-foreground/60 mb-1.5">{FIELD_DESCRIPTIONS[k]}</p>
                    )}
                    <FieldInput
                      fieldKey={k}
                      value={current[k] ?? ''}
                      original={original[k] ?? ''}
                      onChange={handleChange}
                    />
                  </div>
                ))}
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* Save reminder at bottom */}
      {hasDirty && (
        <div className="flex items-center justify-end gap-2 py-2">
          <span className="text-xs text-yellow-500">{dirtyKeys.length} unsaved change{dirtyKeys.length !== 1 ? 's' : ''}</span>
          <button
            onClick={handleSave}
            disabled={saving}
            className="flex items-center gap-1.5 text-xs px-4 h-8 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-40 transition-colors font-medium"
          >
            <Save className="h-3 w-3" />
            {saving ? 'Saving…' : 'Save to .env'}
          </button>
        </div>
      )}
    </div>
  );
}
