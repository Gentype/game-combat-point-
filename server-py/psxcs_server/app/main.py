"""
PSX-CS backend.

FastAPI + python-socketio. Реализует роутинг комнат по 6-значному коду
и проксирует события игрокам внутри одной комнаты. Геймлогика на клиенте.

События (зеркало с server-node/server.js):
    client -> server:
        "room:create"  ({name})              -> ack({code, players}|{error})
        "room:join"    ({code, name})        -> ack({code, players}|{error})
        "room:leave"
        "match:start"
        "player:pos"   ({x,y,z,yaw,hp,team})
        "player:shot"  ({x,y,z,dx,dy,dz})

    server -> client:
        "room:players" ({code, players})
        "match:start"
        "player:pos"   ({id, ...})
        "player:shot"  ({id, ...})
"""

import secrets
from typing import Any

import socketio
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

# ----------------------------------------------------------------------------
# FastAPI
# ----------------------------------------------------------------------------
app = FastAPI(title="psx-cs backend")

# Disable CORS. Do not remove this for full-stack development.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # Allows all origins
    allow_credentials=True,
    allow_methods=["*"],  # Allows all methods
    allow_headers=["*"],  # Allows all headers
)


# rooms[code] = { "host": sid, "players": {sid: {"name": "..."}} }
rooms: dict[str, dict[str, Any]] = {}

# sid -> code
sid_room: dict[str, str] = {}


@app.get("/healthz")
async def healthz() -> dict[str, Any]:
    return {"status": "ok", "rooms": len(rooms)}


@app.get("/")
async def root() -> dict[str, str]:
    return {"name": "psx-cs", "version": "0.1", "transport": "socket.io"}


@app.get("/rooms")
async def list_rooms() -> JSONResponse:
    """Только для отладки: показывает существующие комнаты (без данных игроков)."""
    return JSONResponse({"rooms": list(rooms.keys())})


# ----------------------------------------------------------------------------
# Socket.IO
# ----------------------------------------------------------------------------
sio = socketio.AsyncServer(
    async_mode="asgi",
    cors_allowed_origins="*",
    ping_timeout=20,
    ping_interval=10,
)


_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def _new_code() -> str:
    while True:
        code = "".join(secrets.choice(_CODE_ALPHABET) for _ in range(6))
        if code not in rooms:
            return code


def _public_players(room: dict[str, Any]) -> list[dict[str, Any]]:
    return [
        {"id": sid, "name": p["name"], "host": sid == room["host"]}
        for sid, p in room["players"].items()
    ]


async def _broadcast_players(code: str) -> None:
    room = rooms.get(code)
    if not room:
        return
    await sio.emit(
        "room:players",
        {"code": code, "players": _public_players(room)},
        room=code,
    )


async def _leave(sid: str) -> None:
    code = sid_room.pop(sid, None)
    if not code:
        return
    room = rooms.get(code)
    if not room:
        return
    room["players"].pop(sid, None)
    await sio.leave_room(sid, code)
    if not room["players"]:
        rooms.pop(code, None)
    else:
        # новый хост — первый оставшийся игрок
        if room["host"] == sid:
            room["host"] = next(iter(room["players"]))
        await _broadcast_players(code)


# --------------------- handlers ---------------------
@sio.event
async def connect(sid: str, environ: dict[str, Any]) -> None:
    print(f"[sio] connect {sid}")


@sio.event
async def disconnect(sid: str) -> None:
    print(f"[sio] disconnect {sid}")
    await _leave(sid)


@sio.on("room:create")
async def on_room_create(sid: str, data: dict[str, Any] | None = None) -> dict[str, Any]:
    data = data or {}
    code = _new_code()
    name = (data.get("name") or "Host")[:24]
    rooms[code] = {"host": sid, "players": {sid: {"name": name}}}
    sid_room[sid] = code
    await sio.enter_room(sid, code)
    await _broadcast_players(code)
    return {"code": code, "players": _public_players(rooms[code])}


@sio.on("room:join")
async def on_room_join(sid: str, data: dict[str, Any] | None = None) -> dict[str, Any]:
    data = data or {}
    code = (data.get("code") or "").upper()
    name = (data.get("name") or "Guest")[:24]
    room = rooms.get(code)
    if not room:
        return {"error": "Комната не найдена"}
    room["players"][sid] = {"name": name}
    sid_room[sid] = code
    await sio.enter_room(sid, code)
    await _broadcast_players(code)
    return {"code": code, "players": _public_players(room)}


@sio.on("room:leave")
async def on_room_leave(sid: str) -> None:
    await _leave(sid)


@sio.on("match:start")
async def on_match_start(sid: str) -> None:
    code = sid_room.get(sid)
    if not code:
        return
    await sio.emit("match:start", room=code)


@sio.on("player:pos")
async def on_player_pos(sid: str, data: dict[str, Any] | None = None) -> None:
    code = sid_room.get(sid)
    if not code or data is None:
        return
    await sio.emit("player:pos", {"id": sid, **data}, room=code, skip_sid=sid)


@sio.on("player:shot")
async def on_player_shot(sid: str, data: dict[str, Any] | None = None) -> None:
    code = sid_room.get(sid)
    if not code or data is None:
        return
    await sio.emit("player:shot", {"id": sid, **data}, room=code, skip_sid=sid)


# ----------------------------------------------------------------------------
# Mount the Socket.IO ASGI sub-app at /socket.io. We keep `app` as the FastAPI
# instance (required by the deploy tool); requests to /socket.io are delegated
# to the python-socketio ASGI handler which speaks the Socket.IO protocol.
# ----------------------------------------------------------------------------
app.mount("/socket.io", socketio.ASGIApp(sio, socketio_path=""))
