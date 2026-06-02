import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, Legend, ReferenceLine,
} from 'recharts';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '../ui/card';
import { fmt } from '@/lib/utils';
import type { ReportSummary } from '@/types';

interface Props { summary: ReportSummary }

export function LatencyTab({ summary }: Props) {
  const log = summary.waveLatencyLog;
  const baseline = summary.baselineLatency;
  const underLoad = summary.latencyUnderLoad;

  if (log.length === 0) {
    return (
      <Card>
        <CardContent className="pt-6">
          <p className="text-muted-foreground text-sm">No latency data collected in this test run.</p>
        </CardContent>
      </Card>
    );
  }

  const chartData = log.map(entry => {
    const lat = entry.wg || entry.awg;
    return {
      peers: entry.totalPeers,
      proto: entry.wg ? 'WG' : 'AWG',
      avgMs:    lat?.avgMs    ?? null,
      jitterMs: lat?.jitterMs ?? null,
      lossPercent: lat?.lossPercent ?? null,
    };
  });

  return (
    <div className="space-y-6">
      {/* Summary cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {baseline && (
          <Card>
            <CardContent className="pt-4">
              <div className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Baseline (no VPN)</div>
              <div className="text-lg font-bold font-mono">{fmt(baseline.avgMs)}ms</div>
              <div className="text-xs text-muted-foreground">
                jitter {fmt(baseline.jitterMs)}ms · loss {baseline.lossPercent}%
              </div>
            </CardContent>
          </Card>
        )}
        {underLoad && (
          <>
            <Card>
              <CardContent className="pt-4">
                <div className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Latency Under Load</div>
                <div className="text-lg font-bold font-mono text-blue-400">{fmt(underLoad.avgMs)}ms avg</div>
                <div className="text-xs text-muted-foreground">
                  min {fmt(underLoad.minMs)}ms · max {fmt(underLoad.maxMs)}ms
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-4">
                <div className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Jitter & Loss (Peak)</div>
                <div className={`text-lg font-bold font-mono ${underLoad.jitterMs <= 10 ? 'text-emerald-400' : underLoad.jitterMs <= 20 ? 'text-yellow-400' : 'text-red-400'}`}>
                  {fmt(underLoad.jitterMs)}ms jitter
                </div>
                <div className="text-xs text-muted-foreground">loss {underLoad.lossPercent}%</div>
              </CardContent>
            </Card>
          </>
        )}
      </div>

      {/* Avg latency over peer count */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle>Tunnel Latency vs Peer Count</CardTitle>
          <CardDescription>Average RTT measured through VPN tunnel at each wave</CardDescription>
        </CardHeader>
        <CardContent>
          <ResponsiveContainer width="100%" height={240}>
            <LineChart data={chartData} margin={{ top: 5, right: 20, left: 0, bottom: 5 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
              <XAxis dataKey="peers" label={{ value: 'Total Peers', position: 'insideBottomRight', offset: -5, fill: 'hsl(var(--muted-foreground))', fontSize: 11 }} tick={{ fill: 'hsl(var(--muted-foreground))', fontSize: 11 }} />
              <YAxis unit="ms" tick={{ fill: 'hsl(var(--muted-foreground))', fontSize: 11 }} />
              <Tooltip
                contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 6 }}
                labelFormatter={(v) => `${v} peers`}
                formatter={(val: number) => [`${fmt(val)}ms`]}
              />
              {baseline && (
                <ReferenceLine y={baseline.avgMs} stroke="#6b7280" strokeDasharray="4 4" label={{ value: 'baseline', fill: '#6b7280', fontSize: 10 }} />
              )}
              <Line type="monotone" dataKey="avgMs" stroke="#3b82f6" strokeWidth={2} dot={{ r: 4 }} name="Avg RTT" />
              <Line type="monotone" dataKey="jitterMs" stroke="#f59e0b" strokeWidth={1.5} dot={{ r: 3 }} name="Jitter" strokeDasharray="4 2" />
            </LineChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>

      {/* Wave history table */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle>Latency History per Wave</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-xs text-muted-foreground uppercase tracking-wide">
                  <th className="text-left py-2 pr-4">Wave</th>
                  <th className="text-right py-2 px-3">Peers</th>
                  <th className="text-right py-2 px-3">Protocol</th>
                  <th className="text-right py-2 px-3">Min</th>
                  <th className="text-right py-2 px-3">Avg</th>
                  <th className="text-right py-2 px-3">Max</th>
                  <th className="text-right py-2 px-3">Jitter</th>
                  <th className="text-right py-2 pl-3">Loss%</th>
                </tr>
              </thead>
              <tbody>
                {log.map((entry, i) => {
                  const lat = entry.wg || entry.awg;
                  const proto = entry.wg ? 'WG' : 'AWG';
                  if (!lat) return null;
                  return (
                    <tr key={i} className="border-b hover:bg-muted/30 transition-colors">
                      <td className="py-2 pr-4 text-muted-foreground">Wave {entry.waveNum}</td>
                      <td className="text-right py-2 px-3 font-mono">{entry.totalPeers}</td>
                      <td className="text-right py-2 px-3">
                        <span className={proto === 'WG' ? 'text-blue-400' : 'text-purple-400'}>{proto}</span>
                      </td>
                      <td className="text-right py-2 px-3 font-mono">{fmt(lat.minMs)}ms</td>
                      <td className="text-right py-2 px-3 font-mono font-semibold">{fmt(lat.avgMs)}ms</td>
                      <td className="text-right py-2 px-3 font-mono">{fmt(lat.maxMs)}ms</td>
                      <td className={`text-right py-2 px-3 font-mono ${lat.jitterMs <= 10 ? 'text-emerald-400' : lat.jitterMs <= 20 ? 'text-yellow-400' : 'text-red-400'}`}>
                        {fmt(lat.jitterMs)}ms
                      </td>
                      <td className={`text-right py-2 pl-3 font-mono ${lat.lossPercent === 0 ? 'text-emerald-400' : lat.lossPercent <= 1 ? 'text-yellow-400' : 'text-red-400'}`}>
                        {lat.lossPercent}%
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
