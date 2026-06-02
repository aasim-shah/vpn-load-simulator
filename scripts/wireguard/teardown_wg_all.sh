#!/bin/bash
echo "[WG] Tearing down all WireGuard peers..."

for NS in $(ip netns list 2>/dev/null | grep "wg_ns_" | awk '{print $1}'); do
    PEER_ID=${NS#wg_ns_}
    IFACE="wg$PEER_ID"

    # Kill traffic processes
    ip netns exec $NS pkill -f ping   2>/dev/null || true
    ip netns exec $NS pkill -f iperf3 2>/dev/null || true

    # Bring down and delete interface
    ip netns exec $NS ip link set $IFACE down   2>/dev/null || true
    ip netns exec $NS ip link delete $IFACE     2>/dev/null || true

    # Delete the namespace
    ip netns delete $NS 2>/dev/null || true
    echo "  Removed wg_ns_$PEER_ID"
done

echo "[WG] All WireGuard peers torn down"
