"""Unit tests for the pure game core (no database): grader assignment,
scoring, dispute transfers, totals. Rules v2: per-category cells, marker
final say on graded rows, validator arbitration for disputes, ±3 transfers,
shared-ness scoped per category."""
from app import game


def test_assign_graders_never_self_and_distinct():
    ids = ["a", "b", "c", "d"]
    m = game.assign_graders(ids, ids)
    assert set(m) == set(ids)
    assert len(set(m.values())) == len(ids)  # every grader is a different peer
    assert all(m[k] != k for k in ids)


def test_assign_graders_allows_non_submitter_graders():
    m = game.assign_graders(["a", "b"], ["a", "b", "c", "d"])
    assert m["a"] != "a" and m["b"] != "b"
    assert m["a"] != m["b"]


def test_assign_graders_single_submitter():
    # one submitter: any other player may mark it
    m = game.assign_graders(["a"], ["a", "b", "c"])
    assert m.get("a") in {"b", "c"}
    # no other candidate at all -> validator-managed (empty map)
    assert game.assign_graders(["a"], ["a"]) == {}


def test_unique_and_shared_points():
    answers = [
        {"answer_id": "1", "player_id": "p1", "category": "animal", "text": "cat"},
        {"answer_id": "2", "player_id": "p2", "category": "animal", "text": "Cat"},  # canonical dup -> shared
        {"answer_id": "3", "player_id": "p3", "category": "animal", "text": "dog"},
    ]
    grades = {"1": True, "2": True, "3": True}
    results, _ = game.compute_round_scores("c", answers, grades, [])
    by_pid = {r["player_id"]: r for r in results}
    assert by_pid["p1"]["points"] == 5  # shared with p2
    assert by_pid["p2"]["points"] == 5
    assert by_pid["p3"]["points"] == 10  # unique among valid answers


def test_shared_scope_is_per_category():
    # same canonical word filed in DIFFERENT categories stays unique in each
    answers = [
        {"answer_id": "1", "player_id": "p1", "category": "animal", "text": "dog"},
        {"answer_id": "2", "player_id": "p2", "category": "thing", "text": "Dog"},
    ]
    grades = {"1": True, "2": True}
    results, _ = game.compute_round_scores("d", answers, grades, [])
    assert [r["points"] for r in results] == [10, 10]
    # same category -> shared, 5 each
    answers[1]["category"] = "animal"
    results, _ = game.compute_round_scores("d", answers, grades, [])
    assert [r["points"] for r in results] == [5, 5]


def test_name_cell_letter_match_only():
    # NAME has no corpus: any non-empty word starting with the letter is valid
    answers = [{"answer_id": "1", "player_id": "p1", "category": "name", "text": "Dylan"}]
    results, _ = game.compute_round_scores("d", answers, {}, [])
    assert results[0]["valid"] is True and results[0]["points"] == 10
    # disputed name (letter matches the round letter) -> validator upholds the
    # submitter -> dispute rejected -> disputer pays
    _, transfers = game.compute_round_scores("d", answers, {}, [{"answer_id": "1", "disputer_id": "p2"}])
    assert transfers[0]["upheld"] is False
    assert transfers[0]["winner_id"] == "p1" and transfers[0]["loser_id"] == "p2"


def test_invalid_scores_zero():
    answers = [{"answer_id": "1", "player_id": "p1", "category": "animal", "text": "zzxqq"}]
    results, _ = game.compute_round_scores("z", answers, {"1": False}, [])
    assert results[0]["valid"] is False
    assert results[0]["points"] == 0


def test_dispute_rejected_marker_was_right():
    # marker says valid; dispute on a corpus word -> rejected, disputer pays
    answers = [{"answer_id": "1", "player_id": "p1", "category": "animal", "text": "cat"}]
    results, transfers = game.compute_round_scores("c", answers, {"1": True}, [{"answer_id": "1", "disputer_id": "p2"}])
    assert results[0]["valid"] is True
    assert transfers[0]["upheld"] is False
    assert transfers[0]["winner_id"] == "p1" and transfers[0]["loser_id"] == "p2"


def test_dispute_upheld_validator_overrides_marker():
    # marker says valid; dispute on a non-word -> upheld, submitter pays
    answers = [{"answer_id": "1", "player_id": "p1", "category": "animal", "text": "zzxqq"}]
    results, transfers = game.compute_round_scores("z", answers, {"1": True}, [{"answer_id": "1", "disputer_id": "p2"}])
    assert results[0]["valid"] is False  # validator is final authority when disputed
    assert transfers[0]["upheld"] is True
    assert transfers[0]["winner_id"] == "p2" and transfers[0]["loser_id"] == "p1"


def test_ungraded_falls_back_to_validator():
    # host force-end: no grade row -> validator suggestion per category
    answers = [
        {"answer_id": "1", "player_id": "p1", "category": "animal", "text": "dog"},
        {"answer_id": "2", "player_id": "p1", "category": "name", "text": "Dylan"},
        {"answer_id": "3", "player_id": "p1", "category": "thing", "text": "zzxqq"},
    ]
    results, _ = game.compute_round_scores("d", answers, {}, [])
    by_aid = {r["answer_id"]: r for r in results}
    assert by_aid["1"]["valid"] is True and by_aid["1"]["points"] == 10  # corpus hit
    assert by_aid["2"]["valid"] is True  # name: letter-match only
    assert by_aid["3"]["valid"] is False and by_aid["3"]["points"] == 0


def test_totals_include_dispute_transfers():
    results = [[{"player_id": "p1", "points": 10}]]
    transfers = [[{"winner_id": "p2", "loser_id": "p1", "points": 3}]]
    totals = game.compute_totals(results, transfers)
    assert totals["p1"] == 7   # points may swing negative in general
    assert totals["p2"] == 3
