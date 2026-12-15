import { useState, useEffect } from 'react';
import Head from 'next/head';
import { useRouter } from 'next/router';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';

export default function Home() {
  const router = useRouter();
  const [gameState, setGameState] = useState<'lobby' | 'playing' | 'results'>('lobby');
  const [playerName, setPlayerName] = useState('');
  const [isHost, setIsHost] = useState(false);
  const [currentLetter, setCurrentLetter] = useState('');
  const [players, setPlayers] = useState<{ id: string; name: string; score: number }[]>([]);
  const [guesses, setGuesses] = useState<{ playerId: string; guess: string }[]>([]);

  const handleCreateGame = async () => {
    if (!playerName.trim()) return;
    try {
      const res = await fetch(`${API_BASE}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host_username: playerName.trim() }),
      });
      if (!res.ok) throw new Error('create failed');
      const data = await res.json();
      router.push(`/play/${data.public_id}?name=${encodeURIComponent(playerName.trim())}`);
    } catch {
      alert('Could not create session — is the backend running?');
    }
  };

  const handleJoinGame = () => {
    router.push('/join');
  };

  const handleLetterChange = (letter: string) => {
    setCurrentLetter(letter);
  };

  const handleGuessSubmit = (guess: string) => {
    if (!guess.trim() || !currentLetter) return;
    
    const newGuess = {
      playerId: isHost ? 'host' : 'player1',
      guess: guess.trim()
    };
    
    setGuesses([...guesses, newGuess]);
  };

  const calculateScores = () => {
    // Simple scoring logic
    const guessMap: Record<string, { count: number; playerIds: string[] }> = {};
    
    guesses.forEach(guess => {
      const key = guess.guess.toLowerCase();
      if (!guessMap[key]) {
        guessMap[key] = { count: 0, playerIds: [] };
      }
      guessMap[key].count += 1;
      guessMap[key].playerIds.push(guess.playerId);
    });

    const newPlayers = [...players];
    newPlayers.forEach(player => {
      player.score = 0;
    });

    Object.values(guessMap).forEach(({ count, playerIds }) => {
      const points = count > 1 ? 5 : 10; // Duplicate = 5 points, Unique = 10 points
      playerIds.forEach(playerId => {
        const player = newPlayers.find(p => p.id === playerId);
        if (player) player.score += points;
      });
    });

    setPlayers(newPlayers);
    setGameState('results');
  };

  return (
    <div className="min-h-screen bg-gradient-to-b from-blue-50 to-indigo-100">
      <Head>
        <title>Word Game - Brain Tester</title>
        <meta name="description" content="Guess words that start with a chosen letter" />
      </Head>

      <main className="container mx-auto px-4 py-8">
        <header className="text-center mb-12">
          <h1 className="text-4xl font-bold text-indigo-800 mb-2">Word Game</h1>
          <p className="text-lg text-gray-600">Guess words starting with the chosen letter!</p>
        </header>

        {gameState === 'lobby' ? (
          <div className="max-w-md mx-auto bg-white rounded-xl shadow-md p-8">
            <h2 className="text-2xl font-bold text-center text-gray-800 mb-6">Join or Create Game</h2>
            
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

            <div className="flex flex-col space-y-4">
              <button
                onClick={handleCreateGame}
                className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold py-3 px-4 rounded-md transition duration-300"
              >
                Create Game (Host)
              </button>
              <button
                onClick={handleJoinGame}
                className="bg-green-600 hover:bg-green-700 text-white font-bold py-3 px-4 rounded-md transition duration-300"
              >
                Join Game
              </button>
            </div>
          </div>
        ) : gameState === 'playing' ? (
          <div className="max-w-4xl mx-auto bg-white rounded-xl shadow-md p-8">
            <div className="flex justify-between items-center mb-6">
              <h2 className="text-2xl font-bold text-gray-800">
                {isHost ? 'Game Host' : 'Game Player'}
              </h2>
              <div className="text-lg font-semibold text-indigo-700">
                Current Letter: <span className="bg-yellow-200 px-3 py-1 rounded-md">{currentLetter}</span>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-8">
              <div className="bg-blue-50 p-6 rounded-lg">
                <h3 className="text-xl font-bold mb-4 text-blue-800">Players</h3>
                <ul className="space-y-2">
                  {players.map((player) => (
                    <li key={player.id} className="flex justify-between items-center">
                      <span className="font-medium">{player.name}</span>
                      <span className="bg-indigo-100 px-3 py-1 rounded-md font-bold">{player.score} pts</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="bg-green-50 p-6 rounded-lg">
                <h3 className="text-xl font-bold mb-4 text-green-800">Game Rules</h3>
                <ul className="list-disc pl-5 space-y-1 text-gray-700">
                  <li>Guess words starting with the current letter</li>
                  <li>Unique answers: 10 points</li>
                  <li>Duplicate answers: 5 points</li>
                  <li>No answer: 0 points</li>
                </ul>
              </div>
            </div>

            <div className="mb-8">
              <h3 className="text-xl font-bold mb-4 text-gray-800">Enter Your Guess</h3>
              <div className="flex gap-4">
                <input
                  type="text"
                  className="flex-grow px-4 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  placeholder="Type a word starting with the letter..."
                  onKeyPress={(e) => {
                    if (e.key === 'Enter') {
                      handleGuessSubmit((e.target as HTMLInputElement).value);
                      (e.target as HTMLInputElement).value = '';
                    }
                  }}
                />
                <button
                  onClick={(e) => {
                    const input = e.currentTarget.previousElementSibling as HTMLInputElement;
                    handleGuessSubmit(input.value);
                    input.value = '';
                  }}
                  className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold py-2 px-6 rounded-md transition duration-300"
                >
                  Submit
                </button>
              </div>
            </div>

            <div className="text-center">
              <button
                onClick={calculateScores}
                className="bg-red-600 hover:bg-red-700 text-white font-bold py-3 px-8 rounded-md transition duration-300"
              >
                End Game and Calculate Scores
              </button>
            </div>
          </div>
        ) : (
          <div className="max-w-4xl mx-auto bg-white rounded-xl shadow-md p-8">
            <h2 className="text-2xl font-bold text-center text-gray-800 mb-6">Game Results</h2>
            
            <div className="bg-gradient-to-r from-yellow-100 to-orange-100 rounded-lg p-6 mb-6">
              <h3 className="text-xl font-bold mb-4 text-center text-gray-800">Final Scores</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {players.map((player) => (
                  <div key={player.id} className="bg-white rounded-lg p-4 shadow-sm">
                    <div className="flex justify-between items-center">
                      <span className="font-bold text-lg">{player.name}</span>
                      <span className="bg-indigo-600 text-white px-4 py-2 rounded-md font-bold">
                        {player.score} points
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="text-center">
              <button
                onClick={() => {
                  setGameState('lobby');
                  setPlayerName('');
                  setIsHost(false);
                  setCurrentLetter('');
                  setPlayers([]);
                  setGuesses([]);
                }}
                className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold py-3 px-6 rounded-md transition duration-300"
              >
                Play Again
              </button>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}