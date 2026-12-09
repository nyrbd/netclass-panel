#!/bin/sh
cd "$(dirname "$0")" || exit 1
if ! command -v python3 >/dev/null 2>&1; then
 echo "Python 3.10+ қажет. macOS үшін python.org/downloads/macos бөлімінен орнат."
 read -r unused
 exit 1
fi
PYTHONDONTWRITEBYTECODE=1 exec python3 server.py "$@"
