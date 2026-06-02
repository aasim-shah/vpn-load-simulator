import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell } from 'recharts';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '../ui/card';
import { Badge } from '../ui/badge';
import type { ReportSummary } from '@/types';

interface Props { summary: ReportSummary }

function SuitBadge({ suitable, note }: { suitable: boolean | null; note: string | null }) {
  if (suitable === null) return <Badge variant="muted">N/A</Badge>;
  if (suitable === true) return (
    <div className="flex flex-col gap-0.5">
      <Badge variant="success">YES ✓</Badge>
      {note && <span className="text-xs text-muted-foreground">{note}</span>}
    </div>
  );
  return (
    <div className="flex flex-col gap-0.5">
      <Badge variant="danger">NO</Badge>
      {note && <span className="text-xs text-red-400/80">{note}</span>}
    </div>
  );
}

const PROFILE_COLORS: Record<string, string> = {
  gaming:   '#f59e0b',
  voip:     '#8b5cf6',
  light:    '#10b981',
  hd:       '#3b82f6',
  '4k':     '#06b6d4',
  '8k':     '#ec4899',
  download: '#f97316',
  mixed:    '#6366f1',
};

export function CapacityTab({ summary }: Props) {
  const profiles = summary.capacityEstimate.profiles;
  const hl = summary.hardLimits;
  const sp = summary.speedProbe;

  const barData = profiles.map(p => ({
    name: p.key.toUpperCase(),
    concurrent: p.concurrentCap,
    registered: p.registeredCap,
    color: PROFILE_COLORS[p.key] ?? '#6366f1',
  }));

  return (
    <div className="space-y-6">
      {/* Ceiling summary */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card>
          <CardContent className="pt-4">
            <div className="text-xs text-muted-foreground uppercase tracking-wide mb-1">CPU Ceiling</div>
            <div className="text-xl font-bold font-mono text-yellow-400">
              {hl.cpuCeilingPeers != null ? `~${hl.cpuCeilingPeers}` : '∞'}
            </div>
            <div className="text-xs text-muted-foreground">concurrent peers at 80% CPU</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4">
            <div className="text-xs text-muted-foreground uppercase tracking-wide mb-1">BW Ceiling</div>
            <div className="text-xl font-bold font-mono text-blue-400">{hl.bandwidthCeilingMbps} Mbps</div>
            <div className="text-xs text-muted-foreground">
              {sp ? `measured: ${sp.downloadMbps} Mbps · NIC: ${sp.nicSpeedMbps} Mbps` : 'effective bandwidth'}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4">
            <div className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Mixed-Use Estimate</div>
            <div className="text-xl font-bold font-mono text-indigo-400">{summary.capacityEstimate.combined}</div>
            <div className="text-xs text-muted-foreground">combined WG + AWG capacity</div>
          </CardContent>
        </Card>
      </div>

      {/* Bar chart */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle>Concurrent Capacity by Profile</CardTitle>
          <CardDescription>Simultaneous active users supportable per traffic type</CardDescription>
        </CardHeader>
        <CardContent>
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={barData} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
              <XAxis dataKey="name" tick={{ fill: 'hsl(var(--muted-foreground))', fontSize: 11 }} />
              <YAxis tick={{ fill: 'hsl(var(--muted-foreground))', fontSize: 11 }} />
              <Tooltip
                contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 6 }}
                labelStyle={{ color: 'hsl(var(--foreground))' }}
                itemStyle={{ color: 'hsl(var(--muted-foreground))' }}
              />
              <Bar dataKey="concurrent" name="Concurrent">
                {barData.map((entry, i) => (
                  <Cell key={i} fill={entry.color} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>

      {/* Profile table */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle>Capacity by Use-Case</CardTitle>
          <CardDescription>
            Per-profile concurrency rates: 10–35% of registered users active at peak hour
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[700px]">
              <thead>
                <tr className="border-b text-xs text-muted-foreground uppercase tracking-wide">
                  <th className="text-left py-2 pr-4">Profile</th>
                  <th className="text-right py-2 px-3">Mbps/user</th>
                  <th className="text-right py-2 px-3">Concurrency</th>
                  <th className="text-right py-2 px-3">Concurrent</th>
                  <th className="text-right py-2 px-3">Registered</th>
                  <th className="text-right py-2 px-3">Monthly</th>
                  <th className="text-right py-2 px-3">Bottleneck</th>
                  <th className="text-left py-2 pl-3">Suitable?</th>
                </tr>
              </thead>
              <tbody>
                {profiles.map((p) => (
                  <tr key={p.key} className="border-b hover:bg-muted/30 transition-colors">
                    <td className="py-2 pr-4">
                      <div className="flex items-center gap-2">
                        <span
                          className="inline-block w-2 h-2 rounded-full shrink-0"
                          style={{ background: PROFILE_COLORS[p.key] ?? '#6366f1' }}
                        />
                        <span className="font-medium">{p.label}</span>
                      </div>
                    </td>
                    <td className="text-right py-2 px-3 font-mono">{p.mbpsPerUser}</td>
                    <td className="text-right py-2 px-3 font-mono text-muted-foreground">{Math.round(p.concurrencyRatio * 100)}%</td>
                    <td className="text-right py-2 px-3 font-mono font-semibold">~{p.concurrentCap}</td>
                    <td className="text-right py-2 px-3 font-mono">~{p.registeredCap.toLocaleString()}</td>
                    <td className="text-right py-2 px-3 font-mono text-muted-foreground">
                      {p.monthlyUsers != null ? `~${p.monthlyUsers.toLocaleString()}` : 'N/A'}
                    </td>
                    <td className="text-right py-2 px-3">
                      <span className={`text-xs font-mono ${p.bottleneck === 'CPU' ? 'text-yellow-400' : 'text-blue-400'}`}>
                        {p.bottleneck}
                      </span>
                    </td>
                    <td className="py-2 pl-3">
                      <SuitBadge suitable={p.suitable} note={p.suitabilityNote} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
