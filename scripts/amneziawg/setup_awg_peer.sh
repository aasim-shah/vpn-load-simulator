#!/bin/bash
# Args: peer_id private_key tunnel_ip server_ip server_port server_pubkey jc jmin jmax [s1 s2 h1 h2 h3 h4]
PEER_ID=$1
PRIVKEY=$2
TUNNEL_IP=$3
SERVER_IP=$4
SERVER_PORT=$5
SERVER_PUBKEY=$6
JC=${7:-4}
JMIN=${8:-40}
JMAX=${9:-70}
S1=${10:-}
S2=${11:-}
H1=${12:-}
H2=${13:-}
H3=${14:-}
H4=${15:-}

NS="awg_ns_$PEER_ID"
IFACE="awg$PEER_ID"

# Always start clean — delete any leftover state from previous runs.
ip netns del "$NS" 2>/dev/null || true
ip link del "$IFACE" 2>/dev/null || true

# Fresh network namespace
if ! ip netns add "$NS"; then
    echo "ERR:$PEER_ID:failed to create namespace"
    exit 1
fi

# Create AmneziaWG interface in the global namespace then move it in
if ! ip link add "$IFACE" type amneziawg; then
    echo "ERR:$PEER_ID:failed to create awg interface"
    ip netns del "$NS" 2>/dev/null || true
    exit 1
fi

if ! ip link set "$IFACE" netns "$NS"; then
    echo "ERR:$PEER_ID:failed to move interface into namespace"
    ip link del "$IFACE" 2>/dev/null || true
    ip netns del "$NS" 2>/dev/null || true
    exit 1
fi

PRIVKEY_FILE=$(mktemp)
echo "$PRIVKEY" > "$PRIVKEY_FILE"

# Build optional extra obfuscation params
EXTRA_PARAMS=""
[ -n "$S1" ] && EXTRA_PARAMS="$EXTRA_PARAMS s1 $S1"
[ -n "$S2" ] && EXTRA_PARAMS="$EXTRA_PARAMS s2 $S2"
[ -n "$H1" ] && EXTRA_PARAMS="$EXTRA_PARAMS h1 $H1"
[ -n "$H2" ] && EXTRA_PARAMS="$EXTRA_PARAMS h2 $H2"
[ -n "$H3" ] && EXTRA_PARAMS="$EXTRA_PARAMS h3 $H3"
[ -n "$H4" ] && EXTRA_PARAMS="$EXTRA_PARAMS h4 $H4"

if ! ip netns exec "$NS" awg set "$IFACE" \
    jc "$JC" \
    jmin "$JMIN" \
    jmax "$JMAX" \
    $EXTRA_PARAMS \
    private-key "$PRIVKEY_FILE" \
    peer "$SERVER_PUBKEY" \
    endpoint "$SERVER_IP:$SERVER_PORT" \
    persistent-keepalive 25 \
    allowed-ips 0.0.0.0/0; then
    rm -f "$PRIVKEY_FILE"
    echo "ERR:$PEER_ID:awg set failed"
    ip netns del "$NS" 2>/dev/null || true
    exit 1
fi

rm -f "$PRIVKEY_FILE"

if ! ip netns exec "$NS" ip addr add "$TUNNEL_IP/24" dev "$IFACE"; then
    echo "ERR:$PEER_ID:ip addr add failed"
    ip netns del "$NS" 2>/dev/null || true
    exit 1
fi

ip netns exec "$NS" ip link set "$IFACE" up
ip netns exec "$NS" ip link set lo up
ip netns exec "$NS" ip route add default dev "$IFACE" 2>/dev/null || true

echo "OK:$PEER_ID:$TUNNEL_IP"
