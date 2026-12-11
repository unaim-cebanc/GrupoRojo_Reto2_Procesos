// --- Librerias ---
const express = require('express');
const pc = require('picocolors');
const http = require('http');
const path = require('path');
const fs = require('node:fs');

// --- Configuración server ---
const app = express();
const port = 2080;
app.use(express.json());

// --- Jsons ---
const clientesPath = path.join(__dirname, 'data', 'clientes.json');
const clientes = require(clientesPath);

// --- Middleware ---
app.use((req, res, next) => {
    res.on('finish', () => {
        const url = pc.gray(pc.bold(req.url));
        const metodo = pc.magenta(pc.bold(req.method));
        
        const status = res.statusCode;
        const statusMsg = http.STATUS_CODES[status];
        const statusColor = status < 400 ? pc.green(pc.bold(`${status} ${statusMsg}`)) : pc.red(pc.bold(`${status} ${statusMsg}`));
        
        console.log(`[${metodo}] ${url} --> ${statusColor}`);
    });
    next();
});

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
    const id = Number(req.params.id);
    const cliente = clientes.find(c => c.id === id);
    
    if (!cliente) {
        res.json({ error: 'Cliente no encontrado' });
        return;
    }
    res.json(cliente);
});
app.post('/clientes', (req, res) => {
    try {
        const body = req.body;
        if (!body) {
            return res.status(400).json({ error: 'Cuerpo de la petición invalido' });
        }
        const id = clientes.length ? clientes[clientes.length - 1].id + 1 : 1;
        const cliente = {
            id,
            nombre: body.nombre,
            contacto: body.contacto,
            correo: body.correo,
            telefono: body.telefono,
            direccion: {
                calle: body.direccion?.calle,
                codigo_postal: body.direccion?.codigo_postal,
                ciudad_provincia: body.direccion?.ciudad_provincia
            }
        };
        
        clientes.push(cliente);
        fs.writeFileSync(clientesPath, JSON.stringify(clientes, null, 4));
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
        
        const id = Number(req.params.id);
        const index = clientes.findIndex(c => c.id === id);
        if (index === -1) {
            return res.status(404).json({ error: 'Cliente no encontrado' });
        }
        
        clientes[index] = {
            id: id,
            nombre: body.nombre || clientes[index].nombre,
            contacto: body.contacto || clientes[index].contacto,
            correo: body.correo || clientes[index].correo,
            telefono: body.telefono || clientes[index].telefono,
            direccion: {
                calle: body.direccion?.calle || clientes[index].direccion.calle,
                codigo_postal: body.direccion?.codigo_postal || clientes[index].direccion.codigo_postal,
                ciudad_provincia: body.direccion?.ciudad_provincia || clientes[index].direccion.ciudad_provincia
            }
        };
        fs.writeFileSync(clientesPath, JSON.stringify(clientes, null, 4));
        res.status(200).json(clientes[index]);
    } catch (err) {
        console.error('Error al modificar:', err);
        res.status(500).json({ error: 'No se ha podido modificar' });
    }
});

// --- Listen Servidor ---
app.listen(port, () => {
    console.log(pc.yellow(pc.bold(`Escuchando en el puerto -> ${port}`)));
});
