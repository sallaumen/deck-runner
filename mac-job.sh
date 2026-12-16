#!/bin/sh
# Runs only in the isolated Linux container. Never check out submitted code on macOS.
set -eu
mkdir -p /work
chmod 644 /tmp/input.bundle
chown runner:runner /work
cd /work
runuser -u runner -- git init -q
runuser -u runner -- git fetch -q /tmp/input.bundle HEAD
test "$(runuser -u runner -- git rev-parse FETCH_HEAD)" = "$DECK_COMMIT"
test "$(runuser -u runner -- git rev-parse 'FETCH_HEAD^{tree}')" = "$DECK_TREE"
runuser -u runner -- git checkout --detach -q FETCH_HEAD
rm /tmp/input.bundle
if [ "$DECK_PROFILE" = mix ]; then
    chown runner:runner deps _build
fi
code=0
/bin/sh /deck-test "$@" || code=$?
if [ -r /sys/fs/cgroup/memory.peak ]; then
    cat /sys/fs/cgroup/memory.peak > /run/deck-peak
fi
exit "$code"
