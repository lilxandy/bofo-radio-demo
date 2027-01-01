(function () {
  "use strict";
  var cfg = window.BOFO_CONFIG || {};
  var params = new URLSearchParams(location.search);
  // Overrides solo para pruebas locales: ?stream=URL&api=URL
  var streamUrl = params.get("stream") || cfg.streamUrl || "";
  var apiUrl = params.get("api") || cfg.nowPlayingApiUrl || "";
  var testMode = cfg.testMode || params.get("prueba") === "1";

  var $ = function (id) { return document.getElementById(id); };
  var playBtn = $("playBtn"), playIcon = $("playIcon"), pauseIcon = $("pauseIcon");
  var stateText = $("stateText"), eq = $("eq"), badge = $("liveBadge");
  var audio = new Audio();
  audio.preload = "none";
  var playing = false, reconnects = 0;

  if (cfg.stationName) { $("stationName").textContent = cfg.stationName; document.title = cfg.stationName + " — Tu radio en línea"; }
  if (cfg.tagline) $("tagline").textContent = cfg.tagline;
  if (cfg.scheduleText) $("scheduleBanner").textContent = "⭐ " + cfg.scheduleText + " ⭐";

  function setState(text) { stateText.textContent = text; }
  function setPlayingUI(on) {
    playing = on;
    // En SVG, .hidden no siempre refleja al atributo: usar display directo.
    playIcon.style.display = on ? "none" : "block";
    pauseIcon.style.display = on ? "block" : "none";
    eq.classList.toggle("playing", on);
    playBtn.setAttribute("aria-label", on ? "Pausar Bofo Radio" : "Escuchar Bofo Radio");
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = on ? "playing" : "paused";
  }

  if (!streamUrl) {
    // Sin servidor todavía: estado claro, sin fingir que suena.
    playBtn.disabled = true;
    badge.textContent = "Pronto al aire";
    badge.className = "badge badge-soon";
    setState(testMode
      ? "Modo prueba: falta conectar el servidor de la radio."
      : "Estamos preparando la cabina. Muy pronto, aquí mismo, le das play.");
  } else {
    setState("Toca play y escucha");
  }

  function freshStreamUrl() {
    // En vivo: cada play entra al momento actual, no a un buffer viejo.
    return streamUrl + (streamUrl.indexOf("?") >= 0 ? "&" : "?") + "t=" + Date.now();
  }

  function play() {
    if (!streamUrl) return;
    setState("Conectando con la cabina…");
    audio.src = freshStreamUrl();
    audio.play().then(function () {
      reconnects = 0;
      setPlayingUI(true);
      setState("Sonando en vivo");
    }).catch(function () {
      setPlayingUI(false);
      setState("No se pudo conectar. Toca play otra vez.");
    });
  }

  function pause() {
    audio.pause();
    audio.removeAttribute("src"); // corta el buffer: es radio en vivo
    audio.load();
    setPlayingUI(false);
    setState("En pausa. Toca play y sigues en vivo.");
  }

  playBtn.addEventListener("click", function () { playing ? pause() : play(); });

  audio.addEventListener("error", function () {
    if (!playing) return;
    if (reconnects < 2) { // reconexión silenciosa, sin mensajes técnicos
      reconnects++;
      setState("Reconectando…");
      setTimeout(function () { if (playing) play(); }, 1500);
    } else {
      setPlayingUI(false);
      setState("Se cortó la señal. Toca play para volver.");
    }
  });
  audio.addEventListener("waiting", function () { if (playing) setState("Cargando la señal…"); });
  audio.addEventListener("playing", function () { setPlayingUI(true); setState("Sonando en vivo"); });

  var volume = $("volume");
  audio.volume = volume.value / 100;
  volume.addEventListener("input", function () { audio.volume = volume.value / 100; });

  $("shareBtn").addEventListener("click", function () {
    var data = { title: "Bofo Radio", text: "Escucha Bofo Radio en vivo", url: location.href };
    if (navigator.share) { navigator.share(data).catch(function () {}); }
    else if (navigator.clipboard) {
      navigator.clipboard.writeText(location.href).then(function () { setState("Enlace copiado para compartir"); });
    }
  });

  // --- Ahora suena (API pública de AzuraCast, sin llave) ---
  function renderNowPlaying(d) {
    var song = (d.now_playing && d.now_playing.song) || {};
    if (song.title) $("songTitle").textContent = song.title;
    if (song.artist) $("songArtist").textContent = song.artist;
    if (song.art) $("art").src = song.art;
    var live = d.live && d.live.is_live;
    badge.textContent = live ? "● EN VIVO" : "AutoDJ";
    badge.className = "badge " + (live ? "badge-live" : "badge-autodj");
    if (live && d.live.streamer_name) $("songArtist").textContent = "Con " + d.live.streamer_name;
    var n = d.listeners && d.listeners.current;
    if (typeof n === "number") {
      $("listeners").hidden = false;
      $("listeners").textContent = n === 1 ? "1 oyente" : n + " oyentes";
    }
    var hist = d.song_history || [];
    if (hist.length) {
      $("historyWrap").hidden = false;
      $("history").innerHTML = hist.slice(0, 5).map(function (h) {
        var s = h.song || {};
        var esc = function (t) { var el = document.createElement("span"); el.textContent = t || ""; return el.innerHTML; };
        return "<li><span class=\"h-title\">" + esc(s.title) + "</span> " +
               "<span class=\"h-artist\">" + esc(s.artist) + "</span></li>";
      }).join("");
    }
    if ("mediaSession" in navigator && window.MediaMetadata) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: song.title || "Bofo Radio",
        artist: song.artist || "Bofo Radio",
        album: "Bofo Radio",
        artwork: song.art ? [{ src: song.art, sizes: "512x512" }] : []
      });
      navigator.mediaSession.setActionHandler("play", play);
      navigator.mediaSession.setActionHandler("pause", pause);
    }
  }

  function poll() {
    if (!apiUrl) return;
    fetch(apiUrl, { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) { if (d) renderNowPlaying(d); })
      .catch(function () { /* sin API, la radio sigue sonando igual */ });
  }
  poll();
  setInterval(poll, 15000);

  // --- Chat de oyentes ---
  // Sin chatUrl: modo prueba, mensajes guardados solo en este navegador.
  // Con chatUrl (wss://…/chat en el servidor Oracle): WebSocket real,
  // se envía/recibe JSON {"name":"…","text":"…","time":1234567890}.
  var chatUrl = params.get("chat") || cfg.chatUrl || "";
  var chatList = $("chatMessages"), chatForm = $("chatForm");
  var chatName = $("chatName"), chatText = $("chatText");
  var CHAT_KEY = "bofo-chat-prueba", NAME_KEY = "bofo-chat-nombre";

  function chatTime(ts) {
    var d = new Date(ts || Date.now());
    return d.toLocaleTimeString("es-MX", { hour: "numeric", minute: "2-digit" });
  }
  function addChatMessage(m, scroll) {
    var li = document.createElement("li");
    var name = document.createElement("span"); name.className = "c-name";
    name.textContent = m.name || "Oyente";
    var time = document.createElement("span"); time.className = "c-time";
    time.textContent = " · " + chatTime(m.time);
    li.appendChild(name); li.appendChild(time);
    li.appendChild(document.createElement("br"));
    li.appendChild(document.createTextNode(m.text || ""));
    chatList.appendChild(li);
    while (chatList.children.length > 80) chatList.removeChild(chatList.firstChild);
    if (scroll !== false) chatList.scrollTop = chatList.scrollHeight;
  }
  function loadDemoChat() {
    var saved = [];
    try { saved = JSON.parse(localStorage.getItem(CHAT_KEY) || "[]"); } catch (e) { saved = []; }
    if (!saved.length) {
      saved = [
        { name: "Bofo Radio", text: "¡Bienvenidos al chat de oyentes! 🎧", time: Date.now() - 120000 },
        { name: "Xandy", text: "Nos escuchamos de 9 de la noche a 12 de la noche ⭐", time: Date.now() - 60000 }
      ];
    }
    saved.slice(-80).forEach(function (m) { addChatMessage(m, false); });
    chatList.scrollTop = chatList.scrollHeight;
    return saved;
  }
  try { chatName.value = localStorage.getItem(NAME_KEY) || ""; } catch (e) {}

  var demoMessages = chatUrl ? [] : loadDemoChat();
  var socket = null;
  if (chatUrl) {
    $("chatNotice").textContent = "Chat en vivo de Bofo Radio. Sé amable con los demás oyentes 💬";
    try {
      socket = new WebSocket(chatUrl);
      socket.addEventListener("message", function (ev) {
        try { addChatMessage(JSON.parse(ev.data)); } catch (e) {}
      });
      socket.addEventListener("close", function () {
        $("chatNotice").textContent = "El chat se desconectó. Recarga la página para volver a entrar.";
      });
    } catch (e) { socket = null; }
  }

  chatForm.addEventListener("submit", function (ev) {
    ev.preventDefault();
    var text = chatText.value.trim();
    if (!text) { chatText.focus(); return; }
    var msg = { name: chatName.value.trim() || "Oyente", text: text, time: Date.now() };
    try { localStorage.setItem(NAME_KEY, msg.name); } catch (e) {}
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(msg)); // el servidor lo reparte a todos
    } else {
      addChatMessage(msg);
      demoMessages.push(msg);
      try { localStorage.setItem(CHAT_KEY, JSON.stringify(demoMessages.slice(-80))); } catch (e) {}
    }
    chatText.value = "";
    chatText.focus();
  });
})();
