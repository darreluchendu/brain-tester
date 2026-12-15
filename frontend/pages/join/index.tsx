import { useState } from 'react';
import Head from 'next/head';
import { useRouter } from 'next/router';

export default function JoinGame() {
  const router = useRouter();
  const [gameId, setGameId] = useState('');
  const [playerName, setPlayerName] = useState('');

  const handleJoinGame = () => {
    if (!gameId.trim() || !playerName.trim()) return;
    router.push(`/play/${encodeURIComponent(gameId.trim())}?name=${encodeURIComponent(playerName.trim())}`);
  };

  return (
    <div className="min-h-screen bg-gradient-to-b from-blue-50 to-indigo-100">
      <Head>
        <title>Join Game - Brain Tester</title>
        <meta name="description" content="Join an existing word game session" />
      </Head>

      <main className="container mx-auto px-4 py-8">
        <header className="text-center mb-12">
          <h1 className="text-4xl font-bold text-indigo-800 mb-2">Join Game</h1>
          <p className="text-lg text-gray-600">Connect to an existing game session</p>
        </header>

        <div className="max-w-md mx-auto bg-white rounded-xl shadow-md p-8">
          <div className="mb-6">
            <label className="block text-gray-700 text-sm font-bold mb-2" htmlFor="gameId">
              Game ID
            </label>
            <input
              id="gameId"
              type="text"
              className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-indigo-500"
              placeholder="Enter game ID"
              value={gameId}
              onChange={(e) => setGameId(e.target.value)}
            />
          </div>

          <div className="mb-6">
            <label className="block text-gray-700 text-sm font-bold mb-2" htmlFor="playerName">
              Your Name
            </label>
            <input
              id="playerName"
              type="text"
              className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-indigo-500"
              placeholder="Enter your name"
              value={playerName}
              onChange={(e) => setPlayerName(e.target.value)}
            />
          </div>

          <button
            onClick={handleJoinGame}
            className="w-full bg-green-600 hover:bg-green-700 text-white font-bold py-3 px-4 rounded-md transition duration-300"
          >
            Join Game
          </button>
        </div>
      </main>
    </div>
  );
}