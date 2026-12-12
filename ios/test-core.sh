#!/bin/sh
set -eu

ios_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
scratch_dir=$(mktemp -d "${TMPDIR:-/tmp}/fomo-core.XXXXXX")
trap 'rm -rf -- "$scratch_dir"' EXIT

swiftc -swift-version 5 -warnings-as-errors -module-cache-path "$scratch_dir/module-cache" \
  "$ios_dir/Fomo/NavigationPolicy.swift" \
  "$ios_dir/Fomo/DeviceAccess.swift" \
  "$ios_dir/Tests/FomoCoreTests.swift" \
  -o "$scratch_dir/fomo-core-tests"
"$scratch_dir/fomo-core-tests"
