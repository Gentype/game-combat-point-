"""Quick socket.io smoke test against a running uvicorn.

Usage: poetry run python tests/smoke_socket.py
"""

import asyncio
import socketio


async def main() -> None:
    a = socketio.AsyncClient()
    b = socketio.AsyncClient()

    a_players: list = []
    b_players: list = []
    a_match = asyncio.Event()
    b_match = asyncio.Event()

    @a.on("room:players")
    async def _ap(info):
        a_players[:] = info["players"]

    @b.on("room:players")
    async def _bp(info):
        b_players[:] = info["players"]

    @a.on("match:start")
    async def _am():
        a_match.set()

    @b.on("match:start")
    async def _bm():
        b_match.set()

    await a.connect("http://localhost:8000")
    await b.connect("http://localhost:8000")

    ack = await a.call("room:create", {"name": "A"})
    print("create ack:", ack)
    code = ack["code"]
    assert len(code) == 6, "code length"

    ack2 = await b.call("room:join", {"code": code, "name": "B"})
    print("join ack:", ack2)
    assert "error" not in ack2, ack2

    # Give the room:players broadcast a moment to arrive.
    await asyncio.sleep(0.2)
    print("a sees players:", a_players)
    print("b sees players:", b_players)
    assert len(a_players) == 2 and len(b_players) == 2

    await a.emit("match:start")
    await asyncio.wait_for(b_match.wait(), timeout=2.0)
    print("match:start propagated -> OK")

    # player:pos relay
    received = asyncio.Event()
    payload = {}

    @b.on("player:pos")
    async def _pp(d):
        payload.update(d)
        received.set()

    await a.emit("player:pos", {"x": 1.0, "y": 0.0, "z": 2.0, "yaw": 0.5, "hp": 100, "team": "CT"})
    await asyncio.wait_for(received.wait(), timeout=2.0)
    print("player:pos relay:", payload)
    assert payload["x"] == 1.0 and payload["team"] == "CT"

    await a.disconnect()
    await b.disconnect()
    print("OK — all socket.io smoke checks passed")


if __name__ == "__main__":
    asyncio.run(main())
