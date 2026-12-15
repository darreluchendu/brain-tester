// pages/play/[id].tsx — the live game room, driven entirely by Socket.IO
// events (issue #11). Joining happens automatically via join_session; every
// screen state is derived from the server's session_state snapshot plus the
// event feed, so a refresh/reconnect resumes without client-side game logic.
import { useEffect, useRef, useState } from 'react';
import Head from 'next/head';
import { useRouter } from 'next/router';
import { io, type Socket } from 'socket.io-client';

const WS_URL = process.env.NEXT_PUBLIC_WS_URL || 'http://localhost:8000';

type PlayerInfo = { id: string; name: string; is_host: boolean; connected: boolean };
type Submission = { answer_id: string; player_id: string; name: string; text: string };
type DisputeFlag = { answer_id: string; disputer_id: string };
type RoundInfo = {
  id: string;
  letter: string | null;
  status: 'picking' | 'submitting' | 'grading' | 'scored' | 'ended';
  picker_id: string | null;
  picker_name: string | null;
  countdown_seconds: number;
  countdown_end_at: string | null;
  grading_deadline: string | null;
  submissions: Submission[];
  disputes: DisputeFlag[];
};
type Snapshot = {
  state: 'waiting' | 'playing' | 'ended';
  players: PlayerInfo[];
  totals: Record<string, number>;
  round: RoundInfo | null;
};
type Assignment = { answer_id: string; player_id: string; player_name: string; text: string; grader_id: string | null; grader_name: string | null; suggestion?: boolean };
type RoundResult = { player_id: string; text: string; valid: boolean; points: number };
type Transfer = { answer_id: string; upheld: boolean; winner_id: string; loser_id: string; points: number };

export default function Play() {
  const router = useRouter();
  const { id } = router.query;
  const socketRef = useRef<Socket | null>(null);

  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [me, setMe] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [answerText, setAnswerText] = useState('');
  const [pickLetter, setPickLetter] = useState('');
  const [hostCountdown, setHostCountdown] = useState(30);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const [myTask, setMyTask] = useState<Assignment[] | null>(null); // grading assignments sent to me
  const [myGrades, setMyGrades] = useState<Record<string, boolean>>({}); // local echo of my verdicts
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

    socket.on('connect', () => {
      socket.emit('join_session', { public_id: id, username: name });
    });
    socket.on('join_ok', (d: { player_id: string }) => setMe(d.player_id));
    socket.on('session_state', (s: Snapshot) => {
      setSnapshot(s);
      setWaitingForPlayers(false);
    });
    socket.on('letter_chosen', (d: { letter: string }) =>
      patchRound((r) => ({ ...r, letter: d.letter, status: 'submitting' })));
    socket.on('countdown_started', (d: { ends_at: string }) =>
      patchRound((r) => ({ ...r, countdown_end_at: d.ends_at, status: 'submitting' })));
    socket.on('countdown_updated', (d: { countdown_seconds: number }) =>
      patchRound((r) => ({ ...r, countdown_seconds: d.countdown_seconds })));
    socket.on('submission', (d: Submission) =>
      patchRound((r) => (r.submissions.some((s) => s.answer_id === d.answer_id) ? r : { ...r, submissions: [...r.submissions, d] })));
    socket.on('dispute_raised', (d: DisputeFlag) =>
      patchRound((r) => (r.disputes.some((x) => x.answer_id === d.answer_id && x.disputer_id === d.disputer_id) ? r : { ...r, disputes: [...r.disputes, d] })));
    socket.on('grading_started', () => patchRound((r) => ({ ...r, status: 'grading' })));
    socket.on('grading_task', (d: { assignments: Assignment[] }) => {
      setMyTask(d.assignments);
      setMyGrades({});
    });
    socket.on('round_scored', (d: { results: RoundResult[]; transfers: Transfer[]; totals: Record<string, number> }) => {
      setLastScored({ results: d.results, transfers: d.transfers });
      setSnapshot((prev) => (prev ? { ...prev, totals: d.totals, round: prev.round ? { ...prev.round, status: 'scored' } : prev.round } : prev));
      setMyTask(null);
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
  const iSubmitted = !!round?.submissions?.some((s) => s.player_id === me);
  const nameOfSelf = (pid: string): string => snapshot?.players?.find((p) => p.id === pid)?.name ?? '?';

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

              {round?.status === 'submitting' && (
                <div>
                  <div className="flex justify-between items-center mb-4">
                    <h2 className="text-2xl font-bold text-gray-800">
                      Letter: <span className="bg-yellow-200 px-3 py-1 rounded-md">{round.letter}</span>
                    </h2>
                    {secondsLeft !== null && (
                      <span className={`text-lg font-bold ${secondsLeft <= 5 ? 'text-red-600' : 'text-indigo-700'}`}>
                        {secondsLeft}s
                      </span>
                    )}
                  </div>
                  {!iSubmitted && round.countdown_end_at === null && (
                    <div className="flex gap-4 mb-4">
                      <input type="text" value={answerText}
                        onChange={(e) => setAnswerText(e.target.value)}
                        placeholder={`A ${round.letter}… word, animal, object or place`}
                        className="flex-grow px-4 py-2 border rounded-md focus:ring-2 focus:ring-indigo-500" />
                      <button onClick={() => { socketRef.current?.emit('submit_answer', { text: answerText }); setAnswerText(''); }}
                        className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold py-2 px-6 rounded-md">
                        Submit
                      </button>
                    </div>
                  )}
                  {iSubmitted && <p className="text-green-700 font-bold mb-2">Answer submitted ✓ — disputes welcome until the round ends.</p>}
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
                  <h3 className="text-lg font-bold text-gray-800 mt-2 mb-2">Submissions</h3>
                  <ul className="space-y-2">
                    {round.submissions.map((s) => {
                      const disputedByMe = round.disputes.some((d) => d.answer_id === s.answer_id && d.disputer_id === me);
                      return (
                        <li key={s.answer_id} className="flex justify-between items-center bg-gray-50 rounded p-2">
                          <span><span className="font-medium">{s.name}</span>: {s.text}</span>
                          {s.player_id !== me && !disputedByMe && (
                            <button onClick={() => socketRef.current?.emit('dispute_answer', { answer_id: s.answer_id })}
                              className="bg-orange-500 hover:bg-orange-600 text-white text-xs font-bold py-1 px-3 rounded-md">
                              Dispute
                            </button>
                          )}
                          {disputedByMe && <span className="text-xs text-orange-600 font-bold">you disputed</span>}
                        </li>
                      );
                    })}
                    {round.submissions.length === 0 && <li className="text-gray-400">No submissions yet — the countdown starts with the first one.</li>}
                  </ul>
                </div>
              )}

              {round?.status === 'grading' && (
                <div>
                  <h2 className="text-2xl font-bold text-gray-800 mb-2">
                    Grading — letter {round.letter}
                    {round.grading_deadline && <span className="ml-3 text-sm text-gray-500">(auto-scores at deadline; ungraded falls back to the validator)</span>}
                  </h2>
                  {myTask && myTask.length > 0 ? (
                    <ul className="space-y-3">
                      {myTask.map((a) => (
                        <li key={a.answer_id} className="bg-gray-50 rounded p-3 flex justify-between items-center">
                          <div>
                            <div className="font-medium">{a.player_name}: {a.text}</div>
                            {a.suggestion !== undefined && (
                              <span className={`text-xs font-bold ${a.suggestion ? 'text-green-700' : 'text-red-700'}`}>
                                validator: {a.suggestion ? 'in the word list ✓' : 'not found ✗'} (suggestion only — you decide)
                              </span>
                            )}
                          </div>
                          {myGrades[a.answer_id] === undefined ? (
                            <div className="flex gap-2">
                              <button onClick={() => { socketRef.current?.emit('submit_grade', { answer_id: a.answer_id, valid: true }); setMyGrades({ ...myGrades, [a.answer_id]: true }); }}
                                className="bg-green-600 hover:bg-green-700 text-white text-xs font-bold py-1 px-3 rounded-md">Valid</button>
                              <button onClick={() => { socketRef.current?.emit('submit_grade', { answer_id: a.answer_id, valid: false }); setMyGrades({ ...myGrades, [a.answer_id]: false }); }}
                                className="bg-red-600 hover:bg-red-700 text-white text-xs font-bold py-1 px-3 rounded-md">Invalid</button>
                            </div>
                          ) : (
                            <span className={`text-xs font-bold ${myGrades[a.answer_id] ? 'text-green-700' : 'text-red-700'}`}>
                              you marked {myGrades[a.answer_id] ? 'valid ✓' : 'invalid ✗'}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-gray-500">You have nothing to grade this round (or no marker assignment arrived). Results come automatically.</p>
                  )}
                </div>
              )}

              {round?.status === 'scored' && lastScored && (
                <div>
                  <h2 className="text-2xl font-bold text-gray-800 mb-2">Round {round.letter} scored</h2>
                  <table className="w-full text-sm mb-4">
                    <thead>
                      <tr className="bg-indigo-50">
                        <th className="p-2 text-left">Player</th><th className="p-2 text-left">Answer</th>
                        <th className="p-2 text-left">Valid?</th><th className="p-2 text-right">Points</th>
                      </tr>
                    </thead>
                    <tbody>
                      {lastScored.results.map((r) => (
                        <tr key={r.player_id} className="border-b">
                          <td className="p-2 font-medium">{nameOfSelf(r.player_id)}</td>
                          <td className="p-2">{r.text || '—'}</td>
                          <td className="p-2">{r.valid ? <span className="text-green-700 font-bold">✓</span> : <span className="text-red-700 font-bold">✗</span>}</td>
                          <td className="p-2 text-right font-bold">{r.points}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {lastScored.transfers.length > 0 && (
                    <div className="bg-orange-50 rounded p-3 mb-4 text-sm">
                      <h3 className="font-bold mb-1">Dispute outcomes (loser pays 3)</h3>
                      {lastScored.transfers.map((t) => (
                        <p key={t.answer_id}>
                          Dispute {t.upheld ? 'upheld' : 'rejected'}: {nameOfSelf(t.loser_id)} pays {t.points} to {nameOfSelf(t.winner_id)}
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
