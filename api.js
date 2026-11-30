// --- Librerias ---
const express = require('express');
const pc = require('picocolors');
const http = require('http');
const path = require('path');
const fs = require('node:fs');

// --- Configuración server ---
const app = express();
const port = 2080;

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

// --- Hello World ---
app.get('/', (req, res) => {
    res.send('<h1>Hellow World!</h1>');
});

app.listen(port, () => {
    console.log(pc.yellow(pc.bold(`Escuchando en el puerto -> ${port}`)));
});