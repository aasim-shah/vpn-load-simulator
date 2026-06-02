#!/usr/bin/env bash
# VPN server performance tuning script
# Run as root on the target VPS: bash tune-server.sh
# Safe to run multiple times (idempotent)

set -euo pipefail

# ── colours ──────────────────────────────────────────────────────────────────
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'
CYAN='\033[0;36m'; BOLD='\033[1m'; RESET='\033[0m'

ok()   { echo -e "${GREEN}  ✓ $*${RESET}"; }
info() { echo -e "${CYAN}  → $*${RESET}"; }
warn() { echo -e "${YELLOW}  ⚠ $*${RESET}"; }
fail() { echo -e "${RED}  ✗ $*${RESET}"; exit 1; }
hdr()  { echo -e "\n${BOLD}══ $* ══${RESET}"; }

# ── root check ────────────────────────────────────────────────────────────────
[[ $EUID -eq 0 ]] || fail "Run as root: sudo bash $0"

# ─────────────────────────────────────────────────────────────────────────────
hdr "System info"
# ─────────────────────────────────────────────────────────────────────────────
KERNEL=$(uname -r)
UBUNTU_VER=$(lsb_release -rs 2>/dev/null || echo "unknown")
TOTAL_RAM_MB=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
info "Kernel       : $KERNEL"
info "Ubuntu       : $UBUNTU_VER"
info "RAM          : ${TOTAL_RAM_MB} MB"
info "CPUs         : $(nproc)"

# ─────────────────────────────────────────────────────────────────────────────
hdr "Step 1 — Kernel upgrade"
# ─────────────────────────────────────────────────────────────────────────────

upgrade_kernel_2204() {
    info "Ubuntu 22.04 detected — installing HWE kernel (linux-generic-hwe-22.04)"
    apt-get update -qq
    DEBIAN_FRONTEND=noninteractive apt-get install -y linux-generic-hwe-22.04 2>&1 | tail -4

    # Find the highest installed kernel version
    BEST_KERNEL=$(ls /boot/vmlinuz-* 2>/dev/null \
        | grep -v rescue \
        | sed 's|/boot/vmlinuz-||' \
        | sort -V \
        | tail -1)

    if [[ -z "$BEST_KERNEL" ]]; then
        warn "Could not determine best kernel — skipping GRUB pin"
        return
    fi

    info "Pinning GRUB to $BEST_KERNEL"
    sed -i "s|^GRUB_DEFAULT=.*|GRUB_DEFAULT=\"Advanced options for Ubuntu>Ubuntu, with Linux ${BEST_KERNEL}\"|" \
        /etc/default/grub
    update-grub 2>&1 | grep -E "Found|done|error" || true
    ok "GRUB set to boot $BEST_KERNEL on next reboot"
    NEEDS_REBOOT=1
}

upgrade_kernel_2404() {
    # On 24.04 just make sure the latest installed kernel is the GRUB default
    BEST_KERNEL=$(ls /boot/vmlinuz-* 2>/dev/null \
        | grep -v rescue \
        | sed 's|/boot/vmlinuz-||' \
        | sort -V \
        | tail -1)

    RUNNING_KERNEL=$(uname -r)

    if [[ "$BEST_KERNEL" != "$RUNNING_KERNEL" ]]; then
        info "Newer kernel $BEST_KERNEL installed but not running — pinning GRUB"
        sed -i "s|^GRUB_DEFAULT=.*|GRUB_DEFAULT=\"Advanced options for Ubuntu>Ubuntu, with Linux ${BEST_KERNEL}\"|" \
            /etc/default/grub
        update-grub 2>&1 | grep -E "Found|done|error" || true
        ok "GRUB set to boot $BEST_KERNEL"
        NEEDS_REBOOT=1
    else
        ok "Already running latest installed kernel ($RUNNING_KERNEL)"
    fi
}

NEEDS_REBOOT=0

case "$UBUNTU_VER" in
    22.04) upgrade_kernel_2204 ;;
    24.04) upgrade_kernel_2404 ;;
    *)     warn "Ubuntu $UBUNTU_VER — skipping kernel step (only 22.04/24.04 supported)" ;;
esac

# ─────────────────────────────────────────────────────────────────────────────
hdr "Step 2 — Sysctl network tuning"
# ─────────────────────────────────────────────────────────────────────────────

SYSCTL_FILE="/etc/sysctl.d/99-vpn-performance.conf"

if [[ -f "$SYSCTL_FILE" ]]; then
    info "Sysctl file already exists — overwriting with latest values"
fi

cat > "$SYSCTL_FILE" << 'EOF'
# ── VPN server network performance tuning ──────────────────────────────────

# Socket buffers — 256 MB max (default is ~200 KB, kills throughput at 300ms RTT)
net.core.rmem_max = 268435456
net.core.wmem_max = 268435456
net.core.rmem_default = 67108864
net.core.wmem_default = 67108864

# TCP buffer sizes
net.ipv4.tcp_rmem = 4096 87380 268435456
net.ipv4.tcp_wmem = 4096 65536 268435456

# UDP buffers (WireGuard is UDP)
net.ipv4.udp_rmem_min = 16384
net.ipv4.udp_wmem_min = 16384

# BBR congestion control + FQ scheduler
net.core.default_qdisc = fq
net.ipv4.tcp_congestion_control = bbr

# Packet processing budget — more packets per CPU poll cycle
# Reduces RX drops under 100+ peer load on 2-core machines
net.core.netdev_budget = 600
net.core.netdev_budget_usecs = 8000

# Connection queue depths
net.core.netdev_max_backlog = 10000
net.core.somaxconn = 65535
net.ipv4.tcp_max_syn_backlog = 8192

# Reduce TIME_WAIT socket accumulation
net.ipv4.tcp_tw_reuse = 1
net.ipv4.tcp_fin_timeout = 15

# IP forwarding — required for VPN traffic routing
net.ipv4.ip_forward = 1
net.ipv6.conf.all.forwarding = 1
EOF

sysctl -p "$SYSCTL_FILE" | awk '{print "    " $0}'
ok "Sysctl applied (persistent across reboots)"

# ─────────────────────────────────────────────────────────────────────────────
hdr "Step 3 — Swap"
# ─────────────────────────────────────────────────────────────────────────────

SWAP_CURRENT=$(swapon --show --bytes 2>/dev/null | awk 'NR>1 {sum+=$3} END {print int(sum/1024/1024)}')

if [[ "${SWAP_CURRENT:-0}" -gt 512 ]]; then
    ok "Swap already configured (${SWAP_CURRENT} MB) — skipping"
else
    # Size swap at 50% of RAM, min 512 MB, max 4096 MB
    SWAP_MB=$(( TOTAL_RAM_MB / 2 ))
    SWAP_MB=$(( SWAP_MB < 512  ? 512  : SWAP_MB ))
    SWAP_MB=$(( SWAP_MB > 4096 ? 4096 : SWAP_MB ))

    info "Creating ${SWAP_MB} MB swapfile at /swapfile"
    fallocate -l "${SWAP_MB}M" /swapfile
    chmod 600 /swapfile
    mkswap /swapfile
    swapon /swapfile

    # Add to fstab if not already there
    if ! grep -q '/swapfile' /etc/fstab; then
        echo '/swapfile none swap sw 0 0' >> /etc/fstab
    fi
    ok "Swapfile created (${SWAP_MB} MB) and added to fstab"
fi

# ─────────────────────────────────────────────────────────────────────────────
hdr "Step 4 — WireGuard / AmneziaWG queue tuning"
# ─────────────────────────────────────────────────────────────────────────────

# Apply to currently running interfaces
for iface in wg0 wg1 awg0 awg1; do
    if ip link show "$iface" &>/dev/null; then
        ip link set "$iface" txqueuelen 5000
        ok "$iface txqueuelen → 5000"
    fi
done

# Persist via networkd-dispatcher so it survives reboots and interface restarts
DISPATCHER_SCRIPT="/etc/networkd-dispatcher/routable.d/50-vpn-queues.sh"
mkdir -p "$(dirname "$DISPATCHER_SCRIPT")"
cat > "$DISPATCHER_SCRIPT" << 'EOF'
#!/bin/bash
for iface in wg0 wg1 awg0 awg1; do
    ip link set "$iface" txqueuelen 5000 2>/dev/null || true
done
EOF
chmod +x "$DISPATCHER_SCRIPT"
ok "Queue tuning persisted to $DISPATCHER_SCRIPT"

# ─────────────────────────────────────────────────────────────────────────────
hdr "Step 5 — Remove old kernels"
# ─────────────────────────────────────────────────────────────────────────────

RUNNING=$(uname -r)
OLD_KERNELS=$(dpkg -l 'linux-image-*' 2>/dev/null \
    | awk '/^ii/{print $2}' \
    | grep -v "linux-image-${RUNNING}" \
    | grep -v 'linux-image-virtual' \
    | grep -v 'linux-image-generic' \
    | grep -v 'linux-image-hwe' \
    | grep -Ev 'meta|virtual|generic|hwe' \
    || true)

if [[ -z "$OLD_KERNELS" ]]; then
    ok "No removable old kernels found"
else
    info "Old kernels to remove: $(echo $OLD_KERNELS | tr '\n' ' ')"
    # Only remove kernels not currently running
    for pkg in $OLD_KERNELS; do
        VER=$(echo "$pkg" | sed 's/linux-image-//')
        if [[ "$VER" == "$RUNNING" ]]; then
            warn "Skipping $pkg — currently running (remove after reboot)"
        else
            DEBIAN_FRONTEND=noninteractive apt-get purge -y "$pkg" 2>&1 | tail -2
            ok "Removed $pkg"
        fi
    done
    apt-get autoremove -y 2>&1 | tail -2
fi

# ─────────────────────────────────────────────────────────────────────────────
hdr "Summary"
# ─────────────────────────────────────────────────────────────────────────────

echo ""
echo -e "  ${BOLD}Running kernel   :${RESET} $(uname -r)"
echo -e "  ${BOLD}GRUB default     :${RESET} $(grep GRUB_DEFAULT /etc/default/grub | cut -d= -f2-)"
echo -e "  ${BOLD}rmem_max         :${RESET} $(sysctl -n net.core.rmem_max) ($(( $(sysctl -n net.core.rmem_max) / 1024 / 1024 )) MB)"
echo -e "  ${BOLD}TCP cc           :${RESET} $(sysctl -n net.ipv4.tcp_congestion_control)"
echo -e "  ${BOLD}IP forward       :${RESET} $(sysctl -n net.ipv4.ip_forward)"
echo -e "  ${BOLD}Swap             :${RESET} $(swapon --show | tail -1 | awk '{print $1, $3}' || echo 'none')"
echo -e "  ${BOLD}Disk free        :${RESET} $(df -h / | awk 'NR==2{print $4 " free of " $2}')"
echo ""

if [[ "$NEEDS_REBOOT" -eq 1 ]]; then
    echo -e "${YELLOW}  ╔══════════════════════════════════════════════════════╗${RESET}"
    echo -e "${YELLOW}  ║  Reboot required to activate the new kernel.        ║${RESET}"
    echo -e "${YELLOW}  ║  Run:  reboot                                        ║${RESET}"
    echo -e "${YELLOW}  ║  Then: uname -r  (verify new kernel is active)       ║${RESET}"
    echo -e "${YELLOW}  ╚══════════════════════════════════════════════════════╝${RESET}"
else
    echo -e "${GREEN}  All tuning applied. No reboot needed.${RESET}"
fi
echo ""
