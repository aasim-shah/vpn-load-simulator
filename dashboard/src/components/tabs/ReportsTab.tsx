import { useState } from 'react';
import { FileText, ChevronRight } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '../ui/card';
import { Badge } from '../ui/badge';
import { GradeDisplay } from '../GradeDisplay';
import { OverviewTab } from './OverviewTab';
import { ProfileTab } from './ProfileTab';
import { CapacityTab } from './CapacityTab';
import { LatencyTab } from './LatencyTab';
import { MetricsTab } from './MetricsTab';
import { fmtDate, fmtBytes } from '@/lib/utils';
import type { FileEntry, Report } from '@/types';

interface Props {
  files: FileEntry[];
  selectedReport: Report | null;
  selectedFile: string | null;
  onSelectFile: (name: string) => void;
  loadingReport: boolean;
}

const GONOGO_VARIANT: Record<string, 'success' | 'warning' | 'danger'> = {
  'GO':          'success',
  'CONDITIONAL': 'warning',
  'NO-GO':       'danger',
};

type ReportSection = 'overview' | 'profile' | 'capacity' | 'latency' | 'metrics';

export function ReportsTab({ files, selectedReport, selectedFile, onSelectFile, loadingReport }: Props) {
  const [section, setSection] = useState<ReportSection>('overview');

  const sections: { key: ReportSection; label: string }[] = [
    { key: 'overview',  label: 'Overview' },
    { key: 'profile',   label: 'Server Profile' },
    { key: 'capacity',  label: 'Capacity' },
    { key: 'latency',   label: 'Latency' },
    { key: 'metrics',   label: 'Metrics Log' },
  ];

  return (
    <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
      {/* File list sidebar */}
      <div className="lg:col-span-1 space-y-2">
        <div className="text-xs text-muted-foreground uppercase tracking-wide mb-3 flex items-center gap-2">
          <FileText className="h-3.5 w-3.5" />
          {files.length} report{files.length !== 1 ? 's' : ''}
        </div>
        {files.map(f => {
          const isSelected = f.name === selectedFile;
          return (
            <button
              key={f.name}
              onClick={() => onSelectFile(f.name)}
              className={`w-full text-left rounded-lg border p-3 transition-colors ${
                isSelected
                  ? 'border-primary/50 bg-primary/10 text-foreground'
                  : 'border-border bg-card hover:bg-muted/30 text-muted-foreground hover:text-foreground'
              }`}
            >
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-mono truncate flex-1">{f.name.replace('report_', '').replace('.json', '')}</span>
                <ChevronRight className={`h-3.5 w-3.5 shrink-0 ml-1 ${isSelected ? 'text-primary' : ''}`} />
              </div>
              <div className="text-xs text-muted-foreground">{fmtDate(f.mtime)}</div>
              <div className="text-xs text-muted-foreground">{fmtBytes(f.size)}</div>
            </button>
          );
        })}
      </div>

      {/* Report content */}
      <div className="lg:col-span-3">
        {loadingReport && (
          <div className="text-muted-foreground text-sm p-6">Loading report…</div>
        )}
        {!loadingReport && !selectedReport && (
          <Card>
            <CardContent className="pt-6 text-center py-16">
              <FileText className="h-12 w-12 text-muted-foreground mx-auto mb-3" />
              <p className="text-muted-foreground">Select a report from the left to view details</p>
            </CardContent>
          </Card>
        )}
        {!loadingReport && selectedReport && (
          <div className="space-y-4">
            {/* Report header */}
            <Card>
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between flex-wrap gap-3">
                  <div>
                    <CardTitle>
                      {selectedReport.config.target.ip}
                    </CardTitle>
                    <CardDescription>
                      WG: {selectedReport.config.target.wgInterface} · AWG: {selectedReport.config.target.awgInterface}
                    </CardDescription>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant={GONOGO_VARIANT[selectedReport.summary.grading.goNoGo] ?? 'muted'}>
                      {selectedReport.summary.grading.goNoGo}
                    </Badge>
                    <GradeDisplay grading={selectedReport.summary.grading} compact />
                  </div>
                </div>
              </CardHeader>
            </Card>

            {/* Section navigation */}
            <div className="flex gap-1 flex-wrap">
              {sections.map(s => (
                <button
                  key={s.key}
                  onClick={() => setSection(s.key)}
                  className={`text-sm px-3 py-1.5 rounded-md border transition-colors ${
                    section === s.key
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'border-border text-muted-foreground hover:text-foreground hover:bg-muted/30'
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>

            {/* Section content */}
            {section === 'overview'  && <OverviewTab report={selectedReport} />}
            {section === 'profile'   && selectedReport.serverProfile && <ProfileTab profile={selectedReport.serverProfile} />}
            {section === 'profile'   && !selectedReport.serverProfile && (
              <Card><CardContent className="pt-6"><p className="text-muted-foreground text-sm">No server profile in this report.</p></CardContent></Card>
            )}
            {section === 'capacity'  && <CapacityTab summary={selectedReport.summary} />}
            {section === 'latency'   && <LatencyTab summary={selectedReport.summary} />}
            {section === 'metrics'   && <MetricsTab snapshots={selectedReport.snapshots} />}
          </div>
        )}
      </div>
    </div>
  );
}
