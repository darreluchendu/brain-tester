// pages/play/[id].tsx — the live game room, rules v2, driven entirely by
// Socket.IO events. Four cells per round (Name/Animal/Place/Thing), words
// hidden while submitting and grading, one marker per player ROW with a
// private grading task, blind disputes during grading (the dispute act
// reveals the word), host force-end. Every screen state is derived from the
// server's session_state snapshot plus the event feed, so a refresh or
// reconnect resumes without client-side game logic.
import { useEffect, useMemo, useRef, useState } from 'react';
import Head from 'next/head';
import { useRouter } from 'next/router';
import { io, type Socket } from 'socket.io-client';

const WS_URL = process.env.NEXT_PUBLIC_WS_URL || 'http://localhost:8000';

type Category = 'name' | 'animal' | 'place' | 'thing';
const CATEGORIES: { key: Category; label: string }[] = [
  { key: 'name', label: 'Name' },
  { key: 'animal', label: 'Animal' },
  { key: 'place', label: 'Place' },
  { key: 'thing', label: 'Thing' },
];

type PlayerInfo = { id: string; name: string; is_host: boolean; connected: boolean };
type Submission = { answer_id: string; player_id: string; name: string; category: Category };
type MyAnswer = { answer_id: string; category: Category; text: string };
type DisputeFlag = { answer_id: string; disputer_id: string };
type RoundInfo = {
  id: string;
  letter: string | null;
  status: 'picking' | 'submitting' | 'grading' | 'scored' | 'ended';
  picker_id: string | null;
  picker_name: string | null;
  countdown_seconds: number;
  countdown_end_at: string | null;
  submissions: Submission[];
  disputes: DisputeFlag[];
  my_answers?: MyAnswer[];
};
type Snapshot = {
  state: 'waiting' | 'playing' | 'ended';
  players: PlayerInfo[];
  totals: Record<string, number>;
  round: RoundInfo | null;
};
type GraderAnswer = { answer_id: string; category: Category; text: string; suggestion: boolean };
type GraderRow = { player_id: string; player_name: string; grader_id: string | null; grader_name: string | null; answers: GraderAnswer[] };
type Callout = { target_player_id: string; target_name: string; grader_id: string | null; grader_name: string | null };
type RoundResult = { answer_id: string; player_id: string; category: Category | null; text: string; valid: boolean; points: number };
type Transfer = { upheld: boolean; winner_id: string; loser_id: string; points: number };
type Reveal = { category: Category; text: string; player_name: string; disputer_name: string };

export default function Play() {
  const router = useRouter();
  const { id } = router.query;
  const socketRef = useRef<Socket | null>(null);

  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [me, setMe] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [cells, setCells] = useState<Record<string, string>>({}); // draft inputs per category
  const [myReceipts, setMyReceipts] = useState<Record<string, string>>({}); // filed words, this player only
  const [pickLetter, setPickLetter] = useState('');
  const [hostCountdown, setHostCountdown] = useState(30);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const [callouts, setCallouts] = useState<Callout[]>([]);
  const [gradingTask, setGradingTask] = useState<GraderRow[] | null>(null);
  const [myGrades, setMyGrades] = useState<Record<string, boolean>>({});
  const [submittedRows, setSubmittedRows] = useState<string[]>([]); // row player_ids whose grades I sent
  const [gradeProgress, setGradeProgress] = useState<{ graded: number; total: number } | null>(null);
  const [revealed, setRevealed] = useState<Record<string, Reveal>>({}); // answer_id -> disputed word reveal
  const [lastScored, setLastScored] = useState<{ results: RoundResult[]; transfers: Transfer[] } | null>(null);
  const [winnerName, setWinnerName] = useState<string | null>(null);
  const [waitingForPlayers, setWaitingForPlayers] = useState(false);

  useEffect(() => {
    if (!id) return;
    const socket = io(WS_URL, { path: '/socket.io', transports: ['websocket', 'polling'] });
    socketRef.current = socket;
    const name = (router.query.name as string) || 'anon';

    const patchRound = (fn: (r: RoundInfo) => RoundInfo) =>
      setSnapshot((prev) => (prev && prev.round ? { ...prev, round: fn(prev.round) } : prev));

    const freshRound = (patch: Partial<RoundInfo>): RoundInfo => ({
      id: patch.id ?? '', letter: null, status: 'picking', picker_id: null, picker_name: null,
      countdown_seconds: 30, countdown_end_at: null, submissions: [], disputes: [], ...patch,
    });

    socket.on('connect', () => {
      socket.emit('join_session', { public_id: id, username: name });
    });
    socket.on('join_ok', (d: { player_id: string }) => setMe(d.player_id));
    socket.on('session_state', (s: Snapshot) => {
      setSnapshot(s);
      setWaitingForPlayers(false);
      if (s.round?.my_answers) {
        setMyReceipts(Object.fromEntries(s.round.my_answers.map((a) => [a.category, a.text])));
      }
      if (!s.round || s.round.status !== 'grading') {
        // grading_task is re-broadcast on resume, so only drop the marker
        // panel when we know grading is NOT open (avoids racing the re-broadcast)
        setGradingTask(null);
        setMyGrades({});
        setSubmittedRows([]);
        setGradeProgress(null);
      }
    });
    socket.on('round_started', (d: { round_id: string; picker_id: string; picker_name: string; countdown_seconds: number }) => {
      setSnapshot((prev) => (prev ? { ...prev, round: freshRound({ id: d.round_id, picker_id: d.picker_id, picker_name: d.picker_name, countdown_seconds: d.countdown_seconds }) } : prev));
      setMyReceipts({});
      setCells({});
      setCallouts([]);
      setGradingTask(null);
      setMyGrades({});
      setSubmittedRows([]);
      setGradeProgress(null);
      setRevealed({});
      setLastScored(null);
    });
    socket.on('letter_chosen', (d: { letter: string }) =>
      patchRound((r) => ({ ...r, letter: d.letter, status: 'submitting' })));
    socket.on('countdown_started', (d: { ends_at: string }) =>
      patchRound((r) => ({ ...r, countdown_end_at: d.ends_at, status: 'submitting' })));
    socket.on('countdown_updated', (d: { countdown_seconds: number }) =>
      patchRound((r) => ({ ...r, countdown_seconds: d.countdown_seconds })));
    socket.on('submission', (d: { round_id: string; answer_id: string; player_id: string; name: string; category: Category }) =>
      patchRound((r) => (r.submissions.some((s) => s.answer_id === d.answer_id) ? r : {
        ...r,
        submissions: [...r.submissions, { answer_id: d.answer_id, player_id: d.player_id, name: d.name, category: d.category }],
      })));
    socket.on('submission_ok', (d: { category: Category; text: string }) => {
      setMyReceipts((prev) => ({ ...prev, [d.category]: d.text }));
      setCells((prev) => ({ ...prev, [d.category]: '' }));
    });
    socket.on('grading_started', (d: { callouts: Callout[] }) => {
      setCallouts(d.callouts);
      patchRound((r) => ({ ...r, status: 'grading' }));
    });
    socket.on('grading_task', (d: { rows: GraderRow[] }) => {
      setGradingTask(d.rows);
      setMyGrades({});
      setSubmittedRows([]);
    });
    socket.on('dispute_raised', (d: { answer_id: string; category: Category; text: string; disputer_id: string; disputer_name: string; player_name: string }) => {
      patchRound((r) => (r.disputes.some((x) => x.answer_id === d.answer_id) ? r : { ...r, disputes: [...r.disputes, { answer_id: d.answer_id, disputer_id: d.disputer_id }] }));
      setRevealed((prev) => ({ ...prev, [d.answer_id]: { category: d.category, text: d.text, player_name: d.player_name, disputer_name: d.disputer_name } }));
    });
    socket.on('grade_progress', (d: { graded: number; total: number }) => setGradeProgress(d));
    socket.on('round_scored', (d: { results: RoundResult[]; transfers: Transfer[]; totals: Record<string, number> }) => {
      setLastScored({ results: d.results, transfers: d.transfers });
      setSnapshot((prev) => (prev ? { ...prev, totals: d.totals, round: prev.round ? { ...prev.round, status: 'scored' } : prev.round } : prev));
      setGradingTask(null);
      setGradeProgress(null);
    });
    socket.on('game_ended', (d: { winner_name: string | null }) => {
      setWinnerName(d.winner_name);
      setSnapshot((prev) => (prev ? { ...prev, state: 'ended' } : prev));
    });
    socket.on('waiting_for_players', () => setWaitingForPlayers(true));
    socket.on('error', (e: { msg: string }) => {
      setErrorMsg(e.msg);
      setTimeout(() => setErrorMsg(null), 4000);
    });

    return () => {
      socketRef.current = null;
      socket.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // Live countdown from the server-provided deadline.
  useEffect(() => {
    const end = snapshot?.round?.countdown_end_at;
    if (!end) {
      setSecondsLeft(null);
      return;
    }
    const timer = setInterval(() => {
      const remain = Math.max(0, Math.ceil((new Date(end).getTime() - Date.now()) / 1000));
      setSecondsLeft(remain);
      if (remain === 0) clearInterval(timer);
    }, 250);
    return () => clearInterval(timer);
  }, [snapshot?.round?.countdown_end_at]);

  const iAmHost = !!snapshot?.players?.find((p) => p.id === me)?.is_host;
  const round = snapshot?.round ?? null;
  const filled = useMemo(() => {
    const set = new Set<string>();
    for (const s of round?.submissions ?? []) set.add(`${s.player_id}:${s.category}`);
    return set;
  }, [round?.submissions]);
  const iDisputedThisRound = !!round?.disputes?.some((d) => d.disputer_id === me);

  const ledger = useMemo(() => {
    if (!lastScored || !snapshot) return [];
    return snapshot.players.map((p) => {
      const mine = lastScored.results.filter((r) => r.player_id === p.id);
      const perCat: Record<string, { points: number; valid: boolean }> = {};
      for (const r of mine) {
        const key = r.category ?? '?';
        perCat[key] = { points: (perCat[key]?.points ?? 0) + r.points, valid: (perCat[key]?.valid ?? false) || r.valid };
      }
      const total = mine.reduce((sum, r) => sum + r.points, 0);
      return { player: p, perCat, total };
    });
  }, [lastScored, snapshot]);

  return (
    <div className="min-h-screen bg-gradient-to-b from-blue-50 to-indigo-100">
      <Head>
        <title>Word Game — {id}</title>
        <meta name="description" content="Live multiplayer word game session" />
      </Head>
      <main className="container mx-auto px-4 py-8">
        <div className="max-w-4xl mx-auto bg-white rounded-xl shadow-md p-8">
          {errorMsg && <div className="bg-red-100 text-red-800 p-2 rounded mb-4">{errorMsg}</div>}
          {!snapshot ? (
            <p className="text-center text-gray-500">Connecting to session {id}…</p>
          ) : (
            <>
              {snapshot.state === 'waiting' && (
                <div>
                  <h2 className="text-2xl font-bold text-gray-800 mb-4">Lobby — session {id}</h2>
                  <ul className="space-y-2 mb-6">
                    {snapshot.players.map((p) => (
                      <li key={p.id} className="flex justify-between items-center bg-blue-50 rounded p-2">
                        <span className="font-medium">
                          {p.name}
                          {p.is_host && <span className="ml-2 text-xs bg-indigo-600 text-white px-2 py-0.5 rounded">host</span>}
                          {!p.connected && <span className="ml-2 text-xs text-gray-400">(away)</span>}
                        </span>
                        <span className="bg-indigo-100 px-3 py-1 rounded font-bold">{snapshot.totals[p.id] ?? 0} pts</span>
                      </li>
                    ))}
                  </ul>
                  {iAmHost ? (
                    <div className="flex items-center gap-4">
                      <label className="text-sm font-bold text-gray-700">
                        Countdown (s)
                        <input type="number" min={5} max={300} value={hostCountdown}
                          onChange={(e) => setHostCountdown(Number(e.target.value))}
                          className="ml-2 w-20 px-2 py-1 border rounded-md" />
                      </label>
                      <button onClick={() => socketRef.current?.emit('start_game', { countdown: hostCountdown })}
                        className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold py-2 px-6 rounded-md">
                        Start Game
                      </button>
                      {snapshot.players.length < 2 && <span className="text-xs text-gray-500">need 2+ players</span>}
                    </div>
                  ) : (
                    <p className="text-gray-500">Waiting for the host to start…</p>
                  )}
                </div>
              )}

              {snapshot.state === 'playing' && !round && (
                <p className="text-center text-gray-500">
                  {waitingForPlayers ? 'No player is connected to pick the next letter — waiting…' : 'Waiting for the next round…'}
                </p>
              )}

              {round?.status === 'picking' && (
                <div className="text-center">
                  <h2 className="text-xl font-bold text-gray-800 mb-2">
                    {round.picker_id === me ? 'You are picking the letter!' : `${round.picker_name} is picking a letter…`}
                  </h2>
                  {round.picker_id === me && (
                    <div className="flex justify-center gap-4">
                      <input type="text" maxLength={1} value={pickLetter}
                        onChange={(e) => setPickLetter(e.target.value.toUpperCase().slice(0, 1))}
                        className="w-16 px-3 py-2 text-2xl text-center border rounded-md focus:ring-2 focus:ring-indigo-500" />
                      <button onClick={() => { socketRef.current?.emit('pick_letter', { letter: pickLetter }); setPickLetter(''); }}
                        className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold py-2 px-6 rounded-md">
                        Pick
                      </button>
                    </div>
                  )}
                </div>
              )}

              {round?.status === 'submitting' && round.letter && (
                <div>
                  <div className="flex justify-between items-center mb-4">
                    <h2 className="text-2xl font-bold text-gray-800">
                      Letter: <span className="bg-yellow-200 px-3 py-1 rounded-md">{round.letter.toUpperCase()}</span>
                    </h2>
                    {secondsLeft !== null && (
                      <span className={`text-lg font-bold ${secondsLeft <= 5 ? 'text-red-600' : 'text-indigo-700'}`}>
                        {secondsLeft}s
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-3 mb-4">
                    {CATEGORIES.map(({ key, label }) => (
                      <div key={key} className="bg-gray-50 rounded-md p-3">
                        <div className="text-sm font-bold text-gray-700 mb-1">{label}</div>
                        {myReceipts[key] !== undefined ? (
                          <div className="text-green-700 font-bold">filed: {myReceipts[key]} ✓</div>
                        ) : (
                          <div className="flex gap-2">
                            <input type="text" value={cells[key] ?? ''}
                              onChange={(e) => setCells((prev) => ({ ...prev, [key]: e.target.value }))}
                              placeholder={`A ${round.letter?.toUpperCase()}… ${label.toLowerCase()}`}
                              className="flex-grow min-w-0 px-3 py-1 border rounded-md focus:ring-2 focus:ring-indigo-500" />
                            <button
                              onClick={() => socketRef.current?.emit('submit_answer', { category: key, text: cells[key] ?? '' })}
                              className="bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-bold py-1 px-3 rounded-md">
                              File
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                  <p className="text-xs text-gray-500 mb-4">
                    Words are hidden from everyone until scoring. The countdown starts with the first filed cell;
                    unfilled cells simply stay blank.
                  </p>

                  <h3 className="text-lg font-bold text-gray-800 mb-2">Progress (words hidden)</h3>
                  <table className="w-full text-sm mb-4">
                    <thead>
                      <tr className="bg-indigo-50">
                        <th className="p-2 text-left">Player</th>
                        {CATEGORIES.map(({ key, label }) => <th key={key} className="p-2 text-center">{label}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {(snapshot.players ?? []).map((p) => (
                        <tr key={p.id} className="border-b">
                          <td className="p-2 font-medium">{p.name}</td>
                          {CATEGORIES.map(({ key }) => (
                            <td key={key} className="p-2 text-center">
                              {filled.has(`${p.id}:${key}`)
                                ? <span className="text-green-700 font-bold">✓</span>
                                : <span className="text-gray-300">·</span>}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  {iAmHost && round.countdown_end_at === null && (
                    <div className="flex items-center gap-3 mb-2 text-sm">
                      <label className="font-bold text-gray-700">
                        Countdown (s)
                        <input type="number" min={5} max={300} defaultValue={round.countdown_seconds}
                          onChange={(e) => setHostCountdown(Number(e.target.value))}
                          className="ml-2 w-20 px-2 py-1 border rounded-md" />
                      </label>
                      <button onClick={() => socketRef.current?.emit('set_countdown', { seconds: hostCountdown })}
                        className="bg-gray-200 hover:bg-gray-300 text-gray-800 font-bold py-1 px-3 rounded-md text-xs">
                        Apply
                      </button>
                      <button onClick={() => socketRef.current?.emit('end_game')}
                        className="bg-red-600 hover:bg-red-700 text-white font-bold py-1 px-3 rounded-md text-xs">
                        End Game
                      </button>
                    </div>
                  )}
                </div>
              )}

              {round?.status === 'grading' && (
                <div>
                  <div className="flex justify-between items-center mb-2">
                    <h2 className="text-2xl font-bold text-gray-800">
                      Grading — letter {round.letter?.toUpperCase()}
                    </h2>
                    {gradeProgress && (
                      <span className="text-sm font-bold text-indigo-700">
                        rows graded {gradeProgress.graded}/{gradeProgress.total}
                      </span>
                    )}
                  </div>
                  <p className="text-sm text-gray-500 mb-4">
                    Words stay hidden. Markers see their assigned rows privately; the host can force-end grading —
                    ungraded cells fall back to the validator. Disputes are open now (one per player per round).
                  </p>

                  {callouts.length > 0 && (
                    <div className="bg-indigo-50 rounded p-3 mb-4 text-sm">
                      <h3 className="font-bold mb-1">Grading assignments</h3>
                      {callouts.map((c) => (
                        <p key={`${c.target_player_id}:${c.grader_id}`}>
                          {c.grader_name ?? 'validator'} grades {c.target_name}&apos;s row
                          {c.target_player_id === me && <span className="ml-2 text-xs text-indigo-700 font-bold">(you)</span>}
                        </p>
                      ))}
                    </div>
                  )}

                  <h3 className="text-lg font-bold text-gray-800 mb-2">Dispute board (blind)</h3>
                  <ul className="space-y-2 mb-4">
                    {round.submissions.map((s) => {
                      const isDisputed = round.disputes.some((d) => d.answer_id === s.answer_id);
                      const rev = revealed[s.answer_id];
                      const canDispute = s.player_id !== me && !isDisputed && !iDisputedThisRound;
                      return (
                        <li key={s.answer_id} className="flex justify-between items-center bg-gray-50 rounded p-2">
                          <span>
                            <span className="font-medium">{s.name}</span>
                            <span className="text-xs text-gray-500"> — {s.category}</span>
                            {isDisputed && rev && (
                              <span className="ml-2 text-sm">
                                revealed: <span className="font-bold">{rev.text}</span>
                                <span className="text-xs text-orange-700"> (disputed by {rev.disputer_name})</span>
                              </span>
                            )}
                            {isDisputed && !rev && <span className="ml-2 text-xs text-orange-600 font-bold">disputed</span>}
                          </span>
                          {canDispute && (
                            <button onClick={() => socketRef.current?.emit('dispute_answer', { answer_id: s.answer_id })}
                              className="bg-orange-500 hover:bg-orange-600 text-white text-xs font-bold py-1 px-3 rounded-md">
                              Dispute
                            </button>
                          )}
                          {s.player_id === me && <span className="text-xs text-gray-400">your cell</span>}
                          {!canDispute && s.player_id !== me && !isDisputed && iDisputedThisRound && (
                            <span className="text-xs text-gray-400">you used your dispute</span>
                          )}
                        </li>
                      );
                    })}
                    {round.submissions.length === 0 && <li className="text-gray-400">Nothing was filed this round.</li>}
                  </ul>

                  {gradingTask && gradingTask.length > 0 ? (
                    <div>
                      <h3 className="text-lg font-bold text-gray-800 mb-2">Your grading rows (private)</h3>
                      {gradingTask.map((row) => {
                        const done = submittedRows.includes(row.player_id);
                        const allDecided = row.answers.every((a) => myGrades[a.answer_id] !== undefined);
                        return (
                          <div key={row.player_id} className="bg-gray-50 rounded p-3 mb-3">
                            <div className="font-bold mb-2">
                              {row.player_name}&apos;s row
                              {done && <span className="ml-2 text-xs text-green-700 font-bold">grades sent ✓</span>}
                            </div>
                            <ul className="space-y-2 mb-2">
                              {row.answers.map((a) => (
                                <li key={a.answer_id} className="flex justify-between items-center bg-white rounded p-2">
                                  <div>
                                    <span className="text-xs text-gray-500 uppercase">{a.category}</span>{' '}
                                    <span className="font-medium">{a.text}</span>
                                    <span className={`ml-2 text-xs font-bold ${a.suggestion ? 'text-green-700' : 'text-red-700'}`}>
                                      validator: {a.suggestion ? 'valid ✓' : 'invalid ✗'} (suggestion — you decide)
                                    </span>
                                  </div>
                                  {done ? (
                                    <span className={`text-xs font-bold ${myGrades[a.answer_id] ? 'text-green-700' : 'text-red-700'}`}>
                                      {myGrades[a.answer_id] ? 'valid' : 'invalid'}
                                    </span>
                                  ) : (
                                    <div className="flex gap-2">
                                      <button onClick={() => setMyGrades((g) => ({ ...g, [a.answer_id]: true }))}
                                        className={`text-xs font-bold py-1 px-3 rounded-md ${myGrades[a.answer_id] === true ? 'bg-green-600 text-white' : 'bg-gray-200 text-gray-800'}`}>
                                        Valid
                                      </button>
                                      <button onClick={() => setMyGrades((g) => ({ ...g, [a.answer_id]: false }))}
                                        className={`text-xs font-bold py-1 px-3 rounded-md ${myGrades[a.answer_id] === false ? 'bg-red-600 text-white' : 'bg-gray-200 text-gray-800'}`}>
                                        Invalid
                                      </button>
                                    </div>
                                  )}
                                </li>
                              ))}
                            </ul>
                            {!done && (
                              <button
                                disabled={!allDecided}
                                onClick={() => {
                                  const grades: Record<string, boolean> = {};
                                  for (const a of row.answers) grades[a.answer_id] = myGrades[a.answer_id] ?? false;
                                  socketRef.current?.emit('grade_row', { grades });
                                  setSubmittedRows((prev) => [...prev, row.player_id]);
                                }}
                                className="bg-indigo-600 hover:bg-indigo-700 disabled:bg-gray-300 disabled:cursor-not-allowed text-white text-sm font-bold py-1 px-4 rounded-md">
                                {allDecided ? 'Send row grades' : 'Decide every cell first'}
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="text-gray-500 mb-4">You have no row to grade this round — disputes welcome.</p>
                  )}

                  <div className="flex gap-3">
                    {iAmHost && (
                      <>
                        <button onClick={() => socketRef.current?.emit('force_end_grading')}
                          className="bg-orange-600 hover:bg-orange-700 text-white font-bold py-2 px-4 rounded-md text-sm">
                          Force-end grading (ungraded → validator)
                        </button>
                        <button onClick={() => socketRef.current?.emit('end_game')}
                          className="bg-red-600 hover:bg-red-700 text-white font-bold py-2 px-4 rounded-md text-sm">
                          End Game
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )}

              {round?.status === 'scored' && lastScored && (
                <div>
                  <h2 className="text-2xl font-bold text-gray-800 mb-2">
                    Round &ldquo;{round.letter?.toUpperCase()}&rdquo; scored
                  </h2>
                  <table className="w-full text-sm mb-4">
                    <thead>
                      <tr className="bg-indigo-50">
                        <th className="p-2 text-left">Player</th>
                        {CATEGORIES.map(({ key, label }) => <th key={key} className="p-2 text-center">{label}</th>)}
                        <th className="p-2 text-right">Round total</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ledger.map(({ player, perCat, total }) => (
                        <tr key={player.id} className="border-b">
                          <td className="p-2 font-medium">
                            {player.name}
                            {player.is_host && <span className="ml-1 text-xs bg-indigo-600 text-white px-1.5 py-0.5 rounded">host</span>}
                          </td>
                          {CATEGORIES.map(({ key }) => {
                            const cell = perCat[key];
                            return (
                              <td key={key} className="p-2 text-center">
                                {cell ? (
                                  <span className={cell.points > 0 ? 'text-green-700 font-bold' : 'text-red-700 font-bold'}>
                                    {cell.points} {cell.valid ? '✓' : '✗'}
                                  </span>
                                ) : (
                                  <span className="text-gray-300">—</span>
                                )}
                              </td>
                            );
                          })}
                          <td className="p-2 text-right font-bold">{total}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  <h3 className="text-lg font-bold text-gray-800 mb-2">Revealed answers</h3>
                  <ul className="space-y-1 mb-4 text-sm">
                    {lastScored.results.map((r) => (
                      <li key={r.answer_id} className="flex justify-between bg-gray-50 rounded p-2">
                        <span>
                          <span className="font-medium">{snapshot.players.find((p) => p.id === r.player_id)?.name ?? '?'}</span>
                          <span className="text-xs text-gray-500"> — {r.category}</span>: {r.text || '—'}
                        </span>
                        <span className={`font-bold ${r.valid ? 'text-green-700' : 'text-red-700'}`}>
                          {r.valid ? '✓' : '✗'} {r.points} pts
                        </span>
                      </li>
                    ))}
                  </ul>

                  {lastScored.transfers.length > 0 && (
                    <div className="bg-orange-50 rounded p-3 mb-4 text-sm">
                      <h3 className="font-bold mb-1">Dispute outcomes (loser pays 3)</h3>
                      {lastScored.transfers.map((t, i) => (
                        <p key={i}>
                          Dispute {t.upheld ? 'upheld' : 'rejected'}: {snapshot.players.find((p) => p.id === t.loser_id)?.name ?? '?'} pays {t.points} to {snapshot.players.find((p) => p.id === t.winner_id)?.name ?? '?'}
                        </p>
                      ))}
                    </div>
                  )}

                  <h3 className="text-lg font-bold mb-2">Totals</h3>
                  <ul className="space-y-1 mb-4">
                    {snapshot.players.map((p) => (
                      <li key={p.id} className="flex justify-between">
                        <span>{p.name}{p.is_host && ' (host)'}</span>
                        <span className="font-bold">{snapshot.totals[p.id] ?? 0}</span>
                      </li>
                    ))}
                  </ul>
                  {iAmHost && (
                    <button onClick={() => socketRef.current?.emit('end_game')}
                      className="bg-red-600 hover:bg-red-700 text-white font-bold py-2 px-6 rounded-md mr-3">
                      End Game
                    </button>
                  )}
                  <p className="text-gray-500 text-sm mt-2">Next round starts automatically…</p>
                </div>
              )}

              {snapshot.state === 'ended' && (
                <div className="text-center">
                  <h2 className="text-2xl font-bold text-gray-800 mb-2">Game over</h2>
                  <div className="bg-gradient-to-r from-yellow-100 to-orange-100 rounded-lg p-6 mb-6">
                    <p className="text-xl font-bold">🏆 {winnerName ?? 'Nobody'} wins!</p>
                  </div>
                  <ul className="space-y-1 mb-6 text-left">
                    {snapshot.players.map((p) => (
                      <li key={p.id} className="flex justify-between bg-white rounded p-2 shadow-sm">
                        <span className="font-bold">{p.name}</span>
                        <span className="bg-indigo-600 text-white px-4 py-1 rounded font-bold">{snapshot.totals[p.id] ?? 0} pts</span>
                      </li>
                    ))}
                  </ul>
                  {iAmHost && (
                    <button onClick={() => socketRef.current?.emit('restart_session')}
                      className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold py-2 px-6 rounded-md">
                      Restart (rematch)
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </main>
    </div>
  );
}