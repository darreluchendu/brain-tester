import os
import socketio
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from .db import engine, Base, SessionLocal
from . import models, socket
from fastapi import Request
from sqlalchemy.exc import IntegrityError
import random, string

# create DB tables on startup for dev (replace with Alembic in prod)
Base.metadata.create_all(bind=engine)

app = FastAPI(title="brain-tester API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# Mount Socket.IO at its own path. (The scaffold mounted a wrapper whose
# fallback was `app` itself at "/" — every plain HTTP request recursed
# app -> ASGIApp -> app until RecursionError.)
app.mount("/socket.io", socketio.ASGIApp(socket.sio))

def random_token(n=6):
    return "".join(random.choices(string.ascii_letters + string.digits, k=n))

@app.post("/api/sessions")
def create_session(payload: dict):
    """
    payload: { host_username?: string }
    returns { public_id }
    """
    host_username = payload.get("host_username") if isinstance(payload, dict) else None
    db = SessionLocal()
    try:
        # create host user (if provided)
        host_user_id = None
        if host_username:
            u = models.User(username=host_username)
            db.add(u)
            db.flush()
            host_user_id = u.id

        public_id = random_token(6)
        s = models.Session(public_id=public_id, host_user_id=host_user_id)
        db.add(s)
        db.commit()
        return {"public_id": public_id}
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=500, detail="Could not create session")
    finally:
        db.close()

@app.get("/api/sessions/{public_id}")
def get_session(public_id: str):
    db = SessionLocal()
    try:
        s = db.query(models.Session).filter(models.Session.public_id == public_id).first()
        if not s:
            raise HTTPException(status_code=404, detail="Session not found")
        return {"public_id": s.public_id, "state": s.state}
    finally:
        db.close()