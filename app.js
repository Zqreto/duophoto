"use strict";

const ui = Object.fromEntries(Array.from(document.querySelectorAll("[id]"), el => [el.id, el]));
const shots = [...document.querySelectorAll("[data-shot]")];
const config = window.FOTO_DUO_CONFIG ?? {};
const isConfigured = /^https:\/\/[^/]+\/?$/.test(config.supabaseUrl ?? "")
  && /^sb_publishable_[\w-]+$/.test(config.supabaseKey ?? "");
const uuidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const incomingRoom = location.hash.slice(1);
const storageKey = id => `foto-duo:member:${id}`;
const messages = {
  room_expired: "La sala venció o el enlace ya no está disponible. Puedes crear otra desde el inicio.",
  room_full: "Los dos lugares de esta sala están ocupados.",
  shot_changed: "Esta toma ya cambió. Continúa con la que aparece ahora.",
  wait_turn: "Espera a que la primera persona guarde sus tres fotos.",
  invalid_photo: "No se pudo guardar esta imagen. Vuelve a tomar la foto.",
  connection: "Se perdió la conexión con la sala. La página volverá a intentar conectarse.",
  setup: "Revisa la configuración de Supabase y ejecuta el archivo SQL de esta versión.",
};

let room;
let member;
let stream;
let busy = false;
let openingCamera = false;
let ended = false;
let countdownUntil = 0;
let draft;
let viewing = 0;
let downloadUrl;
let finishing = false;
const photos = new Map();
const pendingPhotos = new Set();

function show(el, active) { el.hidden = !active; }

function report(code) {
  ui.error.textContent = messages[code] ?? messages.connection;
  show(ui.error, true);
}

function clearError() { show(ui.error, false); }

async function rpc(action, fields = {}) {
  let response;
  let result;
  try {
    response = await fetch(`${config.supabaseUrl.replace(/\/$/, "")}/rest/v1/rpc/foto_duo_turn`, {
      method: "POST",
      headers: { apikey: config.supabaseKey, "Content-Type": "application/json" },
      body: JSON.stringify({ p_action: action, p_member: member, p_room: room?.room ?? (incomingRoom || null), ...fields }),
      signal: AbortSignal.timeout(6000),
    });
    result = await response.json();
  } catch {
    throw new Error("connection");
  }
  if (!response.ok) throw new Error(Object.hasOwn(messages, result?.message) ? result.message : "setup");
  return result;
}

function ownCount() { return room.slot === 1 ? room.hostCount : room.guestCount; }
function isMyTurn() { return ownCount() < 3 && (room.slot === 1 || room.hostCount === 3); }

function acceptState(next) {
  if (ended || (room && next.revision < room.revision)) return;
  const advanced = room && (room.hostCount !== next.hostCount || room.guestCount !== next.guestCount);
  room = next;
  if (advanced) viewing = 0;
  if (draft && draft.shot <= ownCount()) draft = null;
  if (!isMyTurn() && stream) stopCamera();
  refreshPhotos();
  paint();
}

async function poll() {
  if (ended) return;
  try {
    acceptState(await rpc("state"));
    if (ui.error.textContent === messages.connection) clearError();
  } catch (error) {
    report(error.message);
    if (["room_expired", "room_full", "setup"].includes(error.message)) {
      ended = true;
      stopCamera();
      draft = null;
      photos.clear();
      paintPhoto(ui["left-photo"]);
      paintPhoto(ui["right-photo"]);
      show(ui["left-placeholder"], true);
      show(ui["right-placeholder"], true);
      for (const shot of shots) {
        shot.disabled = true;
        shot.setAttribute("aria-pressed", "false");
        shot.replaceChildren(shot.firstElementChild);
      }
      if (downloadUrl) URL.revokeObjectURL(downloadUrl);
      ui.status.textContent = "Sala no disponible";
      for (const button of document.querySelectorAll(".actions button")) show(button, false);
      show(ui.consent, false);
      show(ui.invitation, false);
      return;
    }
  }
  setTimeout(poll, 1600);
}

async function enterRoom() {
  if (!isConfigured || ui.enter.disabled) return;
  clearError();
  ui.enter.disabled = true;
  try {
    let previous;
    try { previous = incomingRoom && localStorage.getItem(storageKey(incomingRoom)); }
    catch { /* The current tab can still use the room. */ }
    member = uuidPattern.test(previous ?? "") ? previous : crypto.randomUUID();
    acceptState(await rpc(incomingRoom ? "join" : "create"));
    try { localStorage.setItem(storageKey(room.room), member); }
    catch { /* The current tab can still use the room. */ }
    history.replaceState(null, "", `#${room.room}`);
    show(ui.intro, false);
    show(ui.controls, true);
    ui["room-title"].setAttribute("tabindex", "-1");
    ui["room-title"].focus();
    void poll();
  } catch (error) {
    report(error.message);
    ui.enter.disabled = false;
  }
}

function stopCamera() {
  countdownUntil = 0;
  stream?.getTracks().forEach(track => track.stop());
  stream = null;
  ui.preview.srcObject = null;
  show(ui.preview, false);
  show(ui.countdown, false);
}

async function startCamera() {
  if (ended || !isMyTurn() || openingCamera) return;
  openingCamera = true;
  paint();
  clearError();
  try {
    if (!navigator.mediaDevices) throw new Error("https");
    const opened = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user", width: { ideal: 960 }, height: { ideal: 720 } }, audio: false,
    });
    if (ended || !isMyTurn()) {
      opened.getTracks().forEach(track => track.stop());
      return;
    }
    stream = opened;
    const frame = room.slot === 1 ? ui["left-frame"] : ui["right-frame"];
    frame.prepend(ui.preview);
    frame.append(ui.countdown);
    ui.preview.srcObject = stream;
    await ui.preview.play();
    opened.getVideoTracks()[0].addEventListener("ended", () => {
      stopCamera();
      paint();
    }, { once: true });
  } catch (error) {
    stopCamera();
    ui.error.textContent = error.message === "https"
      ? "Abre esta página por HTTPS o localhost para acceder a la cámara."
      : "No se pudo abrir la cámara. Revisa el permiso del navegador o cierra otra aplicación que la esté usando.";
    show(ui.error, true);
  } finally { openingCamera = false; paint(); }
}

function portrait() {
  const video = ui.preview;
  const canvas = document.createElement("canvas");
  canvas.width = 480;
  canvas.height = 640;
  const scale = Math.max(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
  const width = canvas.width / scale;
  const height = canvas.height / scale;
  const ctx = canvas.getContext("2d");
  ctx.translate(canvas.width, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(video, (video.videoWidth - width) / 2, (video.videoHeight - height) / 2,
    width, height, 0, 0, canvas.width, canvas.height);
  for (const quality of [.85, .65, .45]) {
    const source = canvas.toDataURL("image/jpeg", quality);
    if (source.length <= 240000) return source;
  }
  throw new Error("invalid_photo");
}

function turnReady() {
  return !ended && isMyTurn() && Boolean(stream) && ui.preview.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
    && (room.slot === 1 || photos.get(ownCount() + 1)?.[1]);
}

function countdownTick() {
  if (!countdownUntil) return;
  const remaining = countdownUntil - performance.now();
  if (remaining > 0) {
    ui.countdown.textContent = Math.ceil(remaining / 1000);
    return;
  }
  countdownUntil = 0;
  if (!document.hidden && turnReady()) {
    try { draft = { shot: ownCount() + 1, source: portrait() }; }
    catch (error) { report(error.message); }
  }
  paint();
}

async function savePhoto() {
  if (busy || ended || !draft || !isMyTurn()) return;
  busy = true;
  clearError();
  paint();
  const { shot, source } = draft;
  try { acceptState(await rpc("save", { p_shot: shot, p_image: source })); }
  catch (error) { report(error.message); }
  finally { busy = false; paint(); }
}

function loadImage(source) {
  const image = new Image();
  image.src = source;
  return image.decode().then(() => image);
}

function refreshPhotos() {
  const visible = room.slot === 1 || room.hostCount === 3 ? room.hostCount : 0;
  for (let shot = 1; shot <= visible; shot++) {
    const pair = photos.get(shot);
    if ((pair?.[1] && (shot > room.guestCount || pair[2])) || pendingPhotos.has(shot)) continue;
    pendingPhotos.add(shot);
    void rpc("photos", { p_shot: shot })
      .then(async sources => {
        const images = await Promise.all(Object.entries(sources).map(async ([slot, source]) => [slot, await loadImage(source)]));
        if (!ended && images.length) photos.set(shot, { ...photos.get(shot), ...Object.fromEntries(images) });
      })
      .catch(() => { /* The next state poll will retry loading the photo. */ })
      .finally(() => { pendingPhotos.delete(shot); paint(); });
  }
}

function paintPhoto(el, source) {
  if (source && el.getAttribute("src") !== source) el.src = source;
  if (!source) el.removeAttribute("src");
  show(el, Boolean(source));
}

function paint() {
  if (!room || ended) return;
  const host = room.slot === 1;
  const active = isMyTurn();
  const complete = room.guestCount === 3;
  const current = ownCount() + 1;
  const counting = Boolean(countdownUntil);
  const pairedPhoto = photos.get(viewing || (active ? current : complete ? 1 : room.guestCount || room.hostCount));
  const canCapture = Boolean(turnReady());
  const showCamera = Boolean(stream) && active && !draft;
  ui["room-title"].textContent = complete ? "La tira está lista" : active ? `Tu toma ${current} de 3` : "Turno de la otra persona";

  let status;
  if (complete) status = downloadUrl ? "Ya pueden descargar su tira de fotos." : "Armando su tira de fotos…";
  else if (!active && host && !room.paired) status = "Ya guardaste tus tres poses. Comparte la invitación para que la otra persona pueda recrearlas.";
  else if (!active && host) status = `La otra persona ya puede ver tus poses. Lleva ${room.guestCount} de 3 fotos.`;
  else if (!active) status = `Espera a que la otra persona termine. Lleva ${room.hostCount} de 3 fotos.`;
  else if (draft) status = "Revisa tu foto. Puedes usarla o repetirla.";
  else if (counting) status = "¡Haz tu pose!";
  else if (!host && !photos.get(current)?.[1]) status = "Cargando la pose de referencia…";
  else if (!stream) status = host ? "Activa tu cámara y haz tres poses para la otra persona." : "Activa tu cámara para recrear la pose de la izquierda.";
  else status = host ? "Cuando tengas la pose, toma la foto." : "Mira la pose de la izquierda y tómate la foto cuando estés listo.";
  if (ui.status.textContent !== status) ui.status.textContent = status;

  show(ui.invite, host && !room.paired);
  if (room.paired) show(ui.invitation, false);
  show(ui.camera, !stream && active && !draft);
  ui.camera.disabled = openingCamera;
  show(ui.capture, canCapture && !counting && !draft);
  show(ui.cancel, counting);
  show(ui.keep, Boolean(draft));
  ui.keep.disabled = busy;
  show(ui.retry, Boolean(draft));
  ui.retry.disabled = busy;
  show(ui.download, complete);
  ui.download.disabled = !downloadUrl;
  show(ui.consent, Boolean(draft));
  if (draft) ui.consent.textContent = host ? "Al usarla, la otra persona podrá verla al terminar tus tres tomas." : "Al usarla, esta foto se añadirá a la tira compartida.";

  const left = host && active ? draft?.source : pairedPhoto?.[1]?.src;
  const right = !host && active ? draft?.source : pairedPhoto?.[2]?.src;
  show(ui.preview, showCamera);
  paintPhoto(ui["left-photo"], left);
  paintPhoto(ui["right-photo"], right);
  show(ui["left-placeholder"], !left && !(host && showCamera));
  show(ui["right-placeholder"], !right && !(!host && showCamera));
  ui["left-label"].textContent = host ? "Tú" : active ? "Pose de referencia" : "Primera persona";
  ui["right-label"].textContent = host ? "Segunda persona" : "Tú";
  show(ui.countdown, counting);

  shots.forEach((shot, index) => {
    const pair = photos.get(index + 1);
    const size = Object.keys(pair ?? {}).length;
    shot.disabled = !size || active;
    shot.setAttribute("aria-pressed", String(!active && Boolean(pair) && pairedPhoto === pair));
    if (size && shot.children.length !== size + 1) {
      shot.replaceChildren(shot.firstElementChild, ...Object.values(pair).map(image => {
        const copy = image.cloneNode();
        copy.alt = "";
        return copy;
      }));
    }
  });

  if (complete && !finishing && !downloadUrl && [1, 2, 3].every(shot => photos.get(shot)?.[1] && photos.get(shot)?.[2])) {
    void buildStrip();
  }
}

async function buildStrip() {
  finishing = true;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 1024;
    canvas.height = 2224;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff2e5";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#2b203d";
    ctx.textAlign = "center";
    ctx.font = "italic 72px Georgia";
    ctx.fillText("Foto a Dúo", 512, 98);
    for (const shot of [1, 2, 3]) {
      const pair = photos.get(shot);
      const top = 145 + (shot - 1) * 670;
      ctx.drawImage(pair[1], 22, top, 480, 640);
      ctx.drawImage(pair[2], 522, top, 480, 640);
    }
    ctx.font = "25px system-ui";
    ctx.fillText("DOS LUGARES · UNA FOTO", 512, 2160);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", .94));
    if (!blob) throw new Error("invalid_photo");
    if (ended) return;
    downloadUrl = URL.createObjectURL(blob);
    paint();
  } catch (error) { report(error.message); }
  finally { finishing = false; }
}

ui.enter.addEventListener("click", enterRoom);
ui.invite.addEventListener("click", async () => {
  const link = new URL(location.href);
  link.hash = room.room;
  try {
    await navigator.clipboard.writeText(link.href);
    ui.invite.textContent = "Invitación copiada";
    setTimeout(() => { ui.invite.textContent = "Copiar invitación"; }, 2000);
  } catch {
    ui.invitation.value = link.href;
    show(ui.invitation, true);
    ui.invitation.focus();
    ui.invitation.select();
  }
});
ui.camera.addEventListener("click", startCamera);
ui.preview.addEventListener("loadeddata", paint);
ui.capture.addEventListener("click", () => {
  if (!turnReady() || countdownUntil || draft) return;
  clearError();
  countdownUntil = performance.now() + 3000;
  countdownTick();
  paint();
});
ui.cancel.addEventListener("click", () => { countdownUntil = 0; paint(); });
ui.keep.addEventListener("click", savePhoto);
ui.retry.addEventListener("click", () => { draft = null; paint(); });
shots.forEach((shot, index) => shot.addEventListener("click", () => { viewing = index + 1; paint(); }));
ui.download.addEventListener("click", () => {
  if (!downloadUrl) return;
  const link = document.createElement("a");
  link.href = downloadUrl;
  link.download = "Foto_a_Duo.jpg";
  document.body.append(link);
  link.click();
  link.remove();
});
window.addEventListener("pagehide", stopCamera);
document.addEventListener("visibilitychange", () => {
  if (document.hidden && countdownUntil) {
    countdownUntil = 0;
    paint();
  }
});
setInterval(countdownTick, 80);

if (incomingRoom) ui.enter.textContent = "Entrar a la sala";
if (!isConfigured || (incomingRoom && !uuidPattern.test(incomingRoom))) ui.enter.disabled = true;
if (!isConfigured) show(ui.setup, true);
if (incomingRoom && !uuidPattern.test(incomingRoom)) report("room_expired");
