#!/bin/bash
set -e
echo "[WG] Cleaning up leftover processes..."
pkill -9 -f iperf3 2>/dev/null || true
ip link show 2>/dev/null | grep -oP '(?<=\d: )(wg|awg)\w+' | xargs -I{} ip link delete {} 2>/dev/null || true
echo "[WG] Installing WireGuard..."
apt-get update -qq
apt-get install -y wireguard wireguard-tools iproute2 iputils-ping iperf3 net-tools
echo "[WG] WireGuard installed successfully"
