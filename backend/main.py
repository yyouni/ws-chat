import asyncio
import logging
from contextlib import asynccontextmanager
from typing import Annotated

import asyncpg
from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, StringConstraints, ValidationError, field_validator


logger = logging.getLogger(__name__)


class IncomingMessage(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, max_length=40)] = ""
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]

    @field_validator("name", "text")
    @classmethod
    def reject_null_byte(cls, value: str) -> str:
        if "\x00" in value:
            raise ValueError("PostgreSQL text cannot contain a null byte")
        return value


@asynccontextmanager
async def lifespan(app: FastAPI):
    # asyncpg uses the standard PGHOST, PGDATABASE, PGUSER and PGPASSWORD variables.
    async with asyncpg.create_pool(min_size=1, max_size=5, command_timeout=5) as pool:
        await pool.execute("""
            CREATE TABLE IF NOT EXISTS messages (
                id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                name varchar(40) NOT NULL,
                text varchar(1000) NOT NULL,
                created_at timestamptz NOT NULL DEFAULT now()
            )
        """)
        app.state.pool = pool
        app.state.clients = set()
        app.state.chat_lock = asyncio.Lock()
        yield


app = FastAPI(lifespan=lifespan)


@app.get("/api/health")
async def health():
    try:
        await app.state.pool.fetchval("SELECT 1", timeout=2)
    except (asyncpg.PostgresError, OSError, TimeoutError) as error:
        raise HTTPException(status_code=503, detail="Database unavailable") from error
    return {"status": "ok"}


def serialize_message(row):
    return {**dict(row), "created_at": row["created_at"].isoformat()}


async def send_message(client: WebSocket, sender: WebSocket, message: dict):
    try:
        await client.send_json({
            "type": "sent" if client is sender else "message",
            "message": message,
        })
    except (WebSocketDisconnect, OSError):
        app.state.clients.discard(client)


@app.websocket("/ws")
async def chat(websocket: WebSocket):
    pool = app.state.pool
    clients = app.state.clients
    lock = app.state.chat_lock

    await websocket.accept()
    try:
        # Use the same lock as publishing so history and live messages have no gap.
        async with lock:
            rows = await pool.fetch("""
                SELECT id, name, text, created_at
                FROM messages ORDER BY id DESC LIMIT 100
            """)
            history = [serialize_message(row) for row in reversed(rows)]
            await websocket.send_json({"type": "history", "messages": history})
            clients.add(websocket)

        while True:
            event = await websocket.receive()
            if event["type"] == "websocket.disconnect":
                break

            async with lock:
                try:
                    incoming = IncomingMessage.model_validate_json(event.get("text") or "")
                except ValidationError:
                    await websocket.send_json({
                        "type": "error",
                        "error": "Введите сообщение до 1000 символов и имя до 40 символов.",
                    })
                    continue

                try:
                    row = await pool.fetchrow("""
                        INSERT INTO messages (name, text) VALUES ($1, $2)
                        RETURNING id, name, text, created_at
                    """, incoming.name or "Гость", incoming.text)
                except (asyncpg.PostgresError, OSError, TimeoutError):
                    logger.exception("Could not save chat message")
                    await websocket.send_json({
                        "type": "error",
                        "error": "Не удалось сохранить сообщение. Попробуйте ещё раз.",
                    })
                    continue

                message = serialize_message(row)
                await asyncio.gather(*(send_message(client, websocket, message) for client in clients))
    except WebSocketDisconnect:
        pass
    finally:
        clients.discard(websocket)
