/* =================================================================
 * network.js
 * Socket.IO клиент: подключение к серверу, создание/вход в комнату.
 *
 * Сервер должен поддерживать события:
 *   client -> server:
 *     "room:create"   ()                          -> ack({ code, players })
 *     "room:join"     ({ code, name })            -> ack({ code, players } | { error })
 *     "room:leave"    ()
 *     "match:start"   ()
 *     "player:pos"    ({ x,y,z,yaw,hp,team })
 *     "player:shot"   ({ x,y,z,dx,dy,dz })
 *   server -> client:
 *     "room:players"  ({ code, players })
 *     "match:start"   ()
 *     "player:pos"    ({ id, x,y,z,yaw,hp,team })
 *     "player:shot"   ({ id, x,y,z,dx,dy,dz })
 *
 * BACKEND_URL подменяется при деплое (см. window.PSX_BACKEND).
 * ================================================================= */

const DEFAULT_LOCAL = "http://localhost:3000";
// Глобал может быть задан до загрузки скрипта (см. index.html / deploy).
const BACKEND_URL = (typeof window !== "undefined" && window.PSX_BACKEND) || DEFAULT_LOCAL;

export const Net = {
  socket: null,
  connected: false,
  roomCode: null,
  myId: null,

  /* === callbacks (main.js устанавливает) === */
  onPlayersUpdated: null,    // ({ code, players })
  onMatchStart:     null,
  onRemotePos:      null,    // ({ id, ... })
  onRemoteShot:     null,
  onTick:           null,    // дёргается каждые ~50мс для отправки своих данных

  connect() {
    return new Promise((resolve, reject) => {
      if (this.connected) return resolve();
      if (typeof io === "undefined") {
        console.warn("[net] socket.io не загружен — оффлайн-режим");
        return reject(new Error("socket.io недоступен"));
      }
      this.socket = io(BACKEND_URL, {
        transports: ["websocket", "polling"],
        reconnection: true,
      });

      this.socket.on("connect", () => {
        this.connected = true;
        this.myId = this.socket.id;
        console.log("[net] connected as", this.myId);
        this._installTickLoop();
        resolve();
      });

      this.socket.on("connect_error", (err) => {
        console.warn("[net] connect_error", err.message);
        reject(err);
      });

      this.socket.on("room:players", (info) => {
        this.roomCode = info.code;
        this.onPlayersUpdated?.(info);
      });
      this.socket.on("match:start", () => this.onMatchStart?.());
      this.socket.on("player:pos",  (d) => this.onRemotePos?.(d));
      this.socket.on("player:shot", (d) => this.onRemoteShot?.(d));

      this.socket.on("disconnect", () => {
        this.connected = false;
        console.log("[net] disconnected");
      });
    });
  },

  createRoom(name = "Player") {
    return new Promise((resolve, reject) => {
      this.socket.emit("room:create", { name }, (ack) => {
        if (ack?.error) return reject(ack.error);
        this.roomCode = ack.code;
        resolve(ack);
      });
    });
  },

  joinRoom(code, name = "Player") {
    return new Promise((resolve, reject) => {
      this.socket.emit("room:join", { code, name }, (ack) => {
        if (ack?.error) return reject(ack.error);
        this.roomCode = ack.code;
        resolve(ack);
      });
    });
  },

  leaveRoom() {
    if (!this.connected) return;
    this.socket.emit("room:leave");
    this.roomCode = null;
  },

  startMatch() {
    if (!this.connected) return;
    this.socket.emit("match:start");
  },

  sendPos(payload) {
    if (!this.connected) return;
    this.socket.volatile.emit("player:pos", payload);
  },

  sendShot(payload) {
    if (!this.connected) return;
    this.socket.emit("player:shot", payload);
  },

  _installTickLoop() {
    if (this._tickInterval) clearInterval(this._tickInterval);
    this._tickInterval = setInterval(() => this.onTick?.(), 50);
  },
};
