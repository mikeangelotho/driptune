#!/usr/bin/env bash
set -euo pipefail
export PATH="$HOME/.local/bin:$HOME/.blood/bin:$PATH"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="$HOME/.cache/driptune-blood-db"
mkdir -p "$(dirname "$DB")"

case "${1:-all}" in
  check)
    cd "$ROOT"
    blood --db "$DB" load .
    blood --db "$DB" check
    ;;
  test)
    cd "$ROOT"
    blood --db "$DB" load .
    blood --db "$DB" test
    ;;
  lint)
    cd "$ROOT"
    blood --db "$DB" lint
    ;;
  wasm)
    cd "$ROOT"
    blood --db "$DB" load .
    blood --db "$DB" build suborbitals_synth --target wasm32-unknown-unknown --emit cdylib --opt 3 -o "$ROOT/web/engine.wasm"
    ls -lh "$ROOT/web/engine.wasm"
    ;;
  cli)
    cd "$ROOT"
    blood --db "$DB" load .
    blood --db "$DB" build suborbitals_cli.main -o "$HOME/.cache/driptune-cli"
    ls -lh "$HOME/.cache/driptune-cli"
    ;;
  all)
    cd "$ROOT"
    blood --db "$DB" load .
    blood --db "$DB" check
    blood --db "$DB" test
    blood --db "$DB" lint || true
    blood --db "$DB" build suborbitals_synth --target wasm32-unknown-unknown --emit cdylib --opt 3 -o "$ROOT/web/engine.wasm"
    blood --db "$DB" build suborbitals_cli.main -o "$HOME/.cache/driptune-cli"
    ls -lh "$ROOT/web/engine.wasm" "$HOME/.cache/driptune-cli"
    ;;
esac
