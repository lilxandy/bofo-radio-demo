"use strict";
const $ = id => document.getElementById(id);
const CFG = window.BOFO_WEBDJ || { bridgeUrl: "", programa: { inicio: "21:00", fin: "24:00" } };
const toast = msg => { const t = $("toast"); t.textContent = msg; t.hidden = false; clearTimeout(t._h); t._h = setTimeout(() => t.hidden = true, 4200); };
setTimeout(() => { $("splash").classList.add("gone");
  setTimeout(() => $("splash").remove(), 600); }, 1700);

// ---------- Audio: todo real, local, Web Audio API ----------
let ctx, master, analyser, musicBus, recDest, micAnalyser;
const fx = {};   // eco, reverb, flanger, distorsion -> {wet, on}
const decks = {};

function ensureCtx() {
  if (ctx) { if (ctx.state === "suspended") ctx.resume(); return ctx; }
  ctx = new (window.AudioContext || window.webkitAudioContext)();
  master = ctx.createGain(); master.gain.value = $("masterVol").value / 100;
  analyser = ctx.createAnalyser(); analyser.fftSize = 256;
  master.connect(analyser); analyser.connect(ctx.destination);
  recDest = ctx.createMediaStreamDestination(); master.connect(recDest);
  musicBus = ctx.createGain(); musicBus.gain.value = 1;
  musicBus.connect(master); // señal limpia
  buildFx();
  makeDeck("A"); makeDeck("B");
  drawMeters();
  return ctx;
}

function impulse(dur = 2.2, decay = 2.6) {
  const rate = ctx.sampleRate, len = rate * dur, buf = ctx.createBuffer(2, len, rate);
  for (let ch = 0; ch < 2; ch++) { const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay); }
  return buf;
}
function buildFx() {
  // Dos cadenas por efecto: música y voz. La voz entra DESPUÉS de la compuerta
  // del micrófono (ganancia 0 cerrado) y su salida wet se corta al cerrar,
  // para que ni el eco deje pasar voz con el micrófono apagado.
  const mk = (name, build) => { const input = ctx.createGain(), wet = ctx.createGain(); wet.gain.value = 0;
    musicBus.connect(input); build(input, wet); wet.connect(master);
    const voiceInput = ctx.createGain(), voiceWet = ctx.createGain(); voiceWet.gain.value = 0;
    build(voiceInput, voiceWet); voiceWet.connect(master);
    fx[name] = { input, wet, voiceInput, voiceWet, on: false, amount: .5 }; };
  mk("eco", (i, w) => { const d = ctx.createDelay(2); d.delayTime.value = .34;
    const fb = ctx.createGain(); fb.gain.value = .42; const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 2600;
    i.connect(d); d.connect(lp); lp.connect(fb); fb.connect(d); d.connect(w); });
  mk("reverb", (i, w) => { const c = ctx.createConvolver(); c.buffer = impulse(); i.connect(c); c.connect(w); });
  mk("flanger", (i, w) => { const d = ctx.createDelay(.05); d.delayTime.value = .004;
    const lfo = ctx.createOscillator(); lfo.frequency.value = .35; const lg = ctx.createGain(); lg.gain.value = .0022;
    lfo.connect(lg); lg.connect(d.delayTime); lfo.start();
    const fb = ctx.createGain(); fb.gain.value = .35; i.connect(d); d.connect(fb); fb.connect(d); d.connect(w); });
  mk("distorsion", (i, w) => { const ws = ctx.createWaveShaper(); const curve = new Float32Array(512);
    for (let n = 0; n < 512; n++) { const x = n / 256 - 1; curve[n] = Math.tanh(2.4 * x); }
    ws.curve = curve; const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 4200;
    i.connect(ws); ws.connect(lp); lp.connect(w); });
}
function applyFx(name) { const f = fx[name]; if (!f) return;
  f.wet.gain.setTargetAtTime(f.on ? f.amount * .8 : 0, ctx.currentTime, .05);
  // La voz con efecto solo pasa con el micrófono ABIERTO; cerrado = 0 ya.
  if (f.voiceWet) { f.voiceWet.gain.cancelScheduledValues(ctx.currentTime);
    f.voiceWet.gain.setTargetAtTime(f.on && micOpen ? f.amount * .8 : 0, ctx.currentTime, .015); } }

// ---------- Tornamesas ----------
function makeDeck(id) {
  const eq = t => { const f = ctx.createBiquadFilter(); f.type = t; return f; };
  const low = eq("lowshelf"); low.frequency.value = 220;
  const mid = eq("peaking"); mid.frequency.value = 1000; mid.Q.value = .8;
  const high = eq("highshelf"); high.frequency.value = 4200;
  const filter = eq("lowpass"); filter.frequency.value = 20000;
  const gain = ctx.createGain(); gain.gain.value = .9;
  const xgain = ctx.createGain(); xgain.gain.value = Math.SQRT1_2;
  low.connect(mid); mid.connect(high); high.connect(filter); filter.connect(gain); gain.connect(xgain); xgain.connect(musicBus);
  decks[id] = { id, low, mid, high, filter, gain, xgain, buffer: null, source: null, playing: false,
    startedAt: 0, offset: 0, rate: 1, loop: false, loopStart: 0, name: "",
    el: null, elSource: null, objectUrl: null, mode: null, duration: 0 };
}
const deckDur = d => d.mode === "element" ? (d.duration || (d.el && isFinite(d.el.duration) ? d.el.duration : 0))
  : d.buffer ? d.buffer.duration : 0;
const hasTrack = d => d.mode === "element" ? !!d.el : !!d.buffer;
const pos = d => !hasTrack(d) ? 0 : d.mode === "element" ? (d.el.currentTime || 0)
  : d.playing ? Math.min(deckDur(d), d.offset + (ctx.currentTime - d.startedAt) * d.rate) : d.offset;
function stopSource(d) { if (d.source) { try { d.source.onended = null; d.source.stop(); } catch (e) {} d.source = null; } }
function pauseDeck(d) { if (d.mode === "element" && d.el) d.el.pause();
  d.offset = pos(d); d.playing = false; stopSource(d); paintDeck(d); }
function startDeck(d, at) {
  stopSource(d);
  if (d.mode === "element") {
    d.el.currentTime = Math.max(0, Math.min(at, Math.max(0, deckDur(d) - .05)));
    d.el.playbackRate = d.rate; d.loopStart = d.el.currentTime;
    d.offset = d.el.currentTime; d.playing = true; paintDeck(d);
    d.el.play().catch(() => { d.playing = false; paintDeck(d);
      toast("No se pudo reproducir ese archivo 😅 Prueba con otro audio."); });
    return;
  }
  const s = ctx.createBufferSource(); s.buffer = d.buffer; s.playbackRate.value = d.rate;
  if (d.loop) { s.loop = true; s.loopStart = Math.max(0, at); s.loopEnd = Math.min(deckDur(d), at + 4); }
  s.connect(d.low); d.source = s; d.offset = at; d.startedAt = ctx.currentTime;
  s.onended = () => { if (d.playing && !d.loop) { d.playing = false; d.offset = 0; paintDeck(d); } };
  s.start(0, at % deckDur(d)); d.playing = true; paintDeck(d);
}
function paintDeck(d) {
  $("play" + d.id).textContent = d.playing ? "⏸ Pausa" : "▶ Play";
  $("platter" + d.id).classList.toggle("spinning", d.playing);
  $("track" + d.id).textContent = d.name || "Sin canción todavía";
  $("dur" + d.id).textContent = fmt(deckDur(d));
}
const fmt = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
function clearElement(d) { if (d.el) { d.el.pause(); d.el.removeAttribute("src"); d.el.load(); }
  if (d.objectUrl) { URL.revokeObjectURL(d.objectUrl); d.objectUrl = null; } }
// Respaldo M4A/AAC: en el WebView de Android decodeAudioData a veces rechaza
// M4A aunque el aparato sí lo reproduce. El <audio> entra por la misma cadena
// (EQ -> filtro -> volumen -> crossfader -> efectos/talkover/grabación).
async function loadViaElement(d, file) {
  if (!d.el) {
    d.el = new Audio(); d.el.preload = "auto"; d.el.crossOrigin = "anonymous";
    if ("preservesPitch" in d.el) d.el.preservesPitch = false;
    d.elSource = ctx.createMediaElementSource(d.el); d.elSource.connect(d.low);
    d.el.addEventListener("ended", () => { if (d.mode === "element" && !d.loop) {
      d.playing = false; d.offset = 0; paintDeck(d); } });
  }
  clearElement(d);
  d.objectUrl = URL.createObjectURL(file);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), 10000);
    const ok = () => { cleanup(); resolve(); };
    const bad = () => { cleanup(); reject(new Error("error")); };
    const cleanup = () => { clearTimeout(timer);
      d.el.removeEventListener("loadedmetadata", ok);
      d.el.removeEventListener("canplay", ok);
      d.el.removeEventListener("error", bad); };
    d.el.addEventListener("loadedmetadata", ok);
    d.el.addEventListener("canplay", ok);
    d.el.addEventListener("error", bad);
    d.el.src = d.objectUrl; d.el.load();
  });
  d.mode = "element"; d.buffer = null;
  d.duration = isFinite(d.el.duration) ? d.el.duration : 0;
}
async function loadFile(d, file) {
  ensureCtx();
  pauseDeck(d);
  try { d.buffer = await ctx.decodeAudioData(await file.arrayBuffer());
    d.mode = "buffer"; d.duration = d.buffer.duration; clearElement(d); }
  catch (e) {
    try { await loadViaElement(d, file); }
    catch (e2) { d.mode = null; d.buffer = null; d.name = ""; clearElement(d); paintDeck(d);
      toast(`No se pudo leer «${file.name}» como audio 😅 Prueba con MP3, M4A o WAV.`); return; }
  }
  d.name = file.name; d.offset = 0; d.playing = false; paintDeck(d);
  toast(`🎵 ${file.name} lista en la tornamesa ${d.id}`);
}
function wireDeck(id) {
  const d = () => { ensureCtx(); return decks[id]; };
  $("file" + id).addEventListener("change", e => { if (e.target.files[0]) loadFile(d(), e.target.files[0]); });
  const card = $("deck" + id);
  card.addEventListener("dragover", e => { e.preventDefault(); card.classList.add("drag-over"); });
  card.addEventListener("dragleave", () => card.classList.remove("drag-over"));
  card.addEventListener("drop", e => { e.preventDefault(); card.classList.remove("drag-over");
    const f = e.dataTransfer.files[0]; if (f) loadFile(d(), f); });
  $("play" + id).addEventListener("click", () => { const dk = d();
    if (!hasTrack(dk)) { toast(`Primero carga una canción en la tornamesa ${id} 📂`); return; }
    if (dk.playing) pauseDeck(dk);
    else startDeck(dk, pos(dk) >= deckDur(dk) - .05 ? 0 : pos(dk)); });
  $("cue" + id).addEventListener("click", () => { const dk = d(); if (!hasTrack(dk)) return;
    if (dk.playing) startDeck(dk, 0);
    else { dk.offset = 0; if (dk.mode === "element") dk.el.currentTime = 0; paintDeck(dk); } });
  $("loop" + id).addEventListener("click", e => { const dk = d(); dk.loop = !dk.loop;
    e.currentTarget.setAttribute("aria-pressed", dk.loop);
    toast(dk.loop ? `🔁 Loop de 4 segundos en ${id}` : `Loop apagado en ${id}`);
    if (hasTrack(dk) && dk.playing) startDeck(dk, pos(dk)); });
  $("seek" + id).addEventListener("input", e => { const dk = d(); if (!hasTrack(dk)) return;
    const at = e.target.value / 1000 * deckDur(dk);
    if (dk.playing) startDeck(dk, at);
    else { dk.offset = at; if (dk.mode === "element") dk.el.currentTime = at; } });
  $("vol" + id).addEventListener("input", e => d().gain.gain.value = e.target.value / 100);
  $("pitch" + id).addEventListener("input", e => { const dk = d(); dk.rate = e.target.value / 100;
    if (dk.mode === "element" && dk.el) dk.el.playbackRate = dk.rate;
    if (dk.source) { dk.offset = pos(dk); dk.startedAt = ctx.currentTime; dk.source.playbackRate.value = dk.rate; } });
  $("eqLow" + id).addEventListener("input", e => d().low.gain.value = +e.target.value);
  $("eqMid" + id).addEventListener("input", e => d().mid.gain.value = +e.target.value);
  $("eqHigh" + id).addEventListener("input", e => d().high.gain.value = +e.target.value);
  $("filter" + id).addEventListener("input", e => { const dk = d(), v = +e.target.value;
    if (v === 0) { dk.filter.type = "lowpass"; dk.filter.frequency.value = 20000; }
    else if (v < 0) { dk.filter.type = "lowpass"; dk.filter.frequency.value = 20000 * Math.pow(120 / 20000, -v / 100); }
    else { dk.filter.type = "highpass"; dk.filter.frequency.value = 30 * Math.pow(6000 / 30, v / 100); } });
}
wireDeck("A"); wireDeck("B");
setInterval(() => { if (!ctx) return; for (const id of ["A", "B"]) { const d = decks[id]; if (!hasTrack(d)) continue;
  if (d.mode === "element" && d.playing && d.loop && pos(d) >= d.loopStart + 4) d.el.currentTime = d.loopStart;
  $("time" + id).textContent = fmt(pos(d));
  if (document.activeElement !== $("seek" + id) && deckDur(d))
    $("seek" + id).value = pos(d) / deckDur(d) * 1000; } }, 250);

// ---------- Crossfader ----------
function applyXfader() { ensureCtx(); const v = $("xfader").value / 100, a = (v + 1) / 2;
  decks.A.xgain.gain.value = Math.cos(a * Math.PI / 2);
  decks.B.xgain.gain.value = Math.sin(a * Math.PI / 2); }
$("xfader").addEventListener("input", applyXfader);
$("autoMix").addEventListener("click", () => { ensureCtx();
  const from = +$("xfader").value, to = from <= 0 ? 100 : -100, t0 = performance.now();
  const step = t => { const k = Math.min(1, (t - t0) / 4000);
    $("xfader").value = from + (to - from) * k; applyXfader();
    if (k < 1) requestAnimationFrame(step); else toast(to > 0 ? "✨ Ya suena la tornamesa B" : "✨ Ya suena la tornamesa A"); };
  requestAnimationFrame(step); });
$("masterVol").addEventListener("input", e => { ensureCtx(); master.gain.value = e.target.value / 100; });

// ---------- Panel de efectos ----------
const FX_UI = [["eco", "🌊 Eco"], ["reverb", "🏛️ Reverb"], ["flanger", "🌀 Flanger"], ["distorsion", "🎸 Distorsión suave"]];
for (const [name, label] of FX_UI) {
  const row = document.createElement("div"); row.className = "fx-row";
  row.innerHTML = `<button class="btn" type="button" id="fx-${name}" aria-pressed="false">${label}</button>
    <label>Cantidad <input type="range" id="fxamt-${name}" min="0" max="100" value="50"></label>`;
  $("fxList").appendChild(row);
  row.querySelector("button").addEventListener("click", e => { ensureCtx();
    fx[name].on = !fx[name].on; e.currentTarget.setAttribute("aria-pressed", fx[name].on); applyFx(name); });
  row.querySelector("input").addEventListener("input", e => { ensureCtx();
    fx[name].amount = e.target.value / 100; applyFx(name); });
}

// ---------- Sampler: sonidos sintetizados, sin archivos ----------
const PADS = [
  ["📯 Bocina", "#ffd3e8", () => tone([392, 494, 587], .7, "sawtooth", .22)],
  ["👏 Aplausos", "#c9f2dd", () => noise(.9, 1800, .3, true)],
  ["🚨 Sirena", "#c7e7ff", () => sweep(650, 1250, 1.1, "triangle", .2)],
  ["🥁 Redoble", "#ffe0c2", () => { for (let i = 0; i < 14; i++) setTimeout(() => noise(.05, 3200, .28), i * 70); }],
  ["💨 Whoosh", "#e6dcff", () => sweepNoise(300, 3600, .7)],
  ["🔔 Campana", "#fff3b0", () => tone([1318, 1975], 1.4, "sine", .2)],
];
let lastPad = 0; const padBuffers = {}, padUrls = {};
function tone(freqs, dur, type, vol) { ensureCtx(); const g = ctx.createGain();
  g.gain.setValueAtTime(vol, ctx.currentTime); g.gain.exponentialRampToValueAtTime(.001, ctx.currentTime + dur);
  g.connect(musicBus);
  for (const f of freqs) { const o = ctx.createOscillator(); o.type = type; o.frequency.value = f;
    o.connect(g); o.start(); o.stop(ctx.currentTime + dur); } }
function noise(dur, freq, vol, bursts) { ensureCtx();
  const len = ctx.sampleRate * dur, buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (bursts ? (Math.sin(i / 900) > .2 ? 1 : .15) : 1 - i / len);
  const s = ctx.createBufferSource(); s.buffer = buf;
  const f = ctx.createBiquadFilter(); f.type = "bandpass"; f.frequency.value = freq;
  const g = ctx.createGain(); g.gain.value = vol;
  s.connect(f); f.connect(g); g.connect(musicBus); s.start(); }
function sweep(a, b, dur, type, vol) { ensureCtx(); const o = ctx.createOscillator(); o.type = type;
  o.frequency.setValueAtTime(a, ctx.currentTime);
  o.frequency.linearRampToValueAtTime(b, ctx.currentTime + dur / 2);
  o.frequency.linearRampToValueAtTime(a, ctx.currentTime + dur);
  const g = ctx.createGain(); g.gain.value = vol; o.connect(g); g.connect(musicBus);
  o.start(); o.stop(ctx.currentTime + dur); }
function sweepNoise(a, b, dur) { ensureCtx();
  const len = ctx.sampleRate * dur, buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  const s = ctx.createBufferSource(); s.buffer = buf;
  const f = ctx.createBiquadFilter(); f.type = "bandpass"; f.Q.value = 2;
  f.frequency.setValueAtTime(a, ctx.currentTime);
  f.frequency.exponentialRampToValueAtTime(b, ctx.currentTime + dur);
  const g = ctx.createGain(); g.gain.setValueAtTime(.001, ctx.currentTime);
  g.gain.exponentialRampToValueAtTime(.35, ctx.currentTime + dur / 2);
  g.gain.exponentialRampToValueAtTime(.001, ctx.currentTime + dur);
  s.connect(f); f.connect(g); g.connect(musicBus); s.start(); }
PADS.forEach(([label, color, play], i) => {
  const b = document.createElement("button"); b.type = "button"; b.className = "pad";
  b.style.background = color; b.textContent = label; b.id = "pad" + i;
  b.addEventListener("click", () => { ensureCtx(); lastPad = i;
    if (padBuffers[i]) { const s = ctx.createBufferSource(); s.buffer = padBuffers[i];
      const g = ctx.createGain(); g.gain.value = .9; s.connect(g); g.connect(musicBus); s.start(); }
    else if (padUrls[i]) { const el = new Audio(padUrls[i]);
      const src = ctx.createMediaElementSource(el); const g = ctx.createGain(); g.gain.value = .9;
      src.connect(g); g.connect(musicBus); el.play().catch(() => toast("No se pudo reproducir ese sonido 😅")); }
    else play(); });
  $("pads").appendChild(b);
});
$("padFile").addEventListener("change", async e => { const f = e.target.files[0]; if (!f) return; ensureCtx();
  try { padBuffers[lastPad] = await ctx.decodeAudioData(await f.arrayBuffer()); delete padUrls[lastPad]; }
  catch (err) { // M4A/AAC que decodeAudioData rechaza: se reproduce con <audio>
    delete padBuffers[lastPad]; padUrls[lastPad] = URL.createObjectURL(f); }
  $("pad" + lastPad).textContent = "⭐ " + f.name.slice(0, 22);
  $("padStatus").textContent = `Tu sonido quedó en el pad ${lastPad + 1}. Tócalo y suena.`; });

// ---------- Micrófono + talkover ----------
// HABLAR es el interruptor REAL del micrófono:
// - Permitir solo da permiso; el micrófono queda APAGADO (compuerta en 0,
//   tracks deshabilitados, música a volumen normal, medidor en cero).
// - HABLAR abre: compuerta .9, tracks habilitados, música baja (talkover).
// - CERRAR MICRÓFONO corta la voz de mezcla/grabación/efectos al instante
//   y la música regresa a su volumen.
let micStream = null, micGate = null, micOpen = false, talking = false;
function paintMic(statusText) {
  const label = micOpen ? "🔇 CERRAR MICRÓFONO" : "🎙️ HABLAR · micrófono apagado";
  for (const id of ["talkBtn", "simpleTalk"]) { const b = $(id); if (!b) continue;
    b.textContent = label; b.setAttribute("aria-pressed", micOpen);
    b.classList.toggle("mic-open", micOpen); }
  for (const id of ["micState", "simpleMicState"]) { const el = $(id); if (!el) continue;
    el.textContent = micOpen ? "🔴 MICRÓFONO ABIERTO" : "⚪ Micrófono apagado";
    el.classList.toggle("open", micOpen); }
  const permit = micStream ? "✅ Permiso de micrófono listo" : "🎙️ Permitir micrófono";
  if ($("micBtn")) $("micBtn").textContent = permit;
  if ($("simpleMic")) $("simpleMic").textContent = permit;
  if (statusText) $("micStatus").textContent = statusText;
}
function setMicOpen(open) {
  if (!micStream || !micGate) return false;
  micOpen = !!open; talking = micOpen;
  for (const t of micStream.getAudioTracks()) t.enabled = micOpen;
  micGate.gain.cancelScheduledValues(ctx.currentTime);
  if (micOpen) micGate.gain.setTargetAtTime(.9, ctx.currentTime, .03);
  else micGate.gain.setValueAtTime(0, ctx.currentTime); // corte inmediato
  musicBus.gain.setTargetAtTime(micOpen ? .18 : 1, ctx.currentTime, .08);
  for (const name of Object.keys(fx)) applyFx(name);
  paintMic(micOpen
    ? "🔴 MICRÓFONO ABIERTO: tu voz entra a la mezcla y a la grabación, y la música bajó. Toca CERRAR MICRÓFONO para apagarlo."
    : "⚪ Micrófono apagado: tu voz no entra a la mezcla ni a la grabación y la música volvió a su volumen. Toca HABLAR para abrirlo.");
  return true;
}
async function requestMic() {
  ensureCtx();
  if (micStream) return true;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    paintMic("Este navegador no deja usar micrófono aquí. Necesita conexión segura (https) y permiso.");
    return false; }
  try {
    micStream = await navigator.mediaDevices.getUserMedia(
      { audio: { echoCancellation: true, noiseSuppression: true } });
    // Apagado desde el primer instante: permiso no significa abierto.
    for (const t of micStream.getAudioTracks()) {
      t.enabled = false;
      t.addEventListener("ended", () => { if (micOpen) setMicOpen(false); });
    }
    const src = ctx.createMediaStreamSource(micStream);
    micAnalyser = ctx.createAnalyser(); micAnalyser.fftSize = 256;
    micGate = ctx.createGain(); micGate.gain.value = 0; // compuerta cerrada
    src.connect(micGate);
    micGate.connect(micAnalyser); // medidor después de la compuerta: cerrado = cero
    micGate.connect(master);      // voz seca a mezcla y grabación (master -> recDest)
    for (const f of Object.values(fx)) micGate.connect(f.voiceInput); // voz con efectos, tras la compuerta
    micOpen = false; talking = false;
    paintMic("✅ Permiso listo, pero el micrófono sigue APAGADO ⚪ Usa audífonos y toca HABLAR para abrirlo; la música bajará sola.");
    return true;
  } catch (e) {
    micStream = null; micGate = null; micOpen = false; talking = false;
    paintMic("No diste permiso de micrófono, así que quedó apagado y no pasa nada: la música sigue. Si quieres hablar, toca HABLAR y acepta el permiso.");
    return false;
  }
}
$("micBtn").addEventListener("click", async () => { ensureCtx();
  if (micStream) { toast(micOpen ? "🔴 Tu micrófono está ABIERTO. Ciérralo con CERRAR MICRÓFONO."
                                  : "⚪ Tu micrófono está permitido pero APAGADO. Toca HABLAR para abrirlo."); return; }
  await requestMic(); });
$("talkBtn").addEventListener("click", async () => { ensureCtx();
  if (micOpen) { setMicOpen(false); return; }
  if (!micStream && !(await requestMic())) return; // sin permiso queda cerrado
  setMicOpen(true); });
paintMic();

// ---------- Medidores ----------
function drawMeters() {
  const draw = (cv, an, color) => { if (!cv) return; const g = cv.getContext("2d");
    g.clearRect(0, 0, cv.width, cv.height);
    let level = 0;
    if (an) { const data = new Uint8Array(an.frequencyBinCount); an.getByteTimeDomainData(data);
      for (const v of data) level = Math.max(level, Math.abs(v - 128) / 128); }
    g.fillStyle = color; g.fillRect(3, 3, (cv.width - 6) * Math.min(1, level * 1.6), cv.height - 6); };
  const loop = () => { draw($("meter"), analyser, "#7b3fe4");
    draw($("micMeter"), micOpen ? micAnalyser : null, "#ff5d73");
    draw($("simpleMicMeter"), micOpen ? micAnalyser : null, "#ff5d73");
    requestAnimationFrame(loop); };
  loop();
}

// ---------- Grabar la mezcla / programa (mismo grabador en simple y completa) ----------
// recDest cuelga del master: graba voz + música + sonidos + efectos, tal como se escucha.
let recorder = null, recChunks = [], lastBlob = null;
let recStartedAt = 0, recTimer = null, recFilename = "", lastRecFilename = "";
const recExt = mime => /mp4|m4a/.test(mime || "") ? "m4a" : /ogg/.test(mime || "") ? "ogg" : "webm";
function recName(mime) { const d = new Date(), z = n => String(n).padStart(2, "0");
  return `bofo-programa-${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}.${recExt(mime)}`; }
const fmtRec = ms => { const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 3600)}:${String(Math.floor(s % 3600 / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`; };
function paintRec(statusText) {
  const recording = !!(recorder && recorder.state === "recording");
  const elapsed = recording ? fmtRec(Date.now() - recStartedAt) : "0:00:00";
  const sb = $("simpleRec"), fb = $("recBtn");
  if (sb) { sb.textContent = recording ? `⏹ Terminar y guardar · ${elapsed}` : "⏺ Grabar programa";
    sb.classList.toggle("recording", recording); sb.setAttribute("aria-pressed", recording); }
  if (fb) fb.textContent = recording ? `⏹ Detener grabación · ${elapsed}` : "⏺ Grabar mi mezcla";
  if (statusText) { $("recStatus").textContent = statusText;
    const ss = $("simpleRecStatus"); if (ss) ss.textContent = statusText; }
}
async function saveRecording(blob, filename) {
  // En la app Cabina Bofo (WebView) el puente guarda en Descargas/BofoRadio;
  // en navegador normal se descarga el archivo.
  const bridge = window.BofoCabina;
  if (bridge && bridge.beginRecording) {
    try {
      if (!bridge.beginRecording(filename, blob.type || "audio/webm")) throw new Error("bridge");
      const buf = new Uint8Array(await blob.arrayBuffer());
      for (let i = 0; i < buf.length; i += 192 * 1024) {
        let bin = ""; const part = buf.subarray(i, i + 192 * 1024);
        for (let j = 0; j < part.length; j += 32768)
          bin += String.fromCharCode.apply(null, part.subarray(j, j + 32768));
        if (!bridge.recordingChunk(btoa(bin))) throw new Error("chunk");
      }
      if (!bridge.finishRecording()) throw new Error("finish");
      return "app";
    } catch (e) { /* cae a descarga normal */ }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  return "descarga";
}
function toggleRecording() { ensureCtx();
  if (recorder && recorder.state === "recording") { recorder.stop(); return; }
  recChunks = []; recorder = new MediaRecorder(recDest.stream);
  recFilename = recName(recorder.mimeType);
  recorder.ondataavailable = e => { if (e.data.size) recChunks.push(e.data); };
  recorder.onstop = async () => {
    clearInterval(recTimer); recTimer = null;
    lastBlob = new Blob(recChunks, { type: recorder.mimeType || "audio/webm" });
    lastRecFilename = recFilename;
    const url = URL.createObjectURL(lastBlob);
    for (const id of ["recLink", "simpleRecLink"]) { const a = $(id);
      if (a) { a.href = url; a.download = lastRecFilename; a.hidden = false; } }
    paintRec(`Guardando tu programa (${Math.round(lastBlob.size / 1024)} KB)…`);
    const where = await saveRecording(lastBlob, lastRecFilename);
    paintRec(where === "app"
      ? `✅ Programa guardado en Descargas/BofoRadio: ${lastRecFilename} (${Math.round(lastBlob.size / 1024)} KB).`
      : `✅ Programa guardado: ${lastRecFilename} (${Math.round(lastBlob.size / 1024)} KB). Si no bajó solo, toca Descargar.`);
    toast("🎙️ Programa grabado y guardado ♥"); };
  recorder.start(250); recStartedAt = Date.now();
  paintRec("⏺ Grabando tu programa… tu voz, la música y los sonidos quedan guardados.");
  clearInterval(recTimer); recTimer = setInterval(() => paintRec(), 500); }
$("recBtn").addEventListener("click", toggleRecording);
$("simpleRec").addEventListener("click", toggleRecording);

// ---------- SALIR AL AIRE (honesto) ----------
let ws = null, airRecorder = null, onAir = false;
$("onAirBtn").addEventListener("click", () => {
  if (onAir) { stopAir(); return; }
  if (!CFG.bridgeUrl) {
    $("onAirStatus").textContent = "Todavía falta el servidor de Oracle para salir al aire de verdad. Tu mezcla suena aquí, pero aún no se transmite a nadie. En cuanto el servidor entre, este mismo botón te pone EN VIVO.";
    toast("📻 Falta el servidor: todavía no transmites, pero tu mezclador ya funciona completo.");
    return;
  }
  ensureCtx();
  ws = new WebSocket(CFG.bridgeUrl);
  ws.onopen = () => { ws.send(JSON.stringify({ type: "auth", user: CFG.djUser || "" }));
    airRecorder = new MediaRecorder(recDest.stream);
    airRecorder.ondataavailable = e => { if (e.data.size && ws.readyState === 1) ws.send(e.data); };
    airRecorder.start(500); onAir = true; paintAir(); };
  ws.onclose = () => { if (onAir) stopAir(); };
  ws.onerror = () => { $("onAirStatus").textContent = "No se pudo conectar con el servidor. Revisa tu internet e inténtalo otra vez."; };
});
function stopAir() { onAir = false;
  if (airRecorder && airRecorder.state !== "inactive") airRecorder.stop();
  if (ws) ws.close(); ws = null; paintAir(); }
function paintAir() {
  $("onAirBtn").textContent = onAir ? "⏹ TERMINAR PROGRAMA" : "🔴 SALIR AL AIRE";
  $("onAirBtn").classList.toggle("live", onAir);
  $("modeBadge").textContent = onAir ? "EN VIVO" : "MODO DEMO";
  $("modeBadge").classList.toggle("live", onAir);
  $("onAirStatus").textContent = onAir
    ? "¡Estás al aire en Bofo Radio! 🎉 Al terminar, el AutoDJ regresa solo."
    : "Todavía no transmites: estás mezclando solo para ti.";
  syncSimple();
}

// ---------- Reloj de programa 9pm–12am ----------
function paintClock() {
  const [ih, im] = (CFG.programa.inicio || "21:00").split(":").map(Number);
  const now = new Date(); const start = new Date(now); start.setHours(ih, im, 0, 0);
  const end = new Date(start); end.setHours(24, 0, 0, 0);
  const fmtH = s => s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.floor(s % 3600 / 60)} min` : fmt(s);
  if (now < start) { $("clockElapsed").textContent = "aún no empieza";
    $("clockLeft").textContent = fmtH((start - now) / 1000) + " para empezar"; }
  else if (now > end) { $("clockElapsed").textContent = "ya terminó"; $("clockLeft").textContent = "—"; }
  else { $("clockElapsed").textContent = fmtH((now - start) / 1000);
    $("clockLeft").textContent = fmtH((end - now) / 1000); }
  $("simpleClockElapsed").textContent = $("clockElapsed").textContent;
  $("simpleClockLeft").textContent = $("clockLeft").textContent;
}
paintClock(); setInterval(paintClock, 1000);

// ---------- Chat demo (localStorage, honesto) ----------
const CHAT_KEY = "bofo-webdj-chat", NAME_KEY = "bofo-webdj-nombre";
const loadChat = () => { try { return JSON.parse(localStorage.getItem(CHAT_KEY)) || []; } catch (e) { return []; } };
function paintChat() { for (const ul of [$("chatList"), $("simpleChatList")]) { if (!ul) continue;
    ul.innerHTML = "";
    for (const m of loadChat()) { const li = document.createElement("li");
      li.textContent = `${m.name}: ${m.text} · ${m.time}`; ul.appendChild(li); } } }
$("chatName").value = localStorage.getItem(NAME_KEY) || "";
$("simpleChatName").value = localStorage.getItem(NAME_KEY) || "";
function sendChat(nameEl, textEl) {
  const name = nameEl.value.trim() || "Oyente", text = textEl.value.trim();
  if (!text) return;
  localStorage.setItem(NAME_KEY, name);
  $("chatName").value = name; $("simpleChatName").value = name;
  const msgs = loadChat();
  msgs.push({ name, text, time: new Date().toLocaleTimeString("es-MX", { hour: "numeric", minute: "2-digit" }) });
  localStorage.setItem(CHAT_KEY, JSON.stringify(msgs.slice(-50)));
  textEl.value = ""; paintChat(); }
$("chatSend").addEventListener("click", () => sendChat($("chatName"), $("chatText")));
$("simpleChatSend").addEventListener("click", () => sendChat($("simpleChatName"), $("simpleChatText")));
paintChat();

// ---------- Modo SIMPLE tipo Spreaker (mismo motor, cara sencilla) ----------
// No duplica audio: delega en ON AIR, micrófono/talkover, Deck A y pads ya existentes.
const MODE_KEY = "bofo-webdj-modo";
let uiMode = "completa";
function setMode(m, save = true) {
  uiMode = m === "simple" ? "simple" : "completa";
  document.body.dataset.mode = uiMode;
  $("simpleMode").hidden = uiMode !== "simple";
  $("modeSimple").setAttribute("aria-pressed", uiMode === "simple");
  $("modeFull").setAttribute("aria-pressed", uiMode === "completa");
  if (save) { try { localStorage.setItem(MODE_KEY, uiMode); } catch (e) {} }
  syncSimple();
}
window.BOFO_SET_MODE = m => setMode(m); // la app Cabina Bofo entra directo a cada modo
function syncSimple() {
  const b = $("simpleOnAir"); if (!b) return;
  b.innerHTML = onAir ? "⏹<br>ON AIR<br><span>TERMINAR PROGRAMA</span>"
                      : "🔴<br>ON AIR<br><span>SALIR AL AIRE</span>";
  b.classList.toggle("live", onAir);
  $("simpleOnAirStatus").textContent = $("onAirStatus").textContent;
  $("simpleMicStatus").textContent = $("micStatus").textContent;
  $("simpleTrack").textContent = $("trackA").textContent;
  $("simplePlay").textContent = $("playA").textContent;
  const t = $("simpleTalk");
  t.setAttribute("aria-pressed", $("talkBtn").getAttribute("aria-pressed"));
  t.textContent = $("talkBtn").textContent;
  t.classList.toggle("mic-open", micOpen);
  const ms = $("simpleMicState");
  if (ms) { ms.textContent = micOpen ? "🔴 MICRÓFONO ABIERTO" : "⚪ Micrófono apagado";
    ms.classList.toggle("open", micOpen); }
  if ($("simpleMic")) $("simpleMic").textContent = $("micBtn").textContent;
  if (document.activeElement !== $("simpleVol")) $("simpleVol").value = $("volA").value;
}
$("modeSimple").addEventListener("click", () => setMode("simple"));
$("modeFull").addEventListener("click", () => setMode("completa"));
$("simpleOnAir").addEventListener("click", () => { $("onAirBtn").click(); syncSimple(); });
$("simpleMic").addEventListener("click", async () => { $("micBtn").click();
  setTimeout(syncSimple, 600); });
$("simpleTalk").addEventListener("click", () => { $("talkBtn").click(); syncSimple(); });
$("simplePlay").addEventListener("click", () => { $("playA").click(); setTimeout(syncSimple, 120); });
$("simpleFile").addEventListener("change", e => { if (!e.target.files[0]) return; ensureCtx();
  loadFile(decks.A, e.target.files[0]).then(() => setTimeout(syncSimple, 150)); });
$("simpleVol").addEventListener("input", e => { const v = $("volA");
  v.value = e.target.value; v.dispatchEvent(new Event("input")); });
for (const i of [0, 1, 2, 5])
  $("simplePad" + i).addEventListener("click", () => $("pad" + i).click());
// Espejo en vivo de estados que cambian desde el modo completa
new MutationObserver(syncSimple).observe($("onAirStatus"), { childList: true });
new MutationObserver(syncSimple).observe($("micStatus"), { childList: true });
new MutationObserver(syncSimple).observe($("trackA"), { childList: true });
new MutationObserver(syncSimple).observe($("playA"), { childList: true });
setInterval(syncSimple, 1000);
// Arranque: ?modo=simple|completa manda (app Cabina Bofo); si no, lo recordado.
const urlMode = new URLSearchParams(location.search).get("modo");
let savedMode = null; try { savedMode = localStorage.getItem(MODE_KEY); } catch (e) {}
setMode(urlMode || savedMode || "completa");

// ---------- Ganchos para pruebas locales ----------
window.BOFO_WEBDJ_TEST = {
  loadTone(id, freq, seconds = 6) { ensureCtx(); const d = decks[id];
    const buf = ctx.createBuffer(1, ctx.sampleRate * seconds, ctx.sampleRate), ch = buf.getChannelData(0);
    for (let i = 0; i < ch.length; i++) ch[i] = Math.sin(2 * Math.PI * freq * i / ctx.sampleRate) * .5;
    d.buffer = buf; d.mode = "buffer"; d.duration = buf.duration; clearElement(d);
    d.name = `Tono de prueba ${freq} Hz`; d.offset = 0; paintDeck(d); return true; },
  loadFile: (id, file) => { ensureCtx(); return loadFile(decks[id], file); },
  state() { return { ctx: ctx ? ctx.state : "sin-crear",
    A: decks.A ? { playing: decks.A.playing, xgain: decks.A.xgain.gain.value,
      mode: decks.A.mode, duration: deckDur(decks.A), pos: pos(decks.A), name: decks.A.name } : null,
    B: decks.B ? { playing: decks.B.playing, xgain: decks.B.xgain.gain.value,
      mode: decks.B.mode, duration: deckDur(decks.B), pos: pos(decks.B), name: decks.B.name } : null,
    musicGain: musicBus ? musicBus.gain.value : null,
    fx: Object.fromEntries(Object.entries(fx).map(([k, v]) => [k, { on: v.on, wet: v.wet.gain.value,
      voiceWet: v.voiceWet ? v.voiceWet.gain.value : null }])),
    talking, micOpen, micPermitted: !!micStream,
    micGain: micGate ? micGate.gain.value : null,
    micTrackEnabled: micStream ? micStream.getAudioTracks().every(t => t.enabled) : null,
    micLevel: (() => { if (!micOpen || !micAnalyser) return 0;
      const d = new Uint8Array(micAnalyser.frequencyBinCount);
      micAnalyser.getByteTimeDomainData(d);
      let l = 0; for (const v of d) l = Math.max(l, Math.abs(v - 128) / 128); return l; })(),
    onAir, mode: uiMode, recBlob: lastBlob ? lastBlob.size : 0,
    recording: !!(recorder && recorder.state === "recording"), recFilename: lastRecFilename }; }
};
