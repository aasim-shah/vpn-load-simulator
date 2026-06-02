#!/bin/bash
PEER_ID=$1
NS="awg_ns_$PEER_ID"
IFACE="awg$PEER_ID"

ip netns exec $NS ip link set $IFACE down 2>/dev/null || true
ip netns exec $NS ip link delete $IFACE  2>/dev/null || true
ip netns delete $NS 2>/dev/null || true

echo "TORN_DOWN:$PEER_ID"
