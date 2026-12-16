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

La API crea sola un sexto fichero, `data/contadores.json`, la primera vez que se da de alta algo. Ahí guarda el último id que ha dado de cada recurso (ver apartado 4).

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
| POST | `/oportunidades` | 201 | 400 faltan `asunto` o `idCliente`, la etapa no es válida, es `Perdida` sin `motivoPerdida`, o el `ingresoPrevisto` no es un número ≥ 0 · 404 el cliente no existe · 409 el cliente ya tiene una oportunidad con ese asunto |
| PUT | `/oportunidades/{id}` | 200, la oportunidad modificada | 400 etapa no válida, `Perdida` sin motivo, asunto vacío o `ingresoPrevisto` no válido · 404 no existe la oportunidad o el cliente · 409 asunto repetido para ese cliente · 409 se intenta cambiar el cliente y la oportunidad ya tiene presupuesto |
| PUT | `/oportunidades/{id}/etapa` | 200 | 400 etapa no válida o `Perdida` sin motivo · 404 no existe · **409 ya está en esa etapa** |
| DELETE | `/oportunidades/{id}` | 204 | 404 no existe · **409 tiene presupuestos** |
| GET | `/oportunidades/{id}/actuaciones` | 200, lista de llamadas, reuniones y notas, de la más nueva a la más vieja | 404 no existe |
| POST | `/oportunidades/{id}/actuaciones` | 201 | 400 `tipo` no es `Llamada`, `Reunión` ni `Nota`, o falta `descripcion` |

En el `PUT /oportunidades/{id}` se pueden mandar estos campos: `asunto`, `idCliente`, `idResponsable`, `etapa`, `ingresoPrevisto`, `fechaIngresoEstimada`, `fechaCierreEstimada` y `motivoPerdida`. Los campos que no se mandan se quedan como estaban. El `id` nunca se cambia.

`ingresoPrevisto` es el dinero que se espera ganar con la oportunidad, en euros. Es opcional: si no se manda o se manda vacío queda `null`. Si se manda, tiene que ser un número mayor o igual que 0 y se guarda redondeado a céntimos. Es el importe que suma el informe de oportunidades. Las oportunidades antiguas que no lo tienen se tratan como `null`.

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

- **El id lo pone siempre el servidor y no se repite nunca.** Si el cliente manda un `id`, se ignora. Ver más abajo qué pasa con los ids al borrar.
- **Ganar una oportunidad no confirma su presupuesto.** Pasar la oportunidad a `Completada` no toca sus presupuestos. Igual que en Odoo, ganar la oportunidad y confirmar el presupuesto (convertirlo en pedido) son dos acciones distintas.
- **Perder una oportunidad cancela sus presupuestos abiertos.** Si pasa a `Perdida`, sus presupuestos en `Borrador` o `Enviado` pasan a `Cancelado`. No se borran: se conservan y se ven como cancelados. Si después la oportunidad se recupera (se cambia a otra etapa), se le puede hacer un presupuesto nuevo, porque el cancelado ya no cuenta.
- **Crear un presupuesto para una oportunidad `Nueva`** la pasa a `En proceso`.
- **Una oportunidad solo puede tener un presupuesto activo.** Para hacer otro, el anterior tiene que estar `Cancelado`.
- **El precio de cada línea sale siempre del catálogo.** No se acepta el que mande el cliente. El IVA es 21 si no se indica otro.
- **No se borra nada que tenga datos colgando** (409). Primero hay que borrar lo que depende de ello: el presupuesto antes que la oportunidad, y la oportunidad antes que el cliente. Así nunca hay un presupuesto apuntando a una oportunidad o un cliente que ya no existe. Las dependencias se comprueban con `some()` / `filter()` sobre las listas. La excepción son las líneas de un presupuesto: se borran junto con él, porque no tienen sentido solas.

### Qué pasa con los ids al borrar

Si el id nuevo fuera simplemente "el mayor que hay + 1", al borrar el último registro su id se volvería a usar:

```
clientes: 1, 2, 3   →  DELETE /clientes/3  →  clientes: 1, 2
POST /clientes      →  el mayor es 2, así que el nuevo sería el 3 otra vez
```

Eso es un problema: cualquier cosa que guardara el 3 (un log, un informe exportado, otra pantalla abierta) pasaría a apuntar a un cliente distinto sin que nadie se entere.

Para evitarlo, la API guarda en `data/contadores.json` el último id que ha dado de cada recurso:

```json
{ "clientes": 3, "oportunidades": 6, "presupuestos": 5, "lineaventa": 12 }
```

`siguienteId(recurso, lista)` coge el mayor entre ese contador y el mayor id de la lista, le suma uno y actualiza el contador. Así, después de borrar el 3 el siguiente cliente es el **4**. El contador se guarda con `guardarJson` en la misma operación que el alta: si el alta falla, el contador tampoco cambia en disco.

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

## 6. Detalles técnicos

### Por qué los middleware van antes de las rutas

Express pasa cada petición por los `app.use(...)` y las rutas **en el orden en que se registran**. La primera ruta que responde termina la petición y lo que esté registrado después ya no se ejecuta. Por eso, en `api.js`, el orden es:

1. `express.json()`: convierte el cuerpo de la petición en `req.body`. Si fuera después de las rutas, en los POST y PUT `req.body` llegaría vacío.
2. **El logger:** se apunta a `res.on('finish')`, que salta cuando la respuesta ya se ha enviado. Por eso puede mostrar el código final (200, 404, 409...) en verde (2xx/3xx) o en rojo (4xx/5xx). No cambia la respuesta, solo la escribe en consola. Si estuviera después de las rutas, no vería las peticiones que ya ha contestado una ruta.
3. **El token:** tiene que ir antes para cortar con 401/403 las escrituras sin permiso **antes** de que lleguen a la ruta y cambien algo.

### `require()` frente a `fs.readFileSync`

Los cinco `.json` se cargan al arrancar con `require()`. Eso vale porque se leen una sola vez y después la API trabaja con las listas en memoria y las guarda con `guardarJson`.

Pero `require()` tiene una trampa: **guarda en caché lo que lee**. Si se hiciera `require('./data/clientes.json')` otra vez más tarde, no leería el disco, sino que devolvería lo mismo que la primera vez, aunque el fichero haya cambiado. Además, si el fichero no existe, `require()` lanza un error.

Por eso `contadores.json` se lee con `fs.readFileSync` + `JSON.parse`: puede no existir todavía (se crea con el primer alta) y siempre se lee lo que hay de verdad en el disco. Si en algún momento hubiera que releer los datos sin reiniciar la API, habría que hacerlo con `fs.readFileSync`, no con `require()`.

---

## 7. Probar la API con curl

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

## 8. Pendiente

- `POST /oportunidades/{id}/actuaciones` no responde cuando la oportunidad no existe: la petición se queda esperando. Debería devolver 404.
- `PUT /clientes/{id}` no comprueba si el correo nuevo ya lo tiene otro cliente. El `POST` sí lo comprueba (409).
