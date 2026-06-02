import { useState } from 'react';
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, Legend,
} from 'recharts';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '../ui/card';
import { ScrollArea } from '../ui/scroll-area';
import { fmt } from '@/lib/utils';
import type { Snapshot } from '@/types';

interface Props { snapshots: Snapshot[] }

type ChartMode = 'cpu' | 'throughput' | 'peers';

export function MetricsTab({ snapshots }: Props) {
  const [chartMode, setChartMode] = useState<ChartMode>('cpu');

  if (snapshots.length === 0) {
    return (
      <Card>
        <CardContent className="pt-6">
          <p className="text-muted-foreground text-sm">No snapshot data available.</p>
        </CardContent>
      </Card>
    );
  }

  const startTs = new Date(snapshots[0].timestamp).getTime();
  const chartData = snapshots.map((s, i) => ({
    t: Math.round((new Date(s.timestamp).getTime() - startTs) / 1000),
    idx: i,
    cpu: s.cpu,
    mem: s.memPercent,
    wgMbps: s.wg.rxMbps + s.wg.txMbps,
    awgMbps: s.awg.rxMbps + s.awg.txMbps,
    ethMbps: s.eth0.rxMbps + s.eth0.txMbps,
    wgPeers: s.wg.peers,
    awgPeers: s.awg.peers,
    totalPeers: s.totalPeers,
    drops: s.packetDrops,
  }));

  return (
    <div className="space-y-6">
      {/* Summary stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Card>
          <CardContent className="pt-4">
            <div className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Snapshots</div>
            <div className="text-xl font-bold font-mono">{snapshots.length}</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4">
            <div className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Duration</div>
            <div className="text-xl font-bold font-mono">{Math.round((chartData[chartData.length - 1]?.t ?? 0) / 60)}m</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4">
            <div className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Peak CPU</div>
            <div className="text-xl font-bold font-mono text-yellow-400">
              {fmt(Math.max(...snapshots.map(s => s.cpu)))}%
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4">
            <div className="text-xs text-muted-foreground uppercase tracking-wide mb-1">Max Drops</div>
            <div className="text-xl font-bold font-mono text-red-400">
              {Math.max(...snapshots.map(s => s.packetDrops))}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Chart selector + chart */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <CardTitle>Metrics Over Time</CardTitle>
            <div className="flex gap-1">
              {(['cpu', 'throughput', 'peers'] as ChartMode[]).map(mode => (
                <button
                  key={mode}
                  onClick={() => setChartMode(mode)}
                  className={`text-xs px-3 py-1 rounded-md border transition-colors ${
                    chartMode === mode
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'border-border text-muted-foreground hover:text-foreground hover:bg-muted/30'
                  }`}
                >
                  {mode === 'cpu' ? 'CPU & Memory' : mode === 'throughput' ? 'Throughput' : 'Peers'}
                </button>
              ))}
            </div>
          </div>
          <CardDescription>Time since test start (seconds)</CardDescription>
        </CardHeader>
        <CardContent>
          <ResponsiveContainer width="100%" height={260}>
            <LineChart data={chartData} margin={{ top: 5, right: 20, left: 0, bottom: 5 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
              <XAxis
                dataKey="t"
                unit="s"
                tick={{ fill: 'hsl(var(--muted-foreground))', fontSize: 11 }}
              />
              <YAxis tick={{ fill: 'hsl(var(--muted-foreground))', fontSize: 11 }} />
              <Tooltip
                contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 6 }}
                labelFormatter={(v) => `t+${v}s`}
              />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              {chartMode === 'cpu' && <>
                <Line type="monotone" dataKey="cpu" stroke="#f59e0b" strokeWidth={2} dot={false} name="CPU %" />
                <Line type="monotone" dataKey="mem" stroke="#8b5cf6" strokeWidth={1.5} dot={false} name="Mem %" />
              </>}
              {chartMode === 'throughput' && <>
                <Line type="monotone" dataKey="wgMbps" stroke="#3b82f6" strokeWidth={2} dot={false} name="WG Mbps" />
                <Line type="monotone" dataKey="awgMbps" stroke="#a855f7" strokeWidth={2} dot={false} name="AWG Mbps" />
                <Line type="monotone" dataKey="ethMbps" stroke="#10b981" strokeWidth={1.5} dot={false} name="eth0 Mbps" strokeDasharray="3 2" />
              </>}
              {chartMode === 'peers' && <>
                <Line type="monotone" dataKey="wgPeers" stroke="#3b82f6" strokeWidth={2} dot={false} name="WG Peers" />
                <Line type="monotone" dataKey="awgPeers" stroke="#a855f7" strokeWidth={2} dot={false} name="AWG Peers" />
                <Line type="monotone" dataKey="drops" stroke="#ef4444" strokeWidth={1.5} dot={false} name="Drops" strokeDasharray="3 2" />
              </>}
            </LineChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>

      {/* Raw snapshot table */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle>Raw Metrics Log</CardTitle>
          <CardDescription>{snapshots.length} snapshots</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <ScrollArea className="h-96">
            <div className="overflow-x-auto">
              <table className="w-full text-xs min-w-[900px]">
                <thead className="sticky top-0 bg-card border-b">
                  <tr className="text-muted-foreground uppercase tracking-wide">
                    <th className="text-left py-2 pl-4 pr-2">Time</th>
                    <th className="text-right py-2 px-2">CPU%</th>
                    <th className="text-right py-2 px-2">Mem%</th>
                    <th className="text-right py-2 px-2">WG Peers</th>
                    <th className="text-right py-2 px-2">WG Mbps</th>
                    <th className="text-right py-2 px-2">AWG Peers</th>
                    <th className="text-right py-2 px-2">AWG Mbps</th>
                    <th className="text-right py-2 px-2">eth0 Mbps</th>
                    <th className="text-right py-2 px-2 pr-4">Drops</th>
                  </tr>
                </thead>
                <tbody>
                  {snapshots.map((s, i) => {
                    const time = new Date(s.timestamp).toISOString().replace('T', ' ').slice(0, 19);
                    return (
                      <tr key={i} className="border-b hover:bg-muted/20 transition-colors">
                        <td className="py-1.5 pl-4 pr-2 font-mono text-muted-foreground">{time}</td>
                        <td className={`text-right py-1.5 px-2 font-mono ${s.cpu > 85 ? 'text-red-400' : s.cpu > 60 ? 'text-yellow-400' : ''}`}>
                          {fmt(s.cpu)}
                        </td>
                        <td className="text-right py-1.5 px-2 font-mono">{fmt(s.memPercent, 0)}</td>
                        <td className="text-right py-1.5 px-2 font-mono text-blue-400">{s.wg.peers}</td>
                        <td className="text-right py-1.5 px-2 font-mono">{fmt(s.wg.rxMbps + s.wg.txMbps, 3)}</td>
                        <td className="text-right py-1.5 px-2 font-mono text-purple-400">{s.awg.peers}</td>
                        <td className="text-right py-1.5 px-2 font-mono">{fmt(s.awg.rxMbps + s.awg.txMbps, 3)}</td>
                        <td className="text-right py-1.5 px-2 font-mono">{fmt(s.eth0.rxMbps + s.eth0.txMbps, 3)}</td>
                        <td className={`text-right py-1.5 px-2 pr-4 font-mono ${s.packetDrops > 0 ? 'text-red-400' : ''}`}>
                          {s.packetDrops}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </ScrollArea>
        </CardContent>
      </Card>
    </div>
  );
}
