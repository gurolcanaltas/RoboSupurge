#!/usr/bin/env bash
# Robot süpürge projesi: macOS / Linux için tek seferlik kurulum.
#   bash kurulum.sh
set -euo pipefail
cd "$(dirname "$0")"

echo "== 1/4 Python"
PY=""
for c in python3 python; do
  if command -v "$c" >/dev/null && "$c" -c 'import sys; sys.exit(0 if sys.version_info >= (3,10) else 1)'; then PY="$c"; break; fi
done
[ -n "$PY" ] || { echo "Python 3.10+ gerekli (macOS: brew install python, Ubuntu: sudo apt install python3 python3-venv)"; exit 1; }
"$PY" --version

echo "== 2/4 Node.js (3B maket)"
command -v node >/dev/null && node --version || echo "UYARI: Node.js yok (macOS: brew install node, Ubuntu: sudo apt install nodejs)"

echo "== 3/4 Sanal ortam ve paketler (.venv)"
[ -x .venv/bin/python ] || "$PY" -m venv .venv
.venv/bin/python -m pip install --upgrade pip --quiet
.venv/bin/python -m pip install -r requirements.txt --quiet

echo "== 4/4 Doğrulama"
[ -f config.json ] || echo "UYARI: config.json yok. Paketteki dosyayı buraya koyun ya da: .venv/bin/python -m robo wizard"
.venv/bin/python tools/check_setup.py || true
echo
echo "Başlatmak için:  node viewer3d/serve.js   (3B maket, http://127.0.0.1:8790)"
echo "                 .venv/bin/python -m robo serve   (kontrol paneli, http://localhost:8787)"
