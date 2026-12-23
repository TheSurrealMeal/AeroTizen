#!/bin/bash
# Opens the launcher on the TV from this Mac, for when it isn't on screen and can't be found there.
cd "$(dirname "$0")" || exit 1
APP=DclHome001.Home
TV=$(sed -n 's/^\[.*\] FOUND \([0-9.]*\) .*/\1/p' setup-log.txt | tail -1)
answers() { curl -s -m 4 "http://$1:8001/api/v2/" | grep -q U8000; }
if [ -z "$TV" ] || ! answers "$TV"; then
  echo "Looking for the TV..."
  TV=$(./aerotizen discover 2>/dev/null | LC_ALL=C sed -n 's/.*"ip": *"\([0-9.]*\)".*U8000.*/\1/p' | head -1)
fi
if [ -z "$TV" ]; then
  echo "I can't find the TV. Is it on, and on the same Wi-Fi as this Mac?"
  exit 1
fi
echo "Opening the launcher on the TV ($TV)..."
./aerotizen --tv "$TV" launch "$APP" > /dev/null 2>&1
RESULT=$?
printf '[%s] OPEN from the Mac, exit=%s\n' "$(date +%H:%M:%S)" "$RESULT" >> setup-log.txt
if [ "$RESULT" = 0 ]; then
  echo "Done. It's on the TV. You can close this window."
else
  echo "The TV didn't confirm it. Look at the TV, and tell Claude what you see."
fi
