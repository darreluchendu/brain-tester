# brain-tester

A playable multiplayer letter word game. Anonymous Players join a Session with a code, take turns picking Letters, fill four cells — **Name, Animal, Place, Thing** — with words starting with the Round's Letter, peer Markers grade whole rows, and Disputes (raised blind, revealed on dispute) are arbitrated by a Validation wordlist corpus with 3-point loser-pays-winner transfers. The Host ends the game; the highest Total wins.

## Quick start

```bash
docker compose up --build
```

- Frontend: http://localhost:3000 — create a Session, share the code, players join.
- API / sockets: http://localhost:8000 (FastAPI + python-socketio, Redis message queue).
- `local.env` (committed) carries the local dev credentials for Postgres/Redis and the frontend URLs — no `.env` setup needed.
- Postgres data and Redis state persist in named volumes; `docker compose down -v` wipes them.

Backend and frontend containers mount their source directories with hot reload (`uvicorn --reload`, `npm run dev`), so edits apply without a rebuild.

## How a round works (rules v2)

1. The Host starts the game with a Countdown (default 30 s); the Round's **Picker** chooses an unused Letter.
2. Everyone fills their four cells — Name needs only the Letter; Animal/Place/Thing are graded against the Validation corpus. Cells may be left empty; at most one Answer per cell.
3. The Countdown starts on the first submission and ends the submission phase.
4. **Grading** (untimed): each Player's row is graded by a different peer Marker (derangement — nobody grades their own). Markers see Validation suggestions and send one batch of per-cell verdicts; their say is final. The Host can force-end grading — ungraded cells fall back to the validator.
5. **Disputes**: while grading, any Player may flag another's cell (not their own). The flag is blind — it reveals only whose cell and which category; disputing reveals the word publicly. One Dispute per Answer and per Player per Round.
6. **Scoring**: 10 points for an Answer unique among valid Answers in its category, 5 if shared, 0 if invalid or empty. Validation arbitrates disputed Answers (overriding Markers); each resolved dispute moves 3 points from loser to winner.
7. The Host ends the game; the highest Total wins. Rounds rotate Letters A–Z with no repeats.

## Stack

| Piece | Tech |
| --- | --- |
| Backend | FastAPI, python-socketio (Redis manager), SQLAlchemy + Postgres |
| Frontend | Next.js (pages router) + socket.io-client |
| Infra | Docker Compose: `db`, `redis`, `backend`, `frontend` |
| Validation | Build-time static wordlists (WordNet animals/objects, GeoNames places) baked into the backend image — see `docs/adr/0001` |

## Development

```bash
# backend tests (from repo root)
cd backend && .venv/Scripts/python.exe -m pytest tests -q   # 22 checks

# frontend typecheck/build
cd frontend && npm run build

# end-to-end harness — needs the compose stack running; drives two full
# rounds (pick → submit → grading → disputes → scored → end) with three
# socket.io clients and asserts the whole rules v2 flow
node scripts/e2e_v2.mjs
```

## Documentation

- `CONTEXT.md` — domain glossary (Session, Round, Answer, Marker, Dispute, …).
- `docs/adr/0001-build-time-static-validation-wordlists.md` — validation architecture.
- `docs/adr/0002-rules-v2-cells-row-grading-blind-disputes.md` — the rules v2 mechanics.
- `docs/research/dictionary-validation-sources.md` — wordlist source research.
- `backend/NOTICE` — WordNet / GeoNames attribution (required with redistribution).
- `docs/agents/` — agent workflow docs (issue tracker, triage labels, domain).
- UI prototypes for review: `frontend/public/prototypes*.html`, served at `http://localhost:3000/prototypes-v2.html` while the stack runs.