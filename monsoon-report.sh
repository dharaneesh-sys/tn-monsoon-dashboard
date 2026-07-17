#!/bin/bash
# Monsoon Report — cron wrapper
# Runs the report generator and handles output

DIR="$(cd "$(dirname "$0")" && pwd)"
REPORT_DIR="$DIR/reports"
TIMESTAMP=$(date '+%Y-%m-%d %H:%M:%S')

# Ensure Bun is in PATH
export PATH="$HOME/.bun/bin:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"

mkdir -p "$REPORT_DIR"

# Run the report (silences verbose debug by default)
bun "$DIR/monsoon-report.mjs" --output-dir "$REPORT_DIR" 2>/dev/null

# Check exit code
if [ $? -eq 0 ]; then
    echo "[$TIMESTAMP] Monsoon report generated: $REPORT_DIR/$(date '+%Y-%m-%d').md"
else
    echo "[$TIMESTAMP] ERROR: Monsoon report failed" >&2
fi
