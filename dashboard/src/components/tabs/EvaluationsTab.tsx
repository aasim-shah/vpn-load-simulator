import { useState, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '../ui/card';
import { GradeDisplay } from '../GradeDisplay';
import { Badge } from '../ui/badge';
import { fmt, fmtDate } from '@/lib/utils';
import type { Evaluation, FileEntry } from '@/types';

interface Props { files: FileEntry[] }

const GONOGO_VARIANT: Record<string, 'success' | 'warning' | 'danger'> = {
  'GO':          'success',
  'CONDITIONAL': 'warning',
  'NO-GO':       'danger',
};

function EvalCard({ eval: e }: { eval: Evaluation }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="rounded-lg border bg-card overflow-hidden">
      <button
        className="w-full text-left p-4 hover:bg-muted/20 transition-colors"
        onClick={() => setExpanded(x => !x)}
      >
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-3">
            <span className={`text-2xl font-black border rounded px-2 py-0.5 ${
              e.grade === 'A' || e.grade === 'B' ? 'text-emerald-400 border-emerald-700 bg-emerald-950' :
              e.grade === 'C' ? 'text-yellow-400 border-yellow-700 bg-yellow-950' :
              'text-red-400 border-red-700 bg-red-950'
            }`}>{e.grade}</span>
            <div>
              <div className="font-semibold text-foreground">{e.serverIp}</div>
              <div className="text-xs text-muted-foreground">{fmtDate(e.evaluatedAt)}</div>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <Badge variant={GONOGO_VARIANT[e.goNoGo] ?? 'muted'}>{e.goNoGo}</Badge>
            <span className="text-xs text-muted-foreground font-mono">{e.score}/100</span>
            <span className="text-xs text-muted-foreground">{e.maxStablePeers} peers</span>
            <span className={`text-xs font-mono ml-auto ${expanded ? 'text-primary' : 'text-muted-foreground'}`}>
              {expanded ? '▲ collapse' : '▼ expand'}
            </span>
          </div>
        </div>
      </button>

      {expanded && (
        <div className="border-t p-4 space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div>
              <GradeDisplay grading={{ score: e.score, grade: e.grade, goNoGo: e.goNoGo, breakdown: e.gradeBreakdown, gamingSuitability: e.gamingSuitability }} />
            </div>
            <div className="space-y-3">
              {/* Hard limits */}
              <div>
                <div className="text-xs text-muted-foreground uppercase tracking-wide mb-2">Capacity</div>
                <div className="space-y-1 text-sm">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Max stable peers</span>
                    <span className="font-mono">{e.maxStablePeers}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">CPU ceiling</span>
                    <span className="font-mono">{e.hardLimits.cpuCeilingPeers ?? '∞'} peers</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">BW ceiling</span>
                    <span className="font-mono">{e.hardLimits.bandwidthCeilingMbps} Mbps</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Binding</span>
                    <span className={`font-mono font-semibold ${e.hardLimits.bindingConstraint === 'CPU' ? 'text-yellow-400' : 'text-blue-400'}`}>
                      {e.hardLimits.bindingConstraint}
                    </span>
                  </div>
                </div>
              </div>
              {/* Latency */}
              {e.latency.underLoad && (
                <div>
                  <div className="text-xs text-muted-foreground uppercase tracking-wide mb-2">Tunnel Latency</div>
                  <div className="space-y-1 text-sm">
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Avg RTT</span>
                      <span className="font-mono">{fmt(e.latency.underLoad.avgMs)}ms</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Jitter</span>
                      <span className={`font-mono ${e.latency.underLoad.jitterMs <= 10 ? 'text-emerald-400' : e.latency.underLoad.jitterMs <= 20 ? 'text-yellow-400' : 'text-red-400'}`}>
                        {fmt(e.latency.underLoad.jitterMs)}ms
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Loss</span>
                      <span className={`font-mono ${e.latency.underLoad.lossPercent === 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                        {e.latency.underLoad.lossPercent}%
                      </span>
                    </div>
                  </div>
                </div>
              )}
              {/* Hardware */}
              {e.hardware && (
                <div>
                  <div className="text-xs text-muted-foreground uppercase tracking-wide mb-2">Hardware</div>
                  <div className="text-xs font-mono text-muted-foreground">
                    {e.hardware.cpuCores}× {e.hardware.cpuModel}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {e.hardware.ramTotalMb} MB RAM · {e.hardware.diskFreeGb} GB free disk
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Capacity by profile */}
          <div>
            <div className="text-xs text-muted-foreground uppercase tracking-wide mb-2">Capacity by Profile</div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs min-w-[500px]">
                <thead>
                  <tr className="border-b text-muted-foreground">
                    <th className="text-left py-1.5 pr-3">Profile</th>
                    <th className="text-right py-1.5 px-2">Concurrent</th>
                    <th className="text-right py-1.5 px-2">Registered</th>
                    <th className="text-right py-1.5 px-2">Bottleneck</th>
                    <th className="text-left py-1.5 pl-2">Suitable</th>
                  </tr>
                </thead>
                <tbody>
                  {e.capacityByProfile.map(p => (
                    <tr key={p.key} className="border-b">
                      <td className="py-1.5 pr-3">{p.label}</td>
                      <td className="text-right py-1.5 px-2 font-mono">~{p.concurrentCap}</td>
                      <td className="text-right py-1.5 px-2 font-mono">~{p.registeredCap.toLocaleString()}</td>
                      <td className={`text-right py-1.5 px-2 font-mono ${p.bottleneck === 'CPU' ? 'text-yellow-400' : 'text-blue-400'}`}>{p.bottleneck}</td>
                      <td className={`py-1.5 pl-2 ${p.suitable === true ? 'text-emerald-400' : p.suitable === false ? 'text-red-400' : 'text-muted-foreground'}`}>
                        {p.suitable === true ? 'YES' : p.suitable === false ? 'NO' : 'N/A'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Recommendation */}
          <div>
            <div className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Recommendation</div>
            <p className="text-sm text-foreground">{e.recommendation}</p>
          </div>
        </div>
      )}
    </div>
  );
}

export function EvaluationsTab({ files }: Props) {
  const [evals, setEvals] = useState<Evaluation[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    Promise.all(
      files.map(f => fetch(`/api/evaluations/${encodeURIComponent(f.name)}`).then(r => r.json()))
    ).then(results => {
      setEvals(results.filter(Boolean));
      setLoading(false);
    });
  }, [files]);

  if (loading) return <div className="text-muted-foreground text-sm p-4">Loading evaluations…</div>;
  if (evals.length === 0) return (
    <Card><CardContent className="pt-6"><p className="text-muted-foreground text-sm">No evaluation records found.</p></CardContent></Card>
  );

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle>Evaluation Records</CardTitle>
          <CardDescription>{evals.length} permanent evaluation{evals.length !== 1 ? 's' : ''} on record</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {evals.map((e, i) => <EvalCard key={i} eval={e} />)}
        </CardContent>
      </Card>
    </div>
  );
}
