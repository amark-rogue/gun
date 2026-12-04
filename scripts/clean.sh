#!/usr/bin/env bash
# Stop the Gun relay and delete ./data (the RAD store).
#
# Usage (from the directory containing compose.yaml):
#   bash scripts/clean.sh --yes
#
# This DELETES ALL RELAY DATA. The relay is a throwaway public peer,
# and a wipe is the recovery when the cap fills. It deletes nothing
# outside ./data in the current directory.
# After a wipe: docker compose up -d --build
set -euo pipefail

CONFIRM=0
for arg in "$@"; do
  case "$arg" in
    --yes|-y) CONFIRM=1 ;;
    *) echo "clean.sh: unknown argument: $arg (use --yes)" >&2; exit 2 ;;
  esac
done

[ -f compose.yaml ] || { echo "clean.sh: error: run from the directory containing compose.yaml." >&2; exit 1; }

if [ "$CONFIRM" -ne 1 ]; then
  if [ -t 0 ]; then
    printf "This deletes ALL gun relay data in %s/data and stops the container. Continue? [y/N] " "$(pwd)"
    read -r answer
    case "$answer" in
      y|Y|yes|YES) ;;
      *) echo "Aborted."; exit 0 ;;
    esac
  else
    echo "clean.sh: refusing without --yes when stdin is not a terminal." >&2
    exit 1
  fi
fi

echo "Stopping the relay (removes the container and its logs)..."
docker compose down --remove-orphans || true

echo "Removing ./data..."
rm -rf ./data
mkdir -p ./data

echo "Clean. Free space now:"
df -h .
echo "Next: docker compose up -d --build"
