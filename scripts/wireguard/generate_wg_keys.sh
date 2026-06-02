#!/bin/bash
# Args: $1 = number of keypairs to generate
COUNT=${1:-10}
for i in $(seq 1 $COUNT); do
    PRIVKEY=$(wg genkey)
    PUBKEY=$(echo "$PRIVKEY" | wg pubkey)
    echo "$PRIVKEY:$PUBKEY"
done
