#!/bin/bash
# Double-click this file in Finder to export your ModHeader profiles.
set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is required: https://nodejs.org"
  read -r -p "Press return to close."
  exit 1
fi

[ -d node_modules ] || npm install

node src/cli.mjs --out-dir "$HOME/Downloads/modheader-export"

echo
read -r -p "Press return to close."
