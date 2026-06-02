# VPN Server Tuning — Feature Reference

`scripts/tune-server.sh` applies five categories of optimisation to a Linux VPS running WireGuard or AmneziaWG. This document explains every setting: what it does, why it matters for a VPN workload, and what trade-offs it carries.

---

## Table of Contents

1. [Kernel Upgrade](#1-kernel-upgrade)
2. [Sysctl Network Tuning](#2-sysctl-network-tuning)
   - [Socket Buffers](#21-socket-buffers)
   - [TCP Buffer Sizes](#22-tcp-buffer-sizes)
   - [UDP Buffers](#23-udp-buffers)
   - [BBR Congestion Control + FQ Scheduler](#24-bbr-congestion-control--fq-scheduler)
   - [Packet Processing Budget](#25-packet-processing-budget)
   - [Connection Queue Depths](#26-connection-queue-depths)
   - [TIME_WAIT Reduction](#27-time_wait-reduction)
   - [IP Forwarding](#28-ip-forwarding)
3. [Swap](#3-swap)
4. [WireGuard / AmneziaWG Queue Tuning](#4-wireguard--amneziawg-queue-tuning)
5. [Old Kernel Cleanup](#5-old-kernel-cleanup)
6. [Summary Table](#6-summary-table)

---

## 1. Kernel Upgrade

### What it does

| Ubuntu version | Action |
|----------------|--------|
| 22.04 | Installs the HWE (Hardware Enablement) kernel — `linux-generic-hwe-22.04` — and pins GRUB to boot it |
| 24.04 | Checks whether the latest installed kernel is already running; pins GRUB if not |
| Other | Skips this step with a warning |

After installing a new kernel, the script sets `GRUB_DEFAULT` in `/etc/default/grub` to point to the exact kernel version so the server boots the right one after a reboot.

### Why it matters for VPN

- Newer kernels ship with **WireGuard improvements** merged directly into the mainline tree (WireGuard was merged in kernel 5.6).
- Better **crypto offload** support — AES-NI and ChaCha20-Poly1305 acceleration paths are continuously improved.
- Improved **network scheduler** and NAPI (New API) polling reduce latency under high packet rates.
- Security patches covering kernel-level vulnerabilities that could be exploited through network traffic.

### Pros

- Improved throughput and lower CPU usage for encryption/decryption
- Access to newer BBR versions and scheduler fixes
- Security patches without a full OS upgrade

### Cons

- Requires a **reboot** to take effect — the script sets `NEEDS_REBOOT=1` and displays a reminder
- Small risk of driver incompatibility if custom out-of-tree kernel modules are installed
- HWE kernels on 22.04 are on a faster update cadence — more frequent kernel updates required

---

## 2. Sysctl Network Tuning

All settings are written to `/etc/sysctl.d/99-vpn-performance.conf` and applied immediately with `sysctl -p`. The file persists across reboots automatically because `/etc/sysctl.d/` is loaded by the kernel on boot.

---

### 2.1 Socket Buffers

```
net.core.rmem_max     = 268435456   # 256 MB — maximum receive buffer per socket
net.core.wmem_max     = 268435456   # 256 MB — maximum send buffer per socket
net.core.rmem_default = 67108864    # 64 MB  — default receive buffer
net.core.wmem_default = 67108864    # 64 MB  — default send buffer
```

#### Why it matters

This is the single most impactful tuning for a VPN with geographically distant peers.

Network throughput is fundamentally limited by the **Bandwidth-Delay Product (BDP)**:

```
BDP = bandwidth × RTT
```

| Scenario | BDP |
|----------|-----|
| 1 Gbps link, 1 ms RTT (local) | ~125 KB |
| 1 Gbps link, 100 ms RTT (cross-continent) | ~12.5 MB |
| 1 Gbps link, 300 ms RTT (cross-ocean) | ~37.5 MB |

The Linux default socket buffer is ~200 KB. For a cross-ocean VPN peer, the default buffer fills in under 2 ms at gigabit speeds — the sender then stalls waiting for ACKs, leaving the pipe idle for the remaining ~298 ms of the round trip. This is why VPN throughput can feel "slow" even on a fast server.

Setting `rmem_max` / `wmem_max` to 256 MB allows the kernel to keep up to 256 MB in flight per socket, keeping the pipe saturated regardless of RTT.

#### Pros

- Dramatically improves throughput for peers with high RTT (>50 ms)
- No configuration required on the client side

#### Cons

- Each active socket can consume up to the buffer size in RAM
- On a RAM-constrained VPS (1–2 GB) with hundreds of simultaneous peers, total buffer usage can exceed available memory — mitigated by the swap added in Step 3
- `rmem_default` is raised to 64 MB, which applies to all sockets; applications that open many connections may use more RAM than expected

---

### 2.2 TCP Buffer Sizes

```
net.ipv4.tcp_rmem = 4096 87380 268435456
net.ipv4.tcp_wmem = 4096 65536 268435456
```

Three values per parameter: **minimum**, **default**, and **maximum**.

- **Minimum (4096 / 4096):** Guaranteed allocation even under memory pressure — left at kernel defaults.
- **Default (87380 / 65536):** Starting buffer for new connections — left at moderate values so low-traffic connections don't over-allocate.
- **Maximum (268435456):** Cap on how large a buffer can grow — set to 256 MB, matching `rmem_max` / `wmem_max`.

The kernel auto-scales TCP buffers between default and maximum based on measured RTT and available memory. These settings tell the kernel it is allowed to scale all the way up to 256 MB when needed.

#### Why it matters for VPN

WireGuard traffic is UDP, but the VPN server also handles TCP for management traffic, health checks, and any TCP-based services. High-RTT management connections benefit from the same BDP logic as the socket buffers above.

---

### 2.3 UDP Buffers

```
net.ipv4.udp_rmem_min = 16384
net.ipv4.udp_wmem_min = 16384
```

UDP buffers do not auto-scale the way TCP does. These settings raise the **minimum guaranteed allocation** from the kernel default of 4096 bytes to 16 KB.

#### Why it matters for VPN

WireGuard is a UDP protocol. Each incoming encrypted packet must be buffered while the kernel decrypts it. Under high peer load, small UDP receive buffers cause **RX drops** — packets are silently discarded because there is nowhere to put them. Raising the minimum ensures each UDP socket always has at least 16 KB reserved.

#### Pros

- Reduces UDP RX drops under high peer concurrency
- Very low cost — 16 KB per socket is negligible

#### Cons

- Does not prevent drops under extreme load; the `netdev_budget` setting in 2.5 addresses that

---

### 2.4 BBR Congestion Control + FQ Scheduler

```
net.core.default_qdisc          = fq
net.ipv4.tcp_congestion_control = bbr
```

#### What is CUBIC (the default)?

CUBIC is the default Linux TCP congestion control. It works by increasing the send window until it detects packet loss, then halving the window. This approach assumes that **packet loss = congestion**, which works well on reliable wired LANs.

#### What is BBR?

BBR (Bottleneck Bandwidth and RTT) was developed by Google and merged into the Linux kernel in 5.4. Instead of reacting to packet loss, BBR continuously **measures the actual bottleneck bandwidth and minimum RTT**, then adjusts the send rate to match the pipe capacity without overfilling it.

| | CUBIC | BBR |
|--|-------|-----|
| Signal used | Packet loss | Measured bandwidth + RTT |
| Behaviour on lossy links | Repeatedly halves window | Maintains rate, ignores random loss |
| Behaviour at high RTT | Slow window growth | Fast, model-driven ramp-up |
| Bufferbloat | Can cause it | Reduces it |

#### What is FQ (Fair Queuing)?

`fq` is a packet scheduler (qdisc) that pairs with BBR. It places each flow's packets in its own sub-queue and services them in a round-robin fashion, **pacing** packet transmission to match BBR's calculated rate. Without `fq`, BBR sends packets in bursts which defeats the pacing model.

#### Why it matters for VPN

VPN peers connect from diverse geographies with varying packet loss rates. BBR handles lossy mobile or satellite connections far better than CUBIC, and reduces latency for all peers by avoiding buffer bloat in the network path.

#### Pros

- 10–40% throughput improvement on high-RTT or lossy connections
- Fairer distribution of bandwidth between competing peers
- Reduces bufferbloat — lower latency for interactive traffic

#### Cons

- BBR can be more aggressive than CUBIC on shared bottleneck links, potentially crowding out CUBIC flows
- Requires kernel ≥ 4.9 (not a concern on supported Ubuntu versions)
- Some managed hosting environments restrict qdisc changes — the script will error if the NIC driver does not support FQ

---

### 2.5 Packet Processing Budget

```
net.core.netdev_budget       = 600    # default: 300
net.core.netdev_budget_usecs = 8000   # default: 2000
```

#### How Linux receives packets

Linux uses **NAPI (New API)** for network interrupt handling. When packets arrive, the NIC raises a hardware interrupt. The kernel disables further interrupts and enters a polling loop, processing up to `netdev_budget` packets (or until `netdev_budget_usecs` microseconds have elapsed), then exits the loop and re-enables interrupts.

If more packets arrive than the budget allows, the excess are held in the NIC ring buffer. If the ring buffer fills, packets are dropped and counted in `ethtool -S <iface>` as `rx_dropped`.

#### Why it matters for VPN

A WireGuard server with 100 peers generates a constant stream of small UDP packets — potentially thousands per second. With the default budget of 300 packets / 2000 µs, the kernel exits its poll loop too early, leaving packets in the ring buffer. Under sustained load this causes measurable RX drop rates.

Doubling both limits allows the kernel to drain more of the ring buffer per interrupt cycle, reducing drops on 2-core VPS machines.

#### Pros

- Directly reduces RX packet drops under high peer concurrency
- Critical on 2-core VMs where a single CPU handles both network polling and crypto

#### Cons

- The network poll loop holds the CPU for up to 8 ms per cycle instead of 2 ms
- This delays other tasks waiting for the CPU — increases latency for non-network workloads
- Not beneficial on machines with dedicated network offload CPUs or DPDK-style drivers

---

### 2.6 Connection Queue Depths

```
net.core.netdev_max_backlog    = 10000
net.core.somaxconn             = 65535
net.ipv4.tcp_max_syn_backlog   = 8192
```

| Parameter | Controls |
|-----------|----------|
| `netdev_max_backlog` | Packets queued per CPU when the NIC receives faster than the kernel can process |
| `somaxconn` | Maximum length of the accept queue for listening TCP sockets |
| `tcp_max_syn_backlog` | Maximum half-open TCP connections (SYN received, SYN-ACK sent, waiting for ACK) |

#### Why it matters for VPN

WireGuard tunnel traffic is UDP and does not use TCP accept queues. However, the VPN server also exposes:

- SSH (management)
- Any HTTP/HTTPS management API
- Monitoring endpoints

During a traffic burst — e.g. 500 peers reconnecting simultaneously after a server restart — these TCP services can hit default queue limits and begin dropping connections. Raising these values prevents that.

#### Pros

- Prevents dropped management connections during load spikes
- Negligible memory overhead

#### Cons

- Higher `tcp_max_syn_backlog` slightly increases the attack surface for SYN flood attacks — mitigate with `net.ipv4.tcp_syncookies = 1` (already on by default in modern kernels)

---

### 2.7 TIME_WAIT Reduction

```
net.ipv4.tcp_tw_reuse  = 1
net.ipv4.tcp_fin_timeout = 15
```

#### What is TIME_WAIT?

When a TCP connection closes, the initiating side enters `TIME_WAIT` for `2 × MSL` (Maximum Segment Lifetime) — 60 seconds by default. The socket remains in this state to absorb any delayed packets from the old connection. During TIME_WAIT, the `{source IP, source port, dest IP, dest port}` 4-tuple is reserved and cannot be reused.

A busy VPN server making outbound TCP connections (health checks, telemetry, API calls) can exhaust the ~28,000 available ephemeral ports if connections close faster than TIME_WAIT expires.

#### What these settings do

- `tcp_tw_reuse = 1`: Allows the kernel to reuse a TIME_WAIT socket for a new **outgoing** connection if the new connection's timestamp is newer (requires TCP timestamps, which are on by default).
- `tcp_fin_timeout = 15`: Reduces the FIN_WAIT_2 timeout from 60 s to 15 s — cleans up half-closed connections faster.

#### Pros

- Prevents ephemeral port exhaustion on servers making many short-lived outbound TCP connections
- Reduces memory usage from accumulated TIME_WAIT sockets

#### Cons

- `tcp_tw_reuse` can theoretically cause packet confusion if stale packets from a previous connection arrive after reuse — extremely rare with timestamp-based protection enabled
- Applies only to outgoing connections; does not affect incoming connections

---

### 2.8 IP Forwarding

```
net.ipv4.ip_forward           = 1
net.ipv6.conf.all.forwarding  = 1
```

#### What it does

By default, Linux only processes packets destined for its own IP addresses. Any packet with a different destination IP is silently dropped. **IP forwarding** tells the kernel to also route packets that arrive on one interface and need to leave on another.

#### Why it is required for VPN

The entire purpose of a VPN gateway is to receive encrypted packets from peers, decrypt them, and forward the inner packets to the internet (or a private network) — and vice versa. Without IP forwarding, the decrypted packets are dropped at the kernel level and no traffic flows through the VPN.

This is a **hard requirement** — the VPN will not function without it.

#### Pros

- VPN traffic routing works
- Enables both IPv4 and IPv6 client traffic

#### Cons

- None — on a VPN server this must be enabled

---

## 3. Swap

### What it does

The script checks current swap using `swapon --show`. If less than 512 MB of swap exists, it creates a swapfile:

| RAM | Swap created |
|-----|-------------|
| < 1 GB | 512 MB (minimum) |
| 1 GB | 512 MB |
| 2 GB | 1 GB |
| 4 GB | 2 GB |
| 8 GB+ | 4 GB (maximum) |

The swapfile is created at `/swapfile`, permissions set to `600`, and added to `/etc/fstab` for persistence across reboots.

### Why VPS providers don't include swap by default

Most providers (DigitalOcean, Hetzner, Vultr, Linode) ship VPS images **with zero swap**:

- They advertise RAM capacity and don't want to silently consume SSD quota
- SSD-backed storage has limited write endurance; sustained swap activity degrades shared hardware
- From a commercial perspective, running out of RAM is an incentive to upgrade the plan

### Why a VPN server needs swap

WireGuard maintains per-peer cryptographic state in memory:

- Session keys (rotated every ~3 minutes)
- Handshake state
- Routing table entries

With the large socket buffers configured in Step 2, a 200-peer server can spike above 1 GB of memory during a simultaneous reconnect event. Without swap, the kernel OOM (Out Of Memory) killer fires — it selects and kills the process consuming the most memory, which may be WireGuard itself or the SSH daemon, making the server unreachable.

Swap absorbs these spikes: performance degrades temporarily but the server stays alive.

### Pros

- Prevents OOM crashes during peer reconnect storms
- Low configuration cost — created once, requires no maintenance
- Acts as a safety net without impacting normal operation

### Cons

- Swap I/O is orders of magnitude slower than RAM — if the server is regularly swapping, the fix is more RAM, not larger swap
- On NVMe SSDs, heavy swap usage accelerates drive wear (shared infrastructure concern)
- Swap does not help if the server is **consistently** over memory capacity — it only handles transient spikes

---

## 4. WireGuard / AmneziaWG Queue Tuning

### What it does

```bash
ip link set wg0 txqueuelen 5000   # default: 1000
```

Applied to all interfaces: `wg0`, `wg1`, `awg0`, `awg1` (if they exist).

Persisted via `/etc/networkd-dispatcher/routable.d/50-vpn-queues.sh` so the setting reapplies when interfaces come up after a reboot or WireGuard restart.

### What txqueuelen is

`txqueuelen` is the **transmit queue length** — the number of packets the kernel can buffer in the software queue of a network interface before it starts dropping them. This queue sits between the kernel's network stack and the actual NIC driver.

```
Application
    ↓
Kernel TCP/UDP stack
    ↓
[txqueuelen buffer]   ← this setting
    ↓
NIC driver / hardware
    ↓
Wire
```

### Why 5000 instead of 1000

With 100+ VPN peers transmitting simultaneously, the kernel generates bursts of outgoing packets far exceeding 1000 in a single scheduling cycle. When the queue fills, packets are dropped and counted as `tx_dropped` in interface statistics.

Raising to 5000 provides enough headroom to absorb bursts from simultaneous multi-peer traffic without dropping packets.

### Why persistence matters

WireGuard interfaces are virtual — they are created and destroyed by `wg-quick up` / `wg-quick down`. Each time an interface is recreated, `txqueuelen` resets to the kernel default of 1000. The `networkd-dispatcher` script ensures the tuning is reapplied automatically whenever the interface transitions to the routable state.

### Pros

- Reduces TX packet drops during simultaneous multi-peer bursts
- Negligible memory overhead (each queued packet is ~1.5 KB; 5000 packets ≈ 7.5 MB)
- Persists across reboots and WireGuard restarts

### Cons

- A longer queue increases **tail latency** — a packet that arrives when the queue is nearly full must wait for ~4999 packets ahead of it to drain. This is a form of bufferbloat within the interface itself
- The FQ qdisc configured in Step 2 partially mitigates this by pacing and reordering, but the trade-off between drop rate and tail latency remains

---

## 5. Old Kernel Cleanup

### What it does

Lists all installed `linux-image-*` packages that are **not** the currently running kernel, not a meta-package (`generic`, `virtual`, `hwe`), and removes them with `apt-get purge`.

Runs `apt-get autoremove` afterward to clean up associated header and module packages.

### Why this matters

The `/boot` partition on many VPS images is only **500 MB**. Each kernel installation consumes ~50–100 MB (`vmlinuz`, `initrd.img`, modules). After the HWE kernel upgrade in Step 1, the old kernel is no longer needed and will prevent future kernel updates from installing if `/boot` is full.

### Safety guards in the script

- Never removes the **currently running kernel** — if the new kernel hasn't been booted yet, the old one stays
- Never removes meta-packages — removing `linux-image-generic` would break future automatic kernel updates
- Skips `rescue` kernels

### Pros

- Frees 100–300 MB on `/boot` — prevents future `No space left on device` errors during kernel updates
- Idempotent — safe to run repeatedly

### Cons

- If the newly installed kernel turns out to be broken, you cannot roll back to the old kernel (it's been removed) without booting a rescue image
- Best practice: reboot and verify the new kernel works **before** running this step or on a subsequent run

---

## 6. Summary Table

| Step | Setting | Default | Tuned value | Impact | Risk |
|------|---------|---------|-------------|--------|------|
| 1 | Kernel version | Distro default | HWE / latest | High | Reboot required |
| 2.1 | `rmem_max` / `wmem_max` | ~200 KB | 256 MB | Very High | RAM per socket |
| 2.2 | `tcp_rmem` / `tcp_wmem` max | ~6 MB | 256 MB | High (high RTT) | Negligible |
| 2.3 | `udp_rmem_min` | 4 KB | 16 KB | Medium | Negligible |
| 2.4 | Congestion control | CUBIC | BBR + FQ | High | Aggressive on shared links |
| 2.5 | `netdev_budget` | 300 / 2000 µs | 600 / 8000 µs | Medium | CPU latency |
| 2.6 | Queue depths | Low | 8192–65535 | Low-Medium | Negligible |
| 2.7 | `tcp_tw_reuse` / `fin_timeout` | 0 / 60 s | 1 / 15 s | Low-Medium | Theoretical stale-packet edge case |
| 2.8 | IP forwarding | Off | On | Critical | None (required) |
| 3 | Swap | None (VPS default) | 50% of RAM | Medium (safety) | SSD wear under heavy use |
| 4 | `txqueuelen` | 1000 | 5000 | Medium | Tail latency |
| 5 | Old kernels | Accumulate | Removed | Low (disk) | No rollback path |
