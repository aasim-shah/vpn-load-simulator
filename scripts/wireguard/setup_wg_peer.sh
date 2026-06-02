#!/bin/bash
# Args: peer_id private_key tunnel_ip server_ip server_port server_pubkey
PEER_ID=$1
PRIVKEY=$2
TUNNEL_IP=$3
SERVER_IP=$4
SERVER_PORT=$5
SERVER_PUBKEY=$6

NS="wg_ns_$PEER_ID"
IFACE="wg$PEER_ID"

# Always start clean — delete any leftover state from previous runs.
# ip netns del destroys the namespace and all interfaces inside it.
ip netns del "$NS" 2>/dev/null || true
# Also remove any orphaned interface of this name still in the global namespace.
ip link del "$IFACE" 2>/dev/null || true

# Fresh network namespace
if ! ip netns add "$NS"; then
    echo "ERR:$PEER_ID:failed to create namespace"
    exit 1
fi

# Create WireGuard interface in the global namespace then move it in
if ! ip link add "$IFACE" type wireguard; then
    echo "ERR:$PEER_ID:failed to create wg interface"
    ip netns del "$NS" 2>/dev/null || true
    exit 1
fi

if ! ip link set "$IFACE" netns "$NS"; then
    echo "ERR:$PEER_ID:failed to move interface into namespace"
    ip link del "$IFACE" 2>/dev/null || true
    ip netns del "$NS" 2>/dev/null || true
    exit 1
fi

# Write private key to temp file
PRIVKEY_FILE=$(mktemp)
echo "$PRIVKEY" > "$PRIVKEY_FILE"

# Configure WireGuard inside the namespace
if ! ip netns exec "$NS" wg set "$IFACE" \
    private-key "$PRIVKEY_FILE" \
    peer "$SERVER_PUBKEY" \
    endpoint "$SERVER_IP:$SERVER_PORT" \
    persistent-keepalive 25 \
    allowed-ips 0.0.0.0/0; then
    rm -f "$PRIVKEY_FILE"
    echo "ERR:$PEER_ID:wg set failed"
    ip netns del "$NS" 2>/dev/null || true
    exit 1
fi

rm -f "$PRIVKEY_FILE"

# Assign tunnel IP and bring interface up
if ! ip netns exec "$NS" ip addr add "$TUNNEL_IP/24" dev "$IFACE"; then
    echo "ERR:$PEER_ID:ip addr add failed"
    ip netns del "$NS" 2>/dev/null || true
    exit 1
fi

ip netns exec "$NS" ip link set "$IFACE" up
ip netns exec "$NS" ip link set lo up
ip netns exec "$NS" ip route add default dev "$IFACE" 2>/dev/null || true

echo "OK:$PEER_ID:$TUNNEL_IP"
