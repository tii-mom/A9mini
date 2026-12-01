#!/bin/sh
set -eu
cd "$(git rev-parse --show-toplevel)"
mkdir -p output
run=$(mktemp -d "$PWD/output/product-review-XXXXXX")
cp -R ops/qa/product-review/. "$run/"
python3 "$run/money/recalc.py"
python3 "$run/growth-pilot-drill.py"
python3 "$run/growth-edge.py"
node "$run/history/run-history-qa.mjs"
node "$run/fresh.mjs"
node "$run/layout.mjs"
echo "$run"
