import { Cpu, HardDrive, MemoryStick, Network, Shield, Server } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { fmt, fmtDate } from '@/lib/utils';
import type { ServerProfile } from '@/types';

interface Props { profile: ServerProfile }

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex justify-between items-start py-1.5 border-b border-border/50 last:border-0 gap-4">
      <span className="text-xs text-muted-foreground shrink-0 w-36">{label}</span>
      <span className="text-sm text-right font-mono break-all">{value}</span>
    </div>
  );
}

export function ProfileTab({ profile }: Props) {
  const { server, hardware: hw, network: nw, vpn, capacityBaseline: cb } = profile;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      {/* Server Info */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Server className="h-4 w-4 text-primary" />
            Server Info
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-0">
          <Row label="IP Address" value={server.ip} />
          <Row label="Hostname" value={server.hostname} />
          <Row label="OS" value={server.os} />
          <Row label="Kernel" value={server.kernel} />
          <Row label="Uptime" value={server.uptimeHuman} />
          <Row label="Load Avg" value={`${server.loadAvg['1m']} / ${server.loadAvg['5m']} / ${server.loadAvg['15m']}`} />
          <Row label="Captured At" value={fmtDate(profile.capturedAt)} />
        </CardContent>
      </Card>

      {/* CPU */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Cpu className="h-4 w-4 text-primary" />
            CPU
          </CardTitle>
        </CardHeader>
        <CardContent>
          <Row label="Model" value={hw.cpuModel} />
          <Row label="Cores" value={hw.cpuCores} />
          {hw.cpuFreqGhz && <Row label="Frequency" value={`${hw.cpuFreqGhz} GHz`} />}
          <Row label="AES-256 Crypto" value={hw.cryptoAes256Mbps ? `~${hw.cryptoAes256Mbps} Mbps` : 'N/A'} />
          <Row label="ChaCha20 Crypto" value={hw.cryptoChacha20Mbps ? `~${hw.cryptoChacha20Mbps} Mbps` : 'N/A'} />
        </CardContent>
      </Card>

      {/* RAM & Disk */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <MemoryStick className="h-4 w-4 text-primary" />
            RAM & Disk
          </CardTitle>
        </CardHeader>
        <CardContent>
          <Row label="RAM Total" value={`${hw.ram.totalMb} MB`} />
          <Row label="RAM Available" value={`${hw.ram.availableMb} MB`} />
          <Row label="RAM Used" value={`${hw.ram.usedMb} MB (${hw.ram.usedPercent}%)`} />
          <Row label="Per-Peer Est." value={`~${hw.perPeerMemEstimateMb} MB`} />
          <Row label="Disk Total" value={`${hw.disk.totalGb} GB`} />
          <Row label="Disk Free" value={`${hw.disk.freeGb} GB (${100 - hw.disk.usedPercent}% free)`} />
        </CardContent>
      </Card>

      {/* Network */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Network className="h-4 w-4 text-primary" />
            Network
          </CardTitle>
        </CardHeader>
        <CardContent>
          <Row label="NIC Speed" value={`${nw.nicSpeedMbps} Mbps`} />
          <Row label="Download" value={nw.downloadMbps ? `${nw.downloadMbps} Mbps` : 'N/A'} />
          <Row label="Upload" value={nw.uploadMbps ? `${nw.uploadMbps} Mbps` : 'N/A'} />
          <Row label="Effective" value={`${nw.effectiveMbps} Mbps`} />
          <Row label="BW Ceiling" value={`${nw.bandwidthCeilingMbps} Mbps`} />
          <Row label="MTU" value={nw.mtu} />
        </CardContent>
      </Card>

      {/* VPN */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Shield className="h-4 w-4 text-primary" />
            VPN Services
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="space-y-3">
            <div className="space-y-0">
              <div className="text-xs text-muted-foreground uppercase tracking-wide mb-1">WireGuard</div>
              <Row label="Status" value={vpn.wireguard.available ? <span className="text-emerald-400">Active</span> : <span className="text-red-400">Not Found</span>} />
              <Row label="Interfaces" value={vpn.wireguard.interfaces.join(', ') || 'none'} />
              <Row label="Listen Port" value={vpn.wireguard.listenPort} />
              <Row label="Current Peers" value={vpn.wireguard.currentPeers} />
            </div>
            <div className="space-y-0 pt-2 border-t border-border/50">
              <div className="text-xs text-muted-foreground uppercase tracking-wide mb-1">AmneziaWG</div>
              <Row label="Status" value={vpn.amneziawg.available ? <span className="text-emerald-400">Active</span> : <span className="text-red-400">Not Found</span>} />
              <Row label="Interfaces" value={vpn.amneziawg.interfaces.join(', ') || 'none'} />
              <Row label="Listen Port" value={vpn.amneziawg.listenPort} />
              <Row label="Current Peers" value={vpn.amneziawg.currentPeers} />
            </div>
            <div className="pt-2 border-t border-border/50">
              <div className="text-xs text-muted-foreground uppercase tracking-wide mb-1">OpenVPN</div>
              <Row label="Status" value={vpn.openvpn.available ? <span className="text-emerald-400">Active</span> : <span className="text-muted-foreground">Not detected</span>} />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Pre-test Capacity Estimates */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <HardDrive className="h-4 w-4 text-primary" />
            Pre-Test Estimates
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-xs text-muted-foreground mb-3">{cb.note}</p>
          <Row label="CPU-bound max" value={`~${cb.estMaxActivePeersByCpu} active peers`} />
          <Row label="RAM-bound max" value={`~${cb.estMaxPeersByRam} peers`} />
          <Row label="BW active cap" value={`~${cb.estMaxActivePeersByBandwidth} active peers`} />
          <Row label="BW registered cap" value={`~${cb.estMaxRegisteredUsersByBandwidth} users (35% concurrency)`} />
          {cb.cryptoCapPeers && <Row label="Crypto cap" value={`~${cb.cryptoCapPeers} peers`} />}
          <Row label="Safe active peers" value={<span className="text-emerald-400 font-bold">~{cb.estSafeActivePeers}</span>} />
          <Row label="Binding constraint" value={<span className={cb.bindingConstraint === 'CPU' ? 'text-yellow-400' : 'text-blue-400'}>{cb.bindingConstraint}</span>} />
        </CardContent>
      </Card>
    </div>
  );
}
