#!/usr/bin/env bash
# Builds the local speech-to-text that ships inside the desktop app (no Docker):
#   vendor/whisper/bin/whisper-server            whisper.cpp HTTP server, Apple Silicon + Metal (GPU), no external libraries
#   vendor/whisper/models/ggml-small-q5_1.bin    multilingual "small" model, 5-bit (~190 MB): WHISPER_MODEL in src/engine-env.ts
# The engine's WhisperClient talks to it exactly as it did to the Docker container (/inference).
# Needs: git, a C/C++ compiler (Xcode Command Line Tools) and cmake (on PATH, or CMAKE=/path/to/cmake).
# Safe to re-run: skips what is already built and verified.
set -euo pipefail
cd "$(dirname "$0")/.."
WHISPER_CPP_REF="v1.7.5"
MODEL="small-q5_1"
OUT="vendor/whisper"
SRC="vendor/whisper-src"
CMAKE="${CMAKE:-cmake}"
mkdir -p "$OUT/bin" "$OUT/models"

if [[ ! -x "$OUT/bin/whisper-server" ]]; then
  # cmake is only needed to compile the server; changing just the model needs none.
  command -v "$CMAKE" >/dev/null || { echo "cmake not found. Install it (brew install cmake) or set CMAKE=/path/to/cmake." >&2; exit 1; }
  [[ -d "$SRC/.git" ]] || git clone --quiet --depth 1 --branch "$WHISPER_CPP_REF" https://github.com/ggml-org/whisper.cpp "$SRC"
  # Static (no .dylib to ship), Metal shaders embedded in the binary, generic arm64 CPU flags so it runs on any Apple Silicon Mac.
  "$CMAKE" -S "$SRC" -B "$SRC/build" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF \
    -DGGML_METAL=ON -DGGML_METAL_EMBED_LIBRARY=ON -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_EXAMPLES=ON \
    -DCMAKE_OSX_ARCHITECTURES=arm64 -DCMAKE_OSX_DEPLOYMENT_TARGET=12.0 >/dev/null
  "$CMAKE" --build "$SRC/build" -j"$(sysctl -n hw.ncpu)" --config Release --target whisper-server >/dev/null
  cp "$SRC/build/bin/whisper-server" "$OUT/bin/whisper-server"
fi
# Must not depend on anything outside macOS itself.
if otool -L "$OUT/bin/whisper-server" | tail -n +2 | grep -vqE "^\s*/(usr/lib|System/Library)/"; then
  echo "whisper-server links to non-system libraries:" >&2; otool -L "$OUT/bin/whisper-server" >&2; exit 1
fi
echo "whisper-server: $("$OUT/bin/whisper-server" --help 2>&1 | head -1 | cut -c1-60)"

MODEL_FILE="$OUT/models/ggml-$MODEL.bin"
BASE="https://huggingface.co/ggerganov/whisper.cpp"
# Expected hash comes from Hugging Face's own Git LFS pointer for the file, not from the download itself.
EXPECTED=$(curl -fsSL "$BASE/raw/main/ggml-$MODEL.bin" | awk '/^oid sha256:/ {sub("sha256:","",$2); print $2}')
[[ ${#EXPECTED} -eq 64 ]] || { echo "Could not read the published SHA-256 for ggml-$MODEL.bin" >&2; exit 1; }
if [[ ! -f "$MODEL_FILE" ]] || [[ "$(shasum -a 256 "$MODEL_FILE" | cut -d' ' -f1)" != "$EXPECTED" ]]; then
  curl -fL --progress-bar -o "$MODEL_FILE.part" "$BASE/resolve/main/ggml-$MODEL.bin"
  GOT=$(shasum -a 256 "$MODEL_FILE.part" | cut -d' ' -f1)
  [[ "$GOT" == "$EXPECTED" ]] || { rm -f "$MODEL_FILE.part"; echo "Model hash mismatch: got $GOT, expected $EXPECTED" >&2; exit 1; }
  mv "$MODEL_FILE.part" "$MODEL_FILE"
fi
# Only the chosen model ships with the app (the whole folder is bundled): drop any other.
find "$OUT/models" -name 'ggml-*.bin' ! -name "ggml-$MODEL.bin" -delete
echo "model: $MODEL_FILE ($(du -h "$MODEL_FILE" | cut -f1), sha256 verified)"
