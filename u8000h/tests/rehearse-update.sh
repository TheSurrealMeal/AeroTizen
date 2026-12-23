#!/bin/bash
# Runs the finished "Set up TV.command" from start to end as an update: the installer's own code, with a pretend TV.
# usage: u8000h/tests/rehearse-update.sh <version that is on the TV now>          after u8000h/pack.sh
#        HELPER=<that version> u8000h/tests/rehearse-update.sh ...                the TV keeps running the old helper,
#                                                                                 so the window has to ask for a restart
# It needs Python with cli/requirements.txt, and the whole history of the repository: cli/src here can be newer than the
# installer that the setup file uses, so that one comes from the commit that released it.
OLD=${1:?usage: rehearse-update.sh <version that is on the TV now>}
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
OUT="$REPO/build/u8000h/out"
RUN=$(mktemp -d)
DEVICE_ID=ABCD1234EFGH5
INSTALLER=$(sed -n 's/^ARCHIVE=aerotizen-\([0-9.]*\)-macos-arm64.tar.gz$/\1/p' "$OUT/Set up TV.command")
RELEASE=$(git -C "$REPO" log --format=%H --fixed-strings --grep="chore(main): release cli $INSTALLER (" -1)
git -C "$REPO" archive "${RELEASE:?the release of installer $INSTALLER is not in this history}" cli/src | tar -x -C "$RUN" || exit 1

AUTHOR=$(python3 "$HERE/rehearsal/make_certificates.py" "$RUN/home" "$DEVICE_ID") || exit 1
echo "$OLD" > "$RUN/home/.config/aerotizen/partner/installed"
cp "$OUT/AeroTizen-U8000H.wgt" "$HERE/rehearsal/aerotizen" "$RUN/"
# The same file with shorter waits.
sed "s/^SAVE_SECONDS=.*/SAVE_SECONDS=4/; s/^SAVE_TV_LOG_EVERY=.*/SAVE_TV_LOG_EVERY=3/; s/^LOOK_SECONDS=.*/LOOK_SECONDS=20/
  s/^CONNECT_SECONDS=.*/CONNECT_SECONDS=20/; s/^REMOVE_SECONDS=.*/REMOVE_SECONDS=20/; s/SECONDS + 15/SECONDS + 1/; s/sleep 5\$/sleep 1/; s/sleep 12\$/sleep 1/" \
  "$OUT/Set up TV.command" > "$RUN/Set up TV.command"

export AUTHOR INSTALLED=$OLD CLI_SRC=$RUN/cli/src HELPER=${HELPER:-$(cat "$REPO/launcher/version.txt")} NO_PROXY='*'
unset HTTP_PROXY HTTPS_PROXY http_proxy https_proxy
python3 "$HERE/rehearsal/tv.py" &
TV=$!
sleep 1
HOME="$RUN/home" PATH="$HERE/rehearsal/bin:$PATH" bash "$RUN/Set up TV.command" > "$RUN/window.txt" 2>&1 < /dev/null
CODE=$?
echo "exit $CODE; the TV now has: $(curl -s http://127.0.0.1:8001/_state)"
kill "$TV"
wait "$TV" 2>/dev/null
grep -v '^ *$' "$RUN/window.txt" | sed 's/^/  | /'
echo "setup-log.txt: $(grep -oE '\] (PARTNER|INSTALL|WAITING|STILL|ALREADY|OPENED|CERTIFICATE|HELPER)[^,]*' "$RUN/setup-log.txt" | cut -c3- | tr '\n' ';')"
exit "$CODE"
