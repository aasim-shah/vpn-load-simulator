#!/bin/bash
# collect_stats.sh — collect a single metrics snapshot from the VPN server.
# Called via SSH from monitor.js; output is one pipe-delimited line.
#
# Usage: bash collect_stats.sh [WG_IFACE] [AWG_IFACE] [ETH_IFACE]
# Output: 17 pipe-delimited fields (no spaces around pipes):
#   timestamp|cpu|mem_used_mb|mem_total_mb|load_avg_1m|
#   wg_peers|wg_active|wg_rx_bytes|wg_tx_bytes|wg_handshakes|
#   awg_peers|awg_active|awg_rx_bytes|awg_tx_bytes|
#   eth_rx_bytes|eth_tx_bytes|packet_drops

WG_IFACE=${1:-wg0}
AWG_IFACE=${2:-awg0}
ETH_IFACE=${3:-eth0}

# ── CPU usage via /proc/stat differential (1-second sample) ──────────────────
# Read two samples, parse into individual shell variables, then compute via awk.
# Avoids bash function definitions and awk -v string-passing (both brittle remotely).
_STAT1=$(awk '/^cpu /{print $2,$3,$4,$5,$6,$7,$8; exit}' /proc/stat 2>/dev/null)
sleep 1
TIMESTAMP=$(date +%s)
_STAT2=$(awk '/^cpu /{print $2,$3,$4,$5,$6,$7,$8; exit}' /proc/stat 2>/dev/null)

# Parse sample 1 into named vars (set -- clobbers $1-$7, but WG/AWG/ETH_IFACE already saved above)
set -- $_STAT1
_u1=${1:-0} _n1=${2:-0} _s1=${3:-0} _i1=${4:-0} _w1=${5:-0} _x1=${6:-0} _y1=${7:-0}

# Parse sample 2
set -- $_STAT2
_u2=${1:-0} _n2=${2:-0} _s2=${3:-0} _i2=${4:-0} _w2=${5:-0} _x2=${6:-0} _y2=${7:-0}

# Compute using -v for each individual number (single-quoted awk — no shell interpolation issues)
CPU=$(awk \
    -v u1="${_u1}" -v n1="${_n1}" -v s1="${_s1}" -v i1="${_i1}" -v w1="${_w1}" -v x1="${_x1}" -v y1="${_y1}" \
    -v u2="${_u2}" -v n2="${_n2}" -v s2="${_s2}" -v i2="${_i2}" -v w2="${_w2}" -v x2="${_x2}" -v y2="${_y2}" \
    'BEGIN {
        t1=u1+n1+s1+i1+w1+x1+y1
        t2=u2+n2+s2+i2+w2+x2+y2
        dt=t2-t1; di=i2-i1
        if (dt>0) printf "%.1f", (dt-di)*100.0/dt
        else      print "0.0"
    }')

# ── Memory (MB) ───────────────────────────────────────────────────────────────
MEM_USED=$(free -m 2>/dev/null | awk '/^Mem:/{print $3; exit}')
MEM_TOTAL=$(free -m 2>/dev/null | awk '/^Mem:/{print $2; exit}')
MEM_USED=${MEM_USED:-0}
MEM_TOTAL=${MEM_TOTAL:-1}

# ── Load average (1-minute) ───────────────────────────────────────────────────
LOAD=$(awk '{print $1; exit}' /proc/loadavg 2>/dev/null)
LOAD=${LOAD:-0}

# ── WireGuard stats ───────────────────────────────────────────────────────────
WG_PEERS=0
WG_HANDSHAKES=0
WG_ACTIVE=0
WG_RX=0
WG_TX=0

if wg show "$WG_IFACE" >/dev/null 2>&1; then
    WG_PEERS=$(wg show "$WG_IFACE" 2>/dev/null | grep -c "^peer")
    WG_PEERS=${WG_PEERS:-0}
    WG_HANDSHAKES=$(wg show "$WG_IFACE" latest-handshakes 2>/dev/null | wc -l)
    WG_HANDSHAKES=${WG_HANDSHAKES:-0}

    NOW=$(date +%s)
    WG_ACTIVE=$(wg show "$WG_IFACE" latest-handshakes 2>/dev/null \
        | awk -v now="$NOW" '$2>0 && (now-$2)<180{c++} END{print c+0}')
    WG_ACTIVE=${WG_ACTIVE:-0}
fi

_WG_LINE=$(grep -w "${WG_IFACE}:" /proc/net/dev 2>/dev/null)
if [ -n "$_WG_LINE" ]; then
    WG_RX=$(echo "$_WG_LINE" | awk '{print $2}')
    WG_TX=$(echo "$_WG_LINE" | awk '{print $10}')
fi
WG_RX=${WG_RX:-0}
WG_TX=${WG_TX:-0}

# ── AmneziaWG stats ───────────────────────────────────────────────────────────
AWG_PEERS=0
AWG_ACTIVE=0
AWG_RX=0
AWG_TX=0

if awg show "$AWG_IFACE" >/dev/null 2>&1; then
    AWG_PEERS=$(awg show "$AWG_IFACE" 2>/dev/null | grep -c "^peer")
    AWG_PEERS=${AWG_PEERS:-0}

    NOW=${NOW:-$(date +%s)}
    AWG_ACTIVE=$(awg show "$AWG_IFACE" latest-handshakes 2>/dev/null \
        | awk -v now="$NOW" '$2>0 && (now-$2)<180{c++} END{print c+0}')
    AWG_ACTIVE=${AWG_ACTIVE:-0}
fi

_AWG_LINE=$(grep -w "${AWG_IFACE}:" /proc/net/dev 2>/dev/null)
if [ -n "$_AWG_LINE" ]; then
    AWG_RX=$(echo "$_AWG_LINE" | awk '{print $2}')
    AWG_TX=$(echo "$_AWG_LINE" | awk '{print $10}')
fi
AWG_RX=${AWG_RX:-0}
AWG_TX=${AWG_TX:-0}

# ── Ethernet interface stats ──────────────────────────────────────────────────
# Auto-detect the primary interface if ETH_IFACE is not found in /proc/net/dev.
if ! grep -qw "${ETH_IFACE}:" /proc/net/dev 2>/dev/null; then
    ETH_IFACE=$(ip route show default 2>/dev/null | awk '/dev/{print $5; exit}')
    ETH_IFACE=${ETH_IFACE:-eth0}
fi

_ETH_LINE=$(grep -w "${ETH_IFACE}:" /proc/net/dev 2>/dev/null)
if [ -n "$_ETH_LINE" ]; then
    ETH_RX=$(echo "$_ETH_LINE" | awk '{print $2}')
    ETH_TX=$(echo "$_ETH_LINE" | awk '{print $10}')
fi
ETH_RX=${ETH_RX:-0}
ETH_TX=${ETH_TX:-0}

# ── Packet drops (cumulative kernel RX errors + drops across all ifaces) ──────
DROPS=$(awk 'NR>2{e+=$4; d+=$5} END{print e+d+0}' /proc/net/dev 2>/dev/null)
DROPS=${DROPS:-0}

# ── Output — 17 pipe-delimited fields ─────────────────────────────────────────
# No spaces around '|' — monitor.js splits on '|' literally.
echo "${TIMESTAMP}|${CPU}|${MEM_USED}|${MEM_TOTAL}|${LOAD}|${WG_PEERS}|${WG_ACTIVE}|${WG_RX}|${WG_TX}|${WG_HANDSHAKES}|${AWG_PEERS}|${AWG_ACTIVE}|${AWG_RX}|${AWG_TX}|${ETH_RX}|${ETH_TX}|${DROPS}"
