import uuid
from sqlalchemy import Column, String, Integer, JSON, DateTime, Boolean, ForeignKey, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import UUID
from .db import Base

class User(Base):
    __tablename__ = "users"
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    username = Column(String, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

class Session(Base):
    __tablename__ = "sessions"
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    public_id = Column(String(16), unique=True, nullable=False)
    host_user_id = Column(UUID(as_uuid=True), ForeignKey("users.id"), nullable=True)
    state = Column(String, default="waiting")
    settings = Column(JSON, default={})
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

class Player(Base):
    __tablename__ = "players"
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    session_id = Column(UUID(as_uuid=True), ForeignKey("sessions.id", ondelete="CASCADE"))
    user_id = Column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"))
    display_name = Column(String, nullable=False)
    is_host = Column(Boolean, default=False)
    joined_at = Column(DateTime(timezone=True), server_default=func.now())
    last_seen = Column(DateTime(timezone=True))

class Round(Base):
    """One turn of the game: letter pick, submissions, peer grading, scoring.

    status: picking -> submitting -> grading -> scored (or ended if the Host
    stops the game mid-round). grader_map holds the per-round random
    derangement (submitter player id -> marker player id, as strings): each
    Marker grades their target's whole row (all 4 categories). There is no
    grading deadline — grading waits for every Marker, and the Host can
    force-end it (ungraded rows then fall back to the validator). The map is
    stored so a backend restart can resume grading.
    """
    __tablename__ = "rounds"
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    session_id = Column(UUID(as_uuid=True), ForeignKey("sessions.id", ondelete="CASCADE"), nullable=False)
    picker_player_id = Column(UUID(as_uuid=True), ForeignKey("players.id"), nullable=True)
    letter = Column(String(1))  # NULL until the Picker chooses
    countdown_seconds = Column(Integer, default=30, nullable=False)
    status = Column(String, default="picking", nullable=False)
    grader_map = Column(JSON)  # submitter player id (str) -> marker player id (str)
    countdown_end_at = Column(DateTime(timezone=True))  # set when the first Answer arrives
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    scored_at = Column(DateTime(timezone=True))

class Answer(Base):
    """A Player's submission in a Round — one per player per CATEGORY (rules
    v2): name, animal, place, thing. A blank cell is simply an absent row.

    text is uncapped (issue #5: no max-length rule); it is NOT corpus-checked
    on submission (only the letter must match) — validity comes from the peer
    Marker grading the player's row, and the validator arbitrates Disputes at
    scoring time (NAME: letter-match only; others: the category corpus).
    """
    __tablename__ = "answers"
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    round_id = Column(UUID(as_uuid=True), ForeignKey("rounds.id", ondelete="CASCADE"), nullable=False)
    player_id = Column(UUID(as_uuid=True), ForeignKey("players.id"), nullable=False)
    category = Column(String(8), nullable=False)  # name | animal | place | thing
    text = Column(String, nullable=False)
    submitted_at = Column(DateTime(timezone=True), server_default=func.now())
    __table_args__ = (UniqueConstraint("round_id", "player_id", "category", name="uq_answer_round_player_category"),)

class Grade(Base):
    """A Marker's verdict on one Answer.

    An absent row means ungraded: the Marker never submitted (there is no
    grading timer — grading waits; the Host's force-end then scores ungraded
    rows via the validator suggestion). The derangement guarantees every row
    has a peer Marker, so a graded player's own answers are always graded by
    someone else.
    """
    __tablename__ = "grades"
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    answer_id = Column(UUID(as_uuid=True), ForeignKey("answers.id", ondelete="CASCADE"), nullable=False, unique=True)
    grader_player_id = Column(UUID(as_uuid=True), ForeignKey("players.id"), nullable=False)
    valid = Column(Boolean, nullable=False)
    graded_at = Column(DateTime(timezone=True), server_default=func.now())

class Dispute(Base):
    """A blind flag that an Answer fails Validation (rules v2).

    Raised only during the grading phase, targeting (player, category); the
    raise reveals the word publicly. Limits: ONE dispute per answer per round
    (first come wins — the DB unique constraint is the race arbiter) and one
    per player per round (app-level check). Arbitrated by the validator at
    scoring (final authority, overriding the Marker). Every resolved dispute
    transfers 3 points from the losing side to the winning side — outcome is
    derived at scoring, not stored here.
    """
    __tablename__ = "disputes"
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    answer_id = Column(UUID(as_uuid=True), ForeignKey("answers.id", ondelete="CASCADE"), nullable=False)
    disputer_player_id = Column(UUID(as_uuid=True), ForeignKey("players.id"), nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    __table_args__ = (UniqueConstraint("answer_id", name="uq_dispute_answer"),)