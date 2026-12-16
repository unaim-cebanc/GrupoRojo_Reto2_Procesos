# API REST · Reto 2 · Grupo Rojo

Esta es la API que usa la aplicación de escritorio del ERP (repo `GrupoRojo_Reto2_Interfaces`). Está hecha con Node.js y Express, y guarda los datos en ficheros JSON dentro de la carpeta `data/`.

- **Servidor:** `server-erp-grrojo` (192.168.97.62), puerto **2080**
- **Servicio:** `api-rest` (systemd), en `/opt/api-rest`
- **Formato:** todas las peticiones y respuestas van en JSON. Los errores siempre vienen así: `{ "error": "texto" }`

---

## 1. Puesta en marcha

### En local

Necesitas Node.js 18 o más nuevo (lo pide Express 5).

```bash
npm install
node api.js
```

La carpeta `data/` no está en el repositorio. Tienes que crearla y meter en ella los cinco ficheros JSON (están en el Drive del grupo):

```
data/clientes.json
data/oportunidades.json
data/presupuestos.json
data/lineaventa.json
data/productos.json
```

Sin la variable `API_TOKEN_HASH`, las consultas (GET) funcionan, pero cualquier escritura devuelve **503**. Para hacer pruebas en local:

```bash
API_TOKEN_HASH=$(printf %s "tokenprueba" | sha256sum | cut -d' ' -f1) node api.js
```

### Variables de entorno

| Variable | Para qué sirve | Valor por defecto |
|---|---|---|
| `API_PORT` | Puerto en el que escucha | `2080` |
| `API_HOST` | IP en la que escucha. Con `0.0.0.0` acepta conexiones desde la red. Con `127.0.0.1` solo desde el propio servidor, y entonces la app de escritorio no conecta | todas las interfaces |
| `API_TOKEN_HASH` | Hash SHA-256 del token, en hexadecimal (ver apartado 2) | sin valor → las escrituras dan 503 |

### En el servidor

Los ficheros para desplegar están en `deploy/`:

| Fichero | Dónde va | Qué es |
|---|---|---|
| `api-rest.service` | `/etc/systemd/system/` | Servicio systemd. Lo ejecuta el usuario `www-data` en `/opt/api-rest` y se reinicia solo si el proceso muere |
| `api-rest.env.example` | `/etc/api-rest.env` | Variables de entorno. Debe ser de `root` y con permisos `600`, porque contiene el hash del token |
| `watchdog.sh` | `/usr/local/bin/` | Llama a `/health`. Si no responde, reinicia el servicio y lo apunta en `/var/log/watchdog.log` |
| `crontab.txt` | cron de root | Ejecuta el watchdog cada 2 minutos |

Para actualizar la API en el servidor:

```bash
sudo cp /opt/api-rest/api.js /opt/api-rest/api.js.bak    # copia por si hay que volver atrás
sudo cp /tmp/api.js /opt/api-rest/api.js
sudo systemctl restart api-rest
systemctl status api-rest --no-pager                       # tiene que salir "active (running)"
```

---

## 2. Seguridad: token

Las consultas (`GET`) son libres. Para escribir (`POST`, `PUT`, `PATCH` y `DELETE`) hay que mandar la cabecera:

```
Authorization: Bearer <token>
```

- En el servidor **no se guarda el token**, solo su hash SHA-256, en `/etc/api-rest.env`. Si alguien lee ese fichero, no obtiene el token.
- La API calcula el hash del token que recibe y lo compara con el guardado usando `crypto.timingSafeEqual`. Así la comparación tarda lo mismo acierte o falle, y no da pistas por el tiempo de respuesta.
- La comprobación es un middleware que se aplica a todos los métodos de escritura. Por eso una ruta nueva queda protegida sin hacer nada más.
- La app de escritorio lee el token de la variable de entorno de Windows `API_TOKEN`. No está escrito en el código.

| Código | Cuándo |
|---|---|
| **401** | No se manda token |
| **403** | Se manda un token, pero no es el correcto |
| **503** | El servidor no tiene `API_TOKEN_HASH` configurado |

Para generar el hash de un token nuevo:

```bash
printf %s "EL_TOKEN" | sha256sum
```

---

## 3. Rutas

En la columna "Errores" no se repiten el 401, 403 y 503 del token, porque valen para todas las escrituras. En cualquier ruta, si algo falla al leer o guardar, la respuesta es **500**.

### General

| Método | Ruta | Respuesta correcta | Errores |
|---|---|---|---|
| GET | `/health` | 200 `{ status, uptime, timestamp }` | — |

### Clientes

| Método | Ruta | Respuesta correcta | Errores |
|---|---|---|---|
| GET | `/clientes` | 200, lista | — |
| GET | `/clientes/{id}` | 200 | 404 no existe |
| POST | `/clientes` | 201, el cliente creado | 400 faltan `nombre`, `contacto`, `correo` o `telefono` · 409 ya hay un cliente con ese correo |
| PUT | `/clientes/{id}` | 200, el cliente modificado | 400 cuerpo vacío · 404 no existe |
| DELETE | `/clientes/{id}` | 204 | 404 no existe · **409 tiene oportunidades o presupuestos** |

### Oportunidades

Etapas válidas: `Nueva`, `En proceso`, `Completada` y `Perdida`.

| Método | Ruta | Respuesta correcta | Errores |
|---|---|---|---|
| GET | `/oportunidades` | 200, lista | — |
| GET | `/oportunidades/{id}` | 200 | 404 no existe |
| POST | `/oportunidades` | 201 | 400 faltan `asunto` o `idCliente`, la etapa no es válida, o es `Perdida` sin `motivoPerdida` · 404 el cliente no existe · 409 el cliente ya tiene una oportunidad con ese asunto |
| PUT | `/oportunidades/{id}` | 200, la oportunidad modificada | 400 etapa no válida, `Perdida` sin motivo o asunto vacío · 404 no existe la oportunidad o el cliente · 409 asunto repetido para ese cliente · 409 se intenta cambiar el cliente y la oportunidad ya tiene presupuesto |
| PUT | `/oportunidades/{id}/etapa` | 200 | 400 etapa no válida o `Perdida` sin motivo · 404 no existe · **409 ya está en esa etapa** |
| DELETE | `/oportunidades/{id}` | 204 | 404 no existe · **409 tiene presupuestos** |
| GET | `/oportunidades/{id}/actuaciones` | 200, lista de llamadas, reuniones y notas, de la más nueva a la más vieja | 404 no existe |
| POST | `/oportunidades/{id}/actuaciones` | 201 | 400 `tipo` no es `Llamada`, `Reunión` ni `Nota`, o falta `descripcion` |

En el `PUT /oportunidades/{id}` se pueden mandar estos campos: `asunto`, `idCliente`, `idResponsable`, `etapa`, `fechaIngresoEstimada`, `fechaCierreEstimada` y `motivoPerdida`. Los campos que no se mandan se quedan como estaban. El `id` nunca se cambia.

Ejemplo de cambio de etapa:

```http
PUT /oportunidades/5/etapa
Authorization: Bearer <token>
Content-Type: application/json

{ "etapa": "Perdida", "motivoPerdida": "Precio demasiado alto" }
```

### Presupuestos

Estados válidos: `Borrador`, `Enviado`, `Aceptado`, `Rechazado` y `Cancelado`.

| Método | Ruta | Respuesta correcta | Errores |
|---|---|---|---|
| GET | `/presupuestos` | 200, lista | — |
| GET | `/presupuestos/{id}` | 200 | 404 no existe |
| POST | `/presupuestos` | 201 | 400 faltan `idCliente` o `fecha`, estado no válido, o alguna cantidad es ≤ 0 · 404 no existe el cliente, la oportunidad o un producto · 409 la oportunidad es de otro cliente, ya está cerrada o ya tiene presupuesto |
| DELETE | `/presupuestos/{id}` | 204, también borra sus líneas | 404 no existe |

### Líneas de venta y productos (solo consulta)

| Método | Ruta | Respuesta correcta | Errores |
|---|---|---|---|
| GET | `/lineaventa` | 200. Con `?idPresupuesto=N` devuelve solo las líneas de ese presupuesto | — |
| GET | `/lineaventa/{id}` | 200 | 404 no existe |
| GET | `/productos` | 200 | — |
| GET | `/productos/{id}` | 200 | 404 no existe |

El enunciado dice que el catálogo de productos no tiene altas ni modificaciones, por eso no hay POST ni PUT de productos.

---

## 4. Reglas de negocio

- **El id lo pone siempre el servidor:** el mayor que haya, más uno. Si el cliente manda un `id`, se ignora.
- **Cambiar la etapa de una oportunidad cambia sus presupuestos abiertos** (los que están en `Borrador` o `Enviado`):
  - Si la oportunidad pasa a `Completada`, esos presupuestos pasan a `Aceptado`.
  - Si pasa a `Perdida`, pasan a `Rechazado`.
- **Crear un presupuesto para una oportunidad `Nueva`** la pasa a `En proceso`.
- **Una oportunidad solo puede tener un presupuesto activo.** Para hacer otro, el anterior tiene que estar `Cancelado`.
- **El precio de cada línea sale siempre del catálogo.** No se acepta el que mande el cliente. El IVA es 21 si no se indica otro.
- **No se borra nada que tenga datos colgando** (409). Primero hay que borrar lo que depende de ello: el presupuesto antes que la oportunidad, y la oportunidad antes que el cliente. Así nunca hay un presupuesto apuntando a una oportunidad o un cliente que ya no existe. La excepción son las líneas de un presupuesto: se borran junto con él, porque no tienen sentido solas.

---

## 5. Cómo se evita dejar los datos a medias

Hay operaciones que tocan varios ficheros a la vez. Por ejemplo, el cambio de etapa guarda `oportunidades.json` y `presupuestos.json`, y crear un presupuesto guarda `presupuestos.json`, `lineaventa.json` y, a veces, `oportunidades.json`.

Si se escribieran uno detrás de otro con `writeFileSync` directamente sobre los ficheros buenos, podrían pasar dos cosas:

1. **Que el disco se llene o falle a mitad de escribir un fichero.** Ese `.json` se queda cortado, ya no es JSON válido y la API no arranca la próxima vez.
2. **Que falle la escritura del segundo fichero.** El primero ya está cambiado y el segundo no. Por ejemplo, la oportunidad queda como `Perdida` pero su presupuesto sigue `Enviado`.

Para evitarlo, todas las operaciones que guardan usan la función `guardarJson`, que trabaja en dos fases:

```js
function guardarJson(...ficheros) {
    // Fase 1: se escriben TODOS en ficheros temporales (.tmp). Los buenos no se tocan
    for (const [ruta, datos] of ficheros) {
        fs.writeFileSync(ruta + '.tmp', JSON.stringify(datos, null, 4));
    }
    // Fase 2: solo si la fase 1 ha ido bien, se renombra cada .tmp encima del bueno
    for (const [ruta] of ficheros) {
        fs.renameSync(ruta + '.tmp', ruta);
    }
}
```

- Si falla algo en la **fase 1**, salta una excepción antes de llegar a los renombrados. Los `.json` buenos siguen exactamente como estaban y la API responde 500.
- El **renombrado** dentro del mismo disco es atómico: el fichero queda o entero el viejo o entero el nuevo, nunca a medias. Además, no escribe datos, solo cambia a qué fichero apunta el nombre. Por eso es casi imposible que falle una vez que la fase 1 ha ido bien.
- Las comprobaciones (404, 409, 400) se hacen **antes** de cambiar nada. Si una petición no es válida, no se toca ningún fichero.

**Límites que conocemos:**
- Si el servidor se apagara justo entre dos renombrados, un fichero quedaría actualizado y el otro no. Es un instante muy corto. Para tener una garantía total haría falta una base de datos con transacciones.
- Los datos están cargados en memoria. Si falla el guardado, la memoria ya tiene el cambio y el disco no. Al reiniciar el servicio (`systemctl restart api-rest`, o el watchdog si se cuelga), la API vuelve a cargar los `.json` del disco, que están bien.

---

## 6. Probar la API con curl

```bash
# Comprobar que está viva
curl http://192.168.97.62:2080/health

# Consultar
curl http://192.168.97.62:2080/oportunidades/5

# Escribir (con token)
curl -X PUT http://192.168.97.62:2080/oportunidades/5/etapa \
     -H "Authorization: Bearer $API_TOKEN" -H "Content-Type: application/json" \
     -d '{"etapa":"En proceso"}'

# Ver los códigos de error
curl -i -X DELETE http://192.168.97.62:2080/clientes/1                                     # 401, sin token
curl -i -X DELETE http://192.168.97.62:2080/clientes/1 -H "Authorization: Bearer $API_TOKEN"  # 409 si tiene oportunidades
```

Cada petición queda registrada en el log del servicio (método, ruta y código de respuesta):

```bash
journalctl -u api-rest -f
```

---

## 7. Pendiente

- `POST /oportunidades/{id}/actuaciones` no responde cuando la oportunidad no existe: la petición se queda esperando. Debería devolver 404.
- `PUT /clientes/{id}` no comprueba si el correo nuevo ya lo tiene otro cliente. El `POST` sí lo comprueba (409).
