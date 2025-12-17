import { useState } from "react";
import axios from "axios";
import { useRouter } from "next/router";

export default function Home() {
  const [username, setUsername] = useState("");
  const [creating, setCreating] = useState(false);
  const router = useRouter();

  async function createSession(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    try {
      const res = await axios.post(`${process.env.NEXT_PUBLIC_API_URL}/api/sessions`, {
        host_username: username || undefined,
      });
      const public_id = res.data.public_id;
      router.push(`/join/${public_id}`);
    } catch (err) {
      console.error(err);
      alert("Could not create session");
    } finally {
      setCreating(false);
    }
  }

  return (
    <main style={{ padding: 20 }}>
      <h1>brain-tester</h1>
      <form onSubmit={createSession}>
        <label>
          Your name (optional):{" "}
          <input value={username} onChange={(e) => setUsername(e.target.value)} />
        </label>
        <button type="submit" disabled={creating} style={{ marginLeft: 8 }}>
          Create Session
        </button>
      </form>
    </main>
  );
}