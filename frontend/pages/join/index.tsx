import { useState } from 'react';
import Head from 'next/head';
import { useRouter } from 'next/router';
import { Heading, Card, Container, TextField, Button, Text, Callout } from '@radix-ui/themes';
import { ArrowRightIcon } from '@radix-ui/react-icons';

export default function JoinGame() {
  const router = useRouter();
  const [gameId, setGameId] = useState('');
  const [playerName, setPlayerName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const handleJoinGame = async () => {
    if (!gameId.trim() || !playerName.trim() || checking) return;
    setChecking(true);
    setError(null);
    try {
      // Validate before navigating: a bad code used to only fail on /play.
      const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'}/api/sessions/${encodeURIComponent(gameId.trim())}`);
      if (res.status === 404) {
        setError(`No session with code "${gameId.trim()}" — check the code and try again.`);
        return;
      }
      if (!res.ok) {
        setError('Could not verify the session — is the backend running?');
        return;
      }
      router.push(`/play/${encodeURIComponent(gameId.trim())}?name=${encodeURIComponent(playerName.trim())}`);
    } catch {
      setError('Could not reach the game server — is the backend running?');
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="app-shell">
      <Head>
        <title>Join Game - Brain Tester</title>
        <meta name="description" content="Join an existing word game session" />
      </Head>

      <Container size="1" py="9">
        <Heading size="8" align="center" style={{ marginBottom: '4px' }}>
          Join Game
        </Heading>
        <Text size="3" color="gray" align="center" style={{ display: 'block', marginBottom: '24px' }}>
          Connect to an existing game session
        </Text>

        <Card size="3" style={{ maxWidth: '26rem', margin: '0 auto' }}>
          {error && (
            <Callout.Root color="tomato" size="2" style={{ marginBottom: '16px' }}>
              <Callout.Text>{error}</Callout.Text>
            </Callout.Root>
          )}
          <div style={{ marginBottom: '16px' }}>
            <Text as="label" size="2" weight="bold" htmlFor="gameId" style={{ display: 'block', marginBottom: '6px' }}>
              Game ID
            </Text>
            <TextField.Root
              id="gameId"
              size="3"
              autoFocus
              placeholder="Enter game ID"
              value={gameId}
              onChange={(e) => setGameId(e.target.value)}
            />
          </div>

          <div style={{ marginBottom: '16px' }}>
            <Text as="label" size="2" weight="bold" htmlFor="playerName" style={{ display: 'block', marginBottom: '6px' }}>
              Your Name
            </Text>
            <TextField.Root
              id="playerName"
              size="3"
              placeholder="Enter your name"
              value={playerName}
              onChange={(e) => setPlayerName(e.target.value)}
            />
          </div>

          <Button
            onClick={handleJoinGame}
            disabled={!gameId.trim() || !playerName.trim() || checking}
            color="grass"
            size="3"
            radius="full"
            style={{ width: '100%' }}
          >
            {checking ? 'Checking…' : 'Join Game'} <ArrowRightIcon />
          </Button>
        </Card>
      </Container>
    </div>
  );
}