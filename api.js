// --- Librerias ---
const express = require('express');
const pc      = require('picocolors');
const http    = require('http');
const path    = require('path');
const fs      = require('node:fs');
const crypto  = require('node:crypto');

// --- Configuración server ---
const app  = express();
const port = process.env.API_PORT || 2080;
const host = process.env.API_HOST; // sin definir escucha en todas las interfaces
app.use(express.json());

// --- Jsons ---
const clientesPath      = path.join(__dirname, 'data', 'clientes.json');
const lineaventaPath   = path.join(__dirname, 'data', 'lineaventa.json');
const oportunidadesPath = path.join(__dirname, 'data', 'oportunidades.json');
const presupuestosPath  = path.join(__dirname, 'data', 'presupuestos.json');
const productosPath     = path.join(__dirname, 'data', 'productos.json');

const clientes      = require(clientesPath);
const lineaventa   = require(lineaventaPath);
const oportunidades = require(oportunidadesPath);
const presupuestos  = require(presupuestosPath);
const productos     = require(productosPath);

// Ultimo id dado de cada recurso (ver siguienteId). Se lee con fs.readFileSync y no con require()
// porque la primera vez todavia no existe (se crea en el primer alta) y porque require() guarda
// el fichero en cache: si se volviera a pedir, devolveria lo del arranque y no lo que hay en disco
const contadoresPath = path.join(__dirname, 'data', 'contadores.json');
const contadores     = fs.existsSync(contadoresPath)
    ? JSON.parse(fs.readFileSync(contadoresPath, 'utf-8'))
    : {};

// --- Valores permitidos ---
const ETAPAS              = ['Nueva', 'En proceso', 'Completada', 'Perdida'];
const ESTADOS_PRESUPUESTO = ['Borrador', 'Enviado', 'Aceptado', 'Rechazado', 'Cancelado'];
const TIPOS = {
    Llamada: 'llamadas',
    Reunión: 'reuniones',
    Nota: 'notas'
};

// --- Middleware ---
app.use((req, res, next) => {
    res.on('finish', () => {
        const url    = pc.gray(pc.bold(req.url));
        const metodo = pc.magenta(pc.bold(req.method));

        const status      = res.statusCode;
        const statusMsg   = http.STATUS_CODES[status];
        const statusColor = status < 400 ? pc.green(pc.bold(`${status} ${statusMsg}`)) : pc.red(pc.bold(`${status} ${statusMsg}`));

        console.log(`[${metodo}] ${url} --> ${statusColor}`);
    });
    next();
});

// --- Token para las rutas de escritura (POST, PUT, PATCH, DELETE) ---
// En /etc/api-rest.env (EnvironmentFile del servicio) solo se guarda el hash SHA-256 del token,
// asi el token no esta en texto plano ni en el codigo
const API_TOKEN_HASH    = process.env.API_TOKEN_HASH;
const METODOS_ESCRITURA = ['POST', 'PUT', 'PATCH', 'DELETE'];

// 401 si no llega token, 403 si llega pero no es el bueno, 503 si el servidor no tiene token configurado
function verificarToken(req, res, next) {
    if (!API_TOKEN_HASH) {
        return res.status(503).json({ error: 'Servidor sin token configurado' });
    }

    const cabecera = req.get('Authorization') || '';
    const token    = cabecera.startsWith('Bearer ') ? cabecera.slice(7).trim() : '';
    if (!token) {
        return res.status(401).json({ error: 'Falta el token (Authorization: Bearer <token>)' });
    }

    // Se compara el hash del token recibido con el guardado, con timingSafeEqual para no dar pistas por el tiempo
    const hash     = crypto.createHash('sha256').update(token).digest();
    const esperado = Buffer.from(API_TOKEN_HASH, 'hex');
    if (hash.length !== esperado.length || !crypto.timingSafeEqual(hash, esperado)) {
        return res.status(403).json({ error: 'Token no valido' });
    }
    next();
}

// Se aplica a todos los metodos de escritura, tambien a las rutas que se añadan despues
app.use((req, res, next) => {
    if (!METODOS_ESCRITURA.includes(req.method)) {
        return next();
    }
    verificarToken(req, res, next);
});

// El id lo pone siempre el servidor y nunca se repite, aunque se borre el ultimo registro.
// Si solo se mirara el mayor id de la lista, al borrar el ultimo su id se volveria a dar en el
// siguiente alta, y lo que apuntara al registro borrado pasaria a apuntar al nuevo.
// Por eso en contadores.json se guarda el ultimo id dado de cada recurso, y se guarda en la misma
// operacion que el alta
function siguienteId(recurso, lista) {
    const mayor = lista.reduce((max, elem) => Math.max(max, elem.id), 0);
    contadores[recurso] = Math.max(contadores[recurso] || 0, mayor) + 1;
    return contadores[recurso];
}

// Guarda uno o varios .json en la misma operacion. Primero se escriben todos en ficheros temporales
// y solo si han salido todos bien se renombran encima de los buenos. Si falla una escritura,
// los .json originales quedan intactos y no se queda un fichero cambiado y el otro no
function guardarJson(...ficheros) {
    for (const [ruta, datos] of ficheros) {
        fs.writeFileSync(ruta + '.tmp', JSON.stringify(datos, null, 4));
    }
    for (const [ruta] of ficheros) {
        fs.renameSync(ruta + '.tmp', ruta);
    }
}

// El ingreso previsto de una oportunidad (en euros) es opcional: si no viene o viene vacio se guarda null.
// Si viene, tiene que ser un numero mayor o igual que 0. Se redondea a dos decimales (centimos)
function leerIngreso(valor) {
    if (valor === undefined || valor === null || valor === '') {
        return { valor: null };
    }
    const numero = Number(valor);
    if (!Number.isFinite(numero) || numero < 0) {
        return { error: 'El ingreso previsto tiene que ser un numero mayor o igual que 0' };
    }
    return { valor: Math.round(numero * 100) / 100 };
}

// Cambia la etapa de una oportunidad. Recurso relacionado: si se pierde, sus presupuestos abiertos
// (Borrador o Enviado) pasan a Cancelado. Se conservan y quedan marcados como cancelados, y si la
// oportunidad se recupera se le puede hacer un presupuesto nuevo.
// Ganarla (Completada) no toca los presupuestos: como en Odoo, ganar la oportunidad y confirmar
// el presupuesto son acciones distintas.
// Devuelve true si ha tocado algun presupuesto, para saber si hay que guardar ese fichero tambien
function aplicarEtapa(oportunidad, etapa, motivoPerdida) {
    oportunidad.etapa         = etapa;
    oportunidad.motivoPerdida = etapa === 'Perdida' ? motivoPerdida : null;

    if (etapa !== 'Perdida') {
        return false;
    }

    let cambiados = false;
    for (const p of presupuestos) {
        if (p.idOportunidad === oportunidad.id && (p.estado === 'Borrador' || p.estado === 'Enviado')) {
            p.estado  = 'Cancelado';
            cambiados = true;
        }
    }
    return cambiados;
}


// --- Health Servidor ---
app.get('/health', (req, res) => {
    res.status(200).json({
        status: 'ok',
        uptime: process.uptime(),
        timestamp: new Date().toISOString(),
    });
});

// --- Clientes ---
app.get('/clientes', (req, res) => {
    res.json(clientes);
});
app.get('/clientes/:id', (req, res) => {
    const id      = Number(req.params.id);
    const cliente = clientes.find(c => c.id === id);

    if (!cliente) {
        return res.status(404).json({ error: 'Cliente no encontrado' });
    }
    res.json(cliente);
});
app.post('/clientes', (req, res) => {
    try {
        const body = req.body;
        if (!body || !body.nombre || !body.contacto || !body.correo || !body.telefono) {
            return res.status(400).json({ error: 'Faltan datos del cliente (nombre, contacto, correo, telefono)' });
        }

        // No puede haber dos clientes con el mismo correo
        const correo = String(body.correo).trim().toLowerCase();
        if (clientes.some(c => String(c.correo || '').trim().toLowerCase() === correo)) {
            return res.status(409).json({ error: 'Ya existe un cliente con ese correo' });
        }

        const cliente = {
            id:       siguienteId('clientes', clientes),
            nombre:   body.nombre,
            contacto: body.contacto,
            correo:   body.correo,
            telefono: body.telefono,
            direccion: {
                calle:            body.direccion?.calle,
                codigo_postal:    body.direccion?.codigo_postal,
                ciudad_provincia: body.direccion?.ciudad_provincia
            }
        };

        clientes.push(cliente);
        guardarJson([clientesPath, clientes], [contadoresPath, contadores]);
        res.status(201).json(cliente);
    } catch (err) {
        console.error('Error al insertar:', err);
        res.status(500).json({ error: 'No se ha podido insertar' });
    }
});
app.put('/clientes/:id', (req, res) => {
    try {
        const body = req.body;
        if (!body) {
            return res.status(400).json({ error: 'Cuerpo de la peticion invalido' });
        }

        const id    = Number(req.params.id);
        const index = clientes.findIndex(c => c.id === id);
        if (index === -1) {
            return res.status(404).json({ error: 'Cliente no encontrado' });
        }

        // Igual que en el alta: el correo nuevo no puede tenerlo otro cliente
        if (body.correo) {
            const correo = String(body.correo).trim().toLowerCase();
            if (clientes.some(c => c.id !== id && String(c.correo || '').trim().toLowerCase() === correo)) {
                return res.status(409).json({ error: 'Ya existe otro cliente con ese correo' });
            }
        }

        clientes[index] = {
            id:       id,
            nombre:   body.nombre   || clientes[index].nombre,
            contacto: body.contacto || clientes[index].contacto,
            correo:   body.correo   || clientes[index].correo,
            telefono: body.telefono || clientes[index].telefono,
            direccion: {
                calle:            body.direccion?.calle            || clientes[index].direccion.calle,
                codigo_postal:    body.direccion?.codigo_postal    || clientes[index].direccion.codigo_postal,
                ciudad_provincia: body.direccion?.ciudad_provincia || clientes[index].direccion.ciudad_provincia
            }
        };

        guardarJson([clientesPath, clientes]);
        res.status(200).json(clientes[index]);
    } catch (err) {
        console.error('Error al modificar:', err);
        res.status(500).json({ error: 'No se ha podido modificar' });
    }
});
// Un cliente solo se puede borrar si no tiene oportunidades ni presupuestos,
// si no se quedarian apuntando a un cliente que ya no existe
app.delete('/clientes/:id', (req, res) => {
    try {
        const id    = Number(req.params.id);
        const index = clientes.findIndex(c => c.id === id);
        if (index === -1) {
            return res.status(404).json({ error: 'Cliente no encontrado' });
        }

        // some() para saber si tiene dependencias; las cuentas solo hacen falta para el mensaje
        const tieneOportunidades = oportunidades.some(op => op.idCliente === id);
        const tienePresupuestos  = presupuestos.some(p => p.idCliente === id);
        if (tieneOportunidades || tienePresupuestos) {
            const numOportunidades = oportunidades.filter(op => op.idCliente === id).length;
            const numPresupuestos  = presupuestos.filter(p => p.idCliente === id).length;
            return res.status(409).json({
                error: `No se puede borrar el cliente: tiene ${numOportunidades} oportunidad(es) y ${numPresupuestos} presupuesto(s)`
            });
        }

        clientes.splice(index, 1);
        guardarJson([clientesPath, clientes]);
        res.status(204).end();
    } catch (err) {
        console.error('Error al eliminar:', err);
        res.status(500).json({ error: 'No se ha podido eliminar' });
    }
});

// --- Linea Venta ---
app.get('/lineaventa', (req, res) => {
    // /lineaventa?idPresupuesto=1 devuelve solo las lineas de ese presupuesto
    if (req.query.idPresupuesto) {
        const idPresupuesto = Number(req.query.idPresupuesto);
        return res.json(lineaventa.filter(l => l.idPresupuesto === idPresupuesto));
    }
    res.json(lineaventa);
});
app.get('/lineaventa/:id', (req, res) => {
    const id = Number(req.params.id);
    const lv = lineaventa.find(l => l.id === id);

    if (!lv) {
        return res.status(404).json({ error: 'Linea de venta no encontrada'});
    }
    res.json(lv);
});

// --- Oportunidades ---
app.get('/oportunidades', (req, res) => {
    res.json(oportunidades);
});
app.get('/oportunidades/:id', (req, res) => {
    const id          = Number(req.params.id);
    const oportunidad = oportunidades.find(op => op.id === id);

    if (!oportunidad) {
        return res.status(404).json({ error: 'Oportunidad no encontrada' });
    }
    res.json(oportunidad);
});
app.post('/oportunidades', (req, res) => {
    try {
        const body = req.body;
        if (!body || !body.asunto || !body.idCliente) {
            return res.status(400).json({ error: 'Faltan datos de la oportunidad (asunto, idCliente)' });
        }

        const etapa = body.etapa || 'Nueva';
        if (!ETAPAS.includes(etapa)) {
            return res.status(400).json({ error: `Etapa no valida, tiene que ser una de estas: ${ETAPAS.join(', ')}` });
        }
        if (etapa === 'Perdida' && !body.motivoPerdida) {
            return res.status(400).json({ error: 'Una oportunidad perdida necesita el motivo de perdida' });
        }

        const ingreso = leerIngreso(body.ingresoPrevisto);
        if (ingreso.error) {
            return res.status(400).json({ error: ingreso.error });
        }

        const idCliente = Number(body.idCliente);
        if (!clientes.some(c => c.id === idCliente)) {
            return res.status(404).json({ error: 'Cliente no encontrado' });
        }

        // Un cliente no puede tener dos oportunidades con el mismo asunto
        const asunto = String(body.asunto).trim();
        if (oportunidades.some(op => op.idCliente === idCliente &&
                                     String(op.asunto || '').trim().toLowerCase() === asunto.toLowerCase())) {
            return res.status(409).json({ error: 'El cliente ya tiene una oportunidad con ese asunto' });
        }

        const oportunidad = {
            id:                   siguienteId('oportunidades', oportunidades),
            asunto:               asunto,
            idCliente:            idCliente,
            idResponsable:        body.idResponsable ?? null,
            etapa:                etapa,
            ingresoPrevisto:      ingreso.valor,
            fechaIngresoEstimada: body.fechaIngresoEstimada || null,
            fechaCierreEstimada:  body.fechaCierreEstimada  || null,
            motivoPerdida:        etapa === 'Perdida' ? body.motivoPerdida : null
        };

        oportunidades.push(oportunidad);
        guardarJson([oportunidadesPath, oportunidades], [contadoresPath, contadores]);
        res.status(201).json(oportunidad);
    } catch (err) {
        console.error('Error al insertar:', err);
        res.status(500).json({ error: 'No se ha podido insertar' });
    }
});
// Modifica los campos permitidos de una oportunidad. El id no se puede cambiar.
// Los campos que no vengan en el cuerpo se quedan como estaban
app.put('/oportunidades/:id', (req, res) => {
    try {
        const body = req.body;
        if (!body || typeof body !== 'object') {
            return res.status(400).json({ error: 'Cuerpo de la peticion invalido' });
        }

        const id          = Number(req.params.id);
        const oportunidad = oportunidades.find(op => op.id === id);
        if (!oportunidad) {
            return res.status(404).json({ error: 'Oportunidad no encontrada' });
        }

        const etapa = body.etapa ?? oportunidad.etapa;
        if (!ETAPAS.includes(etapa)) {
            return res.status(400).json({ error: `Etapa no valida, tiene que ser una de estas: ${ETAPAS.join(', ')}` });
        }
        const motivoPerdida = body.motivoPerdida ?? oportunidad.motivoPerdida;
        if (etapa === 'Perdida' && !motivoPerdida) {
            return res.status(400).json({ error: 'Una oportunidad perdida necesita el motivo de perdida' });
        }

        const asunto = body.asunto !== undefined ? String(body.asunto).trim() : oportunidad.asunto;
        if (!asunto) {
            return res.status(400).json({ error: 'El asunto no puede estar vacio' });
        }

        const ingreso = leerIngreso(body.ingresoPrevisto);
        if (ingreso.error) {
            return res.status(400).json({ error: ingreso.error });
        }

        const idCliente = body.idCliente !== undefined ? Number(body.idCliente) : oportunidad.idCliente;
        if (!clientes.some(c => c.id === idCliente)) {
            return res.status(404).json({ error: 'Cliente no encontrado' });
        }

        // Si ya tiene presupuesto, el presupuesto es de ese cliente y no se puede cambiar
        if (idCliente !== oportunidad.idCliente && presupuestos.some(p => p.idOportunidad === id)) {
            return res.status(409).json({ error: 'La oportunidad ya tiene presupuesto, no se le puede cambiar el cliente' });
        }

        // Igual que en el alta: un cliente no puede tener dos oportunidades con el mismo asunto
        if (oportunidades.some(op => op.id !== id && op.idCliente === idCliente &&
                                     String(op.asunto || '').trim().toLowerCase() === asunto.toLowerCase())) {
            return res.status(409).json({ error: 'El cliente ya tiene una oportunidad con ese asunto' });
        }

        oportunidad.asunto        = asunto;
        oportunidad.idCliente     = idCliente;
        oportunidad.idResponsable = body.idResponsable ?? oportunidad.idResponsable;
        if (body.ingresoPrevisto      !== undefined) oportunidad.ingresoPrevisto      = ingreso.valor;
        if (body.fechaIngresoEstimada !== undefined) oportunidad.fechaIngresoEstimada = body.fechaIngresoEstimada || null;
        if (body.fechaCierreEstimada  !== undefined) oportunidad.fechaCierreEstimada  = body.fechaCierreEstimada  || null;

        const presupuestosCambiados = etapa !== oportunidad.etapa
            ? aplicarEtapa(oportunidad, etapa, motivoPerdida)
            : false;
        if (etapa === 'Perdida') oportunidad.motivoPerdida = motivoPerdida;

        if (presupuestosCambiados) {
            guardarJson([oportunidadesPath, oportunidades], [presupuestosPath, presupuestos]);
        } else {
            guardarJson([oportunidadesPath, oportunidades]);
        }
        res.status(200).json(oportunidad);
    } catch (err) {
        console.error('Error al modificar:', err);
        res.status(500).json({ error: 'No se ha podido modificar' });
    }
});
// Cambio de estado: pasa la oportunidad a otra etapa y actualiza sus presupuestos abiertos
app.put('/oportunidades/:id/etapa', (req, res) => {
    try {
        const body        = req.body || {};
        const id          = Number(req.params.id);
        const oportunidad = oportunidades.find(op => op.id === id);
        if (!oportunidad) {
            return res.status(404).json({ error: 'Oportunidad no encontrada' });
        }

        const etapa = body.etapa;
        if (!ETAPAS.includes(etapa)) {
            return res.status(400).json({ error: `Etapa no valida, tiene que ser una de estas: ${ETAPAS.join(', ')}` });
        }
        if (etapa === oportunidad.etapa) {
            return res.status(409).json({ error: `La oportunidad ya esta en la etapa ${etapa}` });
        }
        if (etapa === 'Perdida' && !body.motivoPerdida) {
            return res.status(400).json({ error: 'Una oportunidad perdida necesita el motivo de perdida' });
        }

        if (aplicarEtapa(oportunidad, etapa, body.motivoPerdida)) {
            guardarJson([oportunidadesPath, oportunidades], [presupuestosPath, presupuestos]);
        } else {
            guardarJson([oportunidadesPath, oportunidades]);
        }
        res.status(200).json(oportunidad);
    } catch (err) {
        console.error('Error al cambiar la etapa:', err);
        res.status(500).json({ error: 'No se ha podido cambiar la etapa' });
    }
});
app.get('/oportunidades/:id/actuaciones', (req, res) => {
    try {
        const id = Number(req.params.id);
        const op = oportunidades.find(o => o.id === id);
        if (!op) return res.status(404).json({ error: 'Oportunidad no encontrada' });
        
        const actuaciones = []
        for (const [tipo, campo] of Object.entries(TIPOS)) {
            for (const a of op[campo] ?? []) {
                actuaciones.push({ tipo, fecha: a.fecha, descripcion: a.descripcion });
            }
        }
        actuaciones.sort((a, b) => b.fecha.localeCompare(a.fecha));
        res.json(actuaciones)
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Error interno' });
    }
});
app.post('/oportunidades/:id/actuaciones', async (req, res) => {
    const id = Number(req.params.id);
    const { tipo, fecha, descripcion } = req.body ?? {};
    
    const campo = TIPOS[tipo];
    if (!campo) {
    return res.status(400).json({ error: 'Tipo no válido. Use Llamada, Reunión o Nota' });
    }
    if (typeof descripcion !== 'string' || descripcion.trim() === '') {
    return res.status(400).json({ error: 'La descripción es obligatoria' });
    }
    const fechaActuacion = fecha ?? new Date().toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fechaActuacion) || isNaN(Date.parse(fechaActuacion))) {
    return res.status(400).json({ error: 'La fecha debe tener el formato AAAA-MM-DD' });
    }
    try {
        const op = oportunidades.find(o => o.id === id);
        if (!op) return res.status(404).json({ error: 'Oportunidad no encontrada' });
        if (!Array.isArray(op[campo])) op[campo] = [];
        // Sin fecha se usa la de hoy: el GET ordena por fecha y no puede haber actuaciones sin ella
        const registro = { fecha: fechaActuacion, descripcion: descripcion.trim() };
        op[campo].push(registro);
        guardarJson([oportunidadesPath, oportunidades]);
        res.status(201).json({ tipo, ...registro });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Error interno' });
    }
});
// Una oportunidad con presupuestos no se puede borrar: primero hay que borrar sus presupuestos
app.delete('/oportunidades/:id', (req, res) => {
    try {
        const id    = Number(req.params.id);
        const index = oportunidades.findIndex(op => op.id === id);
        if (index === -1) {
            return res.status(404).json({ error: 'Oportunidad no encontrada' });
        }

        if (presupuestos.some(p => p.idOportunidad === id)) {
            const numPresupuestos = presupuestos.filter(p => p.idOportunidad === id).length;
            return res.status(409).json({
                error: `No se puede borrar la oportunidad: tiene ${numPresupuestos} presupuesto(s)`
            });
        }

        oportunidades.splice(index, 1);
        guardarJson([oportunidadesPath, oportunidades]);
        res.status(204).end();
    } catch (err) {
        console.error('Error al eliminar:', err);
        res.status(500).json({ error: 'No se ha podido eliminar' });
    }
});

// --- Presupuestos ---
app.get('/presupuestos', (req, res) => {
    res.json(presupuestos);
});
app.get('/presupuestos/:id', (req, res) => {
    const id = Number(req.params.id);
    const pr = presupuestos.find(p => p.id === id);

    if (!pr) {
        return res.status(404).json({error: 'Presupuesto no encontrado' });
    }
    res.json(pr);
});
app.post('/presupuestos', (req, res) => {
    try {
        const body = req.body;
        if (!body || !body.idCliente || !body.fecha) {
            return res.status(400).json({ error: 'Faltan datos del pedido (idCliente, fecha)' });
        }

        const estado = body.estado || 'Borrador';
        if (!ESTADOS_PRESUPUESTO.includes(estado)) {
            return res.status(400).json({ error: `Estado no valido, tiene que ser uno de estos: ${ESTADOS_PRESUPUESTO.join(', ')}` });
        }

        const lineas = Array.isArray(body.lineas) ? body.lineas : [];
        if (lineas.some(l => !(Number(l.cantidad) > 0))) {
            return res.status(400).json({ error: 'Las cantidades de las lineas tienen que ser mayores que 0' });
        }

        const idCliente = Number(body.idCliente);
        if (!clientes.some(c => c.id === idCliente)) {
            return res.status(404).json({ error: 'Cliente no encontrado' });
        }

        // Si viene de una oportunidad: tiene que existir, ser del mismo cliente, seguir abierta
        // y no tener ya un presupuesto (un presupuesto por oportunidad, salvo que el anterior este cancelado)
        let oportunidad = null;
        if (body.idOportunidad) {
            const idOportunidad = Number(body.idOportunidad);
            oportunidad = oportunidades.find(op => op.id === idOportunidad);
            if (!oportunidad) {
                return res.status(404).json({ error: 'Oportunidad no encontrada' });
            }
            if (oportunidad.idCliente !== idCliente) {
                return res.status(409).json({ error: 'La oportunidad es de otro cliente' });
            }
            if (oportunidad.etapa === 'Completada' || oportunidad.etapa === 'Perdida') {
                return res.status(409).json({ error: `La oportunidad esta ${oportunidad.etapa.toLowerCase()}, no se le puede crear presupuesto` });
            }
            if (presupuestos.some(p => p.idOportunidad === idOportunidad && p.estado !== 'Cancelado')) {
                return res.status(409).json({ error: 'La oportunidad ya tiene un presupuesto' });
            }
        }

        // Todos los productos de las lineas tienen que existir en el catalogo
        for (const l of lineas) {
            if (!productos.some(p => p.id === Number(l.idProducto))) {
                return res.status(404).json({ error: `Producto ${l.idProducto} no encontrado` });
            }
        }

        const id = siguienteId('presupuestos', presupuestos);
        const presupuesto = {
            id:            id,
            idCliente:     idCliente,
            idOportunidad: oportunidad ? oportunidad.id : null,
            fecha:         body.fecha,
            estado:        estado,
            fechaValidez:  body.fechaValidez || null
        };

        // Las lineas vienen dentro del pedido y se guardan enlazadas con su id.
        // El precio es siempre el del catalogo (no hay tarifas especiales)
        for (const l of lineas) {
            const producto = productos.find(p => p.id === Number(l.idProducto));
            const cantidad = Number(l.cantidad);
            const iva      = l.iva ?? 21;
            lineaventa.push({
                id:            siguienteId('lineaventa', lineaventa),
                idProducto:    producto.id,
                descripcion:   l.descripcion || producto.nombre,
                cantidad:      cantidad,
                precio:        producto.precio,
                iva:           iva,
                total:         Number((cantidad * producto.precio * (1 + iva / 100)).toFixed(2)),
                idPresupuesto: id
            });
        }

        presupuestos.push(presupuesto);

        // Recurso relacionado: al tener presupuesto, la oportunidad deja de estar en "Nueva".
        // Presupuesto, lineas, oportunidad y contadores se guardan en la misma operacion
        const ficheros = [[presupuestosPath, presupuestos], [lineaventaPath, lineaventa], [contadoresPath, contadores]];
        if (oportunidad && oportunidad.etapa === 'Nueva') {
            oportunidad.etapa = 'En proceso';
            ficheros.push([oportunidadesPath, oportunidades]);
        }
        guardarJson(...ficheros);

        res.status(201).json(presupuesto);
    } catch (err) {
        console.error('Error al insertar:', err);
        res.status(500).json({ error: 'No se ha podido insertar' });
    }
});
// Modifica un presupuesto en Borrador: fechas y lineas. El cliente, la oportunidad y el estado
// no se cambian aqui (el estado solo con /confirmar y /cancelar)
app.put('/presupuestos/:id', (req, res) => {
    try {
        const body        = req.body || {};
        const id          = Number(req.params.id);
        const presupuesto = presupuestos.find(p => p.id === id);
        if (!presupuesto) {
            return res.status(404).json({ error: 'Presupuesto no encontrado' });
        }
        if (presupuesto.estado !== 'Borrador') {
            return res.status(409).json({ error: `Solo se puede modificar un presupuesto en Borrador, este esta ${presupuesto.estado}` });
        }

        // Si no vienen lineas se quedan las que habia
        const lineas = body.lineas;
        if (lineas !== undefined) {
            if (!Array.isArray(lineas) || lineas.length === 0) {
                return res.status(400).json({ error: 'El presupuesto necesita al menos una linea' });
            }
            if (lineas.some(l => !(Number(l.cantidad) > 0))) {
                return res.status(400).json({ error: 'Las cantidades de las lineas tienen que ser mayores que 0' });
            }
            if (lineas.some(l => !(Number(l.iva ?? 21) >= 0))) {
                return res.status(400).json({ error: 'El IVA de las lineas tiene que ser mayor o igual que 0' });
            }
            for (const l of lineas) {
                if (!productos.some(p => p.id === Number(l.idProducto))) {
                    return res.status(404).json({ error: `Producto ${l.idProducto} no encontrado` });
                }
            }
        }

        presupuesto.fecha        = body.fecha        || presupuesto.fecha;
        presupuesto.fechaValidez = body.fechaValidez || presupuesto.fechaValidez;

        const ficheros = [[presupuestosPath, presupuestos]];
        if (lineas !== undefined) {
            const anteriores = lineaventa.filter(l => l.idPresupuesto === id);
            const nuevas = lineas.map(l => {
                const producto = productos.find(p => p.id === Number(l.idProducto));
                const anterior = anteriores.find(a => a.id === Number(l.id) && a.idProducto === producto.id);
                const cantidad = Number(l.cantidad);
                const iva      = Number(l.iva ?? 21);
                // Una linea que ya estaba conserva su precio; una nueva coge el del catalogo
                const precio   = anterior ? anterior.precio : producto.precio;
                return {
                    id:            anterior ? anterior.id : siguienteId('lineaventa', lineaventa),
                    idProducto:    producto.id,
                    descripcion:   l.descripcion || producto.nombre,
                    cantidad:      cantidad,
                    precio:        precio,
                    iva:           iva,
                    total:         Number((cantidad * precio * (1 + iva / 100)).toFixed(2)),
                    idPresupuesto: id
                };
            });
            for (let i = lineaventa.length - 1; i >= 0; i--) {
                if (lineaventa[i].idPresupuesto === id) lineaventa.splice(i, 1);
            }
            lineaventa.push(...nuevas);
            ficheros.push([lineaventaPath, lineaventa], [contadoresPath, contadores]);
        }
        guardarJson(...ficheros);
        res.status(200).json(presupuesto);
    } catch (err) {
        console.error('Error al modificar:', err);
        res.status(500).json({ error: 'No se ha podido modificar' });
    }
});
// Confirmar y cancelar: solo se puede desde un presupuesto abierto (Borrador o Enviado).
// Al confirmarlo pasa a Aceptado, que es lo que la aplicacion muestra como pedido
for (const [accion, estado] of [['confirmar', 'Aceptado'], ['cancelar', 'Cancelado']]) {
    app.post(`/presupuestos/:id/${accion}`, (req, res) => {
        try {
            const id          = Number(req.params.id);
            const presupuesto = presupuestos.find(p => p.id === id);
            if (!presupuesto) {
                return res.status(404).json({ error: 'Presupuesto no encontrado' });
            }
            if (presupuesto.estado !== 'Borrador' && presupuesto.estado !== 'Enviado') {
                return res.status(409).json({ error: `No se puede ${accion}, el presupuesto esta ${presupuesto.estado}` });
            }
            presupuesto.estado = estado;
            guardarJson([presupuestosPath, presupuestos]);
            res.status(200).json(presupuesto);
        } catch (err) {
            console.error(`Error al ${accion}:`, err);
            res.status(500).json({ error: `No se ha podido ${accion}` });
        }
    });
}
app.delete('/presupuestos/:id', (req, res) => {
    try {
        const id    = Number(req.params.id);
        const index = presupuestos.findIndex(p => p.id === id);
        if (index === -1) {
            return res.status(404).json({ error: 'Presupuesto no encontrado' });
        }

        presupuestos.splice(index, 1);
        // Se borran tambien sus lineas para que no queden sueltas
        for (let i = lineaventa.length - 1; i >= 0; i--) {
            if (lineaventa[i].idPresupuesto === id) lineaventa.splice(i, 1);
        }

        guardarJson([presupuestosPath, presupuestos], [lineaventaPath, lineaventa]);
        res.status(204).end();
    } catch (err) {
        console.error('Error al eliminar:', err);
        res.status(500).json({ error: 'No se ha podido eliminar' });
    }
});

// -- Productos ---
app.get('/productos', (req, res) => {
    res.json(productos);
});
app.get('/productos/:id', (req, res) => {
    const id  = Number(req.params.id);
    const pro = productos.find(p => p.id === id);

    if (!pro) {
        return res.status(404).json({error: 'Producto no encontrado' });
    }
    res.json(pro);
});

// --- Listen Servidor ---
app.listen(port, host, () => {
    console.log(pc.yellow(pc.bold(`Escuchando en el puerto -> ${port}`)));
});
