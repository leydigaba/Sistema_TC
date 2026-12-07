'use strict';
/**
 * Punto de entrada para Vercel (funciones sin servidor).
 * Exporta la app de Express ya creada, sin app.listen() ni temporizadores:
 * Vercel atiende cada petición con esta app. En un servidor normal se usa
 * src/server.js (npm start), que sí escucha un puerto y corre el mantenimiento.
 */
const { createApp } = require('./src/app');

module.exports = createApp();
