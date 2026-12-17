// pages/play/[id].tsx — the live game room, rules v2, Variant A ledger board.
// Driven entirely by Socket.IO events (no client-side game logic): the server
// snapshot + event feed decide everything, so a refresh or reconnect resumes.
// The ledger board shows one row per player per letter — scored letters stay
// visible (word + points), the live round follows the v2 visibility rules
// (own row, the marker's private grading view, dispute reveals), the A–Z
// strip tracks letters used/live/remaining, and the sticky top bar carries
// the session/round/letter/phase chips plus running totals and dispute
// budgets. Dispute buttons sit on the row of the hidden cell they dispute.
import { useEffect, useMemo, useRef, useState } from 'react';
import Head from 'next/head';
import { useRouter } from 'next/router';
import { io, type Socket } from 'socket.io-client';
import {
  Badge, Button, Callout, Card, Container, Dialog, Flex, Grid, Heading, Kbd, Tabs, Text, TextField, Table,
} from '@radix-ui/themes';
import { CheckIcon, CopyIcon, PersonIcon, StarFilledIcon } from '@radix-ui/react-icons';

import { WS_URL } from '../../lib/config';
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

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
  settled: { rounds: number; letter: string | null };
  history?: { letter: string; results: RoundResult[]; transfers: Transfer[] }[];
};
type DetailsRound = { letter: string | null; results: RoundResult[]; transfers: Transfer[]; disputes: { answer_id: string; disputer_name: string }[] };
type DetailsFeed = { rounds: DetailsRound[] };
type GraderAnswer = { answer_id: string; category: Category; text: string; suggestion: boolean };
type GraderRow = { player_id: string; player_name: string; grader_id: string | null; grader_name: string | null; answers: GraderAnswer[] };
type CalloutAssignment = { target_player_id: string; target_name: string; grader_id: string | null; grader_name: string | null };
type RoundResult = { answer_id: string; player_id: string; category: Category | null; text: string | null; valid: boolean; points: number };
type Transfer = { upheld: boolean; winner_id: string; loser_id: string; points: number };
type Reveal = { category: Category; text: string; player_name: string; disputer_name: string };
// Client-side ledger history: round_scored events are folded into this map so
// past letters stay on the board. No server payload was changed — `letter`
// already rides along on round_scored.
type HistoryDispute = { player_id: string; category: Category; text: string; disputer_name: string };
type HistoryEntry = { results: RoundResult[]; transfers: Transfer[]; disputed: HistoryDispute[] };
// Ledger board view models.
type CellView = {
  text?: string;
  hidden?: boolean;      // filed but not visible to me (v2 hiding rules)
  pending?: boolean;     // live round, nothing filed in this cell yet
  points?: number;       // scored points (history rows)
  valid?: boolean;
  suggestion?: boolean;  // validator suggestion — marker view only
  disputed?: boolean;
  revealBy?: string;     // disputer name on a revealed/disputed cell
  answer_id?: string;    // set when an in-row Dispute button is allowed
};
type RowView = { player: PlayerInfo; cells: Record<Category, CellView>; roundPts: number | null; delta?: number };
type LetterGroup = {
  letter: string;
  live: boolean;
  rows: RowView[];
  transfers?: { winner: string; loser: string; points: number }[];
};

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
  const [callouts, setCallouts] = useState<CalloutAssignment[]>([]);
  const [gradingTask, setGradingTask] = useState<GraderRow[] | null>(null);
  const [myGrades, setMyGrades] = useState<Record<string, boolean>>({});
  const [submittedRows, setSubmittedRows] = useState<string[]>([]); // row player_ids whose grades I sent
  const [focusPlayer, setFocusPlayer] = useState<string | null>(null); // grading card highlighted after a chip click
  const [gradeProgress, setGradeProgress] = useState<{ graded: number; total: number } | null>(null);
  const [revealed, setRevealed] = useState<Record<string, Reveal>>({}); // answer_id -> disputed word reveal
  const [sbOpen, setSbOpen] = useState(false);
  const [sbTab, setSbTab] = useState<'totals' | 'details'>('totals');
  const [details, setDetails] = useState<DetailsFeed | null>(null);
  const [winnerName, setWinnerName] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [conn, setConn] = useState<'connected' | 'reconnecting' | 'offline'>('connected');
  const [waitingForPlayers, setWaitingForPlayers] = useState(false);
  const [history, setHistory] = useState<Record<string, HistoryEntry>>({});
  const [seenLetters, setSeenLetters] = useState<string[]>([]);
  const [openLetters, setOpenLetters] = useState<Set<string>>(new Set()); // user-expanded history letters
  const [closedLetters, setClosedLetters] = useState<Set<string>>(new Set()); // user-collapsed live/just-scored letters
  const [lastScored, setLastScored] = useState<string | null>(null);
  const disputeInfoRef = useRef<Record<string, { category: Category; text: string; disputer_name: string }>>({});
  const subsRef = useRef<Submission[]>([]);

  // Chip clicks anchor the grading card to its row: scroll to my card (or the
  // ledger row when I don't grade it) and flash an outline for a moment.
  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (focusTimerRef.current) clearTimeout(focusTimerRef.current); }, []);

  const focusCard = (playerId: string) => {
    setFocusPlayer(playerId);
    const letter = (snapshot?.round?.letter ?? '').toLowerCase();
    const scroll = () => {
      const el =
        document.getElementById(`grade-card-${playerId}`) ??
        document.getElementById(`ledger-row-${letter}:${playerId}`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    };
    scroll();
    if (
      !document.getElementById(`grade-card-${playerId}`) &&
      !document.getElementById(`ledger-row-${letter}:${playerId}`)
    ) {
      // row lives in a collapsed group: expand it, then anchor once laid out
      setClosedLetters((prev) => { const next = new Set(prev); next.delete(letter); return next; });
      setTimeout(scroll, 80);
    }
    if (focusTimerRef.current) clearTimeout(focusTimerRef.current);
    focusTimerRef.current = setTimeout(() => setFocusPlayer(null), 1600);
  };

  // Accordion: history letters stay collapsed until opened; the live round and
  // the just-scored one start expanded so results are always visible.
  const toggleLetter = (letter: string, defaultOpen: boolean) => {
    if (defaultOpen) {
      setClosedLetters((prev) => {
        const next = new Set(prev);
        next.has(letter) ? next.delete(letter) : next.add(letter);
        return next;
      });
    } else {
      setOpenLetters((prev) => {
        const next = new Set(prev);
        next.has(letter) ? next.delete(letter) : next.add(letter);
        return next;
      });
    }
  };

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

    const seeLetter = (letter: string) =>
      setSeenLetters((prev) => (prev.includes(letter) ? prev : [...prev, letter]));

    let offlineTimer: number | null = null;
    const clearOfflineTimer = () => { if (offlineTimer) { clearTimeout(offlineTimer); offlineTimer = null; } };
    socket.on('connect', () => {
      clearOfflineTimer();
      setConn('connected');
      socket.emit('join_session', { public_id: id, username: name });
    });
    socket.on('disconnect', () => {
      setConn('reconnecting');
      clearOfflineTimer();
      offlineTimer = window.setTimeout(() => setConn('offline'), 6000);
    });
    // reconnect_attempt deliberately does NOT reset the offline timer:
    // endless retries would keep the banner at "reconnecting" forever.
    socket.on('join_ok', (d: { player_id: string }) => setMe(d.player_id));
    socket.on('session_state', (s: Snapshot) => {
      setSnapshot(s);
      setWaitingForPlayers(false);
      subsRef.current = s.round?.submissions ?? [];
      if (s.round?.letter) seeLetter(s.round.letter);
      if (s.round?.my_answers) {
        setMyReceipts(Object.fromEntries(s.round.my_answers.map((a) => [a.category, a.text])));
      }
      if (s.history) {
        // keep any disputes already known locally: the resume payload carries none
        setHistory((prev) => Object.fromEntries(
          s.history.map((h) => [h.letter, { results: h.results, transfers: h.transfers, disputed: prev[h.letter]?.disputed ?? [] }]),
        ));
        for (const h of s.history) seeLetter(h.letter);
      }
      if (s.settled?.letter) setLastScored(s.settled.letter);
      if (!s.round || s.round.status !== 'grading') {
        // grading_task is re-broadcast on resume, so only drop the marker
        // panel when we know grading is NOT open (avoids racing the re-broadcast)
        setGradingTask(null);
        setMyGrades({});
        setSubmittedRows([]);
        setGradeProgress(null);
      }
    });
    // Live roster: joins/departures/host changes between snapshots.
    socket.on('player_joined', (d: { player_id: string; display_name: string }) => {
      setSnapshot((prev) => {
        if (!prev) return prev;
        const existing = prev.players.find((p) => p.id === d.player_id);
        if (existing) {
          return { ...prev, players: prev.players.map((p) => (p.id === d.player_id ? { ...p, connected: true, name: d.display_name } : p)) };
        }
        return { ...prev, players: [...prev.players, { id: d.player_id, name: d.display_name, is_host: false, connected: true }] };
      });
    });
    socket.on('player_left', (d: { player_id: string }) => {
      setSnapshot((prev) => (prev ? { ...prev, players: prev.players.map((p) => (p.id === d.player_id ? { ...p, connected: false } : p)) } : prev));
    });
    socket.on('host_changed', (d: { player_id: string }) => {
      setSnapshot((prev) => (prev ? { ...prev, players: prev.players.map((p) => ({ ...p, is_host: p.id === d.player_id })) } : prev));
    });
    socket.on('round_started', (d: { round_id: string; picker_id: string; picker_name: string; countdown_seconds: number }) => {
      setSnapshot((prev) => (prev ? { ...prev, round: freshRound({ id: d.round_id, picker_id: d.picker_id, picker_name: d.picker_name, countdown_seconds: d.countdown_seconds }) } : prev));
      subsRef.current = [];
      disputeInfoRef.current = {};
      setMyReceipts({});
      setCells({});
      setCallouts([]);
      setGradingTask(null);
      setMyGrades({});
      setSubmittedRows([]);
      setGradeProgress(null);
      setRevealed({});
    });
    socket.on('letter_chosen', (d: { letter: string }) => {
      seeLetter(d.letter);
      patchRound((r) => ({ ...r, letter: d.letter, status: 'submitting' }));
    });
    socket.on('countdown_started', (d: { ends_at: string }) =>
      patchRound((r) => ({ ...r, countdown_end_at: d.ends_at, status: 'submitting' })));
    socket.on('countdown_updated', (d: { countdown_seconds: number }) =>
      patchRound((r) => ({ ...r, countdown_seconds: d.countdown_seconds })));
    socket.on('submission', (d: { round_id: string; answer_id: string; player_id: string; name: string; category: Category }) => {
      if (!subsRef.current.some((s) => s.answer_id === d.answer_id)) {
        subsRef.current = [...subsRef.current, { answer_id: d.answer_id, player_id: d.player_id, name: d.name, category: d.category }];
      }
      patchRound((r) => (r.submissions.some((s) => s.answer_id === d.answer_id) ? r : {
        ...r,
        submissions: [...r.submissions, { answer_id: d.answer_id, player_id: d.player_id, name: d.name, category: d.category }],
      }));
    });
    socket.on('submission_ok', (d: { category: Category; text: string }) => {
      setMyReceipts((prev) => ({ ...prev, [d.category]: d.text }));
      setCells((prev) => ({ ...prev, [d.category]: '' }));
    });
    socket.on('grading_started', (d: { callouts: CalloutAssignment[] }) => {
      setCallouts(d.callouts);
      patchRound((r) => ({ ...r, status: 'grading' }));
    });
    socket.on('grading_task', (d: { rows: GraderRow[] }) => {
      setGradingTask(d.rows);
      setMyGrades({});
      setSubmittedRows([]);
    });
    socket.on('dispute_raised', (d: { answer_id: string; category: Category; text: string; disputer_id: string; disputer_name: string; player_name: string }) => {
      disputeInfoRef.current[d.answer_id] = { category: d.category, text: d.text, disputer_name: d.disputer_name };
      patchRound((r) => (r.disputes.some((x) => x.answer_id === d.answer_id) ? r : { ...r, disputes: [...r.disputes, { answer_id: d.answer_id, disputer_id: d.disputer_id }] }));
      setRevealed((prev) => ({ ...prev, [d.answer_id]: { category: d.category, text: d.text, player_name: d.player_name, disputer_name: d.disputer_name } }));
    });
    socket.on('grade_progress', (d: { graded: number; total: number }) => setGradeProgress(d));
    socket.on('scoreboard_details', (d: DetailsFeed) => setDetails(d));
    socket.on('round_scored', (d: { results: RoundResult[]; transfers: Transfer[]; totals: Record<string, number>; letter: string }) => {
      const disputed: HistoryDispute[] = Object.entries(disputeInfoRef.current)
        .map(([answer_id, info]) => ({
          player_id: subsRef.current.find((s) => s.answer_id === answer_id)?.player_id ?? '',
          category: info.category, text: info.text, disputer_name: info.disputer_name,
        }))
        .filter((x) => x.player_id);
      setHistory((prev) => ({ ...prev, [d.letter]: { results: d.results, transfers: d.transfers, disputed } }));
      setLastScored(d.letter);
      seeLetter(d.letter);
      disputeInfoRef.current = {};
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
  const iDisputedThisRound = !!round?.disputes?.some((d) => d.disputer_id === me);
  const roundNo = seenLetters.length + (round && round.status === 'picking' ? 1 : 0);

  // The ledger board: one group per letter (history in play order, then the
  // live round). Visibility per v2 rules — own row, the marker's private
  // grading view (with validator suggestion chips), dispute reveals; scored
  // history rows show every word + points.
  const ledger = useMemo<LetterGroup[]>(() => {
    if (!snapshot) return [];
    const players = snapshot.players;
    const r = snapshot.round;
    const groups: LetterGroup[] = [];
    const blank = (): Record<Category, CellView> => ({ name: {}, animal: {}, place: {}, thing: {} });

    for (const letter of seenLetters) {
      const h = history[letter];
      if (!h) continue;
      const rows: RowView[] = players.map((p) => {
        const cells = blank();
        let sum = 0;
          for (const res of h.results) {
          if (res.player_id !== p.id || !res.category) continue;
          cells[res.category] = { text: res.text ?? undefined, points: res.points, valid: res.valid };
          sum += res.points;
        }
        for (const d of h.disputed) {
          if (d.player_id === p.id && cells[d.category]?.text !== undefined) {
            cells[d.category] = { ...cells[d.category], disputed: true, revealBy: d.disputer_name };
          }
        }
        let delta = 0;
        for (const t of h.transfers) {
          if (t.winner_id === p.id) delta += t.points;
          if (t.loser_id === p.id) delta -= t.points;
        }
        return { player: p, cells, roundPts: sum + delta, delta: delta !== 0 ? delta : undefined };
      });
      const nameOf = (pid: string) => players.find((p) => p.id === pid)?.name ?? '?';
      groups.push({
        letter,
        live: false,
        rows,
        transfers: h.transfers.map((t) => ({ winner: nameOf(t.winner_id), loser: nameOf(t.loser_id), points: t.points })),
      });
    }

    if (r && r.letter && r.status !== 'scored') {
      const markerRows = new Map<string, GraderRow>();
      if (r.status === 'grading' && gradingTask) for (const gr of gradingTask) markerRows.set(gr.player_id, gr);
      const iDisputed = !!r.disputes.some((d) => d.disputer_id === me);
      const rows: RowView[] = players.map((p) => {
        const cells = blank();
        for (const { key } of CATEGORIES) {
          const sub = r.submissions.find((s) => s.player_id === p.id && s.category === key);
          const disp = sub ? r.disputes.find((d) => d.answer_id === sub.answer_id) : undefined;
          const rev = sub ? revealed[sub.answer_id] : undefined;
          if (p.id === me) {
            const text = r.my_answers?.find((a) => a.category === key)?.text ?? myReceipts[key];
            cells[key] = text ? { text, disputed: !!disp, revealBy: disp ? rev?.disputer_name : undefined } : { pending: true };
          } else if (markerRows.has(p.id)) {
            const g = markerRows.get(p.id)!.answers.find((a) => a.category === key);
            cells[key] = g
              ? { text: g.text, suggestion: g.suggestion, disputed: !!disp, revealBy: rev?.disputer_name }
              : { pending: true };
          } else if (rev) {
            cells[key] = { text: rev.text, disputed: true, revealBy: rev.disputer_name };
          } else if (sub) {
            const disputable = r.status === 'grading' && !disp && !iDisputed;
            cells[key] = { hidden: true, answer_id: disputable ? sub.answer_id : undefined };
          } else {
            cells[key] = { pending: true };
          }
        }
        return { player: p, cells, roundPts: null };
      });
      groups.push({ letter: r.letter, live: true, rows });
    }
    return groups;
  }, [snapshot, seenLetters, history, gradingTask, revealed, me, myReceipts]);

  // One ledger cell: scored word+points, marker-view word+suggestion, hidden
  // chip with an in-row Dispute button, revealed dispute, pending, blank.
  const renderCell = (c: CellView) => {
    if (c.text !== undefined) {
      return (
        <Flex gap="1" align="center" wrap="wrap" style={{ whiteSpace: 'nowrap' }}>
          <Text size="2" weight={c.valid ? 'medium' : undefined} color={c.valid === false ? 'tomato' : c.valid ? 'green' : undefined}>
            {c.text}
          </Text>
          {c.points !== undefined && (
            <Text size="1" weight="bold" color={c.points > 0 ? 'green' : 'tomato'}>{c.points}</Text>
          )}
          {c.suggestion !== undefined && (
            <Badge size="1" color={c.suggestion ? 'grass' : 'tomato'} variant="soft">
              {c.suggestion ? '✓ ok' : '✗ invalid'}
            </Badge>
          )}
          {c.disputed && (
            <Badge size="1" color="tomato" variant="solid">
              DISPUTED{c.revealBy ? ` · ${c.revealBy}` : ''}
            </Badge>
          )}
        </Flex>
      );
    }
    if (c.hidden) {
      return (
        <Flex gap="1" align="center">
          <Text size="1" color="gray" style={{ border: '1px dashed var(--gray-a6)', borderRadius: '4px', padding: '1px 6px' }}>
            hidden
          </Text>
          {c.answer_id && (
            <Button size="1" color="orange" variant="soft" radius="full"
              onClick={() => socketRef.current?.emit('dispute_answer', { answer_id: c.answer_id })}>
              Dispute
            </Button>
          )}
        </Flex>
      );
    }
    // Scored row of another player: points only — their words stay behind
    // Scoreboard > Details (issue #17).
    if (c.points !== undefined) {
      return (
        <Text size="1" weight="bold" color={c.points > 0 ? 'green' : 'tomato'}>{c.points}</Text>
      );
    }
    if (c.pending) return <Text size="2" color="gray">—</Text>;
    return <Text size="2" color="gray" style={{ fontStyle: 'italic' }}>—</Text>;
  };

  const hint = (() => {
    if (!round) return waitingForPlayers ? 'No player is connected to pick the next letter — waiting…' : 'Waiting for the next round…';
    switch (round.status) {
      case 'picking':
        return round.picker_id === me ? 'You are picking the next letter — type it and hit Pick.' : `${round.picker_name} is picking a letter…`;
      case 'submitting':
        return 'File your four cells before the clock runs out — words stay hidden from everyone.';
      case 'grading':
        return 'Markers grade their assigned rows privately. Disputes are open: one blind dispute per player.';
      case 'scored':
        return 'Round scored — the next letter is being picked…';
      default:
        return '';
    }
  })();

  const phaseLabel = !round
    ? 'connecting…'
    : round.status === 'picking' ? 'picking' : round.status === 'submitting' ? 'filing cells' : round.status === 'grading' ? 'grading' : 'scored';

  return (
    <div className="app-shell">
      <Head>
        <title>Word Game — {id}</title>
        <meta name="description" content="Live multiplayer word game session" />
      </Head>
      <Container size="3" py="5">
        <Card size="3">
          {errorMsg && (
            <div style={{ marginBottom: '12px' }}>
              <Callout.Root color="tomato" size="1"><Callout.Text>{errorMsg}</Callout.Text></Callout.Root>
            </div>
          )}
          {!snapshot ? (
            <Flex align="center" justify="center" style={{ padding: '48px 0' }}>
              <Text size="3" color="gray">Connecting to session {id}…</Text>
            </Flex>
          ) : snapshot.state === 'waiting' ? (
            <div>
              <Heading size="6" style={{ marginBottom: '16px' }}>
                Lobby — session <Kbd>{id}</Kbd>{' '}
                <Button
                  size="1"
                  variant="soft"
                  color="indigo"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(String(id));
                      setCopied(true);
                      setTimeout(() => setCopied(false), 2000);
                    } catch { /* clipboard unavailable */ }
                  }}
                >
                  <CopyIcon /> {copied ? 'Copied' : 'Copy code'}
                </Button>
              </Heading>
              <Flex direction="column" gap="2" style={{ marginBottom: '24px' }}>
                {snapshot.players.map((p) => (
                  <Flex key={p.id} justify="between" align="center" className="lobby-row">
                    <Flex gap="2" align="center">
                      <PersonIcon color="var(--indigo-9)" />
                      <Text weight="medium">{p.name}</Text>
                      {p.is_host && <Badge color="indigo" variant="soft" size="1">host</Badge>}
                      {!p.connected && <Text size="1" color="gray">(away)</Text>}
                    </Flex>
                    <Badge color="indigo" variant="solid" size="2">{snapshot.totals[p.id] ?? 0} pts</Badge>
                  </Flex>
                ))}
              </Flex>
              {iAmHost ? (
                <Flex gap="4" align="center" wrap="wrap">
                  <TextField.Root
                    size="2"
                    type="number"
                    min={5}
                    max={300}
                    value={hostCountdown}
                    onChange={(e) => setHostCountdown(Number(e.target.value))}
                    style={{ width: '9.5rem' }}>
                    <TextField.Slot side="left">Countdown (s)</TextField.Slot>
                  </TextField.Root>
                  <Button color="indigo" size="3" disabled={conn !== 'connected'} onClick={() => socketRef.current?.emit('start_game', { countdown: hostCountdown })}>
                    Start Game
                  </Button>
                  {snapshot.players.length < 2 && <Text size="1" color="gray">need 2+ players</Text>}
                </Flex>
              ) : (
                <Text color="gray">Waiting for the host to start…</Text>
              )}
            </div>
          ) : (
            <div>
              {conn !== 'connected' && (
                <Callout.Root color={conn === 'offline' ? 'tomato' : 'amber'} size="1" style={{ marginBottom: '12px' }}>
                  <Callout.Text>
                    {conn === 'offline'
                      ? 'Connection lost. The game paused your view — it resumes automatically when the server is back.'
                      : 'Reconnecting to the server…'}
                  </Callout.Text>
                </Callout.Root>
              )}
              <div className="topbar">
                <Flex gap="2" wrap="wrap" align="center">
                  <Badge color="indigo" variant="solid">session {id}</Badge>
                  <Badge color="gray" variant="soft">round {roundNo}/26</Badge>
                  <Badge color="amber" variant="solid">letter {round?.letter ? round.letter.toUpperCase() : '—'}</Badge>
                  {round?.picker_name && (
                    <Badge color="gray" variant="soft">picker: {round.picker_name}</Badge>
                  )}
                  <Badge color="indigo" variant="solid">
                    {phaseLabel}
                    {secondsLeft !== null && round?.status === 'submitting' ? ` · ${secondsLeft}s` : ''}
                  </Badge>
                  {gradeProgress && (
                    <Text size="1" weight="bold" color="indigo">rows graded {gradeProgress.graded}/{gradeProgress.total}</Text>
                  )}
                  <Button
                    size="1"
                    variant="soft"
                    onClick={() => {
                      setSbOpen(true);
                      socketRef.current?.emit('open_scoreboard_details');
                    }}>
                    Scoreboard
                  </Button>
                  <span
                    title={`connection: ${conn}`}
                    style={{
                      display: 'inline-block', width: '9px', height: '9px', borderRadius: '50%',
                      background: conn === 'connected' ? 'var(--success-9, #30a46c)' : conn === 'reconnecting' ? 'var(--amber-9, #ffb224)' : 'var(--red-9, #e54d2e)',
                    }}
                  />
                </Flex>
                <Flex gap="2" wrap="wrap" align="center" style={{ marginTop: '8px' }}>
                  {snapshot.players.map((p) => (
                    <Badge key={p.id} color={p.id === me ? 'indigo' : 'gray'} variant={p.id === me ? 'solid' : 'soft'}>
                      {p.name}: {snapshot.totals[p.id] ?? 0}
                    </Badge>
                  ))}
                  {round?.status === 'grading' && snapshot.players.map((p) => (
                    <Badge key={`d:${p.id}`} color="orange" variant="soft" size="1">
                      {p.name} disputes: {Math.max(0, 1 - round.disputes.filter((d) => d.disputer_id === p.id).length)} left
                    </Badge>
                  ))}
                </Flex>
              </div>
              {/* A–Z progress strip: used / live / remaining */}
              <Flex gap="1" wrap="wrap" style={{ marginBottom: '12px' }}>
                {ALPHABET.map((L) => {
                  const live = round?.letter === L && round.status !== 'scored';
                  const done = seenLetters.includes(L) && !live;
                  return (
                    <span key={L} className={`tile${live ? ' tile-live' : done ? ' tile-done' : ''}`}>
                      {L}
                    </span>
                  );
                })}
              </Flex>

              {/* one-line phase action hint */}
              <Text size="2" color="gray" style={{ display: 'block', marginBottom: '10px' }}>{hint}</Text>

              {round?.status === 'grading' && callouts.length > 0 && (
                <div style={{ marginBottom: '12px' }}>
                  <Callout.Root color="indigo" size="1">
                    <Callout.Text>
                    <Text as="span" weight="bold">Assignments: </Text>
                    {callouts.map((c, i) => (
                      <Text as="span" key={`${c.target_player_id}:${c.grader_id}`} size="1">
                        {i > 0 ? ' · ' : ''}
                        <Button
                          size="1"
                          variant="ghost"
                          style={{ textDecoration: 'underline' }}
                          title={c.grader_id === me ? 'jump to your grading card' : 'jump to their ledger row'}
                          onClick={() => focusCard(c.target_player_id)}>
                          {c.grader_name ?? 'validator'} grades {c.target_name}&apos;s row
                          {c.target_player_id === me ? <Text as="span" weight="bold" color="indigo"> (you)</Text> : null}
                        </Button>
                      </Text>
                    ))}
                    </Callout.Text>
                  </Callout.Root>
                </div>
              )}

              {/* the ledger: one row per player per letter */}
              {ledger.length > 0 ? (
                <div className="ledger-scroll" style={{ overflowX: 'auto', marginBottom: '16px' }}>
                  <Table.Root variant="surface" size="1">
                    <Table.Header>
                      <Table.Row>
                        <Table.ColumnHeaderCell>Letter</Table.ColumnHeaderCell>
                        <Table.ColumnHeaderCell className="ledger-player">Player</Table.ColumnHeaderCell>
                        {CATEGORIES.map(({ key, label }) => (
                          <Table.ColumnHeaderCell key={key}>{label}</Table.ColumnHeaderCell>
                        ))}
                        <Table.ColumnHeaderCell style={{ textAlign: 'right' }}>Round pts</Table.ColumnHeaderCell>
                      </Table.Row>
                    </Table.Header>
                    <Table.Body>
                      {ledger.map((g) => {
                        const defaultOpen = g.live || g.letter === lastScored;
                        const expanded = defaultOpen ? !closedLetters.has(g.letter) : openLetters.has(g.letter);
                        if (!expanded) {
                          const top = g.rows.reduce(
                            (a, b) => (b.roundPts !== null && (a.roundPts === null || b.roundPts > a.roundPts) ? b : a),
                            g.rows[0],
                          );
                          return (
                            <Table.Row key={`${g.letter}:summary`}>
                              <Table.RowHeaderCell>
                                <Button size="1" variant="ghost" onClick={() => toggleLetter(g.letter, defaultOpen)}>
                                  <span className="ledger-letter">{g.letter}</span> ▸
                                </Button>
                              </Table.RowHeaderCell>
                              <Table.Cell colSpan={2 + CATEGORIES.length + 1}>
                                <Flex gap="3" wrap="wrap" align="center">
                                  <Text size="2" weight="medium">
                                    top: {top.player.name} — {top.roundPts === null ? '…' : top.roundPts} pts
                                  </Text>
                                  {g.transfers?.map((t, i) => (
                                    <Text key={i} size="1" color="gray">
                                      {t.points} pts {t.winner} ← {t.loser}
                                    </Text>
                                  ))}
                                  <Text size="1" color="gray" style={{ fontStyle: 'italic' }}>click to expand</Text>
                                </Flex>
                              </Table.Cell>
                            </Table.Row>
                          );
                        }
                        return g.rows.map((row, i) => (
                          <Table.Row
                            key={`${g.letter}:${row.player.id}`}
                            id={`ledger-row-${g.letter}:${row.player.id}`}
                            className={g.live ? 'ledger-live' : undefined}>
                            {i === 0 && (
                              <Table.RowHeaderCell rowSpan={g.rows.length} className={g.live ? 'live-letter' : undefined} style={{ verticalAlign: 'top' }}>
                                <Button size="1" variant="ghost" onClick={() => toggleLetter(g.letter, defaultOpen)}>
                                  <span className="ledger-letter">{g.letter}</span> ▾
                                </Button>
                                {g.live && <span className="live-tag">live</span>}
                              </Table.RowHeaderCell>
                            )}
                            <Table.Cell className="ledger-player">
                              <Flex gap="1" align="center">
                                <Text weight="medium">{row.player.name}</Text>
                                {row.player.id === me && <Text size="1" weight="bold" color="indigo">(you)</Text>}
                                {row.player.is_host && <Badge color="indigo" variant="solid" size="1">host</Badge>}
                              </Flex>
                            </Table.Cell>
                            {CATEGORIES.map(({ key }) => (
                              <Table.Cell key={key}>{renderCell(row.cells[key])}</Table.Cell>
                            ))}
                            <Table.Cell style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                              {row.roundPts === null ? (
                                <Text size="1" color="gray" style={{ fontStyle: 'italic' }}>pending</Text>
                              ) : (
                                <Flex gap="1" justify="end" align="center">
                                  <Text weight="bold">{row.roundPts}</Text>
                                  {row.delta !== undefined && (
                                    <Text size="1" weight="bold" color={row.delta > 0 ? 'green' : 'tomato'}>
                                      {row.delta > 0 ? '+' : ''}{row.delta}
                                    </Text>
                                  )}
                                </Flex>
                              )}
                            </Table.Cell>
                          </Table.Row>
                        ));
                      })}
                    </Table.Body>
                  </Table.Root>
                </div>
              ) : (
                <Text size="2" color="gray" style={{ display: 'block', marginBottom: '16px' }}>The ledger fills in as letters are played.</Text>
              )}
              {snapshot.state === 'ended' ? (
                <div style={{ textAlign: 'center', paddingTop: '8px' }}>
                  <Heading size="7" style={{ marginBottom: '12px' }}>Game over</Heading>
                  <div className="winner-banner" style={{ marginBottom: '16px' }}>
                    <StarFilledIcon width="30" height="30" color="var(--amber-11)" />
                    <Heading size="5" style={{ marginTop: '8px' }}>{winnerName ?? 'Nobody'} wins!</Heading>
                  </div>
                  {iAmHost && (
                    <Button color="indigo" size="3" onClick={() => socketRef.current?.emit('restart_session')}>
                      Restart (rematch)
                    </Button>
                  )}
                </div>
              ) : (
                <>
                  {round?.status === 'picking' && round.picker_id === me && (
                    <Flex justify="center" gap="3" align="center" style={{ padding: '8px 0' }}>
                      <TextField.Root
                        size="3"
                        autoFocus
                        maxLength={1}
                        value={pickLetter}
                        placeholder="A"
                        onChange={(e) => setPickLetter(e.target.value.toUpperCase().slice(0, 1))}
                        style={{ width: '5rem', textAlign: 'center', fontSize: '1.4rem', fontWeight: 800 }}
                      />
                      <Button color="indigo" size="3" disabled={conn !== 'connected'} onClick={() => { socketRef.current?.emit('pick_letter', { letter: pickLetter }); setPickLetter(''); }}>
                        Pick
                      </Button>
                    </Flex>
                  )}

                  {snapshot.state === 'playing' && !round && (
                    <Flex justify="center" style={{ padding: '16px 0' }}>
                      <Text size="2" color="gray">
                        {waitingForPlayers ? 'No player is connected to pick the next letter — waiting…' : 'Waiting for the next round…'}
                      </Text>
                    </Flex>
                  )}

                  {round?.status === 'submitting' && round.letter && (
                    <div>
                      <Grid columns={{ initial: '1', sm: '2' }} gap="3" style={{ marginBottom: '12px' }}>
                        {CATEGORIES.map(({ key, label }) => (
                          <Card key={key} size="2">
                            <Text size="1" weight="bold" color="gray" style={{ display: 'block', marginBottom: '6px' }}>
                              {label.toUpperCase()}
                            </Text>
                            {myReceipts[key] !== undefined ? (
                              <Flex gap="1" align="center">
                                <Badge color="grass" variant="soft" size="1"><CheckIcon /> filed</Badge>
                                <Text size="2" weight="medium">{myReceipts[key]}</Text>
                              </Flex>
                            ) : (
                              <Flex gap="2">
                                <TextField.Root
                                  size="2"
                                  placeholder={`A ${round.letter?.toUpperCase()}… ${label.toLowerCase()}`}
                                  value={cells[key] ?? ''}
                                  onChange={(e) => setCells((prev) => ({ ...prev, [key]: e.target.value }))}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') socketRef.current?.emit('submit_answer', { category: key, text: cells[key] ?? '' });
                                  }}
                                />
                               <Button size="2" color="indigo" disabled={conn !== 'connected'}
                                 onClick={() => socketRef.current?.emit('submit_answer', { category: key, text: cells[key] ?? '' })}>
                                 File
                               </Button>
                              </Flex>
                            )}
                          </Card>
                        ))}
                      </Grid>
                      <Text size="1" color="gray" style={{ display: 'block', marginBottom: '12px' }}>
                        Words are hidden from everyone until scoring. The countdown starts with the first filed cell;
                        unfilled cells simply stay blank.
                      </Text>
                      {iAmHost && round.countdown_end_at === null && (
                        <Flex gap="3" align="center" wrap="wrap">
                          <TextField.Root size="2" type="number" min={5} max={300} defaultValue={round.countdown_seconds}
                            onChange={(e) => setHostCountdown(Number(e.target.value))}
                            style={{ width: '9.5rem' }}>
                            <TextField.Slot side="left">Countdown (s)</TextField.Slot>
                          </TextField.Root>
                          <Button size="2" color="gray" variant="soft" onClick={() => socketRef.current?.emit('set_countdown', { seconds: hostCountdown })}>
                            Apply
                          </Button>
                          <Button size="2" color="tomato" variant="soft" onClick={() => socketRef.current?.emit('end_game')}>
                            End Game
                          </Button>
                        </Flex>
                      )}
                    </div>
                  )}

                  {round?.status === 'grading' && (
                    <div>
                      {gradingTask && gradingTask.length > 0 ? (
                        <div>
                          <Heading size="4" style={{ marginBottom: '8px' }}>
                            Your grading rows <Text size="2" color="gray" weight="regular">(private)</Text>
                          </Heading>
                          {gradingTask.map((row) => {
                            const done = submittedRows.includes(row.player_id);
                            const decided = row.answers.filter((a) => myGrades[a.answer_id] !== undefined).length;
                            const allDecided = decided === row.answers.length;
                            return (
                              <div key={row.player_id} id={`grade-card-${row.player_id}`}>
                              <Card size="2" style={{
                                marginBottom: '12px',
                                outline: focusPlayer === row.player_id ? '2px solid #8e4ec6' : undefined,
                                outlineOffset: '2px',
                              }}>
                                <Flex justify="between" align="center" style={{ marginBottom: '8px' }}>
                                  <Flex gap="2" align="center">
                                    <Text weight="bold">{row.player_name}&apos;s row</Text>
                                    {!done && (
                                      <Text size="1" color={allDecided ? 'green' : 'gray'}>
                                        {decided}/{row.answers.length} cells decided
                                      </Text>
                                    )}
                                  </Flex>
                                  {done && <Badge color="grass" variant="soft" size="1"><CheckIcon /> grades sent</Badge>}
                                </Flex>
                                <Flex direction="column" gap="2" style={{ marginBottom: '8px' }}>
                                  {row.answers.map((a) => (
                                    <Flex key={a.answer_id} justify="between" align="center" gap="2" className="grade-row">
                                      <Flex gap="1" align="center" wrap="wrap" style={{ minWidth: 0 }}>
                                        <Text size="1" color="gray" style={{ textTransform: 'uppercase' }}>{a.category}</Text>
                                        <Text size="2" weight="medium">{a.text}</Text>
                                        <Badge size="1" variant="soft" color={a.suggestion ? 'grass' : 'tomato'}>
                                          validator: {a.suggestion ? 'valid ✓' : 'invalid ✗'}
                                        </Badge>
                                      </Flex>
                                      {done ? (
                                        <Badge size="1" variant="soft" color={myGrades[a.answer_id] ? 'grass' : 'tomato'}>
                                          {myGrades[a.answer_id] ? 'valid' : 'invalid'}
                                        </Badge>
                                      ) : (
                                        <Flex gap="1">
                                          <Button size="1" color={myGrades[a.answer_id] === true ? 'grass' : 'gray'} variant={myGrades[a.answer_id] === true ? 'solid' : 'soft'}
                                            onClick={() => setMyGrades((g) => ({ ...g, [a.answer_id]: true }))}>
                                            Valid
                                          </Button>
                                          <Button size="1" color={myGrades[a.answer_id] === false ? 'tomato' : 'gray'} variant={myGrades[a.answer_id] === false ? 'solid' : 'soft'}
                                            onClick={() => setMyGrades((g) => ({ ...g, [a.answer_id]: false }))}>
                                            Invalid
                                          </Button>
                                        </Flex>
                                      )}
                                    </Flex>
                                  ))}
                                </Flex>
                                {!done && (
                                  <Button size="2" color="indigo" disabled={!allDecided || conn !== 'connected'}
                                    onClick={() => {
                                      const grades: Record<string, boolean> = {};
                                      for (const a of row.answers) grades[a.answer_id] = myGrades[a.answer_id] ?? false;
                                      socketRef.current?.emit('grade_row', { grades });
                                      setSubmittedRows((prev) => [...prev, row.player_id]);
                                    }}>
                                    {allDecided ? 'Send row grades' : `Decide every cell first — ${decided}/${row.answers.length}`}
                                  </Button>
                                )}
                              </Card>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <Text size="2" color="gray" style={{ display: 'block', marginBottom: '16px' }}>
                          You have no row to grade this round — disputes welcome (buttons sit on the ledger rows above).
                        </Text>
                      )}
                      {iAmHost && (
                        <Flex gap="2" style={{ marginTop: '12px' }} wrap="wrap">
                          <Button size="2" color="orange" variant="soft" onClick={() => socketRef.current?.emit('force_end_grading')}>
                            Force-end grading (ungraded → validator)
                          </Button>
                          <Button size="2" color="tomato" variant="soft" onClick={() => socketRef.current?.emit('end_game')}>
                            End Game
                          </Button>
                        </Flex>
                      )}
                    </div>
                  )}

                  {round?.status === 'scored' && (
                    <Flex justify="between" align="center" gap="3" wrap="wrap">
                      <Text size="2" color="gray">
                        Round &ldquo;{round.letter?.toUpperCase()}&rdquo; scored — next round starts automatically…
                      </Text>
                      {iAmHost && (
                        <Button size="1" color="tomato" variant="soft" onClick={() => socketRef.current?.emit('end_game')}>
                          End Game
                        </Button>
                      )}
                    </Flex>
                  )}
                </>
              )}
            </div>
          )}
        </Card>
        {snapshot && (
        <Dialog.Root
          open={sbOpen}
          onOpenChange={(o) => {
            setSbOpen(o);
            if (o) {
              socketRef.current?.emit('open_scoreboard_details');
            } else {
              socketRef.current?.emit('close_scoreboard_details');
              setDetails(null);
            }
          }}>
          <Dialog.Content style={{ maxWidth: '780px', maxHeight: '85vh', overflowY: 'auto' }}>
            <Dialog.Title>Scoreboard</Dialog.Title>
            <Dialog.Description>
              Totals are settled through the last scored round. Other players&apos; words only appear under Details.
            </Dialog.Description>
            <Tabs.Root value={sbTab} onValueChange={(v) => setSbTab(v as 'totals' | 'details')}>
              <Tabs.List style={{ marginBottom: '10px' }}>
                <Tabs.Trigger value="totals">Totals</Tabs.Trigger>
                <Tabs.Trigger value="details">Details</Tabs.Trigger>
              </Tabs.List>
              <Tabs.Content value="totals">
                <Text size="1" color="gray" style={{ display: 'block', marginBottom: '8px' }}>
                  settled through round {snapshot?.settled?.rounds ?? 0}
                  {snapshot?.settled?.letter ? ` (letter ${snapshot.settled.letter.toUpperCase()})` : ''}
                </Text>
                <Table.Root size="1" variant="surface">
                  <Table.Header>
                    <Table.Row>
                      <Table.ColumnHeaderCell>#</Table.ColumnHeaderCell>
                      <Table.ColumnHeaderCell>Player</Table.ColumnHeaderCell>
                      <Table.ColumnHeaderCell>Total</Table.ColumnHeaderCell>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {[...snapshot.players]
                      .sort((a, b) => (snapshot.totals[b.id] ?? 0) - (snapshot.totals[a.id] ?? 0))
                      .map((p, i) => (
                        <Table.Row key={p.id}>
                          <Table.Cell>{i + 1}</Table.Cell>
                          <Table.Cell>{p.name}</Table.Cell>
                          <Table.Cell>{snapshot.totals[p.id] ?? 0}</Table.Cell>
                        </Table.Row>
                      ))}
                  </Table.Body>
                </Table.Root>
              </Tabs.Content>
              <Tabs.Content value="details">
                {!details ? (
                  <Text size="2" color="gray">Loading…</Text>
                ) : details.rounds.length === 0 ? (
                  <Text size="2" color="gray">No finished rounds yet.</Text>
                ) : (
                  details.rounds.map((r) => {
                    const disputedIds = new Set(r.disputes.map((d) => d.answer_id));
                    const byName = new Map(r.disputes.map((d) => [d.answer_id, d.disputer_name]));
                    return (
                      <div key={r.letter ?? '?'} style={{ marginBottom: '16px' }}>
                        <Heading size="3" style={{ marginBottom: '6px' }}>
                          Letter {r.letter ? r.letter.toUpperCase() : '?'}
                        </Heading>
                        <Table.Root size="1" variant="surface">
                          <Table.Header>
                            <Table.Row>
                              <Table.ColumnHeaderCell>Player</Table.ColumnHeaderCell>
                              {CATEGORIES.map((c) => (
                                <Table.ColumnHeaderCell key={c.key}>{c.label}</Table.ColumnHeaderCell>
                              ))}
                              <Table.ColumnHeaderCell>Total</Table.ColumnHeaderCell>
                            </Table.Row>
                          </Table.Header>
                          <Table.Body>
                            {snapshot.players.map((p) => (
                              <Table.Row key={p.id}>
                                <Table.Cell>{p.name}</Table.Cell>
                                {CATEGORIES.map((c) => {
                                  const res = r.results.find((x) => x.player_id === p.id && x.category === c.key);
                                  if (!res) return <Table.Cell key={c.key}><Text size="1" color="gray">—</Text></Table.Cell>;
                                  return (
                                    <Table.Cell key={c.key}>
                                      <Flex gap="1" align="center" wrap="wrap">
                                        <Text size="1">{res.text}</Text>
                                        <Text size="1" weight="bold" color={res.points > 0 ? 'green' : 'tomato'}>{res.points}</Text>
                                        {disputedIds.has(res.answer_id) && (
                                          <Badge size="1" color="tomato" variant="solid">
                                            DISPUTED · {byName.get(res.answer_id)}
                                          </Badge>
                                        )}
                                      </Flex>
                                    </Table.Cell>
                                  );
                                })}
                                <Table.Cell>
                                  <Text size="1" weight="bold">
                                    {CATEGORIES.reduce((sum, c) => sum + (r.results.find((x) => x.player_id === p.id && x.category === c.key)?.points ?? 0), 0)}
                                  </Text>
                                </Table.Cell>
                              </Table.Row>
                            ))}
                          </Table.Body>
                        </Table.Root>
                      </div>
                    );
                  })
                )}
              </Tabs.Content>
            </Tabs.Root>
          </Dialog.Content>
        </Dialog.Root>
        )}
      </Container>
    </div>
  );
}
