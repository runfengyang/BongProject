#!/bin/bash
# Builds the small macOS window-list helper used by the screenshot overlay's window snapping.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p vendor/screenshot-helper
swiftc -O -o vendor/screenshot-helper/window-list electron/native/window-list.swift
echo "built vendor/screenshot-helper/window-list"
