"use client";

import Image from "next/image";
import { ChangeEvent, FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";

import type {
  GameCountdownPayload,
  GamePausedPayload,
  GameResumedPayload,
  LeaderboardUpdatePayload,
  LobbyUpdatePayload,
  QuestionPushPayload,
  QuestionRevealPayload,
  SessionCreatedPayload,
} from "@/lib/socket-contract";

interface ValidationError {
  path: string;
  message: string;
}

interface ApiImportResponseSuccess {
  ok: true;
  quizId: string;
  meta: {
    totalQuestions: number;
  };
}

interface ApiImportResponseFail {
  ok: false;
  errors: ValidationError[];
}

interface QuizListItem {
  id: string;
  title: string;
  description: string;
  defaultTimeLimit: number | null;
  questionCount: number;
  createdAt: string;
}

interface SessionView {
  pin: string;
  status: "WAITING" | "COUNTDOWN" | "PLAYING" | "REVEALING" | "PAUSED" | "ENDED";
  players: { id: string; nickname: string }[];
  currentQuestion: QuestionPushPayload | null;
  revealedCorrectIndex: number | null;
  leaderboard: { nickname: string; score: number }[];
  final: { nickname: string; score: number }[];
  countdown: number | null;
  pausedPhase: "COUNTDOWN" | "QUESTION" | "REVEAL" | null;
  pausedAtSecond: number | null;
}

interface QuizViewItem extends QuizListItem {
  session: SessionView | null;
}

const SAMPLE_JSON = {
  title: "JavaScript Basics",
  description: "Intro quiz",
  defaultTimeLimit: 20,
  questions: [
    {
      type: "multiple_choice",
      question: "Which of these is NOT a JavaScript data type?",
      options: ["String", "Boolean", "Float", "Undefined"],
      correctIndex: 2,
      timeLimit: 15,
      points: 1000,
    },
    {
      type: "true_false",
      question: "JavaScript is single-threaded.",
      correctIndex: 0,
      timeLimit: 10,
      points: 800,
    },
  ],
};

function buildJoinLink(origin: string, pin: string): string {
  return `${origin}/join?pin=${pin}`;
}

function buildQrUrl(content: string): string {
  return `https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(content)}`;
}

function csvEscape(value: string | number): string {
  const text = String(value);
  if (/[",\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function downloadFinalCsv(params: {
  quizTitle: string;
  pin: string;
  rows: { nickname: string; score: number }[];
}) {
  if (typeof window === "undefined") {
    return;
  }

  const header = ["rank", "nickname", "score"];
  const body = params.rows.map((row, index) => [index + 1, row.nickname, row.score]);
  const lines = [header, ...body].map((cols) => cols.map(csvEscape).join(","));
  const csv = lines.join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);

  const safeTitle = params.quizTitle.replace(/[^a-z0-9_-]/gi, "_").toLowerCase();
  const fileName = `final-${safeTitle || "quiz"}-${params.pin}.csv`;

  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();

  URL.revokeObjectURL(url);
}

function emptySession(pin: string): SessionView {
  return {
    pin,
    status: "WAITING",
    players: [],
    currentQuestion: null,
    revealedCorrectIndex: null,
    leaderboard: [],
    final: [],
    countdown: null,
    pausedPhase: null,
    pausedAtSecond: null,
  };
}

function statusChipClass(status: SessionView["status"]): string {
  if (status === "PLAYING") {
    return "bg-emerald-100 text-emerald-800 border-emerald-200";
  }
  if (status === "COUNTDOWN") {
    return "bg-sky-100 text-sky-800 border-sky-200";
  }
  if (status === "PAUSED") {
    return "bg-amber-100 text-amber-800 border-amber-200";
  }
  if (status === "REVEALING") {
    return "bg-indigo-100 text-indigo-800 border-indigo-200";
  }
  if (status === "ENDED") {
    return "bg-zinc-200 text-zinc-800 border-zinc-300";
  }
  return "bg-slate-100 text-slate-800 border-slate-200";
}

export default function Home() {
  const [quizzes, setQuizzes] = useState<QuizViewItem[]>([]);
  const [adminTokenInput, setAdminTokenInput] = useState("");
  const [isAdminAuthenticated, setIsAdminAuthenticated] = useState(false);
  const [authMessage, setAuthMessage] = useState("");
  const [importText, setImportText] = useState("");
  const [errors, setErrors] = useState<ValidationError[]>([]);
  const [successMessage, setSuccessMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [socketConnected, setSocketConnected] = useState(false);
  const [activePin, setActivePin] = useState<string | null>(null);
  const [copiedQuizId, setCopiedQuizId] = useState<string | null>(null);

  const socketRef = useRef<Socket | null>(null);
  const pendingCreateQuizIdRef = useRef<string | null>(null);
  const activePinRef = useRef<string | null>(null);

  const origin = useMemo(() => (typeof window === "undefined" ? "" : window.location.origin), []);

  useEffect(() => {
    activePinRef.current = activePin;
  }, [activePin]);

  const refreshQuizzes = async () => {
    const response = await fetch("/api/quizzes");
    const data = (await response.json()) as { ok: boolean; quizzes: QuizListItem[] };
    if (!data.ok) {
      if (response.status === 401) {
        setIsAdminAuthenticated(false);
        setAuthMessage("Admin sessiya yopilgan. Qayta token kiriting.");
      }
      return;
    }

    setQuizzes((prev) => {
      const sessionByQuizId = new Map(prev.map((item) => [item.id, item.session]));
      return data.quizzes.map((quiz) => ({
        ...quiz,
        session: sessionByQuizId.get(quiz.id) ?? null,
      }));
    });
  };

  useEffect(() => {
    void fetch("/api/admin/session")
      .then((response) => response.json() as Promise<{ authenticated: boolean }>)
      .then((data) => {
        if (data.authenticated) {
          setIsAdminAuthenticated(true);
          setAuthMessage("Admin sessiya aktiv.");
        } else {
          setIsAdminAuthenticated(false);
        }
      })
      .catch(() => {
        setIsAdminAuthenticated(false);
      });
  }, []);

  useEffect(() => {
    if (!isAdminAuthenticated) {
      return;
    }

    void fetch("/api/quizzes")
      .then((response) =>
        response
          .json()
          .then((data: { ok: boolean; quizzes: QuizListItem[] }) => ({ response, data }))
      )
      .then(({ response, data }) => {
        if (!data.ok) {
          if (response.status === 401) {
            setIsAdminAuthenticated(false);
            setAuthMessage("Admin sessiya yopilgan. Qayta token kiriting.");
          }
          return;
        }

        setQuizzes((prev) => {
          const sessionByQuizId = new Map(prev.map((item) => [item.id, item.session]));
          return data.quizzes.map((quiz) => ({
            ...quiz,
            session: sessionByQuizId.get(quiz.id) ?? null,
          }));
        });
      });

    const socket = io({ withCredentials: true });
    socketRef.current = socket;

    socket.on("connect", () => setSocketConnected(true));
    socket.on("disconnect", () => setSocketConnected(false));

    socket.on("session:created", (payload: SessionCreatedPayload) => {
      const quizId = pendingCreateQuizIdRef.current;
      if (!quizId) {
        return;
      }

      setQuizzes((prev) =>
        prev.map((item) =>
          item.id === quizId
            ? {
                ...item,
                session: emptySession(payload.pin),
              }
            : item
        )
      );
      setActivePin(payload.pin);
      pendingCreateQuizIdRef.current = null;
    });

    socket.on("lobby:update", (payload: LobbyUpdatePayload) => {
      if (!activePinRef.current) {
        return;
      }

      setQuizzes((prev) =>
        prev.map((item) => {
          if (item.session?.pin !== activePinRef.current) {
            return item;
          }
          return {
            ...item,
            session: {
              ...item.session,
              players: payload.players,
            },
          };
        })
      );
    });

    socket.on("question:push", (payload: QuestionPushPayload) => {
      if (!activePinRef.current) {
        return;
      }

      setQuizzes((prev) =>
        prev.map((item) => {
          if (item.session?.pin !== activePinRef.current) {
            return item;
          }
          return {
            ...item,
            session: {
              ...item.session,
              status: "PLAYING",
              currentQuestion: payload,
              revealedCorrectIndex: null,
              countdown: null,
              pausedPhase: null,
              pausedAtSecond: null,
            },
          };
        })
      );
    });

    socket.on("game:countdown", (payload: GameCountdownPayload) => {
      if (!activePinRef.current) {
        return;
      }

      setQuizzes((prev) =>
        prev.map((item) => {
          if (item.session?.pin !== activePinRef.current) {
            return item;
          }
          return {
            ...item,
            session: {
              ...item.session,
              status: "COUNTDOWN",
              countdown: payload.secondsLeft,
              currentQuestion: null,
              revealedCorrectIndex: null,
            },
          };
        })
      );
    });

    socket.on("question:reveal", (payload: QuestionRevealPayload) => {
      if (!activePinRef.current) {
        return;
      }

      setQuizzes((prev) =>
        prev.map((item) => {
          if (item.session?.pin !== activePinRef.current) {
            return item;
          }
          return {
            ...item,
            session: {
              ...item.session,
              status: "REVEALING",
              currentQuestion: null,
              revealedCorrectIndex: payload.correctIndex,
            },
          };
        })
      );
    });

    socket.on("game:paused", (payload: GamePausedPayload) => {
      if (!activePinRef.current) {
        return;
      }

      setQuizzes((prev) =>
        prev.map((item) => {
          if (item.session?.pin !== activePinRef.current) {
            return item;
          }
          return {
            ...item,
            session: {
              ...item.session,
              status: "PAUSED",
              pausedPhase: payload.phase,
              pausedAtSecond: payload.secondsLeft,
            },
          };
        })
      );
    });

    socket.on("game:resumed", (payload: GameResumedPayload) => {
      if (!activePinRef.current) {
        return;
      }

      setQuizzes((prev) =>
        prev.map((item) => {
          if (item.session?.pin !== activePinRef.current) {
            return item;
          }
          return {
            ...item,
            session: {
              ...item.session,
              status: payload.phase === "REVEAL" ? "REVEALING" : payload.phase === "QUESTION" ? "PLAYING" : "COUNTDOWN",
              pausedPhase: null,
              pausedAtSecond: null,
            },
          };
        })
      );
    });

    socket.on("leaderboard:update", (payload: LeaderboardUpdatePayload) => {
      if (!activePinRef.current) {
        return;
      }

      setQuizzes((prev) =>
        prev.map((item) => {
          if (item.session?.pin !== activePinRef.current) {
            return item;
          }
          return {
            ...item,
            session: {
              ...item.session,
              leaderboard: payload.top,
            },
          };
        })
      );
    });

    socket.on("game:end", (payload: { final: { nickname: string; score: number }[] }) => {
      if (!activePinRef.current) {
        return;
      }

      setQuizzes((prev) =>
        prev.map((item) => {
          if (item.session?.pin !== activePinRef.current) {
            return item;
          }
          return {
            ...item,
            session: {
              ...item.session,
              status: "ENDED",
              final: payload.final,
              currentQuestion: null,
              countdown: null,
              pausedPhase: null,
              pausedAtSecond: null,
            },
          };
        })
      );
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [isAdminAuthenticated]);

  const resetStatus = () => {
    setErrors([]);
    setSuccessMessage("");
  };

  const onImportSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    resetStatus();

    if (!isAdminAuthenticated) {
      setErrors([{ path: "authorization", message: "Admin token kiriting" }]);
      return;
    }

    let parsed: unknown;

    try {
      parsed = JSON.parse(importText);
    } catch {
      setErrors([{ path: "importText", message: "JSON parse error" }]);
      return;
    }

    setLoading(true);
    const response = await fetch("/api/quizzes/import", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(parsed),
    });

    const result = (await response.json()) as ApiImportResponseSuccess | ApiImportResponseFail;

    if (!result.ok) {
      setErrors(result.errors);
      setLoading(false);
      return;
    }

    setSuccessMessage(`Import muvaffaqiyatli. Savollar soni: ${result.meta.totalQuestions}`);
    setLoading(false);
    await refreshQuizzes();
  };

  const onImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }

    const content = await file.text();
    setImportText(content);
  };

  const createSession = (quizId: string) => {
    if (!isAdminAuthenticated) {
      setErrors([{ path: "authorization", message: "Admin token kiriting" }]);
      return;
    }

    const socket = socketRef.current;
    if (!socket) {
      setErrors([{ path: "socket", message: "Socket ulanmagan" }]);
      return;
    }

    pendingCreateQuizIdRef.current = quizId;
    socket.emit("session:create", { quizId }, (ack: { ok: boolean; message?: string }) => {
      if (!ack?.ok) {
        setErrors([{ path: "session:create", message: ack?.message ?? "Session create failed" }]);
        pendingCreateQuizIdRef.current = null;
      }
    });
  };

  const startSession = (pin: string) => {
    if (!isAdminAuthenticated) {
      setErrors([{ path: "authorization", message: "Admin token kiriting" }]);
      return;
    }

    const socket = socketRef.current;
    if (!socket) {
      setErrors([{ path: "socket", message: "Socket ulanmagan" }]);
      return;
    }

    const confirmed = window.confirm("Testni boshlashni tasdiqlaysizmi?");
    if (!confirmed) {
      return;
    }

    setActivePin(pin);
    socket.emit("game:start", { pin }, (ack: { ok: boolean; message?: string }) => {
      if (!ack?.ok) {
        setErrors([{ path: "game:start", message: ack?.message ?? "Game start failed" }]);
      }
    });
  };

  const deleteQuiz = async (quizId: string, title: string, sessionPin: string | null) => {
    if (!isAdminAuthenticated) {
      setErrors([{ path: "authorization", message: "Admin token kiriting" }]);
      return;
    }

    resetStatus();

    const confirmed = window.confirm(`"${title}" testini o'chirishni tasdiqlaysizmi?`);
    if (!confirmed) {
      return;
    }

    const response = await fetch(`/api/quizzes?quizId=${encodeURIComponent(quizId)}`, {
      method: "DELETE",
    });

    const result = (await response.json()) as { ok: boolean; error?: string };
    if (!result.ok) {
      setErrors([{ path: "quiz:delete", message: result.error ?? "Quiz delete failed" }]);
      return;
    }

    setQuizzes((prev) => prev.filter((item) => item.id !== quizId));
    if (activePin && sessionPin === activePin) {
      setActivePin(null);
    }
    setSuccessMessage("Quiz o'chirildi.");
  };

  const copyJoinLink = async (quizId: string, pin: string) => {
    if (!origin) {
      return;
    }

    const link = buildJoinLink(origin, pin);
    await navigator.clipboard.writeText(link);
    setCopiedQuizId(quizId);
    setTimeout(() => setCopiedQuizId(null), 1500);
  };

  const pauseSession = (pin: string) => {
    const socket = socketRef.current;
    if (!socket) {
      setErrors([{ path: "socket", message: "Socket ulanmagan" }]);
      return;
    }

    socket.emit("game:pause", { pin }, (ack: { ok: boolean; message?: string }) => {
      if (!ack?.ok) {
        setErrors([{ path: "game:pause", message: ack?.message ?? "Pause failed" }]);
      }
    });
  };

  const resumeSession = (pin: string) => {
    const socket = socketRef.current;
    if (!socket) {
      setErrors([{ path: "socket", message: "Socket ulanmagan" }]);
      return;
    }

    socket.emit("game:resume", { pin }, (ack: { ok: boolean; message?: string }) => {
      if (!ack?.ok) {
        setErrors([{ path: "game:resume", message: ack?.message ?? "Resume failed" }]);
      }
    });
  };

  const onTokenSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    resetStatus();

    const normalized = adminTokenInput.trim();
    if (!normalized) {
      setAuthMessage("Token bo'sh bo'lmasligi kerak.");
      return;
    }

    const response = await fetch("/api/admin/session", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ token: normalized }),
    });

    const result = (await response.json()) as { ok: boolean; error?: string };
    if (!result.ok) {
      setIsAdminAuthenticated(false);
      setAuthMessage(result.error ?? "Token noto'g'ri.");
      return;
    }

    setIsAdminAuthenticated(true);
    setAdminTokenInput("");
    setAuthMessage("Token tasdiqlandi.");
    await refreshQuizzes();
  };

  const logoutAdmin = async () => {
    await fetch("/api/admin/session", { method: "DELETE" });
    setIsAdminAuthenticated(false);
    setAdminTokenInput("");
    setSocketConnected(false);
    setQuizzes([]);
    setErrors([]);
    setSuccessMessage("");
    setAuthMessage("Token tozalandi.");
  };

  return (
    <div className="relative min-h-screen overflow-x-hidden bg-[radial-gradient(circle_at_12%_8%,#dbeafe_0%,#eff6ff_26%,#f8fafc_52%,#f3f4f6_100%)] px-4 py-10 text-slate-900">
      <div className="pointer-events-none absolute left-0 top-0 h-72 w-72 rounded-full bg-cyan-200/35 blur-3xl" />
      <div className="pointer-events-none absolute bottom-0 right-0 h-72 w-72 rounded-full bg-sky-200/35 blur-3xl" />

      <main className="relative mx-auto flex w-full max-w-7xl flex-col gap-6">
        <header className="rounded-3xl border border-white/70 bg-white/80 p-6 shadow-[0_16px_48px_rgba(15,23,42,0.08)] backdrop-blur">
          <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">Admin Control</p>
              <h1 className="text-3xl font-semibold tracking-tight text-slate-900">Live Quiz Studio</h1>
              <p className="max-w-xl text-sm text-slate-600">Quiz import, session boshqaruv va live monitoring bir joyda.</p>
            </div>
            <div className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-semibold ${
              socketConnected ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-rose-200 bg-rose-50 text-rose-700"
            }`}>
              {socketConnected ? "Realtime online" : "Realtime offline"}
            </div>
          </div>

          <form onSubmit={onTokenSubmit} className="mt-5 grid gap-3 md:grid-cols-[1fr_auto_auto]">
            <input
              value={adminTokenInput}
              onChange={(e) => setAdminTokenInput(e.target.value)}
              placeholder="Admin token"
              className="h-11 rounded-xl border border-slate-200 bg-white px-4 text-sm outline-none transition focus:border-sky-300 focus:ring-4 focus:ring-sky-100"
            />
            <button
              type="submit"
              className="h-11 rounded-xl bg-slate-900 px-4 text-sm font-medium text-white transition hover:bg-slate-800"
            >
              Token Saqlash
            </button>
            <button
              type="button"
              onClick={logoutAdmin}
              className="h-11 rounded-xl border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
            >
              Chiqish
            </button>
          </form>

          {authMessage ? <p className="mt-3 text-sm text-slate-700">{authMessage}</p> : null}
          {!isAdminAuthenticated ? <p className="mt-2 text-sm text-amber-700">Admin token kiritilmaguncha boshqaruv yopiq.</p> : null}
        </header>

        <div className="grid gap-6 lg:grid-cols-[1.25fr_0.75fr]">
          <form
            onSubmit={onImportSubmit}
            className="rounded-3xl border border-white/70 bg-white/85 p-6 shadow-[0_12px_36px_rgba(15,23,42,0.06)] backdrop-blur"
          >
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-semibold tracking-tight text-slate-900">Quiz Import</h2>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setImportText(JSON.stringify(SAMPLE_JSON, null, 2))}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
                >
                  Namuna JSON
                </button>
                <label className="cursor-pointer rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-50">
                  JSON tanlash
                  <input type="file" accept=".json,application/json" onChange={onImportFile} className="hidden" />
                </label>
              </div>
            </div>

            <textarea
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder="JSON ni shu yerga qo‘ying"
              className="min-h-80 w-full rounded-2xl border border-slate-200 bg-slate-50/80 p-4 font-mono text-xs leading-6 text-slate-800 outline-none transition focus:border-sky-300 focus:ring-4 focus:ring-sky-100"
            />

            <button
              type="submit"
              disabled={loading || !isAdminAuthenticated}
              className="mt-4 h-11 rounded-xl bg-sky-600 px-5 text-sm font-semibold text-white transition hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {loading ? "Import bo'lmoqda..." : "JSON Import Qilish"}
            </button>
          </form>

          <section className="rounded-3xl border border-white/70 bg-white/85 p-6 shadow-[0_12px_36px_rgba(15,23,42,0.06)] backdrop-blur">
            <h2 className="text-lg font-semibold tracking-tight text-slate-900">Activity</h2>
            {successMessage ? <p className="mt-3 rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{successMessage}</p> : null}
            {errors.length > 0 ? (
              <ul className="mt-3 space-y-2">
                {errors.map((error) => (
                  <li key={`${error.path}_${error.message}`} className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">
                    {error.path}: {error.message}
                  </li>
                ))}
              </ul>
            ) : null}
            {successMessage === "" && errors.length === 0 ? (
              <p className="mt-3 text-sm text-slate-600">Import va session holatlari shu yerda ko‘rinadi.</p>
            ) : null}
          </section>
        </div>

        <section className="rounded-3xl border border-white/70 bg-white/90 p-6 shadow-[0_16px_42px_rgba(15,23,42,0.08)] backdrop-blur">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-xl font-semibold tracking-tight text-slate-900">Quiz Catalog</h2>
            <p className="text-sm text-slate-500">{quizzes.length} ta quiz</p>
          </div>

          {quizzes.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-8 text-center text-sm text-slate-600">
              Hozircha test yo&apos;q. Avval JSON import qiling.
            </div>
          ) : (
            <ul className="grid gap-4">
              {quizzes.map((item) => {
                const pin = item.session?.pin;
                const joinLink = pin && origin ? buildJoinLink(origin, pin) : null;
                const qrUrl = joinLink ? buildQrUrl(joinLink) : null;

                return (
                  <li
                    key={item.id}
                    className={`rounded-2xl border p-5 transition ${
                      activePin === item.session?.pin
                        ? "border-sky-300 bg-sky-50/50 shadow-[0_8px_24px_rgba(14,116,144,0.12)]"
                        : "border-slate-200 bg-white"
                    }`}
                  >
                    <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                      <div className="space-y-2">
                        <h3 className="text-lg font-semibold text-slate-900">{item.title}</h3>
                        <p className="text-sm text-slate-600">Savollar soni: {item.questionCount}</p>
                        {item.session ? (
                          <div className="flex flex-wrap items-center gap-2 text-sm">
                            <span className="rounded-lg bg-slate-900 px-2.5 py-1 font-semibold text-white">PIN: {item.session.pin}</span>
                            <span className={`rounded-lg border px-2.5 py-1 font-medium ${statusChipClass(item.session.status)}`}>
                              {item.session.status}
                            </span>
                            <span className="text-slate-600">Talabalar: {item.session.players.length}</span>
                          </div>
                        ) : (
                          <p className="text-sm text-slate-500">Session hali yaratilmagan.</p>
                        )}
                      </div>

                      <div className="grid gap-2 sm:grid-cols-2 lg:w-[420px]">
                        <button
                          type="button"
                          disabled={Boolean(item.session) || !isAdminAuthenticated}
                          onClick={() => createSession(item.id)}
                          className="h-10 rounded-xl border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          Session Yaratish
                        </button>
                        <button
                          type="button"
                          disabled={!item.session || item.session.status !== "WAITING" || !isAdminAuthenticated}
                          onClick={() => {
                            if (item.session) {
                              startSession(item.session.pin);
                            }
                          }}
                          className="h-10 rounded-xl bg-emerald-600 px-3 text-sm font-medium text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          Testni Boshlash
                        </button>
                        <button
                          type="button"
                          disabled={!item.session || !["PLAYING", "REVEALING"].includes(item.session.status)}
                          onClick={() => {
                            if (item.session) {
                              pauseSession(item.session.pin);
                            }
                          }}
                          className="h-10 rounded-xl border border-amber-300 bg-amber-50 px-3 text-sm font-medium text-amber-800 transition hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          Pause
                        </button>
                        <button
                          type="button"
                          disabled={!item.session || item.session.status !== "PAUSED"}
                          onClick={() => {
                            if (item.session) {
                              resumeSession(item.session.pin);
                            }
                          }}
                          className="h-10 rounded-xl bg-amber-600 px-3 text-sm font-medium text-white transition hover:bg-amber-500 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          Resume
                        </button>
                        <button
                          type="button"
                          disabled={!item.session}
                          onClick={() => {
                            if (item.session) {
                              setActivePin(item.session.pin);
                            }
                          }}
                          className="h-10 rounded-xl border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          Monitoring
                        </button>
                        <button
                          type="button"
                          disabled={!pin}
                          onClick={() => {
                            if (pin) {
                              void copyJoinLink(item.id, pin);
                            }
                          }}
                          className="h-10 rounded-xl border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          Link Nusxalash
                        </button>
                        <button
                          type="button"
                          disabled={Boolean(item.session && item.session.status !== "ENDED") || !isAdminAuthenticated}
                          onClick={() => {
                            void deleteQuiz(item.id, item.title, item.session?.pin ?? null);
                          }}
                          className="h-10 rounded-xl border border-rose-300 bg-rose-50 px-3 text-sm font-medium text-rose-800 transition hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-40 sm:col-span-2"
                        >
                          Testni O&apos;chirish
                        </button>
                      </div>
                    </div>

                    {item.session ? (
                      <div className="mt-5 grid gap-4 lg:grid-cols-[1.1fr_0.9fr]">
                        <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                          {item.session.status === "COUNTDOWN" && item.session.countdown !== null ? (
                            <p className="text-sm font-semibold text-sky-700">Boshlanishiga: {item.session.countdown}s</p>
                          ) : null}
                          {item.session.status === "PAUSED" ? (
                            <p className="text-sm font-semibold text-amber-700">
                              Pauza: {item.session.pausedAtSecond !== null ? `${item.session.pausedAtSecond}s` : "-"}
                            </p>
                          ) : null}
                          {joinLink ? (
                            <p className="mt-2 break-all text-sm text-slate-600">
                              Join link: <a className="font-medium text-sky-700 underline decoration-sky-300" href={joinLink}>{joinLink}</a>
                            </p>
                          ) : null}
                          {copiedQuizId === item.id ? <p className="mt-2 text-sm text-emerald-700">Link nusxalandi</p> : null}
                          {activePin === item.session.pin && item.session.currentQuestion ? (
                            <div className="mt-3 rounded-lg border border-sky-100 bg-white p-3">
                              <p className="text-xs font-semibold uppercase tracking-wide text-sky-600">Joriy savol</p>
                              <p className="mt-1 text-sm font-medium text-slate-800">{item.session.currentQuestion.question}</p>
                              <p className="mt-1 text-xs text-slate-500">Time limit: {item.session.currentQuestion.timeLimit}s</p>
                            </div>
                          ) : null}

                          {activePin === item.session.pin && item.session.status === "ENDED" ? (
                            <div className="mt-3 rounded-lg border border-emerald-100 bg-emerald-50 p-3">
                              <p className="text-sm font-semibold text-emerald-800">Final natija tayyor</p>
                              <button
                                type="button"
                                className="mt-2 h-9 rounded-lg bg-slate-900 px-3 text-xs font-semibold text-white transition hover:bg-slate-800"
                                onClick={() =>
                                  downloadFinalCsv({
                                    quizTitle: item.title,
                                    pin: item.session!.pin,
                                    rows: item.session!.final,
                                  })
                                }
                              >
                                CSV Export
                              </button>
                            </div>
                          ) : null}
                        </div>

                        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-1">
                          <div className="rounded-xl border border-slate-200 bg-white p-4">
                            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Leaderboard</p>
                            {activePin === item.session.pin && item.session.leaderboard.length > 0 ? (
                              <ul className="space-y-1.5 text-sm text-slate-700">
                                {item.session.leaderboard.map((row, index) => (
                                  <li key={`${row.nickname}_${index}`} className="flex items-center justify-between rounded-md bg-slate-50 px-2 py-1.5">
                                    <span>{index + 1}. {row.nickname}</span>
                                    <span className="font-semibold">{row.score}</span>
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              <p className="text-sm text-slate-500">Leaderboard hali bo&apos;sh.</p>
                            )}
                          </div>

                          <div className="rounded-xl border border-slate-200 bg-white p-4">
                            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">QR</p>
                            {qrUrl ? (
                              <Image
                                src={qrUrl}
                                alt={`QR for pin ${item.session.pin}`}
                                width={120}
                                height={120}
                                unoptimized
                                className="h-32 w-32 rounded-lg border border-slate-200"
                              />
                            ) : (
                              <p className="text-sm text-slate-500">QR session yaratilganda chiqadi.</p>
                            )}
                          </div>
                        </div>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}
