#!/bin/sh
# Runs `cubex update` for Settings' "Update now" (server/src/lib/self-update.ts), started where Cubex's service
# won't stop it: the update stops Cubex first. Copied to the install folder before it starts, so the update moving
# the app folder can't touch it. It holds update.lock with its pid while it runs, writes the update's output to
# update.log and, once it ends, update-status.json: the update's exit code and the versions it went from and to.
# While the update runs it touches the lock every CUBEX_UPDATE_BEAT_S seconds (20): a lock left untouched for two
# minutes is an updater gone (server/src/lib/self-update-lock.ts), whatever program its pid belongs to by then. The
# touching stops with this shell, also when it is killed outright.
# Usage: cubex-update-run.sh <install folder> <from> <to>
home="$1" from="$2" to="$3"
cd "$home" || exit 1
lock="$home/update.lock"
echo "$$" > "$lock"
( while sleep "${CUBEX_UPDATE_BEAT_S:-20}" && kill -0 "$$" 2>/dev/null; do touch -c "$lock"; done ) &
beat=$!
"$home/app/bin/cubex" update > "$home/update.log" 2>&1 < /dev/null
code=$?
kill "$beat" 2>/dev/null
printf '{"code":%d,"from":"%s","to":"%s","ended_at":"%s"}\n' "$code" "$from" "$to" \
  "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$home/update-status.json.next"
mv -f "$home/update-status.json.next" "$home/update-status.json"
rm -f "$lock"
