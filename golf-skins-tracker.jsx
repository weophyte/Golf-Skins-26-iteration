import { useState, useEffect, useRef } from "react";

// ─── Shared helpers ───────────────────────────────────────────────────────────
const STORAGE_KEYS = {
  players: "skins:players",
  sessions: "skins:sessions",
  activeSession: "skins:activeSession",
};

async function storageGet(key) {
  try {
    const r = await window.storage.get(key);
    return r ? JSON.parse(r.value) : null;
  } catch { return null; }
}
async function storageSet(key, val) {
  try { await window.storage.set(key, JSON.stringify(val)); } catch {}
}

function computeNetScores(scores, playerHandicap, courseHandicaps, holesPlayed) {
  // holesPlayed: array of hole numbers (1-indexed) that were played
  // courseHandicaps: array indexed 1..18 of stroke indices
  // Distribute strokes: player gets a stroke on holes whose handicap index ≤ player's strokes
  // For 9-hole play, handicap is halved
  const strokes = holesPlayed.length === 9 ? Math.round(playerHandicap / 2) : playerHandicap;
  const net = {};
  holesPlayed.forEach((hole) => {
    const si = courseHandicaps[hole] || hole;
    const extraStroke = si <= strokes ? 1 : 0;
    net[hole] = (scores[hole] || 0) - extraStroke;
  });
  return net;
}

function calcSkins(submissions, holesPlayed, courseHandicaps) {
  // submissions: [{playerName, scores: {hole: gross}, handicap}]
  const skins = {};
  holesPlayed.forEach((hole) => {
    const nets = submissions.map((s) => {
      const net = computeNetScores(s.scores, s.handicap, courseHandicaps, holesPlayed);
      return { name: s.playerName, net: net[hole] };
    }).filter(s => s.net > 0);
    if (nets.length === 0) return;
    const best = Math.min(...nets.map(n => n.net));
    const winners = nets.filter(n => n.net === best);
    if (winners.length === 1) {
      skins[hole] = { winner: winners[0].name, net: best };
    }
  });
  return skins;
}

// ─── Gemini Flash 2.5 API call ────────────────────────────────────────────────
async function analyzeScorecard(base64Image, knownPlayers, apiKey) {
  if (!apiKey) throw new Error("No Gemini API key set. Add it in Admin Setup.");
  const playerList = knownPlayers.map(p => p.name).join(", ");
  const prompt = `Analyze this golf scorecard image. Extract:
1. Player name(s) visible on the card
2. Scores for each hole (gross strokes)
3. Hole handicap/stroke index for each hole if visible

Known players in database: ${playerList || "none"}

Respond ONLY with valid JSON in this exact format (no markdown, no backticks):
{
  "players": [
    {
      "name": "detected player name or null",
      "matchedPlayer": "closest match from database or null",
      "scores": {"1": 4, "2": 5},
      "illegibleHoles": [3, 7]
    }
  ],
  "courseHandicaps": {"1": 7, "2": 3},
  "notes": "any issues noticed"
}

For illegible holes, list the hole number and omit that score from scores object.
If multiple players on one card, include all in players array.`;

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-05-20:generateContent?key=${apiKey}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{
          parts: [
            { inline_data: { mime_type: "image/jpeg", data: base64Image } },
            { text: prompt }
          ]
        }],
        generationConfig: { temperature: 0.1, maxOutputTokens: 1500 }
      })
    }
  );

  const data = await response.json();
  if (data.error) throw new Error(data.error.message || "Gemini API error");
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text || "";
  const clean = text.replace(/```json|```/g, "").trim();
  return JSON.parse(clean);
}

// ─── Components ───────────────────────────────────────────────────────────────

function LoadingSpinner() {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, color: "#7cba5a" }}>
      <div style={{
        width: 20, height: 20, border: "3px solid #1a2e14", borderTop: "3px solid #7cba5a",
        borderRadius: "50%", animation: "spin 0.8s linear infinite"
      }} />
      <span style={{ fontFamily: "serif", fontSize: 14 }}>Processing...</span>
    </div>
  );
}

// ─── Admin Setup View ─────────────────────────────────────────────────────────
function AdminSetup({ onClose }) {
  const [players, setPlayers] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [newName, setNewName] = useState("");
  const [newHcp, setNewHcp] = useState("");
  const [sessionDate, setSessionDate] = useState(new Date().toISOString().split("T")[0]);
  const [holesOption, setHolesOption] = useState("all");
  const [sessionName, setSessionName] = useState("");
  const [saved, setSaved] = useState("");
  const [activeSession, setActiveSession] = useState(null);
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);

  useEffect(() => {
    (async () => {
      const p = await storageGet(STORAGE_KEYS.players);
      const s = await storageGet(STORAGE_KEYS.sessions);
      const a = await storageGet(STORAGE_KEYS.activeSession);
      const k = await storageGet("skins:geminiKey");
      if (p) setPlayers(p);
      if (s) setSessions(s);
      if (a) setActiveSession(a);
      if (k) setApiKey(k);
    })();
  }, []);

  const saveApiKey = async () => {
    await storageSet("skins:geminiKey", apiKey.trim());
    setSaved("API key saved!");
    setTimeout(() => setSaved(""), 2000);
  };

  const savePlayer = async () => {
    if (!newName.trim() || !newHcp) return;
    const updated = [...players.filter(p => p.name.toLowerCase() !== newName.toLowerCase()),
      { name: newName.trim(), handicap: parseFloat(newHcp) }];
    setPlayers(updated);
    await storageSet(STORAGE_KEYS.players, updated);
    setNewName(""); setNewHcp("");
    setSaved("Player saved!");
    setTimeout(() => setSaved(""), 2000);
  };

  const deletePlayer = async (name) => {
    const updated = players.filter(p => p.name !== name);
    setPlayers(updated);
    await storageSet(STORAGE_KEYS.players, updated);
  };

  const createSession = async () => {
    const holesPlayed = holesOption === "front" ? Array.from({length:9},(_,i)=>i+1)
      : holesOption === "back" ? Array.from({length:9},(_,i)=>i+10)
      : Array.from({length:18},(_,i)=>i+1);
    const session = {
      id: Date.now().toString(),
      name: sessionName || `Round - ${sessionDate}`,
      date: sessionDate,
      holesPlayed,
      submissions: [],
      courseHandicaps: {},
      status: "open"
    };
    const updated = [...sessions, session];
    setSessions(updated);
    await storageSet(STORAGE_KEYS.sessions, updated);
    await storageSet(STORAGE_KEYS.activeSession, session.id);
    setActiveSession(session.id);
    setSaved(`Session "${session.name}" created & set as active!`);
    setTimeout(() => setSaved(""), 3000);
  };

  const setActive = async (id) => {
    setActiveSession(id);
    await storageSet(STORAGE_KEYS.activeSession, id);
  };

  const closeSession = async (id) => {
    const updated = sessions.map(s => s.id === id ? {...s, status: "closed"} : s);
    setSessions(updated);
    await storageSet(STORAGE_KEYS.sessions, updated);
  };

  return (
    <div style={{ maxWidth: 700, margin: "0 auto", padding: 24 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 32 }}>
        <h2 style={{ fontFamily: "'Playfair Display', serif", color: "#c8e6a0", margin: 0 }}>⚙ Admin Setup</h2>
        <button onClick={onClose} style={btnStyle("#1a2e14", "#7cba5a")}>← Back</button>
      </div>

      {/* API Key */}
      <section style={sectionStyle}>
        <h3 style={sectionTitle}>🔑 Gemini API Key</h3>
        <p style={{ color: "#7cba5a", fontFamily: "serif", fontSize: 13, marginBottom: 12 }}>
          Required for scorecard image analysis. Get a free key at{" "}
          <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer" style={{ color: "#c8e6a0" }}>aistudio.google.com/apikey</a>
        </p>
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <input
            type={showKey ? "text" : "password"}
            placeholder="AIza..."
            value={apiKey}
            onChange={e => setApiKey(e.target.value)}
            style={{...inputStyle, width: 320, fontFamily: "monospace", fontSize: 13}}
          />
          <button onClick={() => setShowKey(v => !v)} style={btnStyle("#1a2e14", "#7cba5a")}>{showKey ? "Hide" : "Show"}</button>
          <button onClick={saveApiKey} style={btnStyle("#7cba5a", "#0d1f08")}>Save Key</button>
        </div>
        {apiKey && <p style={{ color: "#4a7a2a", fontSize: 12, fontFamily: "serif", marginTop: 8 }}>✓ Key is set ({apiKey.length} chars)</p>}
      </section>

      {saved && <div style={{ background: "#1a3d0a", border: "1px solid #7cba5a", color: "#c8e6a0", padding: "10px 16px", borderRadius: 6, marginBottom: 20, fontFamily: "serif" }}>{saved}</div>}

      {/* Players */}
      <section style={sectionStyle}>
        <h3 style={sectionTitle}>Player Database</h3>
        <div style={{ display: "flex", gap: 10, marginBottom: 16, flexWrap: "wrap" }}>
          <input placeholder="Player Name" value={newName} onChange={e=>setNewName(e.target.value)}
            style={inputStyle} onKeyDown={e=>e.key==="Enter"&&savePlayer()} />
          <input placeholder="Handicap" type="number" value={newHcp} onChange={e=>setNewHcp(e.target.value)}
            style={{...inputStyle, width: 100}} />
          <button onClick={savePlayer} style={btnStyle("#7cba5a", "#0d1f08")}>Add / Update</button>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
          {players.map(p => (
            <div key={p.name} style={{ background: "#0d1f08", border: "1px solid #2a4a1a", borderRadius: 6, padding: "10px 14px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ color: "#c8e6a0", fontFamily: "serif" }}>{p.name} <span style={{ color: "#7cba5a", fontSize: 13 }}>HCP {p.handicap}</span></span>
              <button onClick={() => deletePlayer(p.name)} style={{ background: "none", border: "none", color: "#ff6b6b", cursor: "pointer", fontSize: 16 }}>✕</button>
            </div>
          ))}
        </div>
        {players.length === 0 && <p style={{ color: "#4a7a2a", fontFamily: "serif", fontStyle: "italic" }}>No players yet.</p>}
      </section>

      {/* New Session */}
      <section style={sectionStyle}>
        <h3 style={sectionTitle}>Create Session</h3>
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <input placeholder="Session name (optional)" value={sessionName} onChange={e=>setSessionName(e.target.value)} style={inputStyle} />
          <input type="date" value={sessionDate} onChange={e=>setSessionDate(e.target.value)} style={inputStyle} />
          <div style={{ display: "flex", gap: 8 }}>
            {["front","back","all"].map(opt => (
              <button key={opt} onClick={()=>setHolesOption(opt)}
                style={holesOption===opt ? btnStyle("#7cba5a","#0d1f08") : btnStyle("#1a2e14","#7cba5a")}>
                {opt === "front" ? "Front 9 (1-9)" : opt === "back" ? "Back 9 (10-18)" : "All 18"}
              </button>
            ))}
          </div>
          <button onClick={createSession} style={btnStyle("#7cba5a","#0d1f08")}>Create & Activate Session</button>
        </div>
      </section>

      {/* Sessions list */}
      <section style={sectionStyle}>
        <h3 style={sectionTitle}>Sessions</h3>
        {sessions.length === 0 && <p style={{ color: "#4a7a2a", fontFamily: "serif", fontStyle: "italic" }}>No sessions yet.</p>}
        {sessions.map(s => (
          <div key={s.id} style={{ background: "#0d1f08", border: `1px solid ${s.id===activeSession?"#7cba5a":"#2a4a1a"}`, borderRadius: 8, padding: "12px 16px", marginBottom: 10, display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
            <div>
              <div style={{ color: "#c8e6a0", fontFamily: "serif", fontWeight: "bold" }}>{s.name}</div>
              <div style={{ color: "#7cba5a", fontSize: 12 }}>{s.date} · {s.holesPlayed.length} holes · {s.submissions?.length||0} cards · {s.status}</div>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              {s.id !== activeSession && s.status === "open" && (
                <button onClick={() => setActive(s.id)} style={btnStyle("#1a2e14","#7cba5a")}>Set Active</button>
              )}
              {s.status === "open" && (
                <button onClick={() => closeSession(s.id)} style={btnStyle("#3d1a1a","#ff8888")}>Close</button>
              )}
              {s.id === activeSession && <span style={{ color: "#7cba5a", fontFamily: "serif", fontSize: 13 }}>● Active</span>}
            </div>
          </div>
        ))}
      </section>
    </div>
  );
}

// ─── Scorecard Submission View ────────────────────────────────────────────────
function SubmitCard({ sessionId }) {
  const [phase, setPhase] = useState("upload"); // upload | analyzing | confirm | illegible | missing_hcp | done
  const [session, setSession] = useState(null);
  const [players, setPlayers] = useState([]);
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [analysisResult, setAnalysisResult] = useState(null); // raw from Claude
  const [editedPlayers, setEditedPlayers] = useState([]); // [{name, matchedPlayer, confirmedName, scores, illegibleHoles, handicap, hcpSource}]
  const [currentPlayerIdx, setCurrentPlayerIdx] = useState(0);
  const [illegibleValues, setIllegibleValues] = useState({});
  const [missingHcp, setMissingHcp] = useState("");
  const fileRef = useRef();

  useEffect(() => {
    (async () => {
      const s = await storageGet(STORAGE_KEYS.sessions);
      const p = await storageGet(STORAGE_KEYS.players);
      if (s) setSession(s.find(x => x.id === sessionId) || null);
      if (p) setPlayers(p);
    })();
  }, [sessionId]);

  const handleFile = (f) => {
    if (!f) return;
    setFile(f);
    const reader = new FileReader();
    reader.onload = e => setPreview(e.target.result);
    reader.readAsDataURL(f);
  };

  const analyze = async () => {
    if (!file || !session) return;
    setLoading(true); setError("");
    try {
      const reader = new FileReader();
      reader.onload = async (e) => {
        const base64 = e.target.result.split(",")[1];
        try {
          const geminiKey = await storageGet("skins:geminiKey");
          const result = await analyzeScorecard(base64, players, geminiKey);
          setAnalysisResult(result);

          // Update course handicaps if extracted
          if (result.courseHandicaps && Object.keys(result.courseHandicaps).length > 0) {
            const allSessions = await storageGet(STORAGE_KEYS.sessions);
            const updated = allSessions.map(s => s.id === session.id ? {...s, courseHandicaps: result.courseHandicaps} : s);
            await storageSet(STORAGE_KEYS.sessions, updated);
            setSession(prev => ({...prev, courseHandicaps: result.courseHandicaps}));
          }

          // Build editedPlayers
          const ep = result.players.map(p => {
            const dbMatch = players.find(x => x.name.toLowerCase() === (p.matchedPlayer||"").toLowerCase())
              || players.find(x => p.matchedPlayer && x.name.toLowerCase().includes(p.matchedPlayer.toLowerCase()));
            return {
              detectedName: p.name,
              matchedPlayer: p.matchedPlayer,
              confirmedName: dbMatch?.name || p.matchedPlayer || p.name || "",
              scores: p.scores || {},
              illegibleHoles: p.illegibleHoles || [],
              handicap: dbMatch?.handicap ?? null,
              hcpSource: dbMatch ? "db" : "unknown",
              confirmed: false,
            };
          });
          setEditedPlayers(ep);
          setCurrentPlayerIdx(0);
          setPhase("confirm");
        } catch (err) {
          setError("Could not analyze scorecard: " + err.message);
        }
        setLoading(false);
      };
      reader.readAsDataURL(file);
    } catch (err) {
      setError(err.message);
      setLoading(false);
    }
  };

  const confirmPlayer = () => {
    const ep = [...editedPlayers];
    ep[currentPlayerIdx].confirmed = true;
    // Check if handicap needed
    if (ep[currentPlayerIdx].handicap === null || ep[currentPlayerIdx].handicap === undefined) {
      setEditedPlayers(ep);
      setPhase("missing_hcp");
      return;
    }
    setEditedPlayers(ep);
    // Move to illegible holes for this player
    if (ep[currentPlayerIdx].illegibleHoles?.length > 0) {
      setIllegibleValues({});
      setPhase("illegible");
      return;
    }
    advancePlayer(ep);
  };

  const saveMissingHcp = () => {
    if (!missingHcp) return;
    const ep = [...editedPlayers];
    ep[currentPlayerIdx].handicap = parseFloat(missingHcp);
    ep[currentPlayerIdx].hcpSource = "submitted";
    setEditedPlayers(ep);
    setMissingHcp("");
    if (ep[currentPlayerIdx].illegibleHoles?.length > 0) {
      setIllegibleValues({});
      setPhase("illegible");
      return;
    }
    advancePlayer(ep);
  };

  const saveIllegible = () => {
    const ep = [...editedPlayers];
    const holes = ep[currentPlayerIdx].illegibleHoles;
    for (const h of holes) {
      if (!illegibleValues[h]) return; // must fill all
      ep[currentPlayerIdx].scores[h] = parseInt(illegibleValues[h]);
    }
    ep[currentPlayerIdx].illegibleHoles = [];
    setEditedPlayers(ep);
    advancePlayer(ep);
  };

  const advancePlayer = (ep) => {
    const next = ep.findIndex((p, i) => i > currentPlayerIdx && !p.confirmed);
    if (next !== -1) {
      setCurrentPlayerIdx(next);
      setPhase("confirm");
    } else {
      submitAll(ep);
    }
  };

  const submitAll = async (ep) => {
    setLoading(true);
    const allSessions = await storageGet(STORAGE_KEYS.sessions);
    const sess = allSessions.find(s => s.id === sessionId);
    const newSubs = ep.map(p => ({
      playerName: p.confirmedName,
      scores: p.scores,
      handicap: p.handicap,
      submittedAt: new Date().toISOString(),
    }));
    // Merge — replace existing submissions for same player
    const existing = (sess.submissions||[]).filter(s => !newSubs.find(n=>n.playerName===s.playerName));
    const updated = allSessions.map(s => s.id === sessionId ? {...s, submissions: [...existing, ...newSubs]} : s);
    await storageSet(STORAGE_KEYS.sessions, updated);
    setLoading(false);
    setPhase("done");
  };

  const cp = editedPlayers[currentPlayerIdx];

  if (!session) return (
    <div style={{ padding: 40, textAlign: "center", color: "#7cba5a", fontFamily: "serif" }}>
      No active session found. Ask your league admin to set one up.
    </div>
  );

  return (
    <div style={{ maxWidth: 600, margin: "0 auto", padding: 24 }}>
      <h2 style={{ fontFamily: "'Playfair Display', serif", color: "#c8e6a0", marginBottom: 4 }}>Submit Scorecard</h2>
      <p style={{ color: "#7cba5a", fontFamily: "serif", marginBottom: 24 }}>{session.name} · {session.date} · {session.holesPlayed.length} holes</p>

      {error && <div style={{ background: "#3d1a1a", border: "1px solid #ff6b6b", color: "#ff9999", padding: "12px 16px", borderRadius: 6, marginBottom: 16, fontFamily: "serif" }}>{error}</div>}

      {phase === "upload" && (
        <div>
          <div
            onClick={() => fileRef.current?.click()}
            onDrop={e => { e.preventDefault(); handleFile(e.dataTransfer.files[0]); }}
            onDragOver={e => e.preventDefault()}
            style={{ border: "2px dashed #2a4a1a", borderRadius: 12, padding: 40, textAlign: "center", cursor: "pointer", background: "#0d1f08", marginBottom: 20, transition: "border-color 0.2s" }}
            onMouseEnter={e=>e.currentTarget.style.borderColor="#7cba5a"}
            onMouseLeave={e=>e.currentTarget.style.borderColor="#2a4a1a"}
          >
            <div style={{ fontSize: 48, marginBottom: 12 }}>📸</div>
            <p style={{ color: "#c8e6a0", fontFamily: "serif", margin: 0 }}>Click or drag to upload scorecard photo</p>
            <p style={{ color: "#4a7a2a", fontSize: 13, fontFamily: "serif", marginTop: 6 }}>JPG, PNG, HEIC supported</p>
          </div>
          <input ref={fileRef} type="file" accept="image/*" style={{ display: "none" }} onChange={e=>handleFile(e.target.files[0])} />
          {preview && (
            <div style={{ marginBottom: 20 }}>
              <img src={preview} alt="preview" style={{ width: "100%", borderRadius: 8, border: "1px solid #2a4a1a" }} />
            </div>
          )}
          {loading ? <LoadingSpinner /> : (
            <button onClick={analyze} disabled={!file} style={btnStyle(file ? "#7cba5a" : "#1a2e14", file ? "#0d1f08" : "#4a7a2a")}>
              Analyze Scorecard
            </button>
          )}
        </div>
      )}

      {phase === "confirm" && cp && (
        <div style={sectionStyle}>
          <h3 style={sectionTitle}>Confirm Player {currentPlayerIdx+1} of {editedPlayers.length}</h3>
          <p style={{ color: "#c8e6a0", fontFamily: "serif" }}>
            AI detected: <strong style={{ color: "#7cba5a" }}>{cp.detectedName || "(unknown)"}</strong>
          </p>
          {cp.matchedPlayer && (
            <p style={{ color: "#c8e6a0", fontFamily: "serif" }}>
              Best database match: <strong style={{ color: "#7cba5a" }}>{cp.matchedPlayer}</strong>
            </p>
          )}
          <p style={{ color: "#c8e6a0", fontFamily: "serif", marginBottom: 12 }}>Who is this player?</p>
          <select value={cp.confirmedName} onChange={e => {
            const ep = [...editedPlayers];
            ep[currentPlayerIdx].confirmedName = e.target.value;
            const dbP = players.find(x => x.name === e.target.value);
            ep[currentPlayerIdx].handicap = dbP?.handicap ?? null;
            ep[currentPlayerIdx].hcpSource = dbP ? "db" : "unknown";
            setEditedPlayers(ep);
          }} style={{...inputStyle, marginBottom: 16, width: "100%"}}>
            <option value="">-- Select player --</option>
            {players.map(p => <option key={p.name} value={p.name}>{p.name} (HCP {p.handicap})</option>)}
            <option value="__other">Not in database (enter below)</option>
          </select>
          {cp.confirmedName === "__other" && (
            <input placeholder="Enter player name" style={{...inputStyle, marginBottom: 16, width: "100%"}}
              onChange={e => {
                const ep = [...editedPlayers];
                ep[currentPlayerIdx].confirmedName = e.target.value;
                ep[currentPlayerIdx].handicap = null;
                setEditedPlayers(ep);
              }} />
          )}
          {/* Scores preview */}
          <div style={{ background: "#0a1a06", borderRadius: 8, padding: 12, marginBottom: 16 }}>
            <p style={{ color: "#7cba5a", fontFamily: "serif", fontSize: 13, marginBottom: 8 }}>Detected scores:</p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {session.holesPlayed.map(h => (
                <div key={h} style={{ background: cp.scores[h] ? "#1a3d0a" : "#3d1a1a", border: `1px solid ${cp.scores[h] ? "#2a5a1a" : "#5a2a2a"}`, borderRadius: 4, padding: "4px 8px", fontSize: 13 }}>
                  <span style={{ color: "#7cba5a" }}>H{h}:</span> <span style={{ color: "#c8e6a0" }}>{cp.scores[h] || "?"}</span>
                </div>
              ))}
            </div>
          </div>
          <button onClick={confirmPlayer} disabled={!cp.confirmedName || cp.confirmedName === "__other"} style={btnStyle("#7cba5a","#0d1f08")}>
            Confirm Player →
          </button>
        </div>
      )}

      {phase === "missing_hcp" && cp && (
        <div style={sectionStyle}>
          <h3 style={sectionTitle}>Handicap Required</h3>
          <p style={{ color: "#c8e6a0", fontFamily: "serif" }}>
            <strong style={{ color: "#7cba5a" }}>{cp.confirmedName}</strong> is not in the database.
            What is their handicap index?
          </p>
          <input type="number" step="0.1" placeholder="e.g. 14.2" value={missingHcp} onChange={e=>setMissingHcp(e.target.value)}
            style={{...inputStyle, marginBottom: 16}} />
          <button onClick={saveMissingHcp} disabled={!missingHcp} style={btnStyle("#7cba5a","#0d1f08")}>Save Handicap →</button>
        </div>
      )}

      {phase === "illegible" && cp && (
        <div style={sectionStyle}>
          <h3 style={sectionTitle}>Clarify Illegible Scores</h3>
          <p style={{ color: "#c8e6a0", fontFamily: "serif" }}>Some scores for <strong style={{ color: "#7cba5a" }}>{cp.confirmedName}</strong> were unclear. Please enter them:</p>
          {cp.illegibleHoles.map(h => (
            <div key={h} style={{ marginBottom: 12 }}>
              <label style={{ color: "#7cba5a", fontFamily: "serif" }}>Hole {h}:</label>
              <input type="number" placeholder="score" value={illegibleValues[h]||""}
                onChange={e=>setIllegibleValues(v=>({...v,[h]:e.target.value}))}
                style={{...inputStyle, marginLeft: 10, width: 80}} />
            </div>
          ))}
          <button onClick={saveIllegible}
            disabled={cp.illegibleHoles.some(h=>!illegibleValues[h])}
            style={btnStyle("#7cba5a","#0d1f08")}>Save Scores →</button>
        </div>
      )}

      {phase === "done" && (
        <div style={{ textAlign: "center", padding: 40 }}>
          <div style={{ fontSize: 64, marginBottom: 16 }}>⛳</div>
          <h3 style={{ fontFamily: "'Playfair Display', serif", color: "#c8e6a0", marginBottom: 8 }}>Scorecard Submitted!</h3>
          <p style={{ color: "#7cba5a", fontFamily: "serif" }}>Your scorecard has been recorded successfully.</p>
        </div>
      )}
    </div>
  );
}

// ─── Skins Results View ───────────────────────────────────────────────────────
function SkinsResults({ sessionId }) {
  const [session, setSession] = useState(null);
  const [skins, setSkins] = useState(null);

  useEffect(() => {
    (async () => {
      const s = await storageGet(STORAGE_KEYS.sessions);
      const sess = s?.find(x => x.id === sessionId);
      setSession(sess);
      if (sess && sess.submissions?.length > 1) {
        const ch = sess.courseHandicaps || {};
        const result = calcSkins(sess.submissions, sess.holesPlayed, ch);
        setSkins(result);
      }
    })();
  }, [sessionId]);

  if (!session) return <div style={{ padding: 40, textAlign: "center", color: "#7cba5a", fontFamily: "serif" }}>Loading...</div>;

  const skinCount = skins ? Object.keys(skins).length : 0;
  const winners = skins ? [...new Set(Object.values(skins).map(s=>s.winner))] : [];

  return (
    <div style={{ maxWidth: 700, margin: "0 auto", padding: 24 }}>
      <h2 style={{ fontFamily: "'Playfair Display', serif", color: "#c8e6a0", marginBottom: 4 }}>Skins Results</h2>
      <p style={{ color: "#7cba5a", fontFamily: "serif", marginBottom: 24 }}>{session.name} · {session.submissions?.length||0} cards submitted</p>

      {(!session.submissions || session.submissions.length < 2) && (
        <div style={{ background: "#1a2e14", border: "1px solid #2a4a1a", borderRadius: 8, padding: 20, color: "#7cba5a", fontFamily: "serif" }}>
          Need at least 2 scorecards to calculate skins.
        </div>
      )}

      {skins && (
        <>
          {/* Summary */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12, marginBottom: 24 }}>
            {winners.map(w => {
              const won = Object.entries(skins).filter(([,v])=>v.winner===w);
              return (
                <div key={w} style={{ background: "#0d1f08", border: "2px solid #7cba5a", borderRadius: 10, padding: 16, textAlign: "center" }}>
                  <div style={{ color: "#c8e6a0", fontFamily: "'Playfair Display', serif", fontSize: 16, marginBottom: 6 }}>{w}</div>
                  <div style={{ color: "#7cba5a", fontSize: 28, fontWeight: "bold", fontFamily: "serif" }}>{won.length}</div>
                  <div style={{ color: "#4a7a2a", fontSize: 12, fontFamily: "serif" }}>skin{won.length!==1?"s":""}</div>
                  <div style={{ color: "#4a7a2a", fontSize: 12, fontFamily: "serif" }}>Holes: {won.map(([h])=>h).join(", ")}</div>
                </div>
              );
            })}
          </div>

          {/* Hole by hole */}
          <section style={sectionStyle}>
            <h3 style={sectionTitle}>Hole by Hole</h3>
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: "serif" }}>
                <thead>
                  <tr>
                    <th style={th}>Hole</th>
                    {session.submissions.map(s => <th key={s.playerName} style={th}>{s.playerName}</th>)}
                    <th style={th}>Winner</th>
                  </tr>
                </thead>
                <tbody>
                  {session.holesPlayed.map(hole => {
                    const ch = session.courseHandicaps || {};
                    const skinWinner = skins[hole];
                    return (
                      <tr key={hole} style={{ background: skinWinner ? "#0d2a08" : "transparent" }}>
                        <td style={td}>{hole}</td>
                        {session.submissions.map(s => {
                          const net = computeNetScores(s.scores, s.handicap, ch, session.holesPlayed);
                          return (
                            <td key={s.playerName} style={{...td, textAlign: "center"}}>
                              <span style={{ color: "#c8e6a0" }}>{s.scores[hole] || "–"}</span>
                              <span style={{ color: "#4a7a2a", fontSize: 11 }}> ({net[hole]||"–"})</span>
                            </td>
                          );
                        })}
                        <td style={{...td, color: skinWinner ? "#7cba5a" : "#4a7a2a", fontWeight: skinWinner?"bold":"normal"}}>
                          {skinWinner ? `${skinWinner.winner} (${skinWinner.net})` : "–"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p style={{ color: "#4a7a2a", fontSize: 12, fontFamily: "serif", marginTop: 8 }}>Scores shown as gross (net). Holes with ties carry over.</p>
          </section>
        </>
      )}
    </div>
  );
}

// ─── Main App ─────────────────────────────────────────────────────────────────
export default function App() {
  const [view, setView] = useState("home"); // home | admin | submit | results
  const [activeSessionId, setActiveSessionId] = useState(null);
  const [sessions, setSessions] = useState([]);

  useEffect(() => {
    (async () => {
      const a = await storageGet(STORAGE_KEYS.activeSession);
      const s = await storageGet(STORAGE_KEYS.sessions);
      if (a) setActiveSessionId(a);
      if (s) setSessions(s);
    })();
  }, [view]);

  const activeSess = sessions.find(s => s.id === activeSessionId);

  return (
    <div style={{
      minHeight: "100vh",
      background: "linear-gradient(160deg, #061208 0%, #0a1f0a 50%, #061208 100%)",
      color: "#c8e6a0",
    }}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Playfair+Display:wght@400;600;700&family=Libre+Baskerville:ital,wght@0,400;0,700;1,400&display=swap');
        * { box-sizing: border-box; }
        @keyframes spin { to { transform: rotate(360deg); } }
        ::-webkit-scrollbar { width: 6px; }
        ::-webkit-scrollbar-track { background: #061208; }
        ::-webkit-scrollbar-thumb { background: #2a4a1a; border-radius: 3px; }
      `}</style>

      {/* Header */}
      <header style={{
        borderBottom: "1px solid #1a3a0a",
        padding: "0 24px",
        background: "rgba(6,18,8,0.95)",
        backdropFilter: "blur(10px)",
        position: "sticky", top: 0, zIndex: 100,
        display: "flex", alignItems: "center", justifyContent: "space-between",
        height: 64,
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, cursor: "pointer" }} onClick={() => setView("home")}>
          <span style={{ fontSize: 28 }}>⛳</span>
          <div>
            <div style={{ fontFamily: "'Playfair Display', serif", fontSize: 18, fontWeight: 700, color: "#c8e6a0", letterSpacing: 0.5 }}>Net Skins</div>
            <div style={{ fontSize: 11, color: "#4a7a2a", fontFamily: "serif", letterSpacing: 1 }}>LEAGUE TRACKER</div>
          </div>
        </div>
        <nav style={{ display: "flex", gap: 8 }}>
          <button onClick={() => setView("admin")} style={navBtn(view==="admin")}>⚙ Admin</button>
          <button onClick={() => setView("submit")} style={navBtn(view==="submit")}>📤 Submit</button>
          <button onClick={() => setView("results")} style={navBtn(view==="results")}>🏆 Results</button>
        </nav>
      </header>

      {/* Content */}
      {view === "home" && (
        <div style={{ maxWidth: 700, margin: "0 auto", padding: "60px 24px", textAlign: "center" }}>
          <h1 style={{ fontFamily: "'Playfair Display', serif", fontSize: "clamp(32px, 6vw, 56px)", fontWeight: 700, color: "#c8e6a0", marginBottom: 8, lineHeight: 1.1 }}>
            Golf Net Skins
          </h1>
          <p style={{ color: "#7cba5a", fontFamily: "'Libre Baskerville', serif", fontSize: 16, marginBottom: 48, fontStyle: "italic" }}>
            Submit scorecards. Let AI do the math. Find your winners.
          </p>

          {activeSess && (
            <div style={{ background: "#0d1f08", border: "1px solid #2a5a1a", borderRadius: 12, padding: 20, marginBottom: 40, textAlign: "left" }}>
              <div style={{ color: "#7cba5a", fontSize: 12, fontFamily: "serif", letterSpacing: 1, textTransform: "uppercase", marginBottom: 6 }}>Active Session</div>
              <div style={{ color: "#c8e6a0", fontFamily: "'Playfair Display', serif", fontSize: 20 }}>{activeSess.name}</div>
              <div style={{ color: "#4a7a2a", fontFamily: "serif", fontSize: 13, marginTop: 4 }}>
                {activeSess.date} · {activeSess.holesPlayed.length} holes · {activeSess.submissions?.length||0} scorecards submitted
              </div>
            </div>
          )}

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 16 }}>
            {[
              { icon: "⚙", label: "Admin Setup", sub: "Configure sessions & players", action: "admin" },
              { icon: "📸", label: "Submit Card", sub: "Upload & analyze scorecard", action: "submit" },
              { icon: "🏆", label: "View Results", sub: "See skins winners", action: "results" },
            ].map(item => (
              <button key={item.action} onClick={() => setView(item.action)} style={{
                background: "#0d1f08", border: "1px solid #2a4a1a", borderRadius: 12,
                padding: "24px 16px", cursor: "pointer", transition: "all 0.2s",
                textAlign: "center",
              }}
                onMouseEnter={e => { e.currentTarget.style.borderColor = "#7cba5a"; e.currentTarget.style.background = "#122d0c"; }}
                onMouseLeave={e => { e.currentTarget.style.borderColor = "#2a4a1a"; e.currentTarget.style.background = "#0d1f08"; }}
              >
                <div style={{ fontSize: 32, marginBottom: 8 }}>{item.icon}</div>
                <div style={{ fontFamily: "'Playfair Display', serif", color: "#c8e6a0", fontSize: 15, marginBottom: 4 }}>{item.label}</div>
                <div style={{ color: "#4a7a2a", fontSize: 12, fontFamily: "serif" }}>{item.sub}</div>
              </button>
            ))}
          </div>
        </div>
      )}

      {view === "admin" && <AdminSetup onClose={() => setView("home")} />}
      {view === "submit" && <SubmitCard sessionId={activeSessionId} />}
      {view === "results" && <SkinsResults sessionId={activeSessionId} />}
    </div>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────
const sectionStyle = {
  background: "#0d1f08",
  border: "1px solid #1a3a0a",
  borderRadius: 12,
  padding: 24,
  marginBottom: 24,
};
const sectionTitle = {
  fontFamily: "'Playfair Display', serif",
  color: "#7cba5a",
  fontSize: 16,
  marginBottom: 16,
  marginTop: 0,
  letterSpacing: 0.5,
  textTransform: "uppercase",
};
const inputStyle = {
  background: "#0a1a06",
  border: "1px solid #2a4a1a",
  borderRadius: 6,
  padding: "10px 14px",
  color: "#c8e6a0",
  fontFamily: "serif",
  fontSize: 14,
  outline: "none",
  width: 200,
};
function btnStyle(bg, color) {
  return {
    background: bg, color, border: "none", borderRadius: 6,
    padding: "10px 18px", cursor: "pointer", fontFamily: "serif",
    fontSize: 14, transition: "opacity 0.2s", fontWeight: "bold",
  };
}
function navBtn(active) {
  return {
    background: active ? "#1a3d0a" : "transparent",
    border: `1px solid ${active ? "#7cba5a" : "transparent"}`,
    color: active ? "#c8e6a0" : "#7cba5a",
    borderRadius: 6, padding: "6px 14px",
    cursor: "pointer", fontFamily: "serif", fontSize: 13,
    transition: "all 0.2s",
  };
}
const th = { color: "#7cba5a", fontFamily: "serif", fontSize: 13, padding: "8px 12px", borderBottom: "1px solid #1a3a0a", textAlign: "left" };
const td = { color: "#c8e6a0", fontFamily: "serif", fontSize: 13, padding: "8px 12px", borderBottom: "1px solid #0d2208" };
