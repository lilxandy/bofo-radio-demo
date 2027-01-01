// Configuración de la Web DJ propia de Bofo Radio.
// SOLO se edita este archivo cuando exista el servidor en Oracle.
//
// Mientras bridgeUrl esté vacío, la Web DJ trabaja en MODO DEMO
// honesto: todo el mezclador suena de verdad en ESTE aparato
// (tornamesas, efectos, sampler, micrófono, grabación), pero
// SALIR AL AIRE avisa que falta el servidor y NO transmite nada.
//
// Al montar el puente en Oracle, ejemplo:
//   bridgeUrl: "wss://radio.tudominio.com/webdj",
// El puente recibe el audio por WebSocket (con usuario/contraseña
// de locutor) y lo entrega a AzuraCast como DJ en vivo.
// HTTPS/WSS es obligatorio: sin conexión segura el navegador
// no da permiso de micrófono. Ver README.md.
window.BOFO_WEBDJ = {
  bridgeUrl: "",
  djUser: "",
  programa: { inicio: "21:00", fin: "24:00", nombre: "Escucha al Xandy de 9 de la noche a 12 de la noche" }
};
