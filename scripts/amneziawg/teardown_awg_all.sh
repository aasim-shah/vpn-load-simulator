#!/bin/bash
echo "[AWG] Tearing down all AmneziaWG peers..."

for NS in $(ip netns list 2>/dev/null | grep "awg_ns_" | awk '{print $1}'); do
    PEER_ID=${NS#awg_ns_}
    IFACE="awg$PEER_ID"

    ip netns exec $NS pkill -f ping   2>/dev/null || true
    ip netns exec $NS pkill -f iperf3 2>/dev/null || true
    ip netns exec $NS ip link set $IFACE down   2>/dev/null || true
    ip netns exec $NS ip link delete $IFACE     2>/dev/null || true
    ip netns delete $NS 2>/dev/null || true
    echo "  Removed awg_ns_$PEER_ID"
done

echo "[AWG] All AmneziaWG peers torn down"
