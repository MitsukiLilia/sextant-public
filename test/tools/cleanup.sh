#!/bin/sh
pkill -9 -f "chrome-profile-9333" 2>/dev/null
pkill -f "http.server 8765" 2>/dev/null
sleep 1
echo "chrome: $(pgrep -f chrome-profile-9333 | wc -l)  server: $(pgrep -f 'http.server 8765' | wc -l)"
