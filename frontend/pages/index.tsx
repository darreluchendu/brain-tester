import { useState } from 'react';
import Head from 'next/head';
import { useRouter } from 'next/router';
import { Heading, Card, Container, TextField, Button, Text, Callout, Flex } from '@radix-ui/themes';
import { ArrowRightIcon, PlusIcon } from '@radix-ui/react-icons';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';

// Lobby: create a session (you become Host) or join one by code.
// Both paths land on /play/<code>?name=<display name> — the live game room
// (pages/play/[id].tsx) does everything from there: joining, rounds,
// grading, disputes, scoring. No game logic lives on this page.
export default function Home() {
  const router = useRouter();
  const [playerName, setPlayerName] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleCreateGame = async () => {
    if (!playerName.trim() || creating) return;
    setCreating(true);
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host_username: playerName.trim() }),
      });
      if (!res.ok) throw new Error(`create failed: ${res.status}`);
      const data = await res.json();
      router.push(`/play/${data.public_id}?name=${encodeURIComponent(playerName.trim())}`);
    } catch {
      setError('Could not create a session — is the backend running?');
      setCreating(false);
    }
  };

  return (
    <div className="app-shell">
      <Head>
        <title>Letter Word Game — lobby</title>
        <meta name="description" content="Create or join a multiplayer letter word game session" />
      </Head>

      <Container size="1" py="9">
        <Heading size="8" align="center" style={{ marginBottom: '4px' }}>
          Letter Word Game
        </Heading>
        <Text size="3" color="gray" align="center" style={{ display: 'block', marginBottom: '24px' }}>
          Four cells a round — Name, Animal, Place, Thing — graded by your peers.
        </Text>

        <Card size="3" style={{ maxWidth: '26rem', margin: '0 auto' }}>
          <Heading size="5" style={{ marginBottom: '16px' }}>Join or Create Game</Heading>

          {error && (
            <Callout.Root color="tomato" size="2" style={{ marginBottom: '16px' }}>
              <Callout.Text>{error}</Callout.Text>
            </Callout.Root>
          )}

          <div style={{ marginBottom: '16px' }}>
            <Text as="label" size="2" weight="bold" htmlFor="playerName" style={{ display: 'block', marginBottom: '6px' }}>
              Your Name
            </Text>
            <TextField.Root
              id="playerName"
              size="3"
              autoFocus
              placeholder="Enter your name"
              value={playerName}
              onChange={(e) => setPlayerName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleCreateGame()}
            />
          </div>

          <Flex direction="column" gap="3" style={{ marginBottom: '20px' }}>
            <Button
              onClick={handleCreateGame}
              disabled={!playerName.trim() || creating}
              color="indigo"
              size="3"
              radius="full"
            >
              <PlusIcon /> {creating ? 'Creating…' : 'Create Game (Host)'}
            </Button>
            <Button
              onClick={() => router.push('/join')}
              color="grass"
              size="3"
              radius="full"
            >
              Join Game <ArrowRightIcon />
            </Button>
          </Flex>

          <Text size="1" color="gray" align="center" style={{ display: 'block', marginTop: '-10px', marginBottom: '12px' }}>
            Create hosts a new session and gives you its code to share; Join enters an existing code.
          </Text>

          <Text size="1" color="gray" align="center" style={{ display: 'block' }}>
            Sessions need 2+ players. The Host starts each round and can end the game;
            letters rotate A–Z with no repeats.
          </Text>
        </Card>
      </Container>
    </div>
  );
}