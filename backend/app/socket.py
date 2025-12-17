# backend/app/socket.py
import os
import socketio
import logging
from .db import SessionLocal
from sqlalchemy.orm import Session
from . import models
import random
import string
from fastapi import Depends

logger = logging.getLogger("uvicorn.error")

# Enable Redis Manager for multi-instance deployments
from socketio import AsyncRedisManager

# Connect to Redis
redis_url = os.getenv("REDIS_URL", "redis://localhost:6379")
mgr = AsyncRedisManager(redis_url)

# Create Socket.IO server with Redis manager
sio = socketio.AsyncServer(
    async_mode="asgi",
    client_manager=mgr,  # This is the key change!
    cors_allowed_origins="*"
)

def random_token(n=6):
    return "".join(random.choices(string.ascii_letters + string.digits, k=n))

async def _validate_session(public_id: str):
    db = SessionLocal()
    try:
        return db.query(models.Session).filter(models.Session.public_id == public_id).first()
    finally:
        db.close()

@sio.event
async def connect(sid, environ):
    logger.info("Client connected: %s", sid)

@sio.event
async def disconnect(sid):
    logger.info("Client disconnected: %s", sid)

@sio.event
async def join_session(sid, data):
    public_id = data.get("public_id")
    username = data.get("username", "anon")
    session = await _validate_session(public_id)
    if not session:
        await sio.emit("error", {"msg": "Invalid session"}, to=sid)
        return
    room = f"session:{public_id}"
    await sio.save_session(sid, {"public_id": public_id, "username": username})
    await sio.enter_room(sid, room)
    await sio.emit("player_joined", {"username": username}, room=room)
