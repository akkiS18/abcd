"use client";

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { io, type Socket } from "socket.io-client";

import type {
  GameCountdownPayload,
  GamePausedPayload,
  GameResumedPayload,
  LeaderboardUpdatePayload,
  QuestionPushPayload,
  QuestionRevealPayload,
} from "@/lib/socket-contract";

function normalizePin(input: string): string {
  return input.replace(/\D/g, "").slice(0, 6);
}

interface JoinedState {
  pin: string;
  nickname: string;
  title: string;
}

interface AnswerTheme {
  shell: string;
  accent: string;
}

const REVEAL_DURATION_MS = 5000;
const TOP_STICKERS = ["⚡", "🔥", "🚀", "🎯", "🌟"] as const;

const ANSWER_THEMES: AnswerTheme[] = [
  {
    shell: "from-rose-500 to-red-600 text-white shadow-[0_18px_36px_rgba(225,29,72,0.34)]",
    accent: "bg-white/18",
  },
  {
    shell: "from-sky-500 to-blue-600 text-white shadow-[0_18px_36px_rgba(37,99,235,0.34)]",
    accent: "bg-white/18",
  },
  {
    shell: "from-amber-400 to-orange-500 text-slate-900 shadow-[0_18px_36px_rgba(245,158,11,0.36)]",
    accent: "bg-black/10",
  },
  {
    shell: "from-emerald-500 to-green-600 text-white shadow-[0_18px_36px_rgba(16,185,129,0.34)]",
    accent: "bg-white/18",
  },
];

export default function JoinPage() {
  const searchParams = useSearchParams();
  const defaultPin = useMemo(() => normalizePin(searchParams.get("pin") ?? ""), [searchParams]);

  const [pin, setPin] = useState(defaultPin);
  const [nickname, setNickname] = useState("");
  const [error, setError] = useState("");
  const [connected, setConnected] = useState(false);
  const [joined, setJoined] = useState<JoinedState | null>(null);
  const [question, setQuestion] = useState<QuestionPushPayload | null>(null);
  const [leaderboard, setLeaderboard] = useState<{ nickname: string; score: number }[]>([]);
  const [finalBoard, setFinalBoard] = useState<{ nickname: string; score: number }[]>([]);
  const [status, setStatus] = useState("WAITING");
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [timeLeft, setTimeLeft] = useState<number | null>(null);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [pausedAtSecond, setPausedAtSecond] = useState<number | null>(null);
  const [revealProgress, setRevealProgress] = useState(0);
  const [isFinalReveal, setIsFinalReveal] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);

  const socketRef = useRef<Socket | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioUnlockedRef = useRef(false);
  const lastTickSecondRef = useRef<number | null>(null);
  const soundEnabledRef = useRef(true);
  const topFiveLeaderboard = useMemo(() => leaderboard.slice(0, 5), [leaderboard]);
  const finalTopTen = useMemo(() => finalBoard.slice(0, 10), [finalBoard]);
  const finalWinner = useMemo(() => finalTopTen[0] ?? null, [finalTopTen]);
  const myFinalRank = useMemo(() => {
    if (!joined) {
      return null;
    }

    const rankIndex = finalTopTen.findIndex(
      (entry) => entry.nickname.toLowerCase() === joined.nickname.toLowerCase()
    );

    return rankIndex >= 0 ? rankIndex + 1 : null;
  }, [finalTopTen, joined]);
  const revealSecondsLeft = Math.max(0, Math.ceil(((100 - revealProgress) / 100) * (REVEAL_DURATION_MS / 1000)));

  const ensureAudio = useCallback(() => {
    if (typeof window === "undefined") {
      return null;
    }

    if (!audioContextRef.current) {
      audioContextRef.current = new window.AudioContext();
    }

    if (audioContextRef.current.state === "suspended") {
      void audioContextRef.current.resume();
    }

    return audioContextRef.current;
  }, []);

  const playTone = useCallback((frequency: number, durationMs: number, volume = 0.04, type: OscillatorType = "triangle") => {
    if (!soundEnabledRef.current) {
      return;
    }

    const ctx = ensureAudio();
    if (!ctx) {
      return;
    }

    const now = ctx.currentTime;
    const oscillator = ctx.createOscillator();
    const gainNode = ctx.createGain();

    oscillator.type = type;
    oscillator.frequency.setValueAtTime(frequency, now);

    gainNode.gain.setValueAtTime(0, now);
    gainNode.gain.linearRampToValueAtTime(volume, now + 0.01);
    gainNode.gain.exponentialRampToValueAtTime(0.0001, now + durationMs / 1000);

    oscillator.connect(gainNode);
    gainNode.connect(ctx.destination);
    oscillator.start(now);
    oscillator.stop(now + durationMs / 1000 + 0.02);
  }, [ensureAudio]);

  const playSequence = useCallback((notes: Array<{ frequency: number; delayMs: number; durationMs: number; volume?: number }>) => {
    if (!soundEnabledRef.current) {
      return;
    }

    notes.forEach((note) => {
      window.setTimeout(() => {
        playTone(note.frequency, note.durationMs, note.volume ?? 0.035);
      }, note.delayMs);
    });
  }, [playTone]);

  useEffect(() => {
    setPin(defaultPin);
  }, [defaultPin]);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  useEffect(() => {
    const unlockAudio = () => {
      const ctx = ensureAudio();
      if (!ctx) {
        return;
      }
      audioUnlockedRef.current = true;
    };

    window.addEventListener("pointerdown", unlockAudio, { once: true });
    return () => {
      window.removeEventListener("pointerdown", unlockAudio);
    };
  }, [ensureAudio]);

  useEffect(() => {
    const socket = io();
    socketRef.current = socket;

    socket.on("connect", () => setConnected(true));
    socket.on("disconnect", () => setConnected(false));

    socket.on("question:push", (payload: QuestionPushPayload) => {
      setStatus("PLAYING");
      setQuestion(payload);
      setSelectedIndex(null);
      setTimeLeft(payload.timeLimit);
      setCountdown(null);
      setPausedAtSecond(null);
      setRevealProgress(0);
      setIsFinalReveal(false);

      if (audioUnlockedRef.current) {
        playSequence([
          { frequency: 440, delayMs: 0, durationMs: 90 },
          { frequency: 554, delayMs: 110, durationMs: 90 },
          { frequency: 659, delayMs: 220, durationMs: 110 },
        ]);
      }
    });

    socket.on("question:reveal", (payload: QuestionRevealPayload) => {
      setStatus("REVEALING");
      setTimeLeft(null);
      setQuestion(null);
      setRevealProgress(0);
      setIsFinalReveal(payload.isFinalReveal);

      if (audioUnlockedRef.current) {
        playSequence([
          { frequency: 587, delayMs: 0, durationMs: 110 },
          { frequency: 784, delayMs: 120, durationMs: 140 },
        ]);
      }
    });

    socket.on("game:countdown", (payload: GameCountdownPayload) => {
      setStatus("COUNTDOWN");
      setCountdown(payload.secondsLeft);
      setQuestion(null);
      setSelectedIndex(null);
      setTimeLeft(null);
      setPausedAtSecond(null);
      setRevealProgress(0);
      setIsFinalReveal(false);
    });

    socket.on("game:paused", (payload: GamePausedPayload) => {
      setStatus("PAUSED");
      setPausedAtSecond(payload.secondsLeft);
    });

    socket.on("game:resumed", (payload: GameResumedPayload) => {
      setPausedAtSecond(null);
      if (payload.phase === "REVEAL") {
        setStatus("REVEALING");
        setRevealProgress(0);
        return;
      }
      if (payload.phase === "COUNTDOWN") {
        setStatus("COUNTDOWN");
        return;
      }
      setStatus("PLAYING");
    });

    socket.on("leaderboard:update", (payload: LeaderboardUpdatePayload) => {
      setLeaderboard(payload.top);
    });

    socket.on("game:end", (payload: { final: { nickname: string; score: number }[] }) => {
      setStatus("ENDED");
      setFinalBoard(payload.final);
      setTimeLeft(null);
      setRevealProgress(100);
      setIsFinalReveal(false);

      if (audioUnlockedRef.current) {
        playSequence([
          { frequency: 523, delayMs: 0, durationMs: 120, volume: 0.05 },
          { frequency: 659, delayMs: 130, durationMs: 140, volume: 0.05 },
          { frequency: 784, delayMs: 280, durationMs: 170, volume: 0.05 },
        ]);
      }
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [playSequence]);

  useEffect(() => {
    if (status !== "PLAYING" || timeLeft === null || timeLeft <= 0) {
      return;
    }

    const interval = window.setInterval(() => {
      setTimeLeft((prev) => {
        if (prev === null) {
          return null;
        }
        if (prev <= 1) {
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => window.clearInterval(interval);
  }, [timeLeft, status]);

  useEffect(() => {
    if (!audioUnlockedRef.current || !soundEnabled) {
      return;
    }

    if (status !== "PLAYING" || timeLeft === null || timeLeft > 5 || timeLeft <= 0) {
      return;
    }

    if (lastTickSecondRef.current === timeLeft) {
      return;
    }

    lastTickSecondRef.current = timeLeft;
    playTone(880, 55, 0.028, "square");
  }, [status, timeLeft, soundEnabled, playTone]);

  useEffect(() => {
    if (status !== "REVEALING") {
      return;
    }

    setRevealProgress(0);
    const startedAt = Date.now();
    const interval = window.setInterval(() => {
      const elapsed = Date.now() - startedAt;
      const progress = Math.min(100, (elapsed / REVEAL_DURATION_MS) * 100);
      setRevealProgress(progress);
      if (progress >= 100) {
        window.clearInterval(interval);
      }
    }, 50);

    return () => window.clearInterval(interval);
  }, [status]);

  const onJoin = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");

    const socket = socketRef.current;
    if (!socket) {
      setError("Socket ulanmagan.");
      return;
    }

    const normalizedPin = normalizePin(pin);
    const normalizedNickname = nickname.trim();

    if (normalizedPin.length !== 6) {
      setError("PIN 6 xonali bo'lishi kerak.");
      return;
    }

    if (normalizedNickname.length < 2) {
      setError("Nickname kamida 2 ta belgi bo'lishi kerak.");
      return;
    }

    socket.emit(
      "player:join",
      {
        pin: normalizedPin,
        nickname: normalizedNickname,
      },
      (ack: {
        ok: boolean;
        message?: string;
        title?: string;
        status?: string;
        players?: { id: string; nickname: string }[];
      }) => {
        if (!ack?.ok) {
          setError(ack?.message ?? "Sessionga kirib bo'lmadi.");
          return;
        }

        setJoined({
          pin: normalizedPin,
          nickname: normalizedNickname,
          title: ack.title ?? "Quiz",
        });
        setStatus(ack.status ?? "WAITING");
      }
    );
  };

  const submitAnswer = (index: number) => {
    if (!joined || !question || selectedIndex !== null) {
      return;
    }

    const socket = socketRef.current;
    if (!socket) {
      return;
    }

    socket.emit(
      "answer:submit",
      {
        pin: joined.pin,
        questionId: question.questionId,
        selectedIndex: index,
      },
      (ack: { ok: boolean; message?: string }) => {
        if (!ack?.ok) {
          return;
        }

        setSelectedIndex(index);
        if (audioUnlockedRef.current) {
          playTone(720, 70, 0.028);
        }
      }
    );
  };

  return (
    <div className="relative min-h-screen overflow-x-hidden bg-[radial-gradient(circle_at_15%_20%,#4338ca_0%,#1d4ed8_34%,#0f172a_100%)] px-4 py-6 text-white">
      <div className="pointer-events-none absolute -left-16 -top-20 h-72 w-72 rounded-full bg-pink-500/25 blur-3xl" />
      <div className="pointer-events-none absolute right-0 top-0 h-72 w-72 rounded-full bg-sky-400/20 blur-3xl" />
      <div className="pointer-events-none absolute bottom-0 left-1/3 h-80 w-80 rounded-full bg-emerald-400/15 blur-3xl" />

      <main className="relative mx-auto w-full max-w-6xl">
        {!joined ? (
          <section className="mx-auto mt-10 max-w-xl rounded-3xl border border-white/20 bg-white/12 p-7 shadow-[0_26px_68px_rgba(15,23,42,0.45)] backdrop-blur-xl">
            <div className="mb-6 text-center">
              <p className="text-xs font-semibold uppercase tracking-[0.26em] text-sky-200">Live Quiz</p>
              <h1 className="mt-2 text-4xl font-black tracking-tight">Join Game</h1>
              <p className="mt-2 text-sm text-slate-200">PIN va nickname kiriting, keyin o&apos;yin boshlanadi.</p>
            </div>

            <form onSubmit={onJoin} className="space-y-3">
              <input
                value={pin}
                onChange={(e) => setPin(normalizePin(e.target.value))}
                placeholder="6 xonali PIN"
                className="h-12 w-full rounded-xl border border-white/30 bg-slate-950/35 px-4 text-lg font-semibold tracking-[0.24em] outline-none transition focus:border-sky-300 focus:ring-4 focus:ring-sky-300/25"
                inputMode="numeric"
              />
              <input
                value={nickname}
                onChange={(e) => setNickname(e.target.value)}
                placeholder="Nickname"
                className="h-12 w-full rounded-xl border border-white/30 bg-slate-950/35 px-4 text-base outline-none transition focus:border-pink-300 focus:ring-4 focus:ring-pink-300/25"
              />

              <button
                type="submit"
                className="h-12 w-full rounded-xl bg-gradient-to-r from-fuchsia-500 via-pink-500 to-orange-400 text-base font-extrabold tracking-wide text-white shadow-[0_12px_26px_rgba(236,72,153,0.45)] transition hover:brightness-110"
              >
                O&apos;YINGA QO&apos;SHILISH
              </button>
            </form>

            <div className="mt-4 flex items-center justify-between text-xs">
              <span className={`rounded-full border px-2.5 py-1 font-semibold ${connected ? "border-emerald-300/40 bg-emerald-400/15 text-emerald-200" : "border-rose-300/40 bg-rose-400/15 text-rose-200"}`}>
                {connected ? "Realtime online" : "Realtime offline"}
              </span>
              <button
                type="button"
                onClick={() => setSoundEnabled((prev) => !prev)}
                className="rounded-full border border-white/25 bg-white/10 px-3 py-1 font-semibold text-slate-100 transition hover:bg-white/15"
              >
                {soundEnabled ? "Sound: ON" : "Sound: OFF"}
              </button>
            </div>

            {error ? <p className="mt-4 rounded-xl bg-rose-500/15 px-3 py-2 text-sm text-rose-200">{error}</p> : null}
          </section>
        ) : (
          <section className="mx-auto flex min-h-[75vh] w-full max-w-3xl items-center">
            <div className="w-full">
              <div className="mb-3 flex justify-end">
                <button
                  type="button"
                  onClick={() => setSoundEnabled((prev) => !prev)}
                  className="rounded-full border border-white/25 bg-white/10 px-3 py-1 text-xs font-semibold text-slate-100 transition hover:bg-white/15"
                >
                  {soundEnabled ? "Sound: ON" : "Sound: OFF"}
                </button>
              </div>

              {status === "COUNTDOWN" && countdown !== null ? (
                <div className="rounded-3xl border border-sky-200/45 bg-sky-500/20 p-8 text-center shadow-[0_18px_44px_rgba(14,165,233,0.28)]">
                  <p className="mt-3 text-7xl font-black leading-none text-white">{countdown}</p>
                </div>
              ) : null}

              {status === "PAUSED" ? (
                <div className="rounded-2xl border border-amber-300/45 bg-amber-500/18 p-4 text-center text-amber-100">
                  Test pauzada {pausedAtSecond !== null ? `(${pausedAtSecond}s)` : ""}
                </div>
              ) : null}

              {question && status === "PLAYING" && (timeLeft === null || timeLeft > 0) ? (
                <div className="space-y-4">
                  <div className="rounded-3xl border border-white/20 bg-white/12 p-6 backdrop-blur-xl">
                    <div className="mb-4 flex items-center justify-end gap-3">
                      <div className="rounded-full bg-rose-500 px-4 py-1 text-sm font-black text-white shadow-[0_10px_24px_rgba(244,63,94,0.45)]">
                        {timeLeft !== null ? `${timeLeft}s` : `${question.timeLimit}s`}
                      </div>
                    </div>
                    <h2 className="text-2xl font-black leading-snug tracking-tight">{question.question}</h2>
                  </div>

                  <div className="grid gap-3 md:grid-cols-2">
                    {(question.options ?? ["True", "False"]).map((option, index) => {
                      const theme = ANSWER_THEMES[index % ANSWER_THEMES.length];
                      const selected = selectedIndex === index;

                      return (
                        <button
                          key={`${option}_${index}`}
                          type="button"
                          disabled={selectedIndex !== null || status !== "PLAYING"}
                          onClick={() => submitAnswer(index)}
                          className={`group relative min-h-28 overflow-hidden rounded-2xl bg-gradient-to-br p-4 text-left transition hover:scale-[1.01] disabled:cursor-not-allowed disabled:opacity-70 ${theme.shell} ${
                            selected ? "ring-4 ring-white/70" : ""
                          }`}
                        >
                          <div className={`absolute right-3 top-3 flex h-7 w-7 items-center justify-center rounded-full text-xs font-black ${theme.accent}`}>
                            {index + 1}
                          </div>
                          <p className="pr-9 text-lg font-bold leading-snug">{option}</p>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {status === "REVEALING" && !isFinalReveal ? (
                <div className="animate-slide-up-fade rounded-3xl border border-indigo-300/45 bg-indigo-500/18 p-6 text-indigo-100">
                  <div className="mb-5 flex items-center justify-between gap-4">
                    <p className="text-sm font-semibold uppercase tracking-[0.16em]">Top 5</p>
                    <div className="flex items-center gap-2">
                      <div
                        className="relative h-11 w-11 rounded-full p-[3px]"
                        style={{
                          background: `conic-gradient(#22c55e ${revealProgress}%, rgba(148,163,184,0.22) ${revealProgress}% 100%)`,
                        }}
                      >
                        <div className="flex h-full w-full items-center justify-center rounded-full bg-slate-950/85 text-[10px] font-black text-emerald-300">
                          {revealSecondsLeft}s
                        </div>
                      </div>
                    </div>
                  </div>
                  {topFiveLeaderboard.length > 0 ? (
                    <ul className="space-y-2 text-sm">
                      {topFiveLeaderboard.map((row, index) => (
                        <li
                          key={`${row.nickname}_${index}`}
                          className="animate-slide-up-fade flex items-center justify-between rounded-lg bg-slate-950/40 px-3 py-2"
                          style={{ animationDelay: `${index * 80}ms` }}
                        >
                          <span className="flex items-center gap-2">
                            <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-white/15 text-base">
                              {TOP_STICKERS[index] ?? "🏅"}
                            </span>
                            <span>{index + 1}. {row.nickname}</span>
                          </span>
                          <span className="font-black">{row.score}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <div className="rounded-2xl border border-white/15 bg-slate-900/35 px-3 py-5 text-center">
                      <p className="text-sm text-slate-200">Leaderboard yangilanmoqda...</p>
                      <div className="mx-auto mt-3 h-2 w-40 overflow-hidden rounded-full bg-slate-800/80">
                        <div
                          className="h-full rounded-full bg-emerald-400 transition-[width] duration-75 ease-linear"
                          style={{ width: `${Math.max(10, revealProgress)}%` }}
                        />
                      </div>
                    </div>
                  )}
                </div>
              ) : null}

              {status === "REVEALING" && isFinalReveal ? (
                <div className="animate-slide-up-fade rounded-3xl border border-indigo-300/45 bg-indigo-500/18 p-6 text-center text-indigo-100">
                  <p className="text-sm font-semibold uppercase tracking-[0.16em]">Final natija tayyorlanmoqda</p>
                  <div className="mx-auto mt-3 h-2 w-44 overflow-hidden rounded-full bg-slate-800/80">
                    <div
                      className="h-full rounded-full bg-emerald-400 transition-[width] duration-75 ease-linear"
                      style={{ width: `${Math.max(10, revealProgress)}%` }}
                    />
                  </div>
                </div>
              ) : null}

              {status === "WAITING" ? (
                <div className="rounded-2xl border border-white/20 bg-white/10 px-4 py-3 text-center text-sm text-slate-200">
                  O&apos;qituvchi testni boshlashini kuting.
                </div>
              ) : null}

              {status === "ENDED" && finalTopTen.length > 0 ? (
                <div className="animate-slide-up-fade space-y-4 rounded-3xl border border-violet-300/50 bg-gradient-to-br from-violet-500/22 to-fuchsia-500/20 p-6 shadow-[0_18px_42px_rgba(168,85,247,0.3)]">
                  <div className="grid gap-3 sm:grid-cols-3">
                    <div className="rounded-2xl border border-white/15 bg-slate-950/35 p-3">
                      <p className="text-[11px] uppercase tracking-[0.14em] text-slate-300">Chempion</p>
                      <p className="mt-1 text-base font-black text-emerald-300">
                        {finalWinner ? `🏆 ${finalWinner.nickname}` : "-"}
                      </p>
                    </div>
                    <div className="rounded-2xl border border-white/15 bg-slate-950/35 p-3">
                      <p className="text-[11px] uppercase tracking-[0.14em] text-slate-300">Sizning o‘rningiz</p>
                      <p className="mt-1 text-base font-black text-amber-300">{myFinalRank ? `#${myFinalRank}` : "Top 10 dan tashqari"}</p>
                    </div>
                    <div className="rounded-2xl border border-white/15 bg-slate-950/35 p-3">
                      <p className="text-[11px] uppercase tracking-[0.14em] text-slate-300">Jami Top</p>
                      <p className="mt-1 text-base font-black text-sky-300">10</p>
                    </div>
                  </div>

                  <p className="text-center text-sm font-semibold uppercase tracking-[0.16em] text-violet-100">Final Natija - Top 10</p>
                  <ul className="space-y-2 text-sm">
                    {finalTopTen.map((row, index) => (
                      <li
                        key={`${row.nickname}_${index}`}
                        className="animate-slide-up-fade flex items-center justify-between rounded-lg bg-slate-950/40 px-3 py-2"
                        style={{ animationDelay: `${index * 70}ms` }}
                      >
                        <span className="flex items-center gap-2">
                          <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-white/15 text-base">
                            {index < 5 ? TOP_STICKERS[index] : "🏅"}
                          </span>
                          <span>{index + 1}. {row.nickname}</span>
                        </span>
                        <span className="font-black">{row.score}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
