set -eu
digest=f62ac0ff6835f2523cdab2ce22d4d956e046e55364194467a342c42e48524718
cache="$SRCROOT/.build/voices"
bundle="$cache/$digest.zip"
mkdir -p "$cache"
if ! test -f "$bundle" || ! echo "$digest  $bundle" | shasum -a 256 --check --status; then
  temporary="$cache/english-$$.download"
  curl --fail --location --retry 3 --max-time 300 --silent --show-error 'https://github.com/gradium-ai/xn-ptts/releases/download/v0.8.5/phonon-31m-en-coreml.zip' -o "$temporary"
  echo "$digest  $temporary" | shasum -a 256 --check
  mv "$temporary" "$bundle"
fi
ditto -x -k "$bundle" "$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH"
