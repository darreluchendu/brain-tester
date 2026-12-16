// scripts/e2e_v2.mjs — end-to-end verification of rules v2 against the live
// stack (docker compose up). Three socket.io clients play two full rounds:
// pick -> submit 4 cells -> countdown -> grading (blind dispute + reveal,
// row grades) -> scored -> forced end -> game over. Exits non-zero on any
// failed check.
//
// Run:  cd <repo root> && node scripts/e2e_v2.mjs
import { createRequire } from 'module';

const require = createRequire(new URL('../frontend/package.json', import.meta.url));
const { io } = require('socket.io-client');

const BASE = process.env.BASE || 'http://localhost:8000';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const failures = [];
function check(cond, label) {
  if (cond) console.log(`  ok   ${label}`);
  else { failures.push(label); console.log(`  FAIL ${label}`); }
}

const EVENTS = [
  'join_ok', 'session_state', 'round_started', 'letter_chosen', 'countdown_started',
  'countdown_updated', 'submission', 'submission_ok', 'grading_started', 'grading_task',
  'dispute_raised', 'grade_progress', 'round_scored', 'game_ended', 'waiting_for_players',
  'player_joined', 'host_changed', 'error',
];

class Client {
  constructor(name) {
    this.name = name;
    this.seen = {}; // event -> [payload, ...] in arrival order
    this.socket = io(BASE, { path: '/socket.io', transports: ['websocket'], reconnection: false });
    for (const ev of EVENTS) {
      this.socket.on(ev, (d) => {
        (this.seen[ev] ??= []).push(d);
        if (ev === 'error') console.log(`  [${name}] error: ${d?.msg}`);
      });
    }
  }
  emit(ev, data) { this.socket.emit(ev, data); }
  async waitFor(ev, minCount = 1, pred = () => true, timeoutMs = 20000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const hits = (this.seen[ev] ?? []).filter(pred);
      if (hits.length >= minCount) return hits[hits.length - 1];
      await sleep(50);
    }
    throw new Error(`${this.name}: timeout waiting for ${ev} (got ${(this.seen[ev] ?? []).length})`);
  }
  count(ev) { return (this.seen[ev] ?? []).length; }
  async roundState(status, timeoutMs = 20000) {
    return this.waitFor('session_state', 1, (s) => s.round?.status === status, timeoutMs);
  }
}

async function createSession() {
  const res = await fetch(`${BASE}/api/sessions`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  });
  if (!res.ok) throw new Error(`create session failed: ${res.status}`);
  return (await res.json()).public_id;
}

async function main() {
  const publicId = await createSession();
  console.log(`session ${publicId} created`);
  const alice = new Client('Alice');
  const bob = new Client('Bob');
  const carol = new Client('Carol');
  const clients = [alice, bob, carol];
  try {
    // ---- join (Alice first -> host) ----
    for (const c of clients) c.emit('join_session', { public_id: publicId, username: c.name });
    for (const c of clients) await c.waitFor('join_ok');
    await alice.waitFor('session_state');
    const snap = alice.seen.session_state.at(-1);
    check(snap.state === 'waiting', 'session starts in waiting');
    const aliceId = snap.players.find((p) => p.name === 'Alice')?.id;
    const bobId = snap.players.find((p) => p.name === 'Bob')?.id;
    const carolId = snap.players.find((p) => p.name === 'Carol')?.id;
    check(!!aliceId && !!bobId && !!carolId, 'three players in roster');
    check(snap.players.find((p) => p.name === 'Alice')?.is_host === true, 'first joiner is host');

    // ---- round 1: letter d ----
    console.log('round 1: start + pick d');
    alice.emit('start_game', { countdown: 8 });
    for (const c of clients) await c.waitFor('round_started');
    const picking = await alice.waitFor('session_state', 1, (s) => s.round?.status === 'picking');
    check(picking.round.picker_id === aliceId, 'round 1 picker is Alice (join order)');
    alice.emit('pick_letter', { letter: 'd' });
    for (const c of clients) await c.waitFor('letter_chosen');

    // submit 4 cells each (words only need the letter check at submit time)
    const words = {
      Alice: { name: 'Dan', animal: 'dog', place: 'Delhi', thing: 'drum' },
      Bob: { name: 'Duke', animal: 'duck', place: 'Dublin', thing: 'dice' },
      Carol: { name: 'Dot', animal: 'dove', place: 'Denver', thing: 'desk' },
    };
    for (const c of clients) {
      for (const [category, text] of Object.entries(words[c.name])) {
        c.emit('submit_answer', { category, text });
        await c.waitFor('submission_ok', 1, (d) => d.category === category);
      }
    }
    // words stay hidden from the room; session_state is NOT re-pushed during a
    // round, so the progress board rides on the submission events themselves
    check(alice.seen.submission.length === 12 && alice.seen.submission.every((s) => !('text' in s)),
      '12 word-free submission events (progress board data)');

    // countdown ends submitting -> grading (targeted events carry the
    // transition; session_state is only pushed on join/round creation)
    console.log('round 1: grading');
    for (const c of clients) await c.waitFor('countdown_started');
    const gStart = await alice.waitFor('grading_started');
    check(gStart.callouts.length === 3, 'grading callouts for all three rows');
    check(gStart.callouts.every((co) => !('text' in co)), 'callouts reveal no words');
    for (const c of clients) await c.waitFor('grading_task', 1, (d) => d.rows.length >= 1);

    // Bob disputes Alice's NAME cell (blind): names are letter-match only,
    // so the validator upholds the submitter -> dispute REJECTED -> Bob pays 3.
    // Alice's own submission_ok carries the answer_id.
    const aliceNameOk = alice.seen.submission_ok.find((d) => d.category === 'name');
    bob.emit('dispute_answer', { answer_id: aliceNameOk.answer_id });
    const rev = await bob.waitFor('dispute_raised', 1, (d) => d.answer_id === aliceNameOk.answer_id);
    check(rev.text === 'Dan' && rev.category === 'name', 'dispute reveals the word publicly');
    check(rev.disputer_name === 'Bob' && rev.player_name === 'Alice', 'reveal names submitter + disputer');

    // every marker grades their row: all valid
    for (const c of clients) {
      const task = await c.waitFor('grading_task');
      const grades = {};
      for (const row of task.rows) for (const a of row.answers) grades[a.answer_id] = true;
      c.emit('grade_row', { grades });
    }
    const scored1 = await alice.waitFor('round_scored');
    check(scored1.results.length === 12, 'round 1: 12 results');
    check(scored1.results.every((r) => r.valid && r.points === 10), 'round 1: all unique + valid = 10 pts');
    check(scored1.transfers.length === 1 && scored1.transfers[0].upheld === false
      && scored1.transfers[0].winner_id === aliceId && scored1.transfers[0].loser_id === bobId
      && scored1.transfers[0].points === 3, 'round 1: rejected dispute, Bob pays Alice 3');
    check(scored1.totals[aliceId] === 43 && scored1.totals[bobId] === 37 && scored1.totals[carolId] === 40,
      'round 1 totals 43/37/40');

    // ---- round 2: picker rotates to Bob, letter q, force-end path ----
    console.log('round 2: start + pick q');
    await alice.waitFor('round_started');
    const picking2 = await alice.waitFor('session_state', 1, (s) => s.round?.status === 'picking' && s.round.picker_id === bobId);
    check(!!picking2, 'round 2 picker rotated to Bob');
    bob.emit('pick_letter', { letter: 'q' });
    for (const c of clients) await c.waitFor('letter_chosen', 2);

    const words2 = {
      Alice: { name: 'Quinn', animal: 'quail', place: 'Quebec', thing: 'quill' },
      Bob: { name: 'Quest', animal: 'quokka', place: 'Quito', thing: 'qanat' },
      Carol: { name: 'Quote', animal: 'quoll', place: 'Quetzal', thing: 'qqqqq' }, // qqqqq: non-word
    };
    for (const c of clients) {
      for (const [category, text] of Object.entries(words2[c.name])) {
        c.emit('submit_answer', { category, text });
        // predicate (unique round-2 words) already pins this to round 2
        await c.waitFor('submission_ok', 1, (d) => d.category === category && d.text === text);
      }
    }
    for (const c of clients) await c.waitFor('countdown_started', 2);
    for (const c of clients) await c.waitFor('grading_started', 2);

    // Bob disputes Carol's THING cell 'qqqqq' (non-word): validator overrides
    // the marker -> UPHELD -> Carol pays Bob 3. Carol's submission_ok carries
    // the answer_id.
    const thingOk = carol.seen.submission_ok.find((d) => d.text === 'qqqqq');
    check(!!thingOk, 'Carol submitted the non-word qqqqq');
    bob.emit('dispute_answer', { answer_id: thingOk.answer_id });
    // predicate pins this round's dispute; round 1's reveal is a different answer_id
    await bob.waitFor('dispute_raised', 1, (d) => d.answer_id === thingOk.answer_id);

    // markers grade everything VALID (including qqqqq — the marker has final
    // say on graded rows; the dispute is what overrides it at scoring)
    for (const c of clients) {
      const task = await c.waitFor('grading_task', 2);
      const grades = {};
      for (const row of task.rows) for (const a of row.answers) grades[a.answer_id] = true;
      c.emit('grade_row', { grades });
    }
    const scored2 = await alice.waitFor('round_scored', 2);
    // Privacy (#17): a client's copy keeps its OWN words only; others' text is null.
    check(scored2.results.filter((r) => r.player_id === aliceId).every((r) => typeof r.text === 'string'),
      'round 2: Alice keeps her own words');
    check(scored2.results.filter((r) => r.player_id !== aliceId).every((r) => r.text === null),
      "round 2: other players' words are null in others' payloads");
    // The overridden non-word qqqqq is Carol's own answer — check from Carol's copy.
    const carolScored2 = await carol.waitFor('round_scored', 2);
    const qqq = carolScored2.results.find((r) => r.player_id === carolId && r.text === 'qqqqq');
    check(!!qqq && qqq.valid === false && qqq.points === 0, 'qqqqq overridden to invalid by validator');
    check(scored2.transfers.length === 1 && scored2.transfers[0].upheld === true
      && scored2.transfers[0].winner_id === bobId && scored2.transfers[0].loser_id === carolId
      && scored2.transfers[0].points === 3, 'round 2: upheld dispute, Carol pays Bob 3');
    // totals: r1 43/37/40; r2 Alice 40, Bob 40, Carol 30 (qqqqq = 0),
    // then upheld transfer Carol -> Bob 3: Alice 83, Bob 80, Carol 67
    check(scored2.totals[aliceId] === 83 && scored2.totals[bobId] === 80 && scored2.totals[carolId] === 67,
      'round 2 totals 83/80/67');

    // ---- end game ----
    console.log('end game');
    alice.emit('end_game');
    const ended = await alice.waitFor('game_ended');
    check(ended.winner_name === 'Alice', 'Alice wins with the highest total');

    console.log(`\n${failures.length === 0 ? 'ALL CHECKS PASSED' : `${failures.length} FAILURES`}`);
    if (failures.length) {
      for (const f of failures) console.log(`  - ${f}`);
      process.exitCode = 1;
    }
  } finally {
    for (const c of clients) c.socket.close();
  }
}

main().catch((err) => {
  console.error(`E2E crashed: ${err.message}`);
  process.exitCode = 1;
});