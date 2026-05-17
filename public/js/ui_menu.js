/* =================================================================
 * ui_menu.js
 * Меню, лобби, экран комнаты.
 * Кнопка «Играть» -> экран выбора режима (Создать / Войти по коду / Оффлайн).
 * Слайдер сложности ботов сохраняется в localStorage.
 * ================================================================= */

export const UI = {
  state: {
    diff: localStorage.getItem("psxcs_diff") || "medium",
    roomCode: null,
    isHost: false,
    mode: null,   // "online" | "offline"
  },
  el: {},
};

function $(sel) { return document.querySelector(sel); }

function showScreen(id) {
  document.querySelectorAll(".screen").forEach(s => s.classList.remove("show"));
  document.getElementById(id).classList.add("show");
}

export function toast(msg, ms = 1800) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove("show"), ms);
}

export function setHUD({ hp, ammo, k, d, ct, t, time, msg }) {
  if (hp   !== undefined) $("#hud-hp").textContent   = hp;
  if (ammo !== undefined) $("#hud-ammo").textContent = ammo;
  if (k !== undefined || d !== undefined) {
    const cur = $("#hud-kd").textContent.split("/");
    const kk = k ?? cur[0]; const dd = d ?? cur[1];
    $("#hud-kd").textContent = `${kk}/${dd}`;
  }
  if (ct !== undefined) $("#score-ct").textContent = ct;
  if (t  !== undefined) $("#score-t").textContent  = t;
  if (time !== undefined) $("#hud-timer").textContent = time;
  if (msg !== undefined) $("#hud-msg").textContent  = msg;
}

/* === API чтобы main.js мог зацепиться === */
UI.callbacks = {
  onStartMatch: null,      // (opts) => void
  onLeaveMatch: null,      // () => void
  onCreateRoom: null,      // () => void
  onJoinRoom:   null,      // (code) => void
  onOfflineStart: null,    // () => void
  onDifficultyChange: null,// (diff) => void
};

function wireMenu() {
  // diff segmented buttons
  document.querySelectorAll(".seg-btn").forEach(b => {
    if (b.dataset.diff === UI.state.diff) b.classList.add("active");
    b.addEventListener("click", () => {
      document.querySelectorAll(".seg-btn").forEach(x => x.classList.remove("active"));
      b.classList.add("active");
      UI.state.diff = b.dataset.diff;
      localStorage.setItem("psxcs_diff", UI.state.diff);
      UI.callbacks.onDifficultyChange?.(UI.state.diff);
      toast(`Сложность: ${UI.state.diff.toUpperCase()}`);
    });
  });

  $("#btn-play").addEventListener("click", () => showScreen("screen-lobby"));
  $("#btn-back-menu").addEventListener("click", () => showScreen("screen-menu"));

  $("#btn-create-room").addEventListener("click", () => {
    UI.state.mode = "online";
    UI.state.isHost = true;
    UI.callbacks.onCreateRoom?.();
  });

  $("#btn-join-room").addEventListener("click", () => {
    const code = $("#input-room-code").value.trim().toUpperCase();
    if (code.length < 4) { toast("Введи код 4-6 символов"); return; }
    UI.state.mode = "online";
    UI.state.isHost = false;
    UI.state.roomCode = code;
    UI.callbacks.onJoinRoom?.(code);
  });

  $("#btn-offline").addEventListener("click", () => {
    UI.state.mode = "offline";
    UI.callbacks.onOfflineStart?.();
  });

  $("#btn-start-match").addEventListener("click", () => {
    UI.callbacks.onStartMatch?.({
      mode: UI.state.mode,
      diff: UI.state.diff,
      isHost: UI.state.isHost,
      code: UI.state.roomCode,
    });
  });

  $("#btn-leave-room").addEventListener("click", () => {
    UI.callbacks.onLeaveMatch?.();
    showScreen("screen-lobby");
  });

  $("#btn-exit-match").addEventListener("click", () => {
    UI.callbacks.onLeaveMatch?.();
    document.getElementById("pause-overlay").classList.remove("show");
    showScreen("screen-menu");
  });

  $("#btn-resume").addEventListener("click", () => {
    document.getElementById("pause-overlay").classList.remove("show");
  });

  // ESC -> pause (только если в игре)
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && document.getElementById("screen-game").classList.contains("show")) {
      document.getElementById("pause-overlay").classList.toggle("show");
    }
  });
}

export function showRoomScreen(code, players) {
  $("#room-code-display").textContent = (code || "------").toUpperCase();
  const list = $("#player-list");
  list.innerHTML = "";
  (players || []).forEach(p => {
    const row = document.createElement("div");
    row.textContent = `• ${p.name || p.id} ${p.host ? "(host)" : ""}`;
    list.appendChild(row);
  });
  showScreen("screen-room");
}

export function showGameScreen() { showScreen("screen-game"); }
export function showMenu()       { showScreen("screen-menu"); }
export function showLobby()      { showScreen("screen-lobby"); }

document.addEventListener("DOMContentLoaded", wireMenu);
