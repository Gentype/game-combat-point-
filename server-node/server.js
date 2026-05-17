/* =================================================================
 * server.js — Node.js + Socket.IO сервер для psx-cs.
 *
 * Запуск:
 *   cd server-node
 *   npm install
 *   node server.js     # слушает :3000
 *
 * Этот сервер ничего не знает о геймплее — он только маршрутизирует
 * комнаты и проксирует события игрокам в одной комнате.
 * Геймлогика (HP, попадания) считается клиентами для упрощения.
 * ================================================================= */

const http = require("http");
const path = require("path");
const fs   = require("fs");
const { Server } = require("socket.io");

/* Очень минимальный статик‑сервер для public/ */
function serveStatic(req, res) {
  const safePath = path.normalize(req.url.split("?")[0]).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(__dirname, "..", "public", safePath === "/" ? "index.html" : safePath);
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      return res.end("Not Found");
    }
    const ext = path.extname(filePath).toLowerCase();
    const ct = {
      ".html": "text/html; charset=utf-8",
      ".js":   "text/javascript; charset=utf-8",
      ".css":  "text/css; charset=utf-8",
      ".json": "application/json",
      ".glb":  "model/gltf-binary",
      ".gltf": "model/gltf+json",
      ".png":  "image/png",
      ".jpg":  "image/jpeg",
    }[ext] || "application/octet-stream";
    res.writeHead(200, { "Content-Type": ct, "Access-Control-Allow-Origin": "*" });
    res.end(data);
  });
}

const httpServer = http.createServer(serveStatic);
const io = new Server(httpServer, {
  cors: { origin: "*" },
});

/* room storage: { code: { players: {socketId: {name, host}}, host } } */
const rooms = new Map();

function newCode() {
  const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 6; i++) code += A[Math.floor(Math.random() * A.length)];
  return code;
}

function publicPlayers(room) {
  return Object.entries(room.players).map(([id, p]) => ({ id, name: p.name, host: id === room.host }));
}

io.on("connection", (socket) => {
  console.log("[srv] connected", socket.id);

  socket.on("room:create", ({ name } = {}, ack) => {
    let code;
    do { code = newCode(); } while (rooms.has(code));
    const room = { players: { [socket.id]: { name: name || "Host" } }, host: socket.id };
    rooms.set(code, room);
    socket.join(code);
    socket.data.room = code;
    ack?.({ code, players: publicPlayers(room) });
    io.to(code).emit("room:players", { code, players: publicPlayers(room) });
  });

  socket.on("room:join", ({ code, name } = {}, ack) => {
    code = (code || "").toUpperCase();
    const room = rooms.get(code);
    if (!room) return ack?.({ error: "Комната не найдена" });
    room.players[socket.id] = { name: name || "Guest" };
    socket.join(code);
    socket.data.room = code;
    ack?.({ code, players: publicPlayers(room) });
    io.to(code).emit("room:players", { code, players: publicPlayers(room) });
  });

  socket.on("room:leave", () => leave(socket));
  socket.on("disconnect", () => leave(socket));

  socket.on("match:start", () => {
    const code = socket.data.room;
    if (!code) return;
    io.to(code).emit("match:start");
  });

  socket.on("player:pos", (payload) => {
    const code = socket.data.room;
    if (!code) return;
    socket.to(code).volatile.emit("player:pos", { id: socket.id, ...payload });
  });

  socket.on("player:shot", (payload) => {
    const code = socket.data.room;
    if (!code) return;
    socket.to(code).emit("player:shot", { id: socket.id, ...payload });
  });
});

function leave(socket) {
  const code = socket.data.room;
  if (!code) return;
  const room = rooms.get(code);
  if (!room) return;
  delete room.players[socket.id];
  if (Object.keys(room.players).length === 0) {
    rooms.delete(code);
  } else {
    // если ушёл хост — назначим нового
    if (room.host === socket.id) room.host = Object.keys(room.players)[0];
    io.to(code).emit("room:players", { code, players: publicPlayers(room) });
  }
  socket.leave(code);
  socket.data.room = null;
}

const PORT = process.env.PORT || 3000;
httpServer.listen(PORT, () => {
  console.log(`[srv] psx-cs server on http://localhost:${PORT}`);
});
