#!/usr/bin/env bash
# HARNESS: build the debug APK from a short-path copy (C:\rnadk). The repo path is too long for Windows'
# 260-char limit in native CMake builds (same tool as the Antigravity RN harness; C:\rnadk is this repo's own copy).
# Rerun after any native change (new native package, android/ edit). JS-only changes need no rebuild.
set -e
cd "$(dirname "$0")/.."
SRC="$(cygpath -w "$PWD/MyCopilotApp")"
# robocopy exits 1-7 on success (files copied); only 8+ is an error
MSYS_NO_PATHCONV=1 robocopy "$SRC" 'C:\rnadk' /MIR /XD "$SRC\android\app\build" "$SRC\android\build" "$SRC\android\.gradle" .cxx /NFL /NDL /NJH /NP /MT:4 || [ $? -lt 8 ]
cd /c/rnadk/android && ./gradlew.bat assembleDebug --no-daemon
