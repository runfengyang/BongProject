#!/bin/bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/ocr-runtime"
POPPLER="$(brew --prefix poppler)"
TESSERACT="$(brew --prefix tesseract)"
LEPTONICA="$(brew --prefix leptonica)"
LITTLECMS="$(brew --prefix little-cms2)"

for tool in dylibbundler; do
  command -v "$tool" >/dev/null || { echo "缺少 $tool（brew install dylibbundler）" >&2; exit 1; }
done

rm -rf "$OUT"
mkdir -p "$OUT/bin" "$OUT/lib" "$OUT/share/tessdata" "$OUT/share/fonts" "$OUT/licenses"

cp "$(brew --prefix)/bin/pdftoppm" "$OUT/bin/"
cp "$(brew --prefix)/bin/tesseract" "$OUT/bin/"

cd "$OUT"
dylibbundler -od -b -x bin/pdftoppm -d lib -p @executable_path/../lib \
  -s "$(brew --prefix)/lib" -s "$POPPLER/lib" -s "$TESSERACT/lib" -s "$LEPTONICA/lib" -s "$LITTLECMS/lib"
dylibbundler -cd -of -b -x bin/tesseract -d lib -p @executable_path/../lib \
  -s "$(brew --prefix)/lib" -s "$POPPLER/lib" -s "$TESSERACT/lib" -s "$LEPTONICA/lib"

cp -RL "$POPPLER/share/poppler" "$OUT/share/poppler"
cp -RL "$TESSERACT/share/tessdata/eng.traineddata" "$TESSERACT/share/tessdata/chi_sim.traineddata" \
  "$TESSERACT/share/tessdata/osd.traineddata" "$TESSERACT/share/tessdata/pdf.ttf" "$OUT/share/tessdata/"
cp -R "$TESSERACT/share/tessdata/configs" "$TESSERACT/share/tessdata/tessconfigs" "$OUT/share/tessdata/"

cp "$POPPLER/COPYING" "$OUT/licenses/poppler-COPYING" 2>/dev/null || true
cp "$TESSERACT/LICENSE" "$OUT/licenses/tesseract-LICENSE" 2>/dev/null || true
cp "$LEPTONICA/LICENSE" "$OUT/licenses/leptonica-LICENSE" 2>/dev/null || true

cat > "$OUT/share/fonts/fonts.conf" <<'EOF'
<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
  <dir>/System/Library/Fonts</dir>
  <dir>/Library/Fonts</dir>
  <dir prefix="xdg">fonts</dir>
  <cachedir prefix="xdg">fontconfig</cachedir>
</fontconfig>
EOF

echo "OCR runtime written to $OUT"
