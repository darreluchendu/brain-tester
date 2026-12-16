"""Core game logic for the letter word game (rules v2).

Pure functions (grader assignment, scoring, totals) are database-free and
unit-tested; the DB glue at the bottom is driven by app/socket.py's event
handlers. Each round a player files four cells (NAME, ANIMAL, PLACE, THING,
all starting with the picked letter); one peer Marker grades each player's
whole row; blind Disputes raised during grading are arbitrated by the
validator at scoring. Rules are frozen by the resolutions on issues #3, #4
and #5 plus the 2026-12-16 revisions recorded in CONTEXT.md.
"""
from __future__ import annotations

import random
from datetime import datetime, timezone
from typing import Optional

from sqlalchemy.orm import Session as DBSession

from . import models, validation

# --- frozen rule constants (issues #3/#4/#5 + 2026-12-16 revisions) ---
DEFAULT_COUNTDOWN_SECONDS = 30   # host may override per round; starts at first submission
CATEGORIES = ("name", "animal", "place", "thing")  # rules v2: one cell per category per round
UNIQUE_POINTS = 10               # valid answer no other valid answer matches IN ITS CATEGORY
SHARED_POINTS = 5                # valid answer matching 1+ other valid answer in the same category
DISPUTE_TRANSFER = 3             # per resolved dispute: loser pays winner
MIN_PLAYERS_TO_START = 2


def assign_graders(submitter_ids: list[str], candidate_ids: list[str]) -> dict[str, str]:
    """Injective submitter -> grader map; no self-grading, graders all distinct.

    Graders may be non-submitters. Retries a shuffled greedy pass; falls back
    to a rotation derangement among submitters when a perfect assignment is
    impossible (fewer candidates than submitters). A single submitter with no
    other candidate yields {} — that answer is validator-managed (valid unless
    disputed, suggestion shown).
    """
    for _ in range(100):
        assignment: dict[str, str] = {}
        pool = list(candidate_ids)
        random.shuffle(pool)
        used: set[str] = set()
        failed = False
        for sid in submitter_ids:
            pick = next((c for c in pool if c != sid and c not in used), None)
            if pick is None:
                failed = True
                break
            assignment[sid] = pick
            used.add(pick)
        if not failed:
            return assignment
    # Guaranteed derangement fallback: rotate by one (valid for n >= 2).
    n = len(submitter_ids)
    if n < 2:
        return {}
    return {submitter_ids[i]: submitter_ids[(i + 1) % n] for i in range(n)}


def arbitration_valid(answer_text: str, letter: str, category: str) -> bool:
    """Validator verdict — final authority for disputed answers and the
    fallback for cells no Marker graded (host force-end). NAME: letter-match
    only; ANIMAL/PLACE/THING: category corpus with plural fallback."""
    return validation.validate_in_category(answer_text, letter, category)


def compute_round_scores(
    letter: str,
    answers: list[dict],
    grades_by_answer: dict[str, bool],
    disputes: list[dict],
) -> tuple[list[dict], list[dict]]:
    """Pure scoring core for one scored round (rules v2).

    answers: [{answer_id, player_id, category, text}]
    grades_by_answer: {answer_id(str) -> marker verdict bool}
    disputes: [{answer_id, disputer_id}]

    Validity per answer: disputed -> validator arbitration (overrides marker);
    graded -> marker verdict (final say); ungraded -> validator suggestion
    (host force-end fallback). Points among VALID answers only, shared-ness is
    PER CATEGORY: same canonical word filed in the same category by 2+ valid
    answers -> 5 each; unique within its category -> 10. Every resolved
    dispute transfers 3 points from the losing side to the winner (upheld:
    submitter loses; rejected: disputer loses).

    Returns (results, transfers); results carry per-cell points and validity.
    """
    valid_cells: dict[tuple[str, str], int] = {}
    for a in answers:
        if _answer_valid(a, letter, grades_by_answer, disputes):
            key = (a.get("category") or "", validation.canonical(a["text"]))
            valid_cells[key] = valid_cells.get(key, 0) + 1

    results = []
    for a in answers:
        valid = _answer_valid(a, letter, grades_by_answer, disputes)
        key = (a.get("category") or "", validation.canonical(a["text"]))
        points = 0
        if valid:
            points = UNIQUE_POINTS if valid_cells[key] == 1 else SHARED_POINTS
        results.append({
            "answer_id": a["answer_id"],
            "player_id": a["player_id"],
            "category": a.get("category"),
            "text": a["text"],
            "valid": valid,
            "points": points,
        })

    transfers = []
    by_answer_id = {str(a["answer_id"]): a for a in answers}
    for d in disputes:
        ans = by_answer_id.get(str(d["answer_id"]))
        if ans is None:
            continue
        upheld = not arbitration_valid(ans["text"], letter, ans.get("category") or "")  # validator says invalid
        winner_id = d["disputer_id"] if upheld else ans["player_id"]
        loser_id = ans["player_id"] if upheld else d["disputer_id"]
        transfers.append({
            "answer_id": d["answer_id"],
            "upheld": upheld,
            "winner_id": winner_id,
            "loser_id": loser_id,
            "points": DISPUTE_TRANSFER,
        })
    return results, transfers


def _answer_valid(answer: dict, letter: str, grades_by_answer: dict, disputes: list) -> bool:
    cat = answer.get("category") or ""
    disputed = any(str(d["answer_id"]) == str(answer["answer_id"]) for d in disputes)
    if disputed:
        return arbitration_valid(answer["text"], letter, cat)  # validator arbitrates
    aid = str(answer["answer_id"])
    if aid in grades_by_answer:
        return grades_by_answer[aid]  # marker has final say
    return arbitration_valid(answer["text"], letter, cat)  # force-end fallback


def compute_totals(results_by_round: list[list[dict]], transfers_by_round: list[list[dict]]) -> dict[str, int]:
    """Player-id (str) -> running total across scored rounds, incl. dispute transfers."""
    totals: dict[str, int] = {}
    for results in results_by_round:
        for r in results:
            pid = str(r["player_id"])
            totals[pid] = totals.get(pid, 0) + r["points"]
    for transfers in transfers_by_round:
        for t in transfers:
            w = str(t["winner_id"])
            l = str(t["loser_id"])
            totals[w] = totals.get(w, 0) + t["points"]
            totals[l] = totals.get(l, 0) - t["points"]
    return totals


# --------------------------------------------------------------------------
# DB glue — used by socket.py event handlers. Each function takes an open
# DBSession and returns plain data for emission; socket.py owns timing tasks
# and socket emission.
# --------------------------------------------------------------------------

def get_or_create_player(db: DBSession, session: models.Session, display_name: str) -> models.Player:
    """Rejoin-under-same-name (issue #4): reuse the most recent Player row for
    this session+name so answers and points survive a disconnect. Display names
    are cosmetic in an anonymous game; collisions are accepted for MVP."""
    existing = (
        db.query(models.Player)
        .filter(models.Player.session_id == session.id, models.Player.display_name == display_name)
        .order_by(models.Player.joined_at.desc())
        .first()
    )
    if existing:
        existing.last_seen = datetime.now(timezone.utc)
        return existing
    player = models.Player(session_id=session.id, display_name=display_name, is_host=False)
    db.add(player)
    db.flush()
    return player


def unused_letters(db: DBSession, session: models.Session) -> set[str]:
    """Letters never used in this session's rounds (no repeats until all 26 used)."""
    used = {r.letter.lower() for r in db.query(models.Round).filter(models.Round.session_id == session.id).all() if r.letter}
    return {chr(c) for c in range(ord("a"), ord("z") + 1)} - used


def next_picker(db: DBSession, session: models.Session, connected_ids: set[str]) -> Optional[models.Player]:
    """Rotate through players by join order; skip players with no active
    connection (an absent picker would stall the round). None if nobody is connected."""
    players = (
        db.query(models.Player)
        .filter(models.Player.session_id == session.id)
        .order_by(models.Player.joined_at.asc())
        .all()
    )
    if not players:
        return None
    last = (
        db.query(models.Round)
        .filter(models.Round.session_id == session.id, models.Round.picker_player_id.isnot(None))
        .order_by(models.Round.created_at.desc())
        .first()
    )
    start_idx = 0
    if last:
        for i, p in enumerate(players):
            if str(p.id) == str(last.picker_player_id):
                start_idx = (i + 1) % len(players)
                break
    for offset in range(len(players)):
        candidate = players[(start_idx + offset) % len(players)]
        if str(candidate.id) in connected_ids:
            return candidate
    return None


def create_round(db: DBSession, session: models.Session, picker: models.Player, countdown: int) -> models.Round:
    rnd = models.Round(session_id=session.id, picker_player_id=picker.id, countdown_seconds=countdown, status="picking")
    db.add(rnd)
    db.flush()
    return rnd


def begin_submission(db: DBSession, rnd: models.Round, letter: str) -> None:
    rnd.letter = letter.lower()
    rnd.status = "submitting"
    db.flush()


def record_submission(db: DBSession, rnd: models.Round, player: models.Player, category: str, text: str) -> Optional[models.Answer]:
    """One Answer per player per CATEGORY per round (rules v2); letter-match
    enforced (canonical form). Returns None if the category is unknown, the
    cell is already submitted, or the text fails the letter check."""
    if category not in CATEGORIES:
        return None
    existing = (
        db.query(models.Answer)
        .filter(models.Answer.round_id == rnd.id, models.Answer.player_id == player.id,
                models.Answer.category == category)
        .first()
    )
    if existing:
        return None
    canon = validation.canonical(text)
    if not canon or canon[0] != rnd.letter:
        return None
    answer = models.Answer(round_id=rnd.id, player_id=player.id, category=category, text=text)
    db.add(answer)
    db.flush()
    return answer


def record_dispute(db: DBSession, rnd: models.Round, player: models.Player, answer: models.Answer) -> Optional[models.Dispute]:
    """Disputes open only during the grading phase (rules v2); blind — the
    raise reveals the word. Limits: not the submitter's own cell; ONE dispute
    per answer per round (first come wins — the DB unique constraint on
    answer_id is the race arbiter); ONE dispute per player per round."""
    if rnd.status != "grading":
        return None
    if str(answer.player_id) == str(player.id):
        return None
    if db.query(models.Dispute).filter(models.Dispute.answer_id == answer.id).first():
        return None  # answer already disputed this round
    already = (
        db.query(models.Dispute)
        .join(models.Answer, models.Dispute.answer_id == models.Answer.id)
        .filter(models.Answer.round_id == rnd.id, models.Dispute.disputer_player_id == player.id)
        .first()
    )
    if already:
        return None  # one dispute per player per round
    dispute = models.Dispute(answer_id=answer.id, disputer_player_id=player.id)
    db.add(dispute)
    db.flush()
    return dispute


def grading_payload(db: DBSession, rnd: models.Round) -> dict:
    """Grading-phase data: one ROW per submitting player with their filed
    answers and the assigned marker. Words + suggestions travel ONLY in the
    private grading_task emits (socket.py splits the public callouts from the
    private tasks). Built from the stored grader_map, so it is safe to
    re-emit when clients resume mid-grading."""
    answers = db.query(models.Answer).filter(models.Answer.round_id == rnd.id).all()
    players_by_id = {str(p.id): p for p in db.query(models.Player).filter(models.Player.session_id == rnd.session_id).all()}
    grader_map = rnd.grader_map or {}
    rows: dict[str, dict] = {}
    for a in answers:
        target = str(a.player_id)
        row = rows.get(target)
        if row is None:
            tp = players_by_id.get(target)
            row = rows[target] = {
                "player_id": target,
                "player_name": tp.display_name if tp else "?",
                "grader_id": grader_map.get(target),
                "answers": [],
            }
        row["answers"].append({
            "answer_id": str(a.id),
            "category": a.category,
            "text": a.text,
            "suggestion": arbitration_valid(a.text, rnd.letter or "", a.category or ""),
        })
    for row in rows.values():
        gp = players_by_id.get(row["grader_id"]) if row["grader_id"] else None
        row["grader_name"] = gp.display_name if gp else None
    return {"round_id": str(rnd.id), "letter": rnd.letter, "rows": list(rows.values())}


def begin_grading(db: DBSession, rnd: models.Round, all_player_ids: list[str]) -> dict:
    """Transition submitting -> grading: assign one marker per submitting
    player row (injective, no self-grading) and build the payload. No
    deadline — grading waits for every marker; the host can force-end it."""
    answers = db.query(models.Answer).filter(models.Answer.round_id == rnd.id).all()
    submitter_ids = sorted({str(a.player_id) for a in answers})
    rnd.grader_map = assign_graders(submitter_ids, all_player_ids) if submitter_ids else {}
    rnd.status = "grading"
    db.flush()
    return grading_payload(db, rnd)


def record_grade(db: DBSession, rnd: models.Round, grader: models.Player, answer_id, valid: bool) -> Optional[models.Grade]:
    """Marker has final say; only the assigned grader may grade, once per answer."""
    if rnd.status != "grading":
        return None
    answer = db.query(models.Answer).filter(models.Answer.id == answer_id).first()
    if answer is None or str(answer.round_id) != str(rnd.id):
        return None
    assigned = rnd.grader_map.get(str(answer.player_id)) if rnd.grader_map else None
    if assigned is None or str(assigned) != str(grader.id):
        return None
    existing = db.query(models.Grade).filter(models.Grade.answer_id == answer.id).first()
    if existing:
        return None
    grade = models.Grade(answer_id=answer.id, grader_player_id=grader.id, valid=valid)
    db.add(grade)
    db.flush()
    return grade


def score_round(db: DBSession, rnd: models.Round) -> dict:
    """Grades + disputes -> final round results, transfers, session totals
    (flag-and-recompute: everything derives from stored rows)."""
    answers = db.query(models.Answer).filter(models.Answer.round_id == rnd.id).all()
    grades = {str(g.answer_id): g.valid for g in _grades_for_round(db, rnd.id)}
    disputes = _disputes_for_round(db, rnd.id)
    answer_dicts = [{"answer_id": str(a.id), "player_id": str(a.player_id), "category": a.category, "text": a.text} for a in answers]
    results, transfers = compute_round_scores(rnd.letter or "", answer_dicts, grades, disputes)
    rnd.status = "scored"
    rnd.scored_at = datetime.now(timezone.utc)
    db.flush()
    totals = compute_totals_for_session(db, rnd.session_id)
    return {"round_id": str(rnd.id), "letter": rnd.letter, "results": results, "transfers": transfers, "totals": totals}


def _grades_for_round(db: DBSession, round_id) -> list[models.Grade]:
    return db.query(models.Grade).join(models.Answer, models.Grade.answer_id == models.Answer.id).filter(models.Answer.round_id == round_id).all()


def _disputes_for_round(db: DBSession, round_id) -> list[dict]:
    return [{"answer_id": str(d.answer_id), "disputer_id": str(d.disputer_player_id)}
            for d in db.query(models.Dispute).join(models.Answer, models.Dispute.answer_id == models.Answer.id).filter(models.Answer.round_id == round_id).all()]


def round_results(db: DBSession, rnd: models.Round) -> tuple[list[dict], list[dict]]:
    """Read-only (answer_id, player_id, category, text, valid, points) results
    and transfers for one already-scored round. No mutation — safe for
    resume snapshots and the scoreboard details feed."""
    answers = db.query(models.Answer).filter(models.Answer.round_id == rnd.id).all()
    grades = {str(g.answer_id): g.valid for g in _grades_for_round(db, rnd.id)}
    disputes = _disputes_for_round(db, rnd.id)
    answer_dicts = [{"answer_id": str(a.id), "player_id": str(a.player_id), "category": a.category, "text": a.text} for a in answers]
    return compute_round_scores(rnd.letter or "", answer_dicts, grades, disputes)


def compute_totals_for_session(db: DBSession, session_id) -> dict[str, int]:
    """Recompute running totals for the session from all scored rounds."""
    rounds = db.query(models.Round).filter(models.Round.session_id == session_id, models.Round.status == "scored").order_by(models.Round.created_at.asc()).all()
    all_results, all_transfers = [], []
    for rnd in rounds:
        results, transfers = round_results(db, rnd)
        all_results.append(results)
        all_transfers.append(transfers)
    return compute_totals(all_results, all_transfers)


def winner(db: DBSession, session: models.Session) -> Optional[models.Player]:
    """Highest total wins; ties break by earliest join (players are queried
    in join order and max() keeps the first best)."""
    totals = compute_totals_for_session(db, session.id)
    players = db.query(models.Player).filter(models.Player.session_id == session.id).order_by(models.Player.joined_at.asc()).all()
    if not players:
        return None
    return max(players, key=lambda p: totals.get(str(p.id), 0))
