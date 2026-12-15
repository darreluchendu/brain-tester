# Validate answers with build-time static wordlists, not runtime lexical queries

The letter game must validate every Answer (an animal, place, or object for the Round's Letter) per submission, inside Docker, fast and deterministically. We generate three static wordlists at build time — WordNet 3.0 hyponym closures for animals (`animal.n.01`) and objects (`physical_entity.n.01`, broad seed incl. food/substances), GeoNames cities15000 (P/T/H classes, `name` + `asciiname`) for places — commit them under `backend/data/wordlists/`, and load them as `frozenset`s in `app/validation.py`. No nltk at runtime.

**Status:** accepted (user-confirmed on issue #7, 2026-12-15).

## Considered options

- **Runtime NLTK/WordNet queries**: simpler builds, but measured ~200 MB RSS per worker after load, runtime egress, and a fragile `nltk.download`-in-container pattern. Rejected.
- **LLM validation** (local llama-swap): largest vocabulary, no build pipeline, but slow, non-deterministic, and couples the game server to model-server availability. Rejected.
- **`pywordnet`**: dead — PyPI entry has zero installable files; the real project is a 2004 Windows-only installer. Rejected.
- Evidence and measurements: `docs/research/dictionary-validation-sources.md`.

## Consequences

- Canonical form (lowercase, NFKD ASCII-fold, keep `[a-z-]`) is **provisional** pending issue #5 (answer matching); spaces/apostrophes are stripped symmetrically on both stored entries and submissions.
- WordNet 3.0 is a 2006 snapshot: long-tail misses expected → `overrides.txt` curated hook ships with the lists; upgrade path is Open English WordNet 2025+ (same pipeline).
- Attribution NOTICE (WordNet license + GeoNames CC BY 4.0) must ship with any redistribution (`backend/NOTICE`).
- Place aliases ("Big Apple") deferred to play-testing per issue #7.
