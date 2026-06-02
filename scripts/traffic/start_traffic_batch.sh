#!/bin/bash
# Start traffic (ping and/or iperf3) for multiple peers in one SSH call.
#
# Args:
#   $1 = mode: ping | iperf | both
#   $2 = target IP (gateway to ping/connect to)
#   $3 = ping interval (seconds)
#   $4 = iperf bandwidth (e.g. 2M)
#   $5 = iperf port offset (0 for WG, wgPeerCount for AWG)
#   $6+ = namespace names (e.g. wg_ns_1 wg_ns_2 ...)
#
MODE=$1
TARGET=$2
PING_INTERVAL=${3:-1}
IPERF_BW=${4:-2M}
PORT_OFFSET=${5:-0}
shift 5

STARTED=0

# Phase 1: Start pings for all peers (ping triggers WG handshakes via keepalive).
# iperf3 is intentionally started AFTER tunnels are verified up.
for NS in "$@"; do
    if [ "$MODE" = "ping" ] || [ "$MODE" = "both" ]; then
        ip netns exec "$NS" ping -i "$PING_INTERVAL" -q "$TARGET" \
            > "/tmp/ping_${NS}.log" 2>&1 &
        echo $! > "/tmp/ping_${NS}.pid"
    fi
    STARTED=$((STARTED + 1))
done

# Phase 2: Wait for persistent-keepalive (25s) to fire and establish handshakes.
# 90s gives margin for concurrent multi-peer handshakes when server is under load
# with many existing active peers (each keepalive triggers a handshake exchange).
sleep 90

# Phase 3: Verify tunnels in parallel — write each result to a temp file.
# Collect subshell PIDs explicitly so wait doesn't block on the ping processes from Phase 1.
TMPDIR_CHECK=$(mktemp -d)
NOW=$(date +%s)
VERIFY_PIDS=()
for NS in "$@"; do
    (
        IFACE=$(echo "$NS" | sed 's/_ns_//')
        HS=$(ip netns exec "$NS" wg show "$IFACE" latest-handshakes 2>/dev/null | awk '{print $2}')
        [ -z "$HS" ] && HS=$(ip netns exec "$NS" awg show "$IFACE" latest-handshakes 2>/dev/null | awk '{print $2}')
        AGE=$(( NOW - ${HS:-0} ))
        if [ "${HS:-0}" -gt 0 ] && [ "$AGE" -lt 180 ]; then
            echo "UP" > "$TMPDIR_CHECK/$NS"
        else
            # One retry: wait 30s more and re-check before declaring DOWN
            sleep 30
            NOW2=$(date +%s)
            HS2=$(ip netns exec "$NS" wg show "$IFACE" latest-handshakes 2>/dev/null | awk '{print $2}')
            [ -z "$HS2" ] && HS2=$(ip netns exec "$NS" awg show "$IFACE" latest-handshakes 2>/dev/null | awk '{print $2}')
            AGE2=$(( NOW2 - ${HS2:-0} ))
            if [ "${HS2:-0}" -gt 0 ] && [ "$AGE2" -lt 180 ]; then
                echo "UP" > "$TMPDIR_CHECK/$NS"
            else
                echo "DOWN" > "$TMPDIR_CHECK/$NS"
            fi
        fi
    ) &
    VERIFY_PIDS+=($!)
done
wait "${VERIFY_PIDS[@]}"

TUNNELS_UP=0
TUNNELS_DOWN=0
for NS in "$@"; do
    RESULT=$(cat "$TMPDIR_CHECK/$NS" 2>/dev/null || echo "DOWN")
    if [ "$RESULT" = "UP" ]; then
        TUNNELS_UP=$((TUNNELS_UP + 1))
    else
        TUNNELS_DOWN=$((TUNNELS_DOWN + 1))
        echo "WARN:$NS:no_handshake"
    fi
done
rm -rf "$TMPDIR_CHECK"

# Phase 4: Start iperf3 only after tunnels are confirmed up.
# Each peer connects to its own dedicated port (5200 + peer_id) so all can run simultaneously.
if [ "$MODE" = "iperf" ] || [ "$MODE" = "both" ]; then
    IPERF_STARTED=0
    IPERF_UNREACHABLE=0
    IPERF_STARTED_NS=()
    for NS in "$@"; do
        PEER_ID=$(echo "$NS" | grep -o '[0-9]*$')
        PORT=$((5200 + PORT_OFFSET + PEER_ID))

        # Check port reachability through the WG tunnel before launching client
        if ip netns exec "$NS" bash -c "timeout 4 bash -c 'echo >/dev/tcp/$TARGET/$PORT'" 2>/dev/null; then
            ip netns exec "$NS" iperf3 \
                -c "$TARGET" -p "$PORT" -b "$IPERF_BW" -t 86400 \
                > "/tmp/iperf_${NS}.log" 2>&1 &
            echo $! > "/tmp/iperf_${NS}.pid"
            IPERF_STARTED=$((IPERF_STARTED + 1))
            IPERF_STARTED_NS+=("$NS")
        else
            echo "WARN:$NS:port_${PORT}_unreachable_at_${TARGET}"
            IPERF_UNREACHABLE=$((IPERF_UNREACHABLE + 1))
        fi
    done

    # Verify only the iperf3 clients that were actually started
    sleep 5
    IPERF_CONNECTED=0
    IPERF_DEAD=0
    for NS in "${IPERF_STARTED_NS[@]}"; do
        PIDFILE="/tmp/iperf_${NS}.pid"
        if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
            IPERF_CONNECTED=$((IPERF_CONNECTED + 1))
        else
            IPERF_DEAD=$((IPERF_DEAD + 1))
            LOG="/tmp/iperf_${NS}.log"
            FIRST=$(head -2 "$LOG" 2>/dev/null | tr '\n' '|')
            echo "WARN:$NS:iperf_died:${FIRST}"
        fi
    done
    echo "IPERF_STATUS:started=${IPERF_STARTED}_unreachable=${IPERF_UNREACHABLE}_connected=${IPERF_CONNECTED}_dead=${IPERF_DEAD}"
fi

echo "TRAFFIC_BATCH_STARTED:${STARTED}_started_${TUNNELS_UP}_tunnels_up_${TUNNELS_DOWN}_down"
