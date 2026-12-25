#!/usr/bin/env bash
# Use the authenticated reviewer setup, never direct account/database edits.
set -euo pipefail
cd "$(dirname "$0")/.."
exec npm run seed:demo-account
