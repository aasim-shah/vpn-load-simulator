import { Activity, Server, Users, Wifi, Zap, Shield, TrendingUp, AlertTriangle } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '../ui/card';
import { GradeDisplay } from '../GradeDisplay';
import { StatCard } from '../StatCard';
import { fmt } from '@/lib/utils';
import type { Report } from '@/types';

interface Props { report: Report }

export function OverviewTab({ report }: Props) {
  const s = report.summary;
  const hl = s.hardLimits;
  const sp = s.speedProbe;
  const profile = report.serverProfile;

  const cpuColor = s.peakCPU > 85 ? 'red' : s.peakCPU > 60 ? 'yellow' : 'green';
  const memColor = s.peakMemPercent > 80 ? 'red' : s.peakMemPercent > 60 ? 'yellow' : 'green';

  return (
    <div className="space-y-6">
      {/* Top row: Grade + key stats */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <Card className="lg:col-span-1">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2">
              <Shield className="h-4 w-4 text-primary" />
              Server Evaluation
            </CardTitle>
            {profile && (
              <CardDescription>{profile.server.ip} — {profile.server.hostname}</CardDescription>
            )}
          </CardHeader>
          <CardContent>
            <GradeDisplay grading={s.grading} />
          </CardContent>
        </Card>

        <div className="lg:col-span-2 grid grid-cols-2 sm:grid-cols-3 gap-3">
          <StatCard
            title="Test Duration"
            value={s.testDuration}
            icon={Activity}
          />
          <StatCard
            title="Max Stable Peers"
            value={s.maxStablePeers}
            sub={`WG: ${s.peers.wg} + AWG: ${s.peers.awg}`}
            icon={Users}
            color="blue"
          />
          <StatCard
            title="Peak CPU"
            value={`${s.peakCPU}%`}
            sub={`avg ${s.avgCPU}%`}
            icon={Zap}
            color={cpuColor}
          />
          <StatCard
            title="Peak Memory"
            value={`${s.peakMemPercent}%`}
            icon={Server}
            color={memColor}
          />
          <StatCard
            title="BW Ceiling"
            value={`${hl.bandwidthCeilingMbps} Mbps`}
            sub={sp ? `DL: ${sp.downloadMbps} Mbps` : undefined}
            icon={TrendingUp}
            color="blue"
          />
          <StatCard
            title="Packet Drops"
            value={s.packetDropsOccurred ? 'YES' : 'NONE'}
            sub={s.firstDropAt ? `First: ${new Date(s.firstDropAt).toLocaleTimeString()}` : 'Clean run'}
            icon={AlertTriangle}
            color={s.packetDropsOccurred ? 'yellow' : 'green'}
          />
        </div>
      </div>

      {/* Capacity Card */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2">
            <Wifi className="h-4 w-4 text-primary" />
            Server Capacity Card
          </CardTitle>
          {profile && (
            <CardDescription>
              {profile.server.ip} — {profile.server.os}, kernel {profile.server.kernel}
            </CardDescription>
          )}
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            <div className="space-y-1">
              <div className="text-xs text-muted-foreground uppercase tracking-wide">CPU Ceiling</div>
              <div className="font-mono text-foreground">
                {hl.cpuCeilingPeers != null ? `~${hl.cpuCeilingPeers} concurrent peers` : 'Not bottleneck at tested load'}
              </div>
              <div className="text-xs text-muted-foreground">at 80% utilization</div>
            </div>
            <div className="space-y-1">
              <div className="text-xs text-muted-foreground uppercase tracking-wide">Bandwidth Cap</div>
              <div className="font-mono text-foreground">{hl.bandwidthCeilingMbps} Mbps effective</div>
              {sp && <div className="text-xs text-muted-foreground">NIC: {sp.nicSpeedMbps} Mbps · raw: {hl.rawBandwidthMbps} Mbps</div>}
            </div>
            <div className="space-y-1">
              <div className="text-xs text-muted-foreground uppercase tracking-wide">Binding Constraint</div>
              <div className={`font-mono font-semibold ${hl.bindingConstraint === 'CPU' ? 'text-yellow-400' : 'text-blue-400'}`}>
                {hl.bindingConstraint}
              </div>
              <div className="text-xs text-muted-foreground">
                {hl.bindingConstraint === 'CPU' ? 'Upgrade CPU or add servers' : 'Upgrade bandwidth plan'}
              </div>
            </div>
            {hl.peakJitterMs != null && (
              <div className="space-y-1">
                <div className="text-xs text-muted-foreground uppercase tracking-wide">Tunnel Quality</div>
                <div className="font-mono text-foreground">
                  jitter {fmt(hl.peakJitterMs)}ms · latency {fmt(hl.peakLatencyMs, 0)}ms
                </div>
                <div className="text-xs text-muted-foreground">loss {hl.peakLossPct}% · at peak load</div>
              </div>
            )}
            {sp && (
              <div className="space-y-1">
                <div className="text-xs text-muted-foreground uppercase tracking-wide">Speed Probe</div>
                <div className="font-mono text-foreground">
                  ↓ {fmt(sp.downloadMbps)} · ↑ {fmt(sp.uploadMbps)} Mbps
                </div>
                <div className="text-xs text-muted-foreground">ping {fmt(sp.pingMs)}ms baseline</div>
              </div>
            )}
            {s.degradation ? (
              <div className="space-y-1">
                <div className="text-xs text-muted-foreground uppercase tracking-wide">Degradation</div>
                <div className="font-mono text-red-400">{s.degradation.cause}</div>
                <div className="text-xs text-muted-foreground">at {s.degradation.peerCountAtDegradation} peers</div>
              </div>
            ) : (
              <div className="space-y-1">
                <div className="text-xs text-muted-foreground uppercase tracking-wide">Degradation</div>
                <div className="font-mono text-emerald-400">None detected</div>
                <div className="text-xs text-muted-foreground">at {s.maxStablePeers} tested peers</div>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Protocol comparison */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle>Protocol Comparison</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-muted-foreground text-xs uppercase tracking-wide">
                  <th className="text-left py-2 pr-4">Protocol</th>
                  <th className="text-right py-2 px-4">Peak Mbps</th>
                  <th className="text-right py-2 px-4">Avg Mbps</th>
                  <th className="text-right py-2 px-4">Per Peer</th>
                  <th className="text-right py-2 px-4">Peak Peers</th>
                  <th className="text-right py-2 pl-4">Overhead vs WG</th>
                </tr>
              </thead>
              <tbody>
                <tr className="border-b">
                  <td className="py-2 pr-4 font-medium text-blue-400">WireGuard</td>
                  <td className="text-right py-2 px-4 font-mono">{fmt(s.wg.peakThroughputMbps)}</td>
                  <td className="text-right py-2 px-4 font-mono">{fmt(s.wg.avgThroughputMbps)}</td>
                  <td className="text-right py-2 px-4 font-mono">{fmt(s.wg.mbpsPerPeer, 3)}</td>
                  <td className="text-right py-2 px-4 font-mono">{s.wg.peakPeers}</td>
                  <td className="text-right py-2 pl-4 text-muted-foreground">baseline</td>
                </tr>
                <tr>
                  <td className="py-2 pr-4 font-medium text-purple-400">AmneziaWG</td>
                  <td className="text-right py-2 px-4 font-mono">{fmt(s.awg.peakThroughputMbps)}</td>
                  <td className="text-right py-2 px-4 font-mono">{fmt(s.awg.avgThroughputMbps)}</td>
                  <td className="text-right py-2 px-4 font-mono">{fmt(s.awg.mbpsPerPeer, 3)}</td>
                  <td className="text-right py-2 px-4 font-mono">{s.awg.peakPeers}</td>
                  <td className={`text-right py-2 pl-4 font-mono ${
                    s.awg.overheadVsWG == null ? 'text-muted-foreground' :
                    s.awg.overheadVsWG > 5 ? 'text-red-400' :
                    s.awg.overheadVsWG < -5 ? 'text-emerald-400' : 'text-foreground'
                  }`}>
                    {s.awg.overheadVsWG != null
                      ? (s.awg.overheadVsWG > 0 ? `+${s.awg.overheadVsWG}% heavier` : `${s.awg.overheadVsWG}% lighter`)
                      : 'N/A'}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Recommendation */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle>Recommendation</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-foreground leading-relaxed">{s.recommendation}</p>
        </CardContent>
      </Card>
    </div>
  );
}
