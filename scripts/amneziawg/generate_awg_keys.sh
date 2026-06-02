#!/bin/bash
# Args: $1 = number of keypairs to generate
COUNT=${1:-10}
generate_pair() {
    PRIVKEY=$(awg genkey)
    echo "$PRIVKEY:$(echo "$PRIVKEY" | awg pubkey)"
}
export -f generate_pair
seq 1 "$COUNT" | xargs -P "$COUNT" -I{} bash -c 'generate_pair'
