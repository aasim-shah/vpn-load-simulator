import { useState, useEffect, useCallback } from 'react';
import { Shield, FileText, Clock, Activity, Layers, Settings, RefreshCw, Play } from 'lucide-react';
import { ReportsTab } from './components/tabs/ReportsTab';
import { EvaluationsTab } from './components/tabs/EvaluationsTab';
import { SettingsTab } from './components/tabs/SettingsTab';
import { OverviewTab } from './components/tabs/OverviewTab';
import { RunTab } from './components/tabs/RunTab';
import type { FileEntry, Report } from './types';

type Tab = 'overview' | 'reports' | 'evaluations' | 'run' | 'settings';

const TABS: { key: Tab; label: string; icon: React.ElementType }[] = [
  { key: 'overview',    label: 'Overview',    icon: Shield },
  { key: 'reports',     label: 'Reports',     icon: FileText },
  { key: 'evaluations', label: 'Evaluations', icon: Layers },
  { key: 'run',         label: 'Run',         icon: Play },
  { key: 'settings',    label: 'Settings',    icon: Settings },
];

export default function App() {
  const [tab, setTab]                         = useState<Tab>('overview');
  const [reportFiles, setReportFiles]         = useState<FileEntry[]>([]);
  const [evalFiles, setEvalFiles]             = useState<FileEntry[]>([]);
  const [selectedFile, setSelectedFile]       = useState<string | null>(null);
  const [selectedReport, setSelectedReport]   = useState<Report | null>(null);
  const [latestReport, setLatestReport]       = useState<Report | null>(null);
  const [loadingReport, setLoadingReport]     = useState(false);
  const [loadingLatest, setLoadingLatest]     = useState(true);
  const [refreshing, setRefreshing]           = useState(false);
  const [lastRefresh, setLastRefresh]         = useState(new Date());

  const loadMeta = useCallback(async () => {
    const [rFiles, eFiles] = await Promise.all([
      fetch('/api/reports').then(r => r.json()).catch(() => []),
      fetch('/api/evaluations').then(r => r.json()).catch(() => []),
    ]);
    setReportFiles(rFiles);
    setEvalFiles(eFiles);
    return rFiles as FileEntry[];
  }, []);

  const loadLatest = useCallback(async (files: FileEntry[]) => {
    if (files.length === 0) { setLoadingLatest(false); return; }
    const latest = files[0];
    const report = await fetch(`/api/reports/${encodeURIComponent(latest.name)}`).then(r => r.json());
    setLatestReport(report);
    setLoadingLatest(false);
  }, []);

  useEffect(() => {
    loadMeta().then(loadLatest);
  }, [loadMeta, loadLatest]);

  const handleRefresh = async () => {
    setRefreshing(true);
    const files = await loadMeta();
    await loadLatest(files);
    setRefreshing(false);
    setLastRefresh(new Date());
  };

  const handleSelectFile = async (name: string) => {
    setSelectedFile(name);
    setLoadingReport(true);
    try {
      const report = await fetch(`/api/reports/${encodeURIComponent(name)}`).then(r => r.json());
      setSelectedReport(report);
    } finally {
      setLoadingReport(false);
    }
  };

  return (
    <div className="min-h-screen bg-background text-foreground">
      {/* Top navbar */}
      <header className="sticky top-0 z-50 border-b bg-card/80 backdrop-blur-sm">
        <div className="max-w-screen-2xl mx-auto px-4 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Shield className="h-5 w-5 text-primary" />
            <span className="font-bold text-sm tracking-tight">VPN Load Simulator</span>
            <span className="hidden sm:inline text-xs text-muted-foreground border border-border rounded px-1.5 py-0.5">Dashboard</span>
          </div>

          {/* Tabs */}
          <nav className="flex items-center gap-0.5">
            {TABS.map(t => {
              const Icon = t.icon;
              return (
                <button
                  key={t.key}
                  onClick={() => setTab(t.key)}
                  className={`flex items-center gap-1.5 text-sm px-3 h-9 rounded-md transition-colors ${
                    tab === t.key
                      ? 'bg-primary/15 text-primary font-medium'
                      : 'text-muted-foreground hover:text-foreground hover:bg-muted/30'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">{t.label}</span>
                </button>
              );
            })}
          </nav>

          <button
            onClick={handleRefresh}
            disabled={refreshing}
            title={`Last refresh: ${lastRefresh.toLocaleTimeString()}`}
            className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground border border-border rounded-md px-2 h-8 transition-colors hover:bg-muted/30 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
        </div>
      </header>

      {/* Main content */}
      <main className="max-w-screen-2xl mx-auto px-4 py-6">
        {/* File count bar */}
        {(reportFiles.length > 0 || evalFiles.length > 0) && (
          <div className="flex items-center gap-4 mb-5 text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5"><FileText className="h-3.5 w-3.5" />{reportFiles.length} reports</span>
            <span className="flex items-center gap-1.5"><Layers className="h-3.5 w-3.5" />{evalFiles.length} evaluations</span>
            {latestReport && (
              <span className="flex items-center gap-1.5">
                <Activity className="h-3.5 w-3.5" />
                Latest: {latestReport.config.target.ip} · {latestReport.summary.grading.grade} · {latestReport.summary.grading.goNoGo}
              </span>
            )}
            <span className="ml-auto flex items-center gap-1.5">
              <Clock className="h-3.5 w-3.5" />
              {lastRefresh.toLocaleTimeString()}
            </span>
          </div>
        )}

        {tab === 'overview' && (
          loadingLatest
            ? <div className="text-muted-foreground text-sm">Loading latest report…</div>
            : latestReport
              ? <OverviewTab report={latestReport} />
              : <div className="text-muted-foreground text-sm">No reports found. Run a test to generate a report.</div>
        )}

        {tab === 'reports' && (
          <ReportsTab
            files={reportFiles}
            selectedReport={selectedReport}
            selectedFile={selectedFile}
            onSelectFile={handleSelectFile}
            loadingReport={loadingReport}
          />
        )}

        {tab === 'evaluations' && (
          <EvaluationsTab files={evalFiles} />
        )}

        {tab === 'run' && <RunTab />}

        {tab === 'settings' && <SettingsTab />}
      </main>

      {/* Footer */}
      <footer className="border-t mt-12 py-4 text-center text-xs text-muted-foreground/50">
        VPN Load Simulator Dashboard
        {latestReport && (
          <span> · Server: {latestReport.config?.target?.ip}</span>
        )}
      </footer>
    </div>
  );
}
