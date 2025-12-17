import { useRouter } from "next/router";
import { useEffect, useState } from "react";
import io from "socket.io-client";

let socket: any = null;

export default function JoinPage() {
  const router = useRouter();
  const { id } = router.query;
  const [username, setUsername] = useState("");
  const [connectedUsers, setConnectedUsers] = useState<string[]>([]);
  const [joined, setJoined] = useState(false);

  useEffect(() => {
    if (!id) return;
    // lazy init socket
    if (!socket) {
      socket = io(process.env.NEXT_PUBLIC_WS_URL || "", {
        path: "/socket.io",
        transports: ["websocket", "polling"],
      });

      socket.on("connect", () => {
        console.log("connected", socket.id);
      });

      socket.on("player_joined", (data: any) => {
        setConnectedUsers((prev) => [...prev, data.username]);
      });

      socket.on("error", (e: any) => {
        console.error("socket error", e);
      });
    }
  }, [id]);

  function join() {
    if (!id) return;
    socket.emit("join_session", { public_id: id, username });
    setJoined(true);
  }

  return (
    <main style={{ padding: 20 }}>
      <h1>Session: {id}</h1>
      {!joined ? (
        <>
          <label>
            Choose a display name:{" "}
            <input value={username} onChange={(e) => setUsername(e.target.value)} />
          </label>
          <button onClick={join} style={{ marginLeft: 8 }}>
            Join
          </button>
        </>
      ) : (
        <>
          <h2>Lobby</h2>
          <div>
            <strong>Connected users:</strong>
            <ul>
              {connectedUsers.map((u, i) => (
                <li key={i}>{u}</li>
              ))}
            </ul>
          </div>
        </>
      )}
    </main>
  );
}