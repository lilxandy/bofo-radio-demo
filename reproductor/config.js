// Configuración de Bofo Radio — SOLO se edita este archivo al tener servidor.
// Mientras streamUrl esté vacío, la página muestra "Pronto al aire" y no
// finge que suena. Al montar AzuraCast, poner aquí las URLs reales, ej.:
//   streamUrl: "https://radio.tudominio.com/listen/bofo-radio/radio.mp3",
//   nowPlayingApiUrl: "https://radio.tudominio.com/api/nowplaying/bofo-radio",
window.BOFO_CONFIG = {
  stationName: "Bofo Radio",
  tagline: "Tu radio en línea",
  scheduleText: "Escucha al Xandy de 9 de la noche a 12 de la noche",
  streamUrl: "",
  nowPlayingApiUrl: "",
  // Chat de oyentes: vacío = chat de prueba local. Al tener servidor Oracle,
  // poner el WebSocket real, ej.: "wss://radio.tudominio.com/chat"
  chatUrl: "",
  // true solo para revisar el diseño sin servidor (muestra aviso de prueba).
  testMode: false
};
