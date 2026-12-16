#!/bin/bash
# Watchdog de la API: la comprueba y, si falla, reinicia el servicio.
# Se ejecuta desde el cron de root. Para depurar: sudo bash -x /usr/local/bin/watchdog.sh

SERVICIO="api-rest"
URL="http://127.0.0.1:2080/health"
LOG="/var/log/watchdog.log"

escribir() {
    echo "$(date '+%Y-%m-%d %H:%M:%S') [$1] $2" >> "$LOG"
}

# Devuelve el codigo HTTP; 000 si no hay respuesta en 3 segundos
comprobar() {
    curl -s -o /dev/null --max-time 3 -w '%{http_code}' "$URL"
}

codigo=$(comprobar)

if [ "$codigo" = "200" ]; then
    escribir "OK" "API responde (HTTP 200)"
    exit 0
fi

# Aqui la API no responde bien: distinguimos parada de colgada
if systemctl is-active --quiet "$SERVICIO"; then
    motivo="proceso colgado: servicio activo pero /health no responde (HTTP $codigo)"
else
    motivo="proceso parado: servicio no activo (HTTP $codigo)"
fi
escribir "AVISO" "$motivo, reiniciando $SERVICIO"

systemctl restart "$SERVICIO"
sleep 5

codigo=$(comprobar)
if [ "$codigo" = "200" ]; then
    escribir "OK" "recuperada tras el reinicio (HTTP 200)"
else
    escribir "FALLO" "sigue sin responder tras el reinicio (HTTP $codigo)"
    exit 1
fi
