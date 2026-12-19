#!/usr/bin/env bash
# Installs the zen tools into ~/.local/bin, where the herdr floats look; one already there is kept, since it may be a local build.
set -euo pipefail
for tool in zen-review zen-octo zen-linear; do
  [[ -x "$HOME/.local/bin/$tool" ]] && continue
  installer=$(curl -fsSL "https://raw.githubusercontent.com/praxis-labs-io/$tool/main/install.sh")
  INSTALL_DIR="$HOME/.local/bin" sh -c "$installer"
done
