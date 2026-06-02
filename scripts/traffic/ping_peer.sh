#!/bin/bash
# Args: namespace ping_target interval
NS=$1
TARGET=$2
INTERVAL=${3:-1}

# Run ping inside the namespace in background
ip netns exec $NS ping -i $INTERVAL -q $TARGET > /tmp/ping_${NS}.log 2>&1 &
PID=$!
echo $PID > /tmp/ping_${NS}.pid
echo "PING_STARTED:$NS:PID=$PID"
