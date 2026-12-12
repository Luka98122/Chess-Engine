#!/usr/bin/env bash
# Build the browser version and copy it to the VPS, where nginx serves it at /projects/chess/.
#   ./Web/deploy.sh            (uses host "luka98122.com")
# Needs the .NET 10 SDK with the wasm-tools workload: dotnet workload install wasm-tools
set -euo pipefail
HOST="${1:-luka98122.com}"
DEST="/var/www/luka98122-projects/chess"
cd "$(dirname "$0")/.."

dotnet publish Web -c Release --nologo -v q
# nginx serves the pre-compressed .gz files (gzip_static); it has no brotli module, so skip .br.
rsync -az --delete --exclude '*.br' Web/bin/Release/net10.0/publish/wwwroot/ "$HOST:$DEST/"
echo "Deployed to https://luka98122.com/projects/chess/"
