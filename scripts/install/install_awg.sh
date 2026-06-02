#!/bin/bash
echo "[AWG] Cleaning up leftover processes..."
pkill -9 -f iperf3 2>/dev/null || true
ip link show 2>/dev/null | grep -oP '(?<=\d: )(wg|awg)\w+' | xargs -I{} ip link delete {} 2>/dev/null || true
echo "[AWG] Installing AmneziaWG..."

# Install build dependencies — try exact kernel headers first, fall back to generic
apt-get update -qq 2>/dev/null || true
apt-get install -y git build-essential iproute2 iputils-ping iperf3 2>/dev/null || true
apt-get install -y "linux-headers-$(uname -r)" 2>/dev/null || \
    apt-get install -y linux-headers-generic 2>/dev/null || \
    echo "[AWG] Warning: kernel headers not found — module build may fail"

# Install awg-tools
if ! command -v awg &>/dev/null; then
    echo "[AWG] Building awg-tools..."
    rm -rf /tmp/awg-tools
    if ! git clone https://github.com/amnezia-vpn/amneziawg-tools.git /tmp/awg-tools 2>/dev/null; then
        echo "[AWG] ERROR: failed to clone amneziawg-tools"
        exit 1
    fi
    cd /tmp/awg-tools/src && make && make install && cd /
    if ! command -v awg &>/dev/null; then
        echo "[AWG] ERROR: awg-tools build succeeded but 'awg' not found in PATH"
        exit 1
    fi
    echo "[AWG] awg-tools installed"
else
    echo "[AWG] awg-tools already installed"
fi

# Install kernel module
if ! lsmod | grep -q amneziawg; then
    echo "[AWG] Building kernel module..."
    rm -rf /tmp/awg-module
    if ! git clone https://github.com/amnezia-vpn/amneziawg-linux-kernel-module.git /tmp/awg-module 2>/dev/null; then
        echo "[AWG] ERROR: failed to clone kernel module repository"
        exit 1
    fi
    cd /tmp/awg-module/src
    if ! make -j"$(nproc)" 2>/dev/null; then
        cd /
        echo "[AWG] ERROR: kernel module build failed — kernel headers may be missing or incompatible"
        exit 1
    fi
    make install 2>/dev/null || true
    modprobe amneziawg 2>/dev/null || insmod /tmp/awg-module/src/amneziawg.ko 2>/dev/null || true
    cd /
    if ! lsmod | grep -q amneziawg; then
        echo "[AWG] ERROR: kernel module built but failed to load — check dmesg"
        exit 1
    fi
    echo "[AWG] Kernel module loaded"
else
    echo "[AWG] Kernel module already loaded"
fi

echo "[AWG] AmneziaWG installed successfully"
