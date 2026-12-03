#!/bin/bash
# Avvia CHROMA SWARM: serve la cartella su un server locale e apre il browser.
# Serve un server perche' il gioco usa ES module nativi, che da file:// il browser blocca.
# Doppio clic su questo file. Per chiudere: Ctrl-C in questa finestra, oppure chiudila.

# Se questa riga fallisce (p.es. Terminale senza accesso alla Scrivania), senza il
# messaggio la finestra si chiuderebbe subito e non si capirebbe perche'.
if ! cd "$(dirname "$0")"; then
  echo "Non riesco ad entrare nella cartella del gioco:"
  echo "  $(dirname "$0")"
  echo ""
  echo "Di solito manca il permesso del Terminale sulla Scrivania:"
  echo "Impostazioni di Sistema > Privacy e sicurezza > File e cartelle > Terminale."
  read -r -p "Premi Invio per chiudere."
  exit 1
fi

PORT=8123
while lsof -i :$PORT >/dev/null 2>&1; do
  PORT=$((PORT + 1))
done

if ! command -v python3 >/dev/null 2>&1; then
  echo "Serve python3 (incluso in macOS con gli Strumenti da riga di comando di Xcode)."
  echo "Installalo con: xcode-select --install"
  read -r -p "Premi Invio per chiudere."
  exit 1
fi

echo ""
echo "  CHROMA SWARM"
echo "  http://localhost:$PORT"
echo "  Per fermare il server: Ctrl-C"
echo ""

# Server con cache disattivata: senza questo, dopo un aggiornamento del gioco il browser
# puo' continuare a servire i moduli vecchi dalla cache e sembra che nulla sia cambiato.
python3 -c '
import http.server, functools, sys

class H(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, must-revalidate")
        super().end_headers()
    def log_message(self, *a):
        pass

http.server.HTTPServer(("127.0.0.1", int(sys.argv[1])),
                       functools.partial(H, directory=".")).serve_forever()
' "$PORT" >/dev/null 2>&1 &
SERVER_PID=$!
trap 'kill $SERVER_PID 2>/dev/null' EXIT

sleep 1
open "http://localhost:$PORT/index.html"
wait $SERVER_PID
echo ""
echo "Server fermato."
read -r -p "Premi Invio per chiudere."
