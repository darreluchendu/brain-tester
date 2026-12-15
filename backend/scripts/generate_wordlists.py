"""Generate the game's static validation wordlists (generation-time only).

Sources, per the locked architecture (issue #7 / ADR-0001):
- WordNet 3.0 via NLTK — animals: `animal.n.01` hyponym closure;
  objects: `physical_entity.n.01` closure (broad seed: includes food/substances).
- GeoNames cities15000.zip — places: feature classes P/T/H, using `name` + `asciiname`.

Canonical form (provisional, pending issue #5): lowercase, NFKD ASCII-fold,
keep [a-z-] only — spaces and apostrophes are stripped symmetrically from both
stored entries and submissions, so multiword entries ("ice cream", "New York")
match what players type.

Output: backend/data/wordlists/{animals,objects,places}.txt plus an empty
overrides.txt hook (WordNet 3.0 is a 2006 snapshot; add misses there).

Run:  cd backend && .venv/Scripts/python.exe scripts/generate_wordlists.py
"""
from __future__ import annotations

import io
import os
import unicodedata
import urllib.request
import zipfile
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
DATA = BACKEND / "data"
WORDLISTS = DATA / "wordlists"
NLTK_CACHE = DATA / "nltk_data"
GEONAMES_URL = "https://download.geonames.org/export/dump/cities15000.zip"
GEONAMES_CACHE = DATA / ".cache" / "cities15000.zip"

# nltk reads NLTK_DATA at import time — pin it before importing nltk so
# regeneration is reproducible regardless of the ambient environment.
os.environ["NLTK_DATA"] = str(NLTK_CACHE)
import nltk  # noqa: E402
from nltk.corpus import wordnet as wn  # noqa: E402


def canonical(text: str) -> str:
    folded = unicodedata.normalize("NFKD", text)
    no_marks = "".join(c for c in folded if not unicodedata.combining(c))
    return "".join(c for c in no_marks.lower() if ("a" <= c <= "z") or c == "-")


def closure_lemmas(offset: str) -> set[str]:
    seed = wn.synset(offset)
    synsets = seed.closure(lambda s: s.hyponyms())
    return {w for s in synsets for w in s.lemma_names()}


def geonames_places() -> set[str]:
    if not GEONAMES_CACHE.exists():
        GEONAMES_CACHE.parent.mkdir(parents=True, exist_ok=True)
        urllib.request.urlretrieve(GEONAMES_URL, GEONAMES_CACHE)
    names: set[str] = set()
    with zipfile.ZipFile(GEONAMES_CACHE) as zf, zf.open("cities15000.txt") as raw:
        for line in io.TextIOWrapper(raw, encoding="utf-8"):
            fields = line.rstrip("\n").split("\t")
            if len(fields) < 7:
                continue
            fclass = fields[6]
            if fclass and fclass[0] in ("P", "T", "H"):
                names.add(canonical(fields[1]))  # name (utf8)
                names.add(canonical(fields[2]))  # asciiname (ASCII transliteration)
    return names


def main() -> None:
    nltk.download("wordnet", quiet=True)
    WORDLISTS.mkdir(parents=True, exist_ok=True)

    sources = {
        "animals": closure_lemmas("animal.n.01"),
        "objects": closure_lemmas("physical_entity.n.01"),
        "places": geonames_places(),
    }

    for name, entries in sources.items():
        clean = {canonical(e) for e in entries}
        clean.discard("")
        (WORDLISTS / f"{name}.txt").write_text("\n".join(sorted(clean)) + "\n", encoding="utf-8")
        print(f"{name}: {len(clean)} entries")

    overrides = WORDLISTS / "overrides.txt"
    if not overrides.exists():
        overrides.write_text(
            "# Curated validation overrides — one canonical entry per line.\n"
            "# Add answers WordNet/GeoNames miss (PWN 3.0 is a 2006 snapshot).\n"
            "# Upgrade path: Open English WordNet 2025+ (see docs/research/).\n",
            encoding="utf-8",
        )
        print("overrides.txt: created (empty hook)")


if __name__ == "__main__":
    main()
