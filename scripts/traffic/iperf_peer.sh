#!/bin/bash
# Args: namespace target_ip bandwidth port
NS=$1
TARGET=$2
BANDWIDTH=${3:-2M}
PORT=${4:-5201}

ip netns exec $NS iperf3 \
    -c $TARGET \
    -b $BANDWIDTH \
    -t 86400 \
    -p $PORT \
    --logfile /tmp/iperf_${NS}.log &
PID=$!
echo $PID > /tmp/iperf_${NS}.pid
echo "IPERF_STARTED:$NS:PID=$PID"
