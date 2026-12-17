# backend/app/socket.py
"""Socket.IO event handlers for the letter word game (issue #10).

Client -> server events:
    join_session     {public_id, username}
    start_game       {countdown?}          host only; session must be waiting
    pick_letter      {letter}              round picker only
    submit_answer    {category, text}      one cell per player per round (rules v2)
    dispute_answer   {answer_id}           any player except the submitter's row, while grading; blind
    set_countdown    {seconds}             host only, before the first submission
    grade_row        {target_player_id, grades:{answer_id: valid}}
                                          assigned marker only; grades the whole row at once
    force_end_grading {}                   host only; scores now, ungraded cells fall back to the validator
    end_game         {}                    host only
    restart_session  {}                    host only; resets scores/letters, keeps players

Server -> client events:
    session_state    full snapshot (state, players, totals, active round w/ live submissions)
    player_joined    {player_id, display_name}      to room
    player_left      {player_id}                    to room (all sockets gone; away badge)
    host_changed     {player_id, display_name}      to room (host migration, after grace)
    round_started    {round_id, picker_id, picker_name, countdown_seconds, letter?}
    letter_chosen    {round_id, letter}             to room
    countdown_started {round_id, ends_at}           to room (first submission starts it)
    countdown_updated {countdown_seconds}           to room (host override)
    submission       {round_id, answer_id, player_id, name,  to room (NO words — v2 hides them)
                     category}
    submission_ok    {round_id, answer_id, category, text}   to the submitter only
    dispute_raised   {round_id, answer_id, category, text,   to room (the dispute REVEALS the word)
                     player_id, player_name, disputer_id, disputer_name}
    grading_started  {round_id, letter,                   to room (callouts only — NO words)
                     callouts:[{target_player_id, target_name, grader_id, grader_name}]}
    grading_task     {round_id, rows:[{player_id, player_name, grader_id, grader_name,
                     answers:[{answer_id, category, text, suggestion}]}]}   to each marker only
    grade_progress   {round_id, graded, total}      to room
    round_scored     {round_id, letter, results:[{player_id, name, text, valid, points}],
                     transfers:[{answer_id, upheld, winner_id, loser_id, points}], totals}
    game_ended       {winner_id, winner_name, totals}
    waiting_for_players {}                         no connected player can act
    error            {msg}                         to the offending sid

All game state lives in Postgres (issues #4/#5): on (re)join the client gets a
full session_state snapshot and any missed transitions (backend restart,
expired timers) are applied lazily before the snapshot is emitted. Display
names are cosmetic; identity is the Player row, reused on rejoin-by-name.
"""
import asyncio
import logging
import os
import uuid
from datetime import datetime, timedelta, timezone

import socketio
from socketio import AsyncRedisManager

from .db import SessionLocal
from . import game, models

logger = logging.getLogger("uvicorn.error")

# Enable Redis Manager for multi-instance deployments
redis_url = os.getenv("REDIS_URL", "redis://localhost:6379")
mgr = AsyncRedisManager(redis_url)

# Create Socket.IO server with Redis manager
sio = socketio.AsyncServer(
    async_mode="asgi",
    client_manager=mgr,  # This is the key change!
    cors_allowed_origins="*"
)

# sid -> player id (str); player id (str) -> live sids. Drives picker rotation,
# host migration and connection status in snapshots.
_sid_player: dict[str, str] = {}
_player_sids: dict[str, set[str]] = {}
_details_sids: dict[str, set[str]] = {}

# Background timers (countdown), keyed by round id. Each re-checks DB status
# before acting, so a stale task after a restart or game end is a harmless
# no-op. Grading has NO deadline (rules v2): the host can force-end it.
_timers: dict[str, asyncio.Task] = {}

# Host migration grace: a disconnected host keeps the crown for this many
# seconds so a page refresh or brief network drop does not hand it over.
_HOST_GRACE_SECONDS = 10.0
_host_grace_tasks: dict[str, asyncio.Task] = {}


def _cancel_host_migration(player_id: str) -> None:
    task = _host_grace_tasks.pop(player_id, None)
    if task and not task.done():
        task.cancel()


def _schedule_host_migration(player_id: str) -> None:
    _cancel_host_migration(player_id)
    _host_grace_tasks[player_id] = asyncio.create_task(_migrate_host_after_grace(player_id))


async def _migrate_host_after_grace(player_id: str) -> None:
    try:
        await asyncio.sleep(_HOST_GRACE_SECONDS)
    except asyncio.CancelledError:
        return
    _host_grace_tasks.pop(player_id, None)
    if _connected(player_id):  # reconnected within the grace window
        return
    db = SessionLocal()
    try:
        player = db.get(models.Player, uuid.UUID(player_id))
        if player is None or not player.is_host:
            return
        session = db.get(models.Session, player.session_id)
        # Longest-connected player takes over.
        candidates = db.query(models.Player).filter(
            models.Player.session_id == session.id,
            models.Player.id != player.id,
        ).order_by(models.Player.joined_at.asc()).all()
        for candidate in candidates:
            if _connected(candidate.id):
                player.is_host = False
                candidate.is_host = True
                db.commit()
                await _emit_room_event(db, session, "host_changed", {"player_id": str(candidate.id), "display_name": candidate.display_name})
                await _session_state(db, session, _room(session))
                break
    finally:
        db.close()


def _room(session) -> str:
    return f"session:{session.public_id}"


def _connected(player_id) -> bool:
    return bool(_player_sids.get(str(player_id)))


def _connected_ids(db, session) -> set[str]:
    """Player ids (str) with at least one live socket."""
    return {str(p.id) for p in db.query(models.Player).filter(models.Player.session_id == session.id).all() if _connected(p.id)}


def _active_round(db, session):
    """Latest round that is not scored or ended."""
    return (
        db.query(models.Round)
        .filter(models.Round.session_id == session.id, models.Round.status.in_(("picking", "submitting", "grading")))
        .order_by(models.Round.created_at.desc())
        .first()
    )


async def _sender_player(sid, db):
    """Resolve the Player row behind a sid (None if not joined / stale)."""
    data = await sio.get_session(sid) or {}
    player_id = data.get("player_id")
    if not player_id:
        return None
    try:
        return db.query(models.Player).filter(models.Player.id == uuid.UUID(player_id)).first()
    except ValueError:
        return None


async def _session_state(db, session, to, for_player_id=None):
    """Full snapshot for resume: players, totals, active round incl. live
    submission progress and disputes. Words are hidden (rules v2) — only a
    private snapshot (for_player_id set) additionally carries that player's
    own filed cells."""
    players = db.query(models.Player).filter(models.Player.session_id == session.id).order_by(models.Player.joined_at.asc()).all()
    players_by_id = {str(p.id): p for p in players}
    rnd = _active_round(db, session)
    payload = {
        "state": session.state,
        "players": [{"id": str(p.id), "name": p.display_name, "is_host": p.is_host, "connected": _connected(p.id)} for p in players],
        "totals": game.compute_totals_for_session(db, session.id),
        "round": None,
    }
    if rnd:
        answers = db.query(models.Answer).filter(models.Answer.round_id == rnd.id).order_by(models.Answer.submitted_at.asc()).all()
        payload["round"] = {
            "id": str(rnd.id),
            "letter": rnd.letter,
            "status": rnd.status,
            "picker_id": str(rnd.picker_player_id) if rnd.picker_player_id else None,
            "picker_name": players_by_id[str(rnd.picker_player_id)].display_name if rnd.picker_player_id else None,
            "countdown_seconds": rnd.countdown_seconds,
            "countdown_end_at": rnd.countdown_end_at.isoformat() if rnd.countdown_end_at else None,
            "submissions": [{"answer_id": str(a.id), "player_id": str(a.player_id), "name": players_by_id.get(str(a.player_id)).display_name if str(a.player_id) in players_by_id else "?", "category": a.category} for a in answers],
            "disputes": [{"answer_id": str(d.answer_id), "disputer_id": str(d.disputer_player_id)}
                         for d in db.query(models.Dispute).join(models.Answer, models.Dispute.answer_id == models.Answer.id).filter(models.Answer.round_id == rnd.id).all()],
        }
        if for_player_id:
            payload["round"]["my_answers"] = [
                {"answer_id": str(a.id), "category": a.category, "text": a.text}
                for a in answers if str(a.player_id) == str(for_player_id)
            ]
    scored = (
        db.query(models.Round)
        .filter(models.Round.session_id == session.id, models.Round.status == "scored")
        .order_by(models.Round.created_at.asc())
        .all()
    )
    payload["settled"] = {"rounds": len(scored), "letter": scored[-1].letter if scored else None}
    if for_player_id:
        # Own-only resume history: past letters with MY words; everyone else's
        # words live behind the Scoreboard > Details button (issue #17).
        hist = []
        for r in scored:
            results, transfers = game.round_results(db, r)
            hist.append({
                "letter": r.letter,
                "results": [
                    {**res, "text": res["text"] if str(res["player_id"]) == str(for_player_id) else None}
                    for res in results
                ],
                "transfers": transfers,
            })
        payload["history"] = hist
    await sio.emit("session_state", payload, to=to)


async def _emit_room_event(db, session, event, payload):
    await sio.emit(event, payload, room=_room(session))


def _details_payload(db, session) -> dict:
    """Full-transparency feed for Scoreboard > Details: every player's every
    submission for every FINISHED round (the live round is excluded until it
    settles). Only ever pushed to sids with the Details tab open."""
    players_by_id = {
        str(p.id): p
        for p in db.query(models.Player).filter(models.Player.session_id == session.id).all()
    }
    rounds = (
        db.query(models.Round)
        .filter(models.Round.session_id == session.id, models.Round.status == "scored")
        .order_by(models.Round.created_at.asc())
        .all()
    )
    out = []
    for rnd in rounds:
        results, transfers = game.round_results(db, rnd)
        disputes = [
            {"answer_id": str(d.answer_id), "disputer_name": players_by_id[str(d.disputer_player_id)].display_name}
            for d in db.query(models.Dispute)
            .join(models.Answer, models.Dispute.answer_id == models.Answer.id)
            .filter(models.Answer.round_id == rnd.id)
            .all()
        ]
        out.append({"letter": rnd.letter, "results": results, "transfers": transfers, "disputes": disputes})
    return {"rounds": out}


async def _push_details(db, session) -> None:
    sids = _details_sids.get(str(session.id))
    if not sids:
        return
    feed = _details_payload(db, session)
    for sid in list(sids):
        await sio.emit("scoreboard_details", feed, to=sid)


async def _session_for_sid(sid, db):
    player_id = _sid_player.get(sid)
    if not player_id:
        return None
    player = db.get(models.Player, uuid.UUID(player_id))
    return db.get(models.Session, player.session_id) if player else None


@sio.event
async def open_scoreboard_details(sid, data=None):
    db = SessionLocal()
    try:
        session = await _session_for_sid(sid, db)
        if session is None:
            await sio.emit("error", {"msg": "Join a session first"}, to=sid)
            return
        _details_sids.setdefault(str(session.id), set()).add(sid)
        await sio.emit("scoreboard_details", _details_payload(db, session), to=sid)
    finally:
        db.close()


@sio.event
async def close_scoreboard_details(sid, data=None):
    db = SessionLocal()
    try:
        session = await _session_for_sid(sid, db)
        if session is None:
            return
        _details_sids.get(str(session.id), set()).discard(sid)
    finally:
        db.close()


async def _broadcast_grading(db, session, payload):
    """Public grading info is callouts ONLY (rules v2: words are hidden during
    grading — no text, no suggestions); each connected marker gets a private
    grading_task with their assigned row(s) incl. the validator suggestions."""
    callouts = [{"target_player_id": r["player_id"], "target_name": r["player_name"],
                 "grader_id": r["grader_id"], "grader_name": r["grader_name"]} for r in payload["rows"]]
    await _emit_room_event(db, session, "grading_started", {
        "round_id": payload["round_id"], "letter": payload["letter"], "callouts": callouts,
    })
    for grader_id in {r["grader_id"] for r in payload["rows"] if r["grader_id"]}:
        tasks = [r for r in payload["rows"] if r["grader_id"] == grader_id]
        for sid in _player_sids.get(grader_id, set()):
            await sio.emit("grading_task", {"round_id": payload["round_id"], "rows": tasks}, to=sid)


async def _score_and_continue(db, session, rnd):
    """Score the round, broadcast results, then either end the game (all 26
    letters used) or start the next round with the rotated picker."""
    payload = game.score_round(db, rnd)
    db.commit()
    # Per-client: a player's own words stay visible; everyone else's results
    # ride with text stripped (issue #17 — full reveal lives behind Details).
    base = {**payload, "letter": rnd.letter}
    # _player_sids is process-global (every session); score results must only
    # reach this session's players or concurrent games leak and corrupt state.
    member_ids = {str(p.id) for p in db.query(models.Player).filter(models.Player.session_id == session.id).all()}
    for player_id, sids in list(_player_sids.items()):
        if player_id not in member_ids:
            continue
        stripped = {
            **base,
            "results": [
                {**res, "text": res["text"] if str(res["player_id"]) == str(player_id) else None}
                for res in payload["results"]
            ],
        }
        for sid in sids:
            await sio.emit("round_scored", stripped, to=sid)
    await _push_details(db, session)
    if not game.unused_letters(db, session):
        session.state = "ended"
        db.commit()
        win = game.winner(db, session)
        await _emit_room_event(db, session, "game_ended", {
            "winner_id": str(win.id) if win else None,
            "winner_name": win.display_name if win else None,
            "totals": payload["totals"],
        })
        return
    picker = game.next_picker(db, session, _connected_ids(db, session))
    if picker is None:
        await _emit_room_event(db, session, "waiting_for_players", {})
        return
    rnd = game.create_round(db, session, picker, rnd.countdown_seconds)
    db.commit()
    await _emit_room_event(db, session, "round_started", {
        "round_id": str(rnd.id),
        "picker_id": str(picker.id),
        "picker_name": picker.display_name,
        "countdown_seconds": rnd.countdown_seconds,
    })
    # Full snapshot so clients drop the scored-round screen cleanly.
    await _session_state(db, session, _room(session))


async def _lazy_advance(db, session):
    """Apply missed transitions before a snapshot (backend restart, expired
    timers). Mirrors the task-driven path so state never goes stale."""
    rnd = _active_round(db, session)
    if rnd is None:
        return
    now = datetime.now(timezone.utc)
    all_player_ids = [str(p.id) for p in db.query(models.Player).filter(models.Player.session_id == session.id).all()]
    if rnd.status == "submitting" and rnd.countdown_end_at and rnd.countdown_end_at <= now:
        payload = game.begin_grading(db, rnd, all_player_ids)
        db.commit()
        await _broadcast_grading(db, session, payload)
        return
    if rnd.status == "grading":
        answers = db.query(models.Answer).filter(models.Answer.round_id == rnd.id).count()
        graded = db.query(models.Grade).join(models.Answer, models.Grade.answer_id == models.Answer.id).filter(models.Answer.round_id == rnd.id).count()
        if graded >= answers:
            await _score_and_continue(db, session, rnd)
            return
        # Grading still open: re-broadcast tasks so resumed markers see them.
        await _broadcast_grading(db, session, game.grading_payload(db, rnd))


async def _start_round(db, session, countdown: int):
    """Create the next round for a connected picker (used by start/restart)."""
    picker = game.next_picker(db, session, _connected_ids(db, session))
    if picker is None:
        return None
    rnd = game.create_round(db, session, picker, countdown)
    db.commit()
    await _emit_room_event(db, session, "round_started", {
        "round_id": str(rnd.id),
        "picker_id": str(picker.id),
        "picker_name": picker.display_name,
        "countdown_seconds": rnd.countdown_seconds,
    })
    return rnd


@sio.event
async def connect(sid, environ):
    logger.info("Client connected: %s", sid)


@sio.event
async def disconnect(sid):
    logger.info("Client disconnected: %s", sid)
    for sids in _details_sids.values():
        sids.discard(sid)
    player_id = _sid_player.pop(sid, None)
    if not player_id:
        return
    sids = _player_sids.get(player_id, set())
    sids.discard(sid)
    if not sids:
        _player_sids.pop(player_id, None)
        db = SessionLocal()
        try:
            player = db.get(models.Player, uuid.UUID(player_id))
            if player is None:
                return
            session = db.get(models.Session, player.session_id)
            # Tell the room this player went away (roster row flips to "(away)").
            await _emit_room_event(db, session, "player_left", {"player_id": player_id})
            # Host migration waits a grace period so a quick refresh does not
            # hand the crown over; a rejoin cancels it.
            if player.is_host:
                _schedule_host_migration(player_id)
        finally:
            db.close()


@sio.event
async def join_session(sid, data):
    public_id = (data or {}).get("public_id")
    username = ((data or {}).get("username") or "anon").strip()[:40] or "anon"
    db = SessionLocal()
    try:
        session = db.query(models.Session).filter(models.Session.public_id == public_id).first()
        if not session:
            await sio.emit("error", {"msg": "Invalid session"}, to=sid)
            return
        await _lazy_advance(db, session)
        player = game.get_or_create_player(db, session, username)
        _cancel_host_migration(str(player.id))  # rejoin within grace keeps host
        if session.state == "waiting" and not any(p.is_host for p in db.query(models.Player).filter(models.Player.session_id == session.id).all()):
            player.is_host = True
        db.commit()
        _sid_player[sid] = str(player.id)
        _player_sids.setdefault(str(player.id), set()).add(sid)
        await sio.save_session(sid, {"public_id": public_id, "username": username, "player_id": str(player.id)})
        await sio.enter_room(sid, _room(session))
        # tell THIS client who it is (the room event is for everyone else)
        await sio.emit("join_ok", {"player_id": str(player.id), "display_name": username}, to=sid)
        await _emit_room_event(db, session, "player_joined", {"player_id": str(player.id), "display_name": username})
        await _session_state(db, session, sid, for_player_id=str(player.id))
    finally:
        db.close()


@sio.event
async def start_game(sid, data):
    db = SessionLocal()
    try:
        player = await _sender_player(sid, db)
        if player is None or not player.is_host:
            await sio.emit("error", {"msg": "Only the host can start the game"}, to=sid)
            return
        session = db.get(models.Session, player.session_id)
        if session.state != "waiting":
            await sio.emit("error", {"msg": "Game already started"}, to=sid)
            return
        player_count = db.query(models.Player).filter(models.Player.session_id == session.id).count()
        if player_count < game.MIN_PLAYERS_TO_START:
            await sio.emit("error", {"msg": f"Need at least {game.MIN_PLAYERS_TO_START} players"}, to=sid)
            return
        countdown = int((data or {}).get("countdown") or game.DEFAULT_COUNTDOWN_SECONDS)
        countdown = max(5, min(300, countdown))
        session.state = "playing"
        db.commit()
        await _start_round(db, session, countdown)
        await _session_state(db, session, _room(session))
    finally:
        db.close()


@sio.event
async def pick_letter(sid, data):
    db = SessionLocal()
    try:
        player = await _sender_player(sid, db)
        if player is None:
            return
        session = db.get(models.Session, player.session_id)
        rnd = _active_round(db, session)
        if rnd is None or rnd.status != "picking":
            await sio.emit("error", {"msg": "No round is picking right now"}, to=sid)
            return
        if str(rnd.picker_player_id) != str(player.id):
            await sio.emit("error", {"msg": "Only the round picker can choose the letter"}, to=sid)
            return
        letter = ((data or {}).get("letter") or "").strip()
        if len(letter) != 1 or letter.lower() not in game.unused_letters(db, session):
            await sio.emit("error", {"msg": "Letter must be a single unused A-Z character"}, to=sid)
            return
        game.begin_submission(db, rnd, letter)
        db.commit()
        await _emit_room_event(db, session, "letter_chosen", {"round_id": str(rnd.id), "letter": letter.lower()})
    finally:
        db.close()


@sio.event
async def submit_answer(sid, data):
    db = SessionLocal()
    try:
        player = await _sender_player(sid, db)
        if player is None:
            return
        session = db.get(models.Session, player.session_id)
        rnd = _active_round(db, session)
        if rnd is None or rnd.status != "submitting":
            await sio.emit("error", {"msg": "No round is open for submissions"}, to=sid)
            return
        category = (data or {}).get("category") or ""
        text = (data or {}).get("text") or ""
        answer = game.record_submission(db, rnd, player, category, text)
        if answer is None:
            await sio.emit("error", {"msg": "Rejected: unknown category, wrong letter, empty, or cell already submitted"}, to=sid)
            return
        db.commit()
        # Words stay private (rules v2): the room sees progress, the submitter sees confirmation.
        await _emit_room_event(db, session, "submission", {
            "round_id": str(rnd.id),
            "answer_id": str(answer.id),
            "player_id": str(player.id),
            "name": player.display_name,
            "category": answer.category,
        })
        await sio.emit("submission_ok", {
            "round_id": str(rnd.id),
            "answer_id": str(answer.id),
            "category": answer.category,
            "text": answer.text,
        }, to=sid)
        # Countdown starts with the FIRST submission (issue #4).
        if rnd.countdown_end_at is None:
            rnd.countdown_end_at = datetime.now(timezone.utc) + timedelta(seconds=rnd.countdown_seconds)
            db.commit()
            await _emit_room_event(db, session, "countdown_started", {"round_id": str(rnd.id), "ends_at": rnd.countdown_end_at.isoformat()})
            _timers[str(rnd.id)] = asyncio.create_task(_countdown_task(str(rnd.id)))
    finally:
        db.close()


async def _countdown_task(round_id_str: str):
    db = SessionLocal()
    try:
        rnd = db.get(models.Round, uuid.UUID(round_id_str))
        if rnd is None or rnd.countdown_end_at is None:
            return
        delay = max(0.0, (rnd.countdown_end_at - datetime.now(timezone.utc)).total_seconds())
        await asyncio.sleep(delay)
        rnd = db.get(models.Round, uuid.UUID(round_id_str))
        if rnd is None or rnd.status != "submitting":
            return
        session = db.get(models.Session, rnd.session_id)
        all_player_ids = [str(p.id) for p in db.query(models.Player).filter(models.Player.session_id == session.id).all()]
        payload = game.begin_grading(db, rnd, all_player_ids)
        db.commit()
        await _broadcast_grading(db, session, payload)
    finally:
        db.close()


@sio.event
async def set_countdown(sid, data):
    db = SessionLocal()
    try:
        player = await _sender_player(sid, db)
        if player is None or not player.is_host:
            await sio.emit("error", {"msg": "Only the host can set the countdown"}, to=sid)
            return
        session = db.get(models.Session, player.session_id)
        rnd = _active_round(db, session)
        if rnd is None or rnd.status != "submitting" or rnd.countdown_end_at is not None:
            await sio.emit("error", {"msg": "Countdown can only be set before the first submission"}, to=sid)
            return
        seconds = max(5, min(300, int((data or {}).get("seconds") or 30)))
        rnd.countdown_seconds = seconds
        db.commit()
        await _emit_room_event(db, session, "countdown_updated", {"round_id": str(rnd.id), "countdown_seconds": seconds})
    finally:
        db.close()


@sio.event
async def dispute_answer(sid, data):
    db = SessionLocal()
    try:
        player = await _sender_player(sid, db)
        if player is None:
            return
        session = db.get(models.Session, player.session_id)
        rnd = _active_round(db, session)
        if rnd is None or rnd.status != "grading":
            await sio.emit("error", {"msg": "Disputes are open only while a round is grading"}, to=sid)
            return
        try:
            answer_id = uuid.UUID((data or {}).get("answer_id") or "")
        except ValueError:
            await sio.emit("error", {"msg": "Invalid answer id"}, to=sid)
            return
        answer = db.get(models.Answer, answer_id)
        if answer is None or str(answer.round_id) != str(rnd.id):
            await sio.emit("error", {"msg": "Answer not found in this round"}, to=sid)
            return
        dispute = game.record_dispute(db, rnd, player, answer)
        if dispute is None:
            await sio.emit("error", {"msg": "Cannot dispute: own row, answer already disputed, or you already disputed this round"}, to=sid)
            return
        db.commit()
        # The dispute act REVEALS the word publicly (rules v2).
        submitter = db.get(models.Player, answer.player_id)
        await _emit_room_event(db, session, "dispute_raised", {
            "round_id": str(rnd.id),
            "answer_id": str(answer.id),
            "category": answer.category,
            "text": answer.text,
            "player_id": str(answer.player_id),
            "player_name": submitter.display_name if submitter else "?",
            "disputer_id": str(player.id),
            "disputer_name": player.display_name,
        })
    finally:
        db.close()


@sio.event
async def grade_row(sid, data):
    """Marker grades their assigned player's WHOLE row in one emit (rules v2:
    grades: {answer_id(str): valid}). record_grade enforces the assignment
    and the one-grade-per-answer invariant per cell."""
    db = SessionLocal()
    try:
        player = await _sender_player(sid, db)
        if player is None:
            return
        session = db.get(models.Session, player.session_id)
        rnd = _active_round(db, session)
        if rnd is None or rnd.status != "grading":
            await sio.emit("error", {"msg": "No round is open for grading"}, to=sid)
            return
        grades = (data or {}).get("grades") or {}
        if not isinstance(grades, dict) or not grades:
            await sio.emit("error", {"msg": "grades must be a non-empty {answer_id: valid} map"}, to=sid)
            return
        graded_any = False
        for answer_id_str, valid in grades.items():
            try:
                answer_id = uuid.UUID(answer_id_str)
            except (ValueError, TypeError):
                continue
            grade = game.record_grade(db, rnd, player, answer_id, bool(valid))
            if grade is not None:
                graded_any = True
        if not graded_any:
            await sio.emit("error", {"msg": "Nothing graded: not your assignment or row already graded"}, to=sid)
            return
        db.commit()
        total = db.query(models.Answer).filter(models.Answer.round_id == rnd.id).count()
        graded = db.query(models.Grade).join(models.Answer, models.Grade.answer_id == models.Answer.id).filter(models.Answer.round_id == rnd.id).count()
        await _emit_room_event(db, session, "grade_progress", {"round_id": str(rnd.id), "graded": graded, "total": total})
        if graded >= total:
            await _score_and_continue(db, session, rnd)
    finally:
        db.close()


@sio.event
async def force_end_grading(sid, data=None):
    """Host escape hatch (rules v2): grading has no timer; the host may end it
    early — cells no marker graded fall back to the validator at scoring."""
    db = SessionLocal()
    try:
        player = await _sender_player(sid, db)
        if player is None or not player.is_host:
            await sio.emit("error", {"msg": "Only the host can force-end grading"}, to=sid)
            return
        session = db.get(models.Session, player.session_id)
        rnd = _active_round(db, session)
        if rnd is None or rnd.status != "grading":
            await sio.emit("error", {"msg": "No round is open for grading"}, to=sid)
            return
        await _score_and_continue(db, session, rnd)
    finally:
        db.close()


@sio.event
async def end_game(sid, data=None):
    """data=None: python-socketio omits the payload arg when the client emits
    with no data — the default keeps both call shapes working."""
    db = SessionLocal()
    try:
        player = await _sender_player(sid, db)
        if player is None or not player.is_host:
            await sio.emit("error", {"msg": "Only the host can end the game"}, to=sid)
            return
        session = db.get(models.Session, player.session_id)
        if session.state == "ended":
            await sio.emit("error", {"msg": "Game already ended"}, to=sid)
            return
        session.state = "ended"
        db.commit()
        win = game.winner(db, session)
        await _emit_room_event(db, session, "game_ended", {
            "winner_id": str(win.id) if win else None,
            "winner_name": win.display_name if win else None,
            "totals": game.compute_totals_for_session(db, session.id),
        })
    finally:
        db.close()


@sio.event
async def restart_session(sid, data=None):
    """Host-only rematch: reset scores and letter rotation, keep players."""
    db = SessionLocal()
    try:
        player = await _sender_player(sid, db)
        if player is None or not player.is_host:
            await sio.emit("error", {"msg": "Only the host can restart"}, to=sid)
            return
        session = db.get(models.Session, player.session_id)
        # Deleting rounds cascades answers/grades/disputes (FK CASCADE).
        db.query(models.Round).filter(models.Round.session_id == session.id).delete()
        session.state = "playing"
        db.commit()
        await _start_round(db, session, game.DEFAULT_COUNTDOWN_SECONDS)
        await _session_state(db, session, _room(session))
    finally:
        db.close()
