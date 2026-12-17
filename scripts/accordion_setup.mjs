// scripts/accordion_setup.mjs — plays three full rounds against the live
// stack, then keeps the sockets alive so a browser tab can open the session
// and verify the ledger accordion (#14). Prints the public id and exits.
//
// Run:  cd <repo root> && node scripts/accordion_setup.mjs
import { createRequire } from 'module';

const require = createRequire(new URL('../frontend/package.json', import.meta.url));
const { io } = require('socket.io-client');

const BASE = process.env.BASE || 'http://localhost:8000';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const EVENTS = [
  'join_ok', 'session_state', 'round_started', 'letter_chosen', 'countdown_started',
  'submission', 'submission_ok', 'grading_started', 'grading_task', 'grade_progress',
  'round_scored', 'game_ended', 'error',
];

class Client {
  constructor(name) {
    this.name = name;
    this.seen = {};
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
    throw new Error(`${this.name}: timeout waiting for ${ev}`);
  }
}

const res = await fetch(`${BASE}/api/sessions`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
});
const publicId = (await res.json()).public_id;
console.log(`session ${publicId}`);

const alice = new Client('Alice');
const bob = new Client('Bob');
const carol = new Client('Carol');
const clients = [alice, bob, carol];

for (const c of clients) c.emit('join_session', { public_id: publicId, username: c.name });
for (const c of clients) await c.waitFor('join_ok');
await alice.waitFor('session_state');

alice.emit('start_game', { countdown: 6 });

const rounds = [
  { letter: 'd', words: {
    Alice: { name: 'Dan', animal: 'dog', place: 'Delhi', thing: 'drum' },
    Bob: { name: 'Duke', animal: 'duck', place: 'Dublin', thing: 'dice' },
    Carol: { name: 'Dot', animal: 'dove', place: 'Denver', thing: 'desk' } } },
  { letter: 'q', words: {
    Alice: { name: 'Quinn', animal: 'quail', place: 'Quebec', thing: 'quill' },
    Bob: { name: 'Quest', animal: 'quokka', place: 'Quito', thing: 'qanat' },
    Carol: { name: 'Quote', animal: 'quoll', place: 'Quetzal', thing: 'quiver' } } },
  { letter: 'z', words: {
    Alice: { name: 'Zach', animal: 'zebra', place: 'Zurich', thing: 'zip' },
    Bob: { name: 'Zane', animal: 'zebu', place: 'Zagreb', thing: 'zither' },
    Carol: { name: 'Zoe', animal: 'zorilla', place: 'Zaragoza', thing: 'zygote' } } },
];

for (let i = 0; i < rounds.length; i++) {
  const { letter, words } = rounds[i];
  await alice.waitFor('round_started');
  await alice.waitFor('session_state', 1, (s) => s.round?.status === 'picking');
  // picker rotates: round 1 Alice, round 2 Bob, round 3 Carol
  const picker = [alice, bob, carol][i];
  picker.emit('pick_letter', { letter });
  for (const c of clients) await c.waitFor('letter_chosen', i + 1);
  for (const c of clients) {
    for (const [category, text] of Object.entries(words[c.name])) {
      c.emit('submit_answer', { category, text });
      await c.waitFor('submission_ok', 1, (d) => d.category === category && d.text === text);
    }
  }
  for (const c of clients) await c.waitFor('countdown_started', i + 1);
  for (const c of clients) await c.waitFor('grading_started', i + 1);
  for (const c of clients) {
    const task = await c.waitFor('grading_task', i + 1);
    const grades = {};
    for (const row of task.rows) for (const a of row.answers) grades[a.answer_id] = true;
    c.emit('grade_row', { grades });
  }
  await alice.waitFor('round_scored', i + 1);
  console.log(`round ${i + 1} (${letter}) scored`);
}

// Round 4 is now picking; hold the sockets open for the browser check.
console.log('READY — session held open for browser verification');
for (;;) await sleep(60_000);