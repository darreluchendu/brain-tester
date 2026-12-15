# Dictionary / answer-validation sources for Brain Tester

**Issue:** #2 — "Research: Validate WordNet/NLTK as the answer-validation source"
**Date:** 2026-12-15 · **Author:** research worker (DictSourceResearch)
**Placement note:** this repo keeps no existing research-note convention (only `docs/agents/` exists), so findings are placed under `docs/research/` as a new, sensible location.

Game context: each Round picks a Letter (A–Z); every Player submits one Answer that must be an **animal**, **place**, or **object** starting with that Letter. The backend must validate submissions fast, per-submission, against category-aware lexical data, inside a Docker Compose deployment (FastAPI + python-socketio backend).

## TL;DR — Recommendation

Use **WordNet (via NLTK) for animals and objects**, and a **filtered GeoNames city extract for places**, but do **not** run either as a runtime dependency: generate **static word lists at build time** and bake them into the Docker image. At runtime the backend loads three `frozenset`s (millisecond load, ~sub-millisecond per lookup, a few hundred KB of RAM) and validates with normalize → letter-check → membership test. WordNet data itself is tiny (~10 MB compressed) and permissively licensed (OSI-approved WordNet License, commercial use explicitly allowed); GeoNames is CC BY 4.0 and free to bundle with attribution. `pywordnet` is **not viable** (PyPI entry has zero installable files; the real project is a 2004 Windows-only installer). Fallback if coverage proves poor in play-testing: keep the same build-time pipeline but ship the Open English WordNet 2025+ snapshot instead of Princeton WordNet 3.0, plus a small curated override list.

---

## 1. Category coverage

### 1.1 WordNet supplies "animals" and "objects" cleanly

WordNet is a lexical database of English grouped into synsets (sets of synonyms) connected by hypernym/hyponym ("is-a") relations. Official WordNet 3.0 statistics: **117,659 synsets**, **155,287 unique strings** (nouns: 117,798 strings / 82,115 synsets) ([wnstats(7WN)](https://wordnet.princeton.edu/documentation/wnstats7wn)). NLTK exposes the full relation graph via `nltk.corpus.wordnet` — `synsets()`, `hypernyms()`, `hyponyms()`, `lemmas()` ([NLTK WordNet how-to](https://www.nltk.org/howto/wordnet.html)).

**Measured category closures** (hypone-closure over the WNDB that NLTK ships; throwaway venv, nltk 3.10.4, 2026-12-15):

| Seed synset | Synsets in closure | Distinct lemma strings |
|---|---|---|
| `animal.n.01` | 3,999 | **7,647** |
| `object.n.01` | 29,581 | 47,049 |
| `physical_entity.n.01` | 39,556 | **60,847** |
| `natural_object.n.01` | 1,113 | 1,566 |

Closure computation took 2.3 s total — trivially runnable as a build step. Sanity checks: `lion, tiger, eagle, shark, whale, penguin, dolphin, bear, wolf` are all inside the `animal.n.01` closure; `laptop, chair, computer, telephone, table` are inside the `object.n.01` closure.

A 104-word probe (4 common words per letter A–Z: e.g. `x-ray, xylophone, xerox`; `quilt, quarter, queen, quail`) had **zero misses** against `wn.synsets()`.

**Caveat — seed choice matters for "objects":** food/substances are *not* under `object.n.01` (`pizza` is absent from its closure) but *are* under `physical_entity.n.01` (`pizza, salad, bread, rice, soup, jam, juice, water, wine, beer` all present — measured). The game's notion of "object" (a thing) should therefore seed from `physical_entity.n.01` (60,847 lemmas, ~500 KB as text) or a union of `object.n.01` + substance synsets; this is a product decision for the implementation ticket.

### 1.2 WordNet cannot supply "places" — GeoNames is the first-party option

WordNet is a common-noun lexical database; it contains only a **handful of famous proper nouns**. Measured: `London → london.n.01/.02`, `Paris → paris.n.01…04`, `Tokyo → tokyo.n.01`, `Everest → everest.n.01`, `Amazon`, `Nile`, `California`, `France` all resolve — but that is the extent of it. Ordinary cities, towns, rivers, and regions are absent; there is no gazetteer in WordNet.

**GeoNames** is the standard free gazetteer: "over 32 million geographical names … 5.2 million populated places and 19 million alternate names," free of charge under a Creative Commons Attribution license ([geonames.org/about.html](https://www.geonames.org/about.html); homepage states "Free · Creative Commons Attribution 4.0 · updated daily").

Dump files, sizes **measured via HTTP `Content-Length`** on [download.geonames.org/export/dump/](https://download.geonames.org/export/dump/) (2026-12-15):

| File | Compressed size | Contents (per [dump readme.txt](https://download.geonames.org/export/dump/readme.txt)) |
|---|---|---|
| `cities15000.zip` | 3.2 MB | cities with population > 15,000 or capitals (~25,000 rows) |
| `cities1000.zip` | 10.6 MB | population > 1,000 or adm-div seats down to PPLA3 (~130,000) |
| `cities500.zip` | 13.3 MB | population > 500 or seats down to PPLA4 (~185,000) |
| `US.zip` | 67.8 MB | all US features |
| `allCountries.zip` | 403 MB | everything combined |

The `geoname` table provides `name` (utf8), `asciiname` (ASCII transliteration), `alternatenames`, `feature class/code` (P = city/village etc.), and `population` ([readme.txt](https://download.geonames.org/export/dump/readme.txt)). For the game, filter to feature classes P/T/H (populated places, terrain, water) and take `name` + `asciiname`: a `cities15000`-based list is ~25k names ≈ **a few hundred KB uncompressed** — trivially bundled. A per-country extract (e.g. US-only) is also possible but unnecessary at this scale.

**Licensing for bundling:** GeoNames data is "licensed under a Creative Commons Attribution 4.0 License … provided 'as is' without warranty" ([dump readme.txt](https://download.geonames.org/export/dump/readme.txt); [about.html](https://www.geonames.org/about.html)). CC BY 4.0 permits commercial use and redistribution **with attribution** — ship a `NOTICE`/credits entry naming GeoNames and the license. There is no "free tier" concern because we bundle the dump rather than call the web services (the webservices have separate rate limits, irrelevant here).

### 1.3 WordNet license (animals/objects source)

Official text at [wordnetcode.princeton.edu/3.0/LICENSE](https://wordnetcode.princeton.edu/3.0/LICENSE) and [wordnet.princeton.edu/license-and-commercial-use](https://wordnet.princeton.edu/license-and-commercial-use):

- "Permission to use, copy, modify and distribute this software and database and its documentation **for any purpose and without fee or royalty** is hereby granted," provided the copyright notice and disclaimer appear on all copies.
- "WordNet® is **unencumbered, and may be used in commercial applications** in accordance with the following license agreement" (same page).
- Constraint: "The name of Princeton University or Princeton may not be used in advertising or publicity."
- The license is now **OSI-approved** (submitted 2025-04-30, approved 2025-07-18, SPDX identifier `WordNet`) ([opensource.org/license/wordnet](https://opensource.org/license/wordnet)).

Bundling a derived word list in the image requires preserving the Princeton copyright/disclaimer text (e.g. in `NOTICE`), not more.

---

## 2. Packaging into the Docker backend image

### 2.1 NLTK WordNet data cost — small, and fully offline-able

From the **official NLTK data index** ([nltk_data gh-pages `index.xml`](https://github.com/nltk/nltk_data/blob/gh-pages/index.xml)) and a direct `HEAD` request to the download URL (both 2026-12-15):

| NLTK package | Zip (download) | Unzipped (on disk) | License |
|---|---|---|---|
| `wordnet` (Princeton WordNet 3.0) | **10,775,600 B ≈ 10.3 MiB** | 36,353,991 B ≈ 34.7 MiB | WordNet License (above) |
| `wordnet31` (WordNet 3.1) | 11,058,667 B ≈ 10.5 MiB | 37,411,975 B ≈ 35.7 MiB | WordNet License |
| `english_wordnet` (Open English WordNet 2025+) | 11,201,917 B ≈ 10.7 MiB | 37,885,668 B ≈ 36.1 MiB | WordNet License + CC BY 4.0 (dual; "derived from Princeton WordNet … further developed under CC BY 4.0", per index.xml; [en-word.net](https://en-word.net/)) |

So the corpus costs **~10–11 MB download / ~35–38 MB on disk** — acceptable in a backend image, but see §4: the recommended architecture avoids shipping it at all.

**Offline behavior in Docker.** NLTK does *not* bundle corpora with the pip package; data must exist under an `nltk_data` directory, located via the `NLTK_DATA` environment variable or standard paths (`/usr/share/nltk_data` etc.), or `nltk.corpus.wordnet` raises `LookupError` at runtime ([nltk.org/data.html](https://www.nltk.org/data.html): "If you do not install the data to one of the above central locations, you will need to set the `NLTK_DATA` environment variable"; manual install = "Download individual packages … Unzip them to the appropriate subfolder … Set your `NLTK_DATA` environment variable"). A runtime `nltk.download('wordnet')` inside a container is fragile (egress required, non-reproducible builds). Correct pattern — bake at build time, zero network at runtime:

```dockerfile
FROM python:3.11-slim
ENV NLTK_DATA=/usr/share/nltk_data
RUN pip install nltk && \
    python -c "import nltk; nltk.download('wordnet', download_dir='/usr/share/nltk_data')"
COPY . /app
```

(Or, per the recommended architecture, skip `nltk` at runtime entirely and COPY pre-generated lists.)

### 2.2 Measured runtime cost (nltk 3.10.4, this workstation, 2026-12-15)

- `import nltk` + first `wn.synsets('dog')` corpus load: **1.28 s** one-time (import itself 0.26 s).
- Steady-state lookup: **5.6 µs per `wn.synsets()` call** over 28,800 lookups (90 common words × 320 repetitions), 100% hit rate.
- RSS after corpus load: **~199 MB** (includes interpreter + nltk + psutil; the WN index/data dominates).

For a game server this is fine per-process, but note **each uvicorn/socketio worker pays the load time and memory separately**. Another argument for the static-list architecture (§4), which loads in milliseconds and uses ~KBs.

### 2.3 pywordnet — rejected

- The PyPI project `pywordnet` 2.0.1 (author Oliver Steele) has **zero distribution files**: the PyPI JSON API returns `urls: []` and `releases['2.0.1'] == []` (queried 2026-12-15) → `pip install pywordnet` cannot work. It is a metadata-only stub ([pypi.org/project/pywordnet](https://pypi.org/project/pywordnet)).
- The real project lives on SourceForge ([sourceforge.net/projects/pywordnet](https://sourceforge.net/projects/pywordnet/)), last modified **2004-07-19**; its only artifact is `pywordnet-2.0.1.win32.exe` (**36.6 kB**) — far too small to bundle the ~36 MB WordNet database, i.e. it does not ship data, and it is Windows-only and 22 years stale.
- Verdict: not viable. If a lighter WN interface than NLTK is ever wanted, [goodmami/wn](https://github.com/goodmami/wn) (MIT, pure-Python, actively maintained) reads WNDB data files directly — but you still source the data from WordNet/OEW, so it changes nothing about the recommendation.

---

## 3. Lookup semantics per submission

Measured against the shipped NLTK WordNet corpus (2026-12-15):

- **Case:** `wn.synsets()` is effectively case-insensitive — `'Dog'` and `'DOG'` both resolve to the same synsets as `'dog'` (NLTK lowercases internally). Still normalize to lowercase at the edge for predictable set-membership checks.
- **Accents:** lookups are accent-**sensitive** — `'cafe'` resolves (`cafe.n.01`), `'café'` returns `[]`. Normalize with Unicode NFKD + strip combining marks (ASCII-fold) before lookup; GeoNames provides `asciiname` for the same purpose on place names.
- **Lemmas/stems:** `nltk.stem.WordNetLemmatizer` (morpha-based) handles the irregulars players actually produce: `dogs→dog`, `children→child`, `mice→mouse`, `geese→goose`, `oxen→ox` (all measured ✓); with POS tags also `better→good` (adj), `running→run` (verb). Game answers are nouns, so lemmatize with `pos='n'`. Caveat: rule-based stripping can over-strip; use **exact match first, lemma fallback second**.
- **Latency:** 5.6 µs/lookup (§2.2) — orders of magnitude below any human submission pace; even a naive per-submission pipeline (normalize → lemmatize → set lookup) is sub-millisecond. No caching layer needed beyond process-level loaded sets.

**Recommended validation pipeline** per submission:

1. Normalize: lowercase → strip accents/diacritics → keep `[a-z-]` (preserve hyphens: `x-ray`, `xylophone`-class entries exist as single lemmas) → trim whitespace.
2. Check the normalized answer starts with the round's letter.
3. Membership test in the category's allowed-lemma set (`frozenset`).
4. On miss, retry with `WordNetLemmatizer.lemmatize(word, 'n')` (and/or singular form) before rejecting.

---

## 4. Verdict — recommended architecture

**Primary recommendation: build-time static lists, runtime frozensets.**

1. **Animals:** hyponym-closure lemma set of `animal.n.01` (7,647 strings ≈ 60–90 KB as a text list).
2. **Objects:** closure of `physical_entity.n.01` (60,847 strings ≈ ~0.5 MB) — or `object.n.01` if the product wants a narrower "man-made object" category; decide in the implementation ticket (food/substances gap documented in §1.1).
3. **Places:** GeoNames `cities15000.zip` (or `cities1000.zip` for more coverage), filtered to feature classes P/T/H, using `name` + `asciiname`, deduped → a few tens of thousands of names, a few hundred KB.
4. A small **build script** (runs in CI/image build, not at runtime) generates `backend/data/animals.txt`, `objects.txt`, `places.txt`; the image `COPY`s them; the app loads three `frozenset`s at startup (ms) and validates in O(1) per submission with the §3 pipeline.
5. **Licensing artifacts:** `NOTICE` file with the WordNet 3.0 copyright/disclaimer text and GeoNames CC BY 4.0 attribution (both licenses require notice/attribution; see §1.2–1.3).

This gives: no runtime network egress, no nltk dependency in the serving image, ~KB-scale memory instead of ~200 MB/worker, deterministic reproducible validation, and sub-millisecond lookups.

**Alternative (if runtime flexibility is desired later):** keep `nltk` in the image with `wordnet` baked in via `NLTK_DATA` (§2.1 Dockerfile) and query synsets live — still no runtime download. Costs ~35 MB disk and ~200 MB RSS per worker; buys fuzzy/relation queries (e.g. "is this answer *related to* animals?").

**Fallback if coverage is poor in play-testing:** same pipeline, but source the animals/objects lists from **Open English WordNet 2025+** ([en-word.net](https://en-word.net/); CC BY 4.0 + WordNet License dual; NLTK package `english_wordnet`, §2.1) instead of Princeton WordNet 3.0 — it is the actively maintained successor with newer vocabulary — plus a small curated override list for game-specific expectations. WordNet's own FAQ notes it lags real-world vocabulary; the 104-word probe missed nothing, but the long tail (regional species, modern coinages, colloquialisms) is a known risk either way.

---

## 5. Coverage gaps / risks for the implementation tickets

1. **"Object" seed ambiguity:** `object.n.01` excludes food/substances (`pizza` measured absent); `physical_entity.n.01` includes them. Product must pick the seed; the build script should parameterize it.
2. **Snapshot staleness:** WordNet 3.0 dates to 2006 (3.1 to 2011); OEW 2025+ is the maintained alternative. Expect occasional missing modern words; plan a curated-override mechanism.
3. **Proper nouns in "places":** rely on GeoNames `name`/`asciiname`; diacritic-heavy names need the ASCII form; `alternatenames` include colloquialisms ("Big Apple" for New York, per [readme.txt](https://download.geonames.org/export/dump/readme.txt)) — decide whether to admit them (recommend: yes for fun, gate behind a length/popularity filter).
4. **Hyphens/spaces:** multi-word or hyphenated lemmas (`x-ray`, `ice cream`) exist in WN; normalization must not silently split or reject them — define the allowed character set explicitly.
5. **Plural/inflection policy:** lemma fallback handles regular + common irregulars (measured §3); morpha can over-strip rare words — exact-match-first ordering mitigates.
6. **Attribution compliance:** WordNet copyright notice + GeoNames CC BY attribution must ship with the product (NOTICE file), per both licenses' terms.
7. **Memory under multi-worker deployments:** only relevant to the nltk-runtime alternative (~200 MB RSS/worker, measured); the static-list design avoids it.

## Sources

- WordNet 3.0 license text — https://wordnetcode.princeton.edu/3.0/LICENSE ; commercial-use statement — https://wordnet.princeton.edu/license-and-commercial-use ; OSI approval — https://opensource.org/license/wordnet
- WordNet 3.0 statistics — https://wordnet.princeton.edu/documentation/wnstats7wn
- NLTK WordNet API (synsets/hypernyms/lemmas) — https://www.nltk.org/howto/wordnet.html
- NLTK data install / `NLTK_DATA` / manual install — https://www.nltk.org/data.html
- NLTK data index (package sizes, licenses incl. `english_wordnet`) — https://github.com/nltk/nltk_data/blob/gh-pages/index.xml (raw: https://raw.githubusercontent.com/nltk/nltk_data/gh-pages/index.xml)
- GeoNames about/license/stats — https://www.geonames.org/about.html ; dump readme (file definitions, CC BY 4.0, "as is") — https://download.geonames.org/export/dump/readme.txt ; dump directory (sizes measured) — https://download.geonames.org/export/dump/
- pywordnet PyPI stub (no files) — https://pypi.org/project/pywordnet/ (JSON API: https://pypi.org/pypi/pywordnet/json) ; SourceForge project (2004, win32 exe only) — https://sourceforge.net/projects/pywordnet/files/pywordnet/
- Open English WordNet — https://en-word.net/ ; goodmami/wn — https://github.com/goodmami/wn
- Measurements (nltk 3.10.4, 2026-12-15, throwaway venv): load/lookup/closure/coverage probes described inline in §1–§3.
