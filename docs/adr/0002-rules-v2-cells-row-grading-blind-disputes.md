# Rework round mechanics: four cells, row grading by peers, blind disputes arbitrated by Validation

The original Round spec (three categories, dispute window open anytime, Marker's own Answer valid by default) was reworked under user direction on 2026-12-16 into **rules v2**, implemented and verified end-to-end:

- **Four cells per Round** — Name, Animal, Place, Thing. One Answer per cell per Player; cells may be left empty. Name needs only the Round's Letter; Animal/Place/Thing are corpus-checked **per category** (`validate_in_category`, WordNet animals + `physical_entity` seed + GeoNames places, plurals and `overrides.txt` included).
- **Grading is a derangement over player rows**: every Player's whole row (all four Answers) is graded by one different peer Marker — nobody grades their own, and every Answer gets a graded verdict. Markers grade in one batch (`grade_row`), see Validation suggestions per cell, and have final say on validity.
- **Grading is untimed**; the Host can force-end it (`force_end_grading`), and ungraded cells then fall back to Validation.
- **Disputes are grading-phase only and blind**: a Dispute reveals only whose cell and which category; the act of disputing reveals the word publicly. Limits: one Dispute per Answer per Round (first come wins, DB unique constraint) and one per Player per Round. At scoring, Validation arbitrates disputed Answers (overriding the Marker's grade) and every resolved dispute transfers 3 Points from the losing side to the winning side.
- **Scoring**: 10 for an Answer unique among the Round's valid Answers **in its category**, 5 if shared with another valid Answer in the same category, 0 if invalid or the cell was left empty.

**Status:** accepted (user-directed rework; implemented in `backend/app/{game,socket,models,validation}.py`, `frontend/pages/play/[id].tsx`, `CONTEXT.md`; verified by 22 pytest checks and `scripts/e2e_v2.mjs`, 19 checks against the live stack, 2026-12-16).

## Considered options

- **Grading window with a deadline** (original issue #3 resolution): dropped — grading is untimed; the Host force-end replaces the deadline and the validator fallback covers ungraded rows.
- **Dispute window open anytime the Round is active** (original issue #3 resolution): replaced — grading-phase-only, blind-until-raised. Open-window disputes let players snipe submissions as they land; blind-then-reveal keeps the submission phase quiet and makes each Dispute a public moment.
- **Per-Answer derangement** (original issue #3/#5 resolution "every Answer gets a different peer Marker"): replaced with per-row grading — one Marker per Player row keeps the UI and the `grade_row` batch contract simple while preserving the no-self-grading guarantee.

## Consequences

- Supersedes parts of the issue #3 and #5 resolutions (dispute window; "Marker's own Answer has no grade and counts as valid unless Disputed" — every row is now peer-graded). Issue #5's canonical form, multi-word matching, and "3+ identical ⇒ all 5" are unchanged; sharing is now scoped per category.
- Name is the one cell Validation never arbitrates meaningfully: any letter-matching string is a legal submission, so Name disputes always resolve against the disputer.
- The public `submission` event carries `answer_id` but never the word; words become visible only via `submission_ok` (submitter), grading callouts (category + player), or a Dispute reveal.
- `scripts/e2e_v2.mjs` is the standing end-to-end gate for rules changes: it drives two full rounds (rejected and upheld Dispute paths) against the live Docker stack.