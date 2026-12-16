"""Tests for the answer-validation module (ticket #8 acceptance checks).

Run: cd backend && .venv/Scripts/python.exe -m pytest tests/ -q
"""
from __future__ import annotations

from app import validation as v


def test_canonical_folds_accents_and_case():
    assert v.canonical("Café") == v.canonical("cafe") == "cafe"
    assert v.canonical("New York") == "newyork"
    assert v.canonical("o'clock") == "oclock"
    assert v.canonical("x-ray") == "x-ray"  # hyphens preserved


def test_valid_animals_including_plurals():
    assert v.validate("dog", "d")
    assert v.validate("Dog", "d")
    assert v.validate("DOGS", "d")  # plural fallback
    assert v.validate("mice", "m")  # irregular fallback
    assert v.validate("elephant", "e")


def test_broad_object_seed_includes_food():
    # physical_entity.n.01 closure (broad seed, issue #7) must include food/substances
    assert v.validate("pizza", "p")
    assert v.validate("chair", "c")


def test_places_from_geonames():
    assert v.validate("London", "l")
    assert v.validate("New York City", "n")  # dump's official name; bare "New York"
    assert v.validate("Paris", "p")          # is an alias gap deferred to play-testing (issue #7)


def test_wrong_letter_rejected():
    assert not v.validate("dog", "c")
    assert not v.validate("London", "z")


def test_gibberish_rejected():
    assert not v.validate("xyzzyq", "x")
    assert not v.validate("qqqqqq", "q")
    assert not v.validate("", "a")
    assert not v.validate("!!!", "a")  # normalizes to empty


def test_plural_fallback_never_overstrips():
    # 'ss' words and short 's' words must not lose their final s
    assert v.validate("bus", "b")  # exact match wins; no strip to 'bu'
    assert not v.validate("bu", "b")


def test_validate_in_category_name_is_letter_only():
    assert v.validate_in_category("Dylan", "d", "name")
    assert v.validate_in_category("zzxqq", "z", "name")  # no corpus for names
    assert not v.validate_in_category("dog", "c", "name")  # still letter-checked
    assert not v.validate_in_category("", "d", "name")


def test_validate_in_category_is_scoped():
    assert v.validate_in_category("dog", "d", "animal")
    # corpora overlap where the broad seeds do (animals ARE physical entities),
    # but a place is neither an animal nor a thing, and pizza is no animal
    assert not v.validate_in_category("London", "l", "animal")
    assert not v.validate_in_category("London", "l", "thing")
    assert v.validate_in_category("London", "l", "place")
    assert v.validate_in_category("pizza", "p", "thing")
    assert not v.validate_in_category("pizza", "p", "animal")


def test_validate_in_category_plural_fallback():
    assert v.validate_in_category("DOGS", "d", "animal")
    assert v.validate_in_category("mice", "m", "animal")
    assert not v.validate_in_category("DOGS", "d", "place")


def test_override_hook_loads():
    # overrides.txt ships as an empty (comment-only) hook; loader tolerates it
    assert isinstance(v.OVERRIDES, frozenset)
    assert v.validate("dog", "d")  # baseline still works with empty overrides
