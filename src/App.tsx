import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Copy,
  Check,
  Crown,
  Dices,
  Flame,
  History,
  LogOut,
  Play,
  QrCode,
  RotateCcw,
  ShieldCheck,
  Timer,
  Users,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { supabase, getClientToken, getSavedNickname, saveNickname } from './lib/supabase';
import { playBoomSound, playKeyTone, playSafeChime, playTickTone } from './lib/sound';
import type { GtnGuess, GtnPlayer, GtnRoom } from './types/game';

const RANGE_PRESETS = [
  { label: '1 – 100', min: 1, max: 100 },
  { label: '1 – 500', min: 1, max: 500 },
  { label: '1 – 1000', min: 1, max: 1000 },
];

const TIMER_PRESETS = [15, 20, 30];

export function App() {
  const clientToken = useMemo(() => getClientToken(), []);
  const [nickname, setNickname] = useState<string>(() => getSavedNickname());
  const [entryMode, setEntryMode] = useState<'create' | 'join'>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('room') ? 'join' : 'create';
  });
  const [joinCode, setJoinCode] = useState<string>(() => {
    const params = new URLSearchParams(window.location.search);
    return (params.get('room') ?? '').replace(/\D/g, '').slice(0, 4);
  });
  const [rangePreset, setRangePreset] = useState(0);
  const [turnSeconds, setTurnSeconds] = useState(20);

  const [room, setRoom] = useState<GtnRoom | null>(null);
  const [players, setPlayers] = useState<GtnPlayer[]>([]);
  const [guesses, setGuesses] = useState<GtnGuess[]>([]);
  const [onlineTokens, setOnlineTokens] = useState<Set<string>>(new Set());

  const [guessInput, setGuessInput] = useState('');
  const [secondsLeft, setSecondsLeft] = useState<number>(20);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [shaking, setShaking] = useState(false);
  const [showQrModal, setShowQrModal] = useState(false);

  const lastRoundRef = useRef<number>(0);
  const lastGuessIdRef = useRef<string | null>(null);
  const lastTickSecRef = useRef<number | null>(null);
  const skipTriggeredRef = useRef<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2200);
  }, []);

  const myPlayer = useMemo(
    () => players.find((p) => p.client_token === clientToken) ?? null,
    [players, clientToken]
  );

  const isHost = Boolean(room && myPlayer && room.host_player_id === myPlayer.id);
  const isMyTurn = Boolean(
    room &&
      myPlayer &&
      room.status === 'playing' &&
      room.current_turn_player_id === myPlayer.id
  );

  const currentTurnPlayer = useMemo(
    () => players.find((p) => p.id === room?.current_turn_player_id) ?? null,
    [players, room?.current_turn_player_id]
  );

  const explodedPlayer = useMemo(
    () => players.find((p) => p.id === room?.last_exploded_player_id) ?? null,
    [players, room?.last_exploded_player_id]
  );

  const validMin = room ? room.current_min + 1 : 2;
  const validMax = room ? room.current_max - 1 : 99;
  const parsedGuess = guessInput === '' ? null : Number(guessInput);
  const isInputOutOfRange =
    parsedGuess !== null && (parsedGuess < validMin || parsedGuess > validMax);

  const fetchRoomState = useCallback(async (roomId: string) => {
    const [roomRes, playersRes, guessesRes] = await Promise.all([
      supabase.from('gtn_rooms').select('*').eq('id', roomId).single(),
      supabase.from('gtn_players').select('*').eq('room_id', roomId).order('seat_order', { ascending: true }),
      supabase
        .from('gtn_guesses')
        .select('*')
        .eq('room_id', roomId)
        .order('created_at', { ascending: false })
        .limit(40),
    ]);

    if (roomRes.data) setRoom(roomRes.data as GtnRoom);
    if (playersRes.data) setPlayers(playersRes.data as GtnPlayer[]);
    if (guessesRes.data) setGuesses(guessesRes.data as GtnGuess[]);
  }, []);

  // Realtime Postgres Changes + Presence subscription
  useEffect(() => {
    if (!room?.id) return;
    const roomId = room.id;

    const channel = supabase
      .channel(`gtn-room-${roomId}`, {
        config: { presence: { key: clientToken } },
      })
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'gtn_rooms', filter: `id=eq.${roomId}` },
        (payload) => {
          if (payload.new && typeof payload.new === 'object') {
            setRoom(payload.new as GtnRoom);
          }
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'gtn_players', filter: `room_id=eq.${roomId}` },
        () => {
          void supabase
            .from('gtn_players')
            .select('*')
            .eq('room_id', roomId)
            .order('seat_order', { ascending: true })
            .then(({ data }) => {
              if (data) setPlayers(data as GtnPlayer[]);
            });
        }
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'gtn_guesses', filter: `room_id=eq.${roomId}` },
        (payload) => {
          const newGuess = payload.new as GtnGuess;
          setGuesses((prev) => {
            if (prev.some((g) => g.id === newGuess.id)) return prev;
            return [newGuess, ...prev].slice(0, 40);
          });
        }
      )
      .on('presence', { event: 'sync' }, () => {
        const state = channel.presenceState();
        setOnlineTokens(new Set(Object.keys(state)));
      })
      .subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
          await channel.track({ nickname: myPlayer?.nickname ?? nickname, online_at: new Date().toISOString() });
        }
      });

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [room?.id, clientToken, myPlayer?.nickname, nickname]);

  const triggerShake = useCallback(() => {
    setShaking(true);
    window.setTimeout(() => setShaking(false), 600);
  }, []);

  // Sound & shake feedback when new guess arrives
  useEffect(() => {
    const latest = guesses[0];
    if (!latest) return;
    if (lastGuessIdRef.current === null) {
      lastGuessIdRef.current = latest.id;
      return;
    }
    if (latest.id !== lastGuessIdRef.current) {
      lastGuessIdRef.current = latest.id;
      if (latest.result === 'boom') {
        playBoomSound(soundEnabled);
        window.setTimeout(triggerShake, 0);
      } else {
        playSafeChime(soundEnabled);
      }
    }
  }, [guesses, soundEnabled, triggerShake]);

  // Clear input when round changes
  useEffect(() => {
    if (!room) return;
    if (room.round_number !== lastRoundRef.current) {
      lastRoundRef.current = room.round_number;
      window.setTimeout(() => setGuessInput(''), 0);
    }
  }, [room]);

  // Countdown timer synced to server turn_started_at
  useEffect(() => {
    if (!room || room.status !== 'playing' || !room.turn_started_at) {
      lastTickSecRef.current = null;
      return;
    }

    const updateTimer = () => {
      const startMs = new Date(room.turn_started_at!).getTime();
      const elapsed = (Date.now() - startMs) / 1000;
      const remain = Math.max(0, Math.ceil(room.turn_seconds - elapsed));
      setSecondsLeft(remain);

      if (remain > 0 && remain <= 5 && remain !== lastTickSecRef.current) {
        lastTickSecRef.current = remain;
        playTickTone(soundEnabled);
      }

      if (elapsed > room.turn_seconds + 2.5) {
        const turnKey = `${room.id}-${room.turn_started_at}`;
        if (skipTriggeredRef.current !== turnKey) {
          skipTriggeredRef.current = turnKey;
          void supabase.rpc('gtn_skip_timeout_turn', { p_room_id: room.id });
        }
      }
    };

    const initId = window.setTimeout(updateTimer, 0);
    const id = window.setInterval(updateTimer, 250);
    return () => {
      window.clearTimeout(initId);
      window.clearInterval(id);
    };
  }, [room, soundEnabled]);

  // Create Room
  const handleCreateRoom = async () => {
    const clean = nickname.trim();
    if (!clean) {
      setErrorMsg('請先輸入你的暱稱');
      return;
    }
    saveNickname(clean);
    setBusy(true);
    setErrorMsg(null);
    const preset = RANGE_PRESETS[rangePreset];

    const { data, error } = await supabase.rpc('gtn_create_room', {
      p_nickname: clean,
      p_client_token: clientToken,
      p_min_bound: preset.min,
      p_max_bound: preset.max,
      p_turn_seconds: turnSeconds,
    });

    setBusy(false);
    if (error || !data) {
      setErrorMsg(error?.message ?? '建立房間失敗');
      return;
    }

    const createdRoom = data.room as GtnRoom;
    setRoom(createdRoom);
    setPlayers([data.player as GtnPlayer]);
    setGuesses([]);
    window.history.replaceState({}, '', `?room=${createdRoom.code}`);
  };

  // Join Room
  const handleJoinRoom = async () => {
    const clean = nickname.trim();
    const code = joinCode.trim();
    if (!clean) {
      setErrorMsg('請先輸入你的暱稱');
      return;
    }
    if (code.length !== 4) {
      setErrorMsg('請輸入 4 位數房號');
      return;
    }
    saveNickname(clean);
    setBusy(true);
    setErrorMsg(null);

    const { data, error } = await supabase.rpc('gtn_join_room', {
      p_room_code: code,
      p_nickname: clean,
      p_client_token: clientToken,
    });

    setBusy(false);
    if (error || !data) {
      setErrorMsg(error?.message ?? '加入房間失敗');
      return;
    }

    const joinedRoom = data.room as GtnRoom;
    setRoom(joinedRoom);
    await fetchRoomState(joinedRoom.id);
    window.history.replaceState({}, '', `?room=${joinedRoom.code}`);
  };

  // Update Lobby Settings
  const handleUpdateSettings = async (minB: number, maxB: number, secs: number) => {
    if (!room || !isHost) return;
    setBusy(true);
    const { data, error } = await supabase.rpc('gtn_update_room_settings', {
      p_room_id: room.id,
      p_client_token: clientToken,
      p_min_bound: minB,
      p_max_bound: maxB,
      p_turn_seconds: secs,
    });
    setBusy(false);
    if (error) {
      showToast(error.message);
      return;
    }
    if (data) setRoom(data as GtnRoom);
  };

  // Start / Next Round
  const handleStartRound = async () => {
    if (!room || !isHost) return;
    setBusy(true);
    setErrorMsg(null);
    const { data, error } = await supabase.rpc('gtn_start_round', {
      p_room_id: room.id,
      p_client_token: clientToken,
    });
    setBusy(false);
    if (error) {
      showToast(error.message);
      return;
    }
    if (data) setRoom(data as GtnRoom);
  };

  // Submit Guess
  const handleSubmitGuess = useCallback(async () => {
    if (!room || !isMyTurn || busy) return;
    const val = Number(guessInput);
    if (guessInput === '' || Number.isNaN(val)) {
      showToast('請輸入數字');
      return;
    }
    if (val < validMin || val > validMax) {
      showToast(`請輸入 ${validMin} – ${validMax} 之間的數字`);
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    const { data, error } = await supabase.rpc('gtn_submit_guess', {
      p_room_id: room.id,
      p_client_token: clientToken,
      p_guess: val,
    });
    setBusy(false);

    if (error) {
      showToast(error.message);
      return;
    }

    setGuessInput('');
    if (data?.room) setRoom(data.room as GtnRoom);
    if (data?.guess) {
      const g = data.guess as GtnGuess;
      setGuesses((prev) => (prev.some((x) => x.id === g.id) ? prev : [g, ...prev]));
    }
  }, [room, isMyTurn, busy, guessInput, validMin, validMax, clientToken, showToast]);

  // Keypad press
  const handleDigit = useCallback(
    (digit: string) => {
      if (!isMyTurn) return;
      playKeyTone(soundEnabled);
      setGuessInput((prev) => {
        if (prev.length >= 4) return prev;
        if (prev === '0') return digit;
        return prev + digit;
      });
    },
    [isMyTurn, soundEnabled]
  );

  const handleClear = useCallback(() => {
    if (!isMyTurn) return;
    playKeyTone(soundEnabled);
    setGuessInput('');
  }, [isMyTurn, soundEnabled]);

  const handleBackspace = useCallback(() => {
    if (!isMyTurn) return;
    playKeyTone(soundEnabled);
    setGuessInput((prev) => prev.slice(0, -1));
  }, [isMyTurn, soundEnabled]);

  // Physical Keyboard Shortcuts (0-9 / Backspace / Enter)
  useEffect(() => {
    if (!room || room.status !== 'playing') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (!isMyTurn) return;
      if (e.key >= '0' && e.key <= '9') {
        handleDigit(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        handleBackspace();
      } else if (e.key === 'Escape') {
        handleClear();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        void handleSubmitGuess();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [room, isMyTurn, handleDigit, handleBackspace, handleClear, handleSubmitGuess]);

  const inviteUrl = useMemo(() => {
    if (!room) return '';
    return `${window.location.origin}${window.location.pathname}?room=${room.code}`;
  }, [room]);

  const handleCopyInvite = async () => {
    if (!room || !inviteUrl) return;
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
      showToast('已複製邀請連結！');
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      showToast(`房號：${room.code}`);
    }
  };

  useEffect(() => {
    if (!showQrModal) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowQrModal(false);
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [showQrModal]);

  const handleLeaveRoom = () => {
    setRoom(null);
    setPlayers([]);
    setGuesses([]);
    setGuessInput('');
    setErrorMsg(null);
    window.history.replaceState({}, '', window.location.pathname);
  };

  // Visual gauge math
  const totalSpan = room ? Math.max(1, room.max_bound - room.min_bound) : 99;
  const gaugeLeft = room ? ((room.current_min - room.min_bound) / totalSpan) * 100 : 0;
  const gaugeRight = room ? ((room.max_bound - room.current_max) / totalSpan) * 100 : 0;
  const timerPct = room ? Math.max(0, Math.min(100, (secondsLeft / room.turn_seconds) * 100)) : 100;

  return (
    <div className={`app-shell ${shaking ? 'shake' : ''}`}>
      {/* Top Navigation Bar */}
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand">
            <span className="brand-icon">
              <Dices size={18} />
            </span>
            <span>多人終極密碼</span>
          </div>
          {room && (
            <>
              <span className="pill pill-cyan">房間代碼 #{room.code}</span>
              <span className="pill">
                第 {Math.max(1, room.round_number)} 回合
              </span>
            </>
          )}
        </div>

        <div className="topbar-right">
          {room && (
            <>
              <button className="ghost-btn" onClick={() => setShowQrModal(true)} title="顯示 QR Code 邀請">
                <QrCode size={15} />
                <span>QR 邀請</span>
              </button>
              <button className="ghost-btn cyan" onClick={handleCopyInvite}>
                {copied ? <Check size={15} /> : <Copy size={15} />}
                <span>{copied ? '已複製' : '複製邀請連結'}</span>
              </button>
              <button className="ghost-btn danger" onClick={handleLeaveRoom} title="離開房間">
                <LogOut size={15} />
                <span>離開</span>
              </button>
            </>
          )}
          <button
            className="icon-btn"
            onClick={() => setSoundEnabled((v) => !v)}
            aria-label={soundEnabled ? '關閉音效' : '開啟音效'}
            title={soundEnabled ? '關閉音效' : '開啟音效'}
          >
            {soundEnabled ? <Volume2 size={17} /> : <VolumeX size={17} />}
          </button>
        </div>
      </header>

      {/* ENTRY VIEW: Create or Join */}
      {!room && (
        <main className="center-stage">
          <div className="hero-badge">
            <Zap size={14} />
            <span>NEON CYBER PARTY · REALTIME</span>
          </div>
          <h1 className="hero-title">多人終極密碼</h1>
          <p className="hero-subtitle">
            支援最多 8 人即時對戰，Supabase 伺服器端加密驗證密碼，零作弊、跨裝置秒開玩！
          </p>

          <section className="glass-card entry-card">
            <div className="tab-row">
              <button
                className={`tab-btn ${entryMode === 'create' ? 'active' : ''}`}
                onClick={() => {
                  setEntryMode('create');
                  setErrorMsg(null);
                }}
              >
                建立新房間
              </button>
              <button
                className={`tab-btn ${entryMode === 'join' ? 'active' : ''}`}
                onClick={() => {
                  setEntryMode('join');
                  setErrorMsg(null);
                }}
              >
                加入房間
              </button>
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="nickname-input">
                你的玩家暱稱
              </label>
              <input
                id="nickname-input"
                className="neon-input"
                placeholder="例如：Alex / 小明"
                maxLength={20}
                value={nickname}
                onChange={(e) => setNickname(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    void (entryMode === 'create' ? handleCreateRoom() : handleJoinRoom());
                  }
                }}
              />
            </div>

            {entryMode === 'create' ? (
              <>
                <div className="field-group">
                  <span className="field-label">密碼數字範圍</span>
                  <div className="preset-grid">
                    {RANGE_PRESETS.map((p, idx) => (
                      <button
                        key={p.label}
                        className={`preset-chip ${rangePreset === idx ? 'active' : ''}`}
                        onClick={() => setRangePreset(idx)}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="field-group">
                  <span className="field-label">每回合倒數秒數</span>
                  <div className="preset-grid">
                    {TIMER_PRESETS.map((sec) => (
                      <button
                        key={sec}
                        className={`preset-chip ${turnSeconds === sec ? 'active' : ''}`}
                        onClick={() => setTurnSeconds(sec)}
                      >
                        {sec} 秒
                      </button>
                    ))}
                  </div>
                </div>

                <button className="primary-cta" disabled={busy} onClick={() => void handleCreateRoom()}>
                  <Play size={18} />
                  <span>{busy ? '建立中...' : '立即開房'}</span>
                </button>
              </>
            ) : (
              <>
                <div className="field-group">
                  <label className="field-label" htmlFor="code-input">
                    輸入 4 位數房間代碼
                  </label>
                  <input
                    id="code-input"
                    className="neon-input code-input"
                    placeholder="8421"
                    inputMode="numeric"
                    maxLength={4}
                    value={joinCode}
                    onChange={(e) => setJoinCode(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleJoinRoom();
                    }}
                  />
                </div>

                <button className="primary-cta magenta" disabled={busy} onClick={() => void handleJoinRoom()}>
                  <Zap size={18} />
                  <span>{busy ? '加入中...' : '加入對戰'}</span>
                </button>
              </>
            )}

            {errorMsg && <div className="error-banner">{errorMsg}</div>}
          </section>
        </main>
      )}

      {/* ROOM VIEW: Waiting Lobby / Active Game / Finished */}
      {room && (
        <main className="game-layout">
          {/* Left Panel: Player Roster */}
          <aside className="glass-card side-panel players-panel">
            <div className="panel-header">
              <div className="panel-title">
                <Users size={17} />
                <span>玩家列表</span>
              </div>
              <span className="pill">{players.length} / 8</span>
            </div>

            <div className="player-list">
              {players.map((p) => {
                const isTurn = room.status === 'playing' && room.current_turn_player_id === p.id;
                const isSelf = p.client_token === clientToken;
                const isOnline = onlineTokens.has(p.client_token) || isSelf;
                const isHostRow = room.host_player_id === p.id;

                return (
                  <div
                    key={p.id}
                    className={`player-row ${isTurn ? 'active-turn' : ''} ${!p.is_alive ? 'exploded' : ''}`}
                  >
                    <div className="avatar" style={{ background: p.avatar_color }}>
                      {p.nickname.slice(0, 1).toUpperCase()}
                      <span className={`online-dot ${isOnline ? 'on' : ''}`} />
                    </div>
                    <div className="player-info">
                      <div className="player-name">
                        <span>
                          {p.nickname}
                          {isSelf ? ' (你)' : ''}
                        </span>
                        {isHostRow && <Crown size={13} color="#FFD166" />}
                      </div>
                      <div className="player-meta">
                        {p.wins} 勝 · {p.is_alive ? '存活中' : '已爆破'}
                      </div>
                    </div>
                    {isTurn && <span className="turn-badge">回合中</span>}
                    {!p.is_alive && <Flame size={18} color="#FF2E93" />}
                  </div>
                );
              })}
            </div>
          </aside>

          {/* Center Hero Arena */}
          <section
            className={`glass-card arena-card ${room.status === 'finished' ? 'arena-danger' : 'arena-glow'}`}
          >
            {room.status === 'waiting' && (
              <>
                <div className="turn-pill mine">
                  <span className="pulse-dot" />
                  <span>等待玩家加入大廳</span>
                </div>
                <div className="range-caption">分享房號或掃描 QR Code 加入大廳</div>
                <div className="lobby-code">{room.code}</div>

                <div className="lobby-invite-grid">
                  <div className="qr-frame" aria-label={`房間 ${room.code} QR Code`}>
                    <QRCodeSVG value={inviteUrl} size={168} level="M" bgColor="#FFFFFF" fgColor="#090D1A" />
                  </div>
                  <div className="qr-hint">手機相機掃描即可直接帶入房號加入</div>
                </div>

                <div className="lobby-actions">
                  <button className="ghost-btn cyan" onClick={handleCopyInvite}>
                    {copied ? <Check size={16} /> : <Copy size={16} />}
                    <span>{copied ? '邀請連結已複製' : '複製邀請連結'}</span>
                  </button>
                  <button className="ghost-btn" onClick={() => setShowQrModal(true)}>
                    <QrCode size={16} />
                    <span>放大 QR Code</span>
                  </button>
                </div>

                <div className="lobby-settings">
                  <div className="field-group">
                    <span className="field-label">
                      範圍設定：{room.min_bound} – {room.max_bound}
                    </span>
                    {isHost && (
                      <div className="preset-grid">
                        {RANGE_PRESETS.map((p) => (
                          <button
                            key={p.label}
                            className={`preset-chip ${
                              room.min_bound === p.min && room.max_bound === p.max ? 'active' : ''
                            }`}
                            disabled={busy}
                            onClick={() => void handleUpdateSettings(p.min, p.max, room.turn_seconds)}
                          >
                            {p.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="field-group" style={{ marginBottom: 0 }}>
                    <span className="field-label">每回合限時：{room.turn_seconds} 秒</span>
                    {isHost && (
                      <div className="preset-grid">
                        {TIMER_PRESETS.map((sec) => (
                          <button
                            key={sec}
                            className={`preset-chip ${room.turn_seconds === sec ? 'active' : ''}`}
                            disabled={busy}
                            onClick={() => void handleUpdateSettings(room.min_bound, room.max_bound, sec)}
                          >
                            {sec} 秒
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {isHost ? (
                  <button
                    className="primary-cta"
                    style={{ maxWidth: 320 }}
                    disabled={busy}
                    onClick={() => void handleStartRound()}
                  >
                    <Play size={18} />
                    <span>{busy ? '開局中...' : '開始遊戲！'}</span>
                  </button>
                ) : (
                  <div className="range-caption">等待房主按下開始遊戲...</div>
                )}
              </>
            )}

            {room.status === 'playing' && (
              <>
                <div className={`turn-pill ${isMyTurn ? 'mine' : ''}`}>
                  <span className="pulse-dot" />
                  <span>
                    {isMyTurn
                      ? `輪到你了！請輸入 ${validMin}–${validMax}`
                      : `輪到 ${currentTurnPlayer?.nickname ?? '玩家'} 猜測中...`}
                  </span>
                </div>

                <div className="range-caption">目前安全範圍</div>
                <div className="range-display">
                  <span className="range-min">{room.current_min}</span>
                  <span className="range-dash">—</span>
                  <span className="range-max">{room.current_max}</span>
                </div>

                {/* Glowing Horizontal Range Gauge */}
                <div className="range-gauge-wrap">
                  <div className="range-gauge-labels">
                    <span>{room.min_bound}</span>
                    <span className="highlight">
                      安全區間 {room.current_min}–{room.current_max}
                    </span>
                    <span>{room.max_bound}</span>
                  </div>
                  <div className="range-gauge-track">
                    <div
                      className="range-gauge-fill"
                      style={{ left: `${gaugeLeft}%`, right: `${gaugeRight}%` }}
                    />
                  </div>
                </div>

                {/* Countdown Timer Bar */}
                <div className={`timer-box ${secondsLeft <= 5 ? 'urgent' : ''}`}>
                  <div className="timer-header">
                    <span className="left">
                      <Timer size={15} />
                      <span>剩餘 {secondsLeft} 秒</span>
                    </span>
                    <span className="secs">{secondsLeft}s</span>
                  </div>
                  <div className="timer-track">
                    <div className="timer-fill" style={{ width: `${timerPct}%` }} />
                  </div>
                </div>

                {/* Input Slot */}
                <div
                  className={`input-slot ${isMyTurn ? 'ready' : ''} ${
                    isInputOutOfRange ? 'invalid' : ''
                  }`}
                >
                  {guessInput || (isMyTurn ? '' : '—')}
                  {isMyTurn && <span className="caret" />}
                </div>
                <div className="shortcut-hint">
                  {isMyTurn
                    ? '鍵盤 0-9 / Backspace / Enter'
                    : '等待對方送出猜測，畫面將自動同步'}
                </div>

                {/* Numeric Keypad */}
                <div className="keypad">
                  {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
                    <button
                      key={d}
                      className="key-btn"
                      disabled={!isMyTurn || busy}
                      onClick={() => handleDigit(d)}
                    >
                      {d}
                    </button>
                  ))}
                  <button
                    className="key-btn clear"
                    disabled={!isMyTurn || busy || guessInput === ''}
                    onClick={handleClear}
                  >
                    清除
                  </button>
                  <button
                    className="key-btn"
                    disabled={!isMyTurn || busy}
                    onClick={() => handleDigit('0')}
                  >
                    0
                  </button>
                  <button
                    className="key-btn submit"
                    disabled={!isMyTurn || busy || guessInput === '' || isInputOutOfRange}
                    onClick={() => void handleSubmitGuess()}
                  >
                    送出猜測
                  </button>
                </div>
              </>
            )}

            {room.status === 'finished' && (
              <>
                <div className="turn-pill boom">
                  <Flame size={15} />
                  <span>終極密碼已引爆！</span>
                </div>

                <div className="explosion-box">
                  <div className="range-caption">本局踩中密碼的玩家</div>
                  <h2 style={{ margin: '6px 0 10px', fontSize: '1.6rem' }}>
                    {explodedPlayer?.nickname ?? '玩家'} 踩雷了！
                  </h2>
                  <div className="range-caption">正確終極密碼</div>
                  <div className="explosion-secret">{room.revealed_secret ?? '??'}</div>
                  <div className="range-caption" style={{ color: '#67e8f9', marginTop: 8 }}>
                    <ShieldCheck size={15} style={{ verticalAlign: 'middle', marginRight: 5 }} />
                    其他存活玩家各獲得 +1 勝場！
                  </div>
                </div>

                {isHost ? (
                  <button
                    className="primary-cta"
                    style={{ maxWidth: 320 }}
                    disabled={busy}
                    onClick={() => void handleStartRound()}
                  >
                    <RotateCcw size={18} />
                    <span>{busy ? '開局中...' : '再來一局！'}</span>
                  </button>
                ) : (
                  <div className="range-caption">等待房主開啟下一局...</div>
                )}
              </>
            )}
          </section>

          {/* Right Panel: Live Guess History */}
          <aside className="glass-card side-panel history-panel">
            <div className="panel-header">
              <div className="panel-title">
                <History size={17} />
                <span>即時猜測紀錄</span>
              </div>
              <span className="live-tag">LIVE</span>
            </div>

            {guesses.length === 0 ? (
              <div className="empty-state">尚無猜測紀錄，開始第一局後將即時更新！</div>
            ) : (
              <div className="history-list">
                {guesses.map((g) => {
                  const isBoom = g.result === 'boom';
                  const timeStr = new Date(g.created_at).toLocaleTimeString('zh-TW', {
                    hour: '2-digit',
                    minute: '2-digit',
                  });
                  return (
                    <div key={g.id} className={`history-item ${isBoom ? 'boom' : ''}`}>
                      <div className="history-top">
                        <span>
                          <strong>{g.player_nickname}</strong> 猜測{' '}
                          <span className="history-num">{g.guess_value}</span>
                        </span>
                        <span className="history-time">{timeStr}</span>
                      </div>
                      <div className="history-bottom">
                        <span className="history-result">
                          {isBoom
                            ? '踩中密碼！'
                            : g.result === 'safe_low'
                              ? '安全！下限縮小至'
                              : '安全！上限縮小至'}
                        </span>
                        <span className="history-range">
                          {isBoom ? `第 ${g.round_number} 局` : `${g.new_min}-${g.new_max}`}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </aside>
        </main>
      )}

      {showQrModal && room && (
        <div
          className="modal-backdrop"
          onClick={() => setShowQrModal(false)}
          role="dialog"
          aria-modal="true"
          aria-label="掃描 QR Code 加入房間"
        >
          <div className="glass-card arena-glow qr-modal" onClick={(e) => e.stopPropagation()}>
            <button
              className="icon-btn modal-close"
              onClick={() => setShowQrModal(false)}
              aria-label="關閉 QR Code 視窗"
            >
              <X size={17} />
            </button>
            <h3 className="qr-modal-title">掃描 QR Code 加入大廳</h3>
            <div className="qr-modal-code">#{room.code}</div>
            <div className="qr-frame">
              <QRCodeSVG value={inviteUrl} size={220} level="M" bgColor="#FFFFFF" fgColor="#090D1A" />
            </div>
            <div className="qr-hint">用手機相機掃描，將自動開啟並填入房號</div>
            <button className="primary-cta" onClick={handleCopyInvite}>
              {copied ? <Check size={17} /> : <Copy size={17} />}
              <span>{copied ? '已複製邀請連結' : '複製邀請連結'}</span>
            </button>
          </div>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

export default App;
