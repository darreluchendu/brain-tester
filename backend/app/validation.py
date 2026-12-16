"""Answer validation for the letter word game.

Architecture locked (issue #7 / ADR-0001): static wordlists generated at build
time by `scripts/generate_wordlists.py`, loaded here as frozensets. No nltk at
runtime — stdlib only.

Canonical form (provisional pending issue #5): lowercase, NFKD ASCII-fold,
keep [a-z-] on both stored entries and submissions, so spaces/apostrophes are
stripped symmetrically ("New York" ≡ "newyork", "o'clock" ≡ "oclock").

Lookup order per submission: exact match first, then a small plural fallback
(regular suffix rules + common irregulars), then the curated overrides hook.
"""
from __future__ import annotations

import unicodedata
from pathlib import Path

DATA_DIR = Path(__file__).resolve().parents[1] / "data" / "wordlists"

# Common irregular plurals → singular (fallback only; exact match wins first).
IRREGULAR_PLURALS = {
    "children": "child",
    "mice": "mouse",
    "geese": "goose",
    "oxen": "ox",
    "feet": "foot",
    "teeth": "tooth",
    "people": "person",
    "men": "man",
    "women": "woman",
    "criteria": "criterion",
    "phenomena": "phenomenon",
}


def canonical(text: str) -> str:
    """Lowercase, NFKD ASCII-fold, keep [a-z-] only."""
    folded = unicodedata.normalize("NFKD", text)
    no_marks = "".join(c for c in folded if not unicodedata.combining(c))
    return "".join(c for c in no_marks.lower() if ("a" <= c <= "z") or c == "-")


def _load(path: Path) -> frozenset[str]:
    if not path.exists():
        return frozenset()
    return frozenset(
        line.strip()
        for line in path.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.startswith("#")
    )


ANIMALS = _load(DATA_DIR / "animals.txt")
OBJECTS = _load(DATA_DIR / "objects.txt")
PLACES = _load(DATA_DIR / "places.txt")
OVERRIDES = _load(DATA_DIR / "overrides.txt")


def _plural_variants(canon: str) -> list[str]:
    """Singular candidates to try when the exact form misses."""
    variants: list[str] = []
    if canon in IRREGULAR_PLURALS:
        variants.append(IRREGULAR_PLURALS[canon])
    if len(canon) > 3 and canon.endswith("ies"):
        variants.append(canon[:-3] + "y")
    elif len(canon) > 2 and canon.endswith(("ches", "shes", "ses", "xes", "zes")):
        variants.append(canon[:-2])
    elif len(canon) > 1 and canon.endswith("s") and not canon.endswith("ss"):
        variants.append(canon[:-1])
    return variants


def validate(answer: str, letter: str) -> bool:
    """True if `answer` is a valid animal/place/object (any corpus) starting
    with `letter`. Legacy union check — rules v2 grades per category via
    validate_in_category.

    Normalize → starts-with(letter) → exact membership → plural fallback.
    """
    letter_c = canonical(letter)
    canon = canonical(answer)
    if not canon or not letter_c or canon[0] != letter_c[0]:
        return False
    known = ANIMALS | OBJECTS | PLACES | OVERRIDES
    if canon in known:
        return True
    for variant in _plural_variants(canon):
        if variant in known:
            return True
    return False


def validate_in_category(answer: str, letter: str, category: str) -> bool:
    """Validator for one filed answer (rules v2) — final authority for
    disputed answers and the fallback for rows no Marker graded.

    name            -> letter-match only (proper names have no corpus).
    animal/place/thing -> that corpus (+ curated overrides), plural fallback.
    """
    letter_c = canonical(letter)
    canon = canonical(answer)
    if not canon or not letter_c or canon[0] != letter_c[0]:
        return False
    if category == "name":
        return True
    known = CATEGORY_CORPORA.get(category, frozenset()) | OVERRIDES
    if canon in known:
        return True
    return any(variant in known for variant in _plural_variants(canon))


CATEGORY_CORPORA = {"animal": ANIMALS, "place": PLACES, "thing": OBJECTS}


def categories(answer: str) -> list[str]:
    """Which category corpora contain the canonicalized answer (for UI/dispute)."""
    canon = canonical(answer)
    out = []
    if canon in ANIMALS:
        out.append("animal")
    if canon in PLACES:
        out.append("place")
    if canon in OBJECTS:
        out.append("thing")
    return out
