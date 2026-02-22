import { createServer } from "node:http";

import { Prisma, SessionState } from "@prisma/client";
import next from "next";
import { Server as SocketIOServer } from "socket.io";

import { ADMIN_SESSION_COOKIE, validateAdminToken } from "./lib/admin-auth";
import {
  addPlayer,
  createSession,
  forceEndGame,
  getCurrentQuestionPayload,
  moveToNextQuestionOrEnd,
  revealQuestion,
  startGame,
  submitAnswer,
  type SessionContext,
} from "./lib/game-state-machine";
import {
  createAnswerRecord,
  createPlayerRecord,
  createSessionRecord,
  deletePlayerRecord,
  findQuizById,
  updateSessionRecord,
  upsertScores,
} from "./lib/quiz-db";
import type { LeaderboardEntry } from "./lib/socket-contract";
import { configureRedisAdapter } from "./lib/realtime-scale";

interface RuntimeSession {
  dbSessionId: string;
  dbQuestionIds: string[];
  context: SessionContext;
  hostAdminTokenId: string;
  hostDisconnectedAt: number | null;
  hostDisconnectTimer: NodeJS.Timeout | null;
  questionTimer: NodeJS.Timeout | null;
  revealTimer: NodeJS.Timeout | null;
  countdownTimer: NodeJS.Timeout | null;
  phase: "COUNTDOWN" | "QUESTION" | "REVEAL" | null;
  phaseEndsAt: number | null;
  paused: {
    phase: "COUNTDOWN" | "QUESTION" | "REVEAL";
    remainingMs: number;
  } | null;
}

const sessions = new Map<string, RuntimeSession>();
const REVEAL_DURATION_MS = 5000;
const HOST_RECONNECT_GRACE_MS = Number(process.env.HOST_RECONNECT_GRACE_MS ?? 30_000);
const RATE_LIMITS = {
  JOIN_WINDOW_MS: 5000,
  JOIN_MAX: 5,
  ANSWER_WINDOW_MS: 2000,
  ANSWER_MAX: 8,
  ADMIN_WINDOW_MS: 2000,
  ADMIN_MAX: 10,
} as const;
const socketRateWindow = new Map<string, number[]>();

function allowedOrigins(): string[] {
  const raw = process.env.SOCKET_ALLOWED_ORIGINS?.trim();
  if (!raw) {
    return [];
  }

  return raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function rateLimitKey(socketId: string, eventKey: string) {
  return `${socketId}:${eventKey}`;
}

function isRateLimited(socketId: string, eventKey: string, max: number, windowMs: number): boolean {
  const key = rateLimitKey(socketId, eventKey);
  const now = Date.now();
  const current = socketRateWindow.get(key) ?? [];
  const filtered = current.filter((timestamp) => now - timestamp < windowMs);

  if (filtered.length >= max) {
    socketRateWindow.set(key, filtered);
    return true;
  }

  filtered.push(now);
  socketRateWindow.set(key, filtered);
  return false;
}

function buildLeaderboard(context: SessionContext, limit = 10): LeaderboardEntry[] {
  return [...context.players]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((player) => ({
      nickname: player.nickname,
      score: player.score,
    }));
}

function clearTimers(runtime: RuntimeSession) {
  if (runtime.countdownTimer) {
    clearTimeout(runtime.countdownTimer);
    runtime.countdownTimer = null;
  }

  if (runtime.questionTimer) {
    clearTimeout(runtime.questionTimer);
    runtime.questionTimer = null;
  }

  if (runtime.revealTimer) {
    clearTimeout(runtime.revealTimer);
    runtime.revealTimer = null;
  }

  runtime.phase = null;
  runtime.phaseEndsAt = null;
}

function clearHostDisconnectTimer(runtime: RuntimeSession) {
  if (runtime.hostDisconnectTimer) {
    clearTimeout(runtime.hostDisconnectTimer);
    runtime.hostDisconnectTimer = null;
  }
  runtime.hostDisconnectedAt = null;
}

async function endRuntimeSession(io: SocketIOServer, pin: string, runtime: RuntimeSession) {
  runtime.context = forceEndGame(runtime.context);
  clearTimers(runtime);
  clearHostDisconnectTimer(runtime);
  runtime.paused = null;

  await updateSessionRecord({
    sessionId: runtime.dbSessionId,
    state: SessionState.ENDED,
    currentQuestionIndex: runtime.context.currentQuestionIndex,
    endedAt: new Date(),
  });

  io.to(pin).emit("game:end", {
    final: buildLeaderboard(runtime.context, 10),
  });

  sessions.delete(pin);
}

function scheduleCountdownStep(io: SocketIOServer, pin: string, secondsLeft: number) {
  const runtime = sessions.get(pin);
  if (!runtime) {
    return;
  }

  io.to(pin).emit("game:countdown", { secondsLeft });
  runtime.phase = "COUNTDOWN";
  runtime.phaseEndsAt = Date.now() + 1000;

  if (secondsLeft <= 1) {
    runtime.countdownTimer = setTimeout(() => {
      void beginGameAfterCountdown(io, pin);
    }, 1000);
    return;
  }

  runtime.countdownTimer = setTimeout(() => {
    scheduleCountdownStep(io, pin, secondsLeft - 1);
  }, 1000);
}

async function beginGameAfterCountdown(io: SocketIOServer, pin: string) {
  const runtime = sessions.get(pin);
  if (!runtime) {
    return;
  }

  const startResult = startGame(runtime.context);
  if (!startResult.ok) {
    return;
  }

  runtime.context = startResult.data;
  runtime.phase = null;
  runtime.phaseEndsAt = null;

  await updateSessionRecord({
    sessionId: runtime.dbSessionId,
    state: SessionState.PLAYING,
    currentQuestionIndex: runtime.context.currentQuestionIndex,
    startedAt: new Date(),
  });

  await pushCurrentQuestion(io, pin);
}

function emitLobby(io: SocketIOServer, pin: string) {
  const runtime = sessions.get(pin);
  if (!runtime) {
    return;
  }

  io.to(pin).emit("lobby:update", {
    players: runtime.context.players.map((player) => ({
      id: player.id,
      nickname: player.nickname,
    })),
  });
}

async function pushCurrentQuestion(io: SocketIOServer, pin: string) {
  const runtime = sessions.get(pin);
  if (!runtime) {
    return;
  }

  const payload = getCurrentQuestionPayload(runtime.context);
  if (!payload.ok) {
    return;
  }

  io.to(pin).emit("question:push", payload.data);

  clearTimers(runtime);
  runtime.phase = "QUESTION";
  runtime.phaseEndsAt = Date.now() + payload.data.timeLimit * 1000;
  runtime.questionTimer = setTimeout(() => {
    void revealCurrentQuestion(io, pin);
  }, payload.data.timeLimit * 1000);
}

async function revealCurrentQuestion(io: SocketIOServer, pin: string) {
  const runtime = sessions.get(pin);
  if (!runtime) {
    return;
  }

  const current = runtime.context.quiz.questions[runtime.context.currentQuestionIndex];
  if (!current) {
    return;
  }

  const revealResult = revealQuestion(runtime.context);
  if (!revealResult.ok) {
    return;
  }

  runtime.context = revealResult.data;

  await updateSessionRecord({
    sessionId: runtime.dbSessionId,
    state: SessionState.REVEALING,
    currentQuestionIndex: runtime.context.currentQuestionIndex,
  });

  await upsertScores({
    sessionId: runtime.dbSessionId,
    players: runtime.context.players.map((player) => ({
      id: player.id,
      score: player.score,
    })),
  });

  io.to(pin).emit("question:reveal", {
    correctIndex: current.correctIndex,
    isFinalReveal: runtime.context.currentQuestionIndex >= runtime.context.quiz.questions.length - 1,
  });

  io.to(pin).emit("leaderboard:update", {
    top: buildLeaderboard(runtime.context, 10),
  });

  runtime.phase = "REVEAL";
  runtime.phaseEndsAt = Date.now() + REVEAL_DURATION_MS;
  runtime.revealTimer = setTimeout(() => {
    void (async () => {
      const nextResult = moveToNextQuestionOrEnd(runtime.context);
      if (!nextResult.ok) {
        return;
      }

      runtime.context = nextResult.data;

      if (runtime.context.state === "ENDED") {
        clearTimers(runtime);
        runtime.paused = null;
        await updateSessionRecord({
          sessionId: runtime.dbSessionId,
          state: SessionState.ENDED,
          currentQuestionIndex: runtime.context.currentQuestionIndex,
          endedAt: new Date(),
        });
        io.to(pin).emit("game:end", {
          final: buildLeaderboard(runtime.context, 10),
        });
        return;
      }

      await updateSessionRecord({
        sessionId: runtime.dbSessionId,
        state: SessionState.PLAYING,
        currentQuestionIndex: runtime.context.currentQuestionIndex,
      });

      await pushCurrentQuestion(io, pin);
    })();
  }, REVEAL_DURATION_MS);
}

function generatePin(): string {
  let pin = "";

  do {
    pin = String(Math.floor(100000 + Math.random() * 900000));
  } while (sessions.has(pin));

  return pin;
}

function removePlayer(context: SessionContext, playerId: string): SessionContext {
  const nextAnswersByQuestion = Object.fromEntries(
    Object.entries(context.answersByQuestionId).map(([questionId, answers]) => [
      questionId,
      answers.filter((answer) => answer.playerId !== playerId),
    ])
  );

  return {
    ...context,
    players: context.players.filter((player) => player.id !== playerId),
    answersByQuestionId: nextAnswersByQuestion,
  };
}

async function createDbSessionWithRetry(quizId: string) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const pin = generatePin();

    try {
      const session = await createSessionRecord({ pin, quizId });
      return { pin, sessionId: session.id };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        continue;
      }

      throw error;
    }
  }

  throw new Error("Unable to allocate unique PIN");
}

function extractSocketToken(socket: { handshake: { auth?: unknown; headers: Record<string, unknown> } }): string | null {
  const authValue = socket.handshake.auth;
  if (authValue && typeof authValue === "object" && "token" in authValue) {
    const token = (authValue as { token?: unknown }).token;
    if (typeof token === "string" && token.trim().length > 0) {
      return token.trim();
    }
  }

  const headerValue = socket.handshake.headers.authorization;
  if (typeof headerValue === "string") {
    const [scheme, token] = headerValue.split(" ");
    if (scheme?.toLowerCase() === "bearer" && token?.trim()) {
      return token.trim();
    }
  }

  const cookieHeader = socket.handshake.headers.cookie;
  if (typeof cookieHeader === "string" && cookieHeader.length > 0) {
    const chunks = cookieHeader.split(";").map((item) => item.trim());
    const match = chunks.find((item) => item.startsWith(`${ADMIN_SESSION_COOKIE}=`));
    if (match) {
      const raw = match.slice(ADMIN_SESSION_COOKIE.length + 1).trim();
      if (raw.length > 0) {
        return decodeURIComponent(raw);
      }
    }
  }

  return null;
}

function bootstrapRealtime(io: SocketIOServer) {
  io.use(async (socket, next) => {
    const token = extractSocketToken({
      handshake: {
        auth: socket.handshake.auth,
        headers: socket.handshake.headers as Record<string, unknown>,
      },
    });

    if (!token) {
      socket.data.isAdmin = false;
      next();
      return;
    }

    const auth = await validateAdminToken(token);
    if (!auth.ok) {
      socket.data.isAdmin = false;
      next();
      return;
    }

    socket.data.isAdmin = true;
    socket.data.adminTokenId = auth.tokenId;
    next();
  });

  io.on("connection", (socket) => {
    if (socket.data.isAdmin) {
      const adminTokenId = String(socket.data.adminTokenId ?? "");
      if (adminTokenId) {
        for (const [pin, runtime] of sessions.entries()) {
          if (runtime.hostAdminTokenId !== adminTokenId) {
            continue;
          }
          if (runtime.hostDisconnectedAt === null) {
            continue;
          }

          runtime.context = { ...runtime.context, hostId: socket.id };
          clearHostDisconnectTimer(runtime);
          socket.join(pin);
          socket.data.pin = pin;
          socket.data.role = "host";
        }
      }
    }

    socket.on(
      "session:create",
      async (payload: { quizId?: string }, callback?: (response: unknown) => void) => {
        if (!socket.data.isAdmin) {
          callback?.({ ok: false, message: "Unauthorized" });
          return;
        }

        if (isRateLimited(socket.id, "session:create", RATE_LIMITS.ADMIN_MAX, RATE_LIMITS.ADMIN_WINDOW_MS)) {
          callback?.({ ok: false, message: "Too many requests. Try again shortly." });
          return;
        }

      if (!payload?.quizId) {
          callback?.({ ok: false, message: "quizId is required" });
          return;
        }

        const quiz = await findQuizById(payload.quizId);
        if (!quiz) {
          callback?.({ ok: false, message: "Quiz not found" });
          return;
        }

        const created = await createDbSessionWithRetry(quiz.id);

        const context = createSession({
          pin: created.pin,
          hostId: socket.id,
          quiz: quiz.quiz,
        });

        sessions.set(created.pin, {
          context,
          dbSessionId: created.sessionId,
          dbQuestionIds: quiz.questionIds,
          hostAdminTokenId: String(socket.data.adminTokenId ?? ""),
          hostDisconnectedAt: null,
          hostDisconnectTimer: null,
          countdownTimer: null,
          questionTimer: null,
          revealTimer: null,
          phase: null,
          phaseEndsAt: null,
          paused: null,
        });

        socket.join(created.pin);
        socket.data.pin = created.pin;
        socket.data.role = "host";

        socket.emit("session:created", { pin: created.pin });
        emitLobby(io, created.pin);
        callback?.({ ok: true, pin: created.pin });
      }
    );

    socket.on(
      "player:join",
      async (
        payload: { pin?: string; nickname?: string },
        callback?: (response: {
          ok: boolean;
          message?: string;
          title?: string;
          status?: string;
          players?: { id: string; nickname: string }[];
        }) => void
      ) => {
        const pin = payload?.pin?.trim();
        const nickname = payload?.nickname?.trim();

        if (isRateLimited(socket.id, "player:join", RATE_LIMITS.JOIN_MAX, RATE_LIMITS.JOIN_WINDOW_MS)) {
          callback?.({ ok: false, message: "Juda ko'p urinish. Birozdan keyin qayta urinib ko'ring." });
          return;
        }

        if (!pin || !nickname) {
          callback?.({ ok: false, message: "pin and nickname are required" });
          return;
        }

        const runtime = sessions.get(pin);
        if (!runtime) {
          callback?.({ ok: false, message: "Session not found" });
          return;
        }

        let playerRecord: { id: string };
        try {
          playerRecord = await createPlayerRecord({
            sessionId: runtime.dbSessionId,
            nickname,
          });
        } catch (error) {
          if (
            error instanceof Prisma.PrismaClientKnownRequestError &&
            error.code === "P2002"
          ) {
            callback?.({ ok: false, message: "Bu nickname allaqachon mavjud" });
            return;
          }

          callback?.({ ok: false, message: "Player create failed" });
          return;
        }

        const addResult = addPlayer(runtime.context, {
          id: playerRecord.id,
          nickname,
        });

        if (!addResult.ok) {
          await deletePlayerRecord(playerRecord.id);
          callback?.({ ok: false, message: addResult.error.message });
          return;
        }

        runtime.context = addResult.data;
        socket.join(pin);
        socket.data.pin = pin;
        socket.data.role = "player";
        socket.data.playerId = playerRecord.id;

        emitLobby(io, pin);
        callback?.({
          ok: true,
          title: runtime.context.quiz.title,
          status: runtime.context.state,
          players: runtime.context.players.map((player) => ({ id: player.id, nickname: player.nickname })),
        });
      }
    );

    socket.on("game:start", async (payload: { pin?: string }, callback?: (response: unknown) => void) => {
      if (!socket.data.isAdmin) {
        callback?.({ ok: false, message: "Unauthorized" });
        return;
      }

      if (isRateLimited(socket.id, "game:start", RATE_LIMITS.ADMIN_MAX, RATE_LIMITS.ADMIN_WINDOW_MS)) {
        callback?.({ ok: false, message: "Too many requests. Try again shortly." });
        return;
      }

      const pin = payload?.pin?.trim();
      if (!pin) {
        callback?.({ ok: false, message: "pin is required" });
        return;
      }

      const runtime = sessions.get(pin);
      if (!runtime) {
        callback?.({ ok: false, message: "Session not found" });
        return;
      }

      if (runtime.hostAdminTokenId !== String(socket.data.adminTokenId ?? "")) {
        callback?.({ ok: false, message: "Only host can start this session" });
        return;
      }

      runtime.context = { ...runtime.context, hostId: socket.id };

      if (runtime.context.state !== "WAITING") {
        callback?.({ ok: false, message: "Session already started" });
        return;
      }

      if (runtime.phase === "COUNTDOWN") {
        callback?.({ ok: false, message: "Countdown already running" });
        return;
      }

      runtime.paused = null;
      clearTimers(runtime);
      scheduleCountdownStep(io, pin, 3);
      callback?.({ ok: true });
    });

    socket.on("game:pause", async (payload: { pin?: string }, callback?: (response: unknown) => void) => {
      if (!socket.data.isAdmin) {
        callback?.({ ok: false, message: "Unauthorized" });
        return;
      }

      if (isRateLimited(socket.id, "game:pause", RATE_LIMITS.ADMIN_MAX, RATE_LIMITS.ADMIN_WINDOW_MS)) {
        callback?.({ ok: false, message: "Too many requests. Try again shortly." });
        return;
      }

      const pin = payload?.pin?.trim();
      if (!pin) {
        callback?.({ ok: false, message: "pin is required" });
        return;
      }

      const runtime = sessions.get(pin);
      if (!runtime) {
        callback?.({ ok: false, message: "Session not found" });
        return;
      }

      if (runtime.hostAdminTokenId !== String(socket.data.adminTokenId ?? "")) {
        callback?.({ ok: false, message: "Only host can pause this session" });
        return;
      }

      runtime.context = { ...runtime.context, hostId: socket.id };

      if (!runtime.phase || runtime.paused) {
        callback?.({ ok: false, message: "Session is not pausable now" });
        return;
      }

      if (runtime.phase === "COUNTDOWN") {
        callback?.({ ok: false, message: "Pause is available after first question starts" });
        return;
      }

      const remainingMs = Math.max(0, (runtime.phaseEndsAt ?? Date.now()) - Date.now());
      runtime.paused = {
        phase: runtime.phase,
        remainingMs,
      };
      clearTimers(runtime);

      io.to(pin).emit("game:paused", {
        phase: runtime.paused.phase,
        secondsLeft: Math.ceil(remainingMs / 1000),
      });
      callback?.({ ok: true });
    });

    socket.on("game:resume", async (payload: { pin?: string }, callback?: (response: unknown) => void) => {
      if (!socket.data.isAdmin) {
        callback?.({ ok: false, message: "Unauthorized" });
        return;
      }

      if (isRateLimited(socket.id, "game:resume", RATE_LIMITS.ADMIN_MAX, RATE_LIMITS.ADMIN_WINDOW_MS)) {
        callback?.({ ok: false, message: "Too many requests. Try again shortly." });
        return;
      }

      const pin = payload?.pin?.trim();
      if (!pin) {
        callback?.({ ok: false, message: "pin is required" });
        return;
      }

      const runtime = sessions.get(pin);
      if (!runtime) {
        callback?.({ ok: false, message: "Session not found" });
        return;
      }

      if (runtime.hostAdminTokenId !== String(socket.data.adminTokenId ?? "")) {
        callback?.({ ok: false, message: "Only host can resume this session" });
        return;
      }

      runtime.context = { ...runtime.context, hostId: socket.id };

      if (!runtime.paused) {
        callback?.({ ok: false, message: "Session is not paused" });
        return;
      }

      const { phase, remainingMs } = runtime.paused;
      runtime.paused = null;
      runtime.phase = phase;
      runtime.phaseEndsAt = Date.now() + remainingMs;

      if (phase === "COUNTDOWN") {
        runtime.countdownTimer = setTimeout(() => {
          void beginGameAfterCountdown(io, pin);
        }, remainingMs);
      } else if (phase === "QUESTION") {
        const currentQuestion = runtime.context.quiz.questions[runtime.context.currentQuestionIndex];
        const questionTimeLimitMs = (currentQuestion?.timeLimit ?? 0) * 1000;
        const elapsedBeforePause = Math.max(0, questionTimeLimitMs - remainingMs);
        runtime.context = {
          ...runtime.context,
          questionStartedAt: Date.now() - elapsedBeforePause,
        };

        runtime.questionTimer = setTimeout(() => {
          void revealCurrentQuestion(io, pin);
        }, remainingMs);
      } else {
        runtime.revealTimer = setTimeout(() => {
          void (async () => {
            const nextResult = moveToNextQuestionOrEnd(runtime.context);
            if (!nextResult.ok) {
              return;
            }

            runtime.context = nextResult.data;

            if (runtime.context.state === "ENDED") {
              clearTimers(runtime);
              await updateSessionRecord({
                sessionId: runtime.dbSessionId,
                state: SessionState.ENDED,
                currentQuestionIndex: runtime.context.currentQuestionIndex,
                endedAt: new Date(),
              });
              io.to(pin).emit("game:end", {
                final: buildLeaderboard(runtime.context, 10),
              });
              return;
            }

            await updateSessionRecord({
              sessionId: runtime.dbSessionId,
              state: SessionState.PLAYING,
              currentQuestionIndex: runtime.context.currentQuestionIndex,
            });
            await pushCurrentQuestion(io, pin);
          })();
        }, remainingMs);
      }

      io.to(pin).emit("game:resumed", { phase });
      callback?.({ ok: true });
    });

    socket.on(
      "answer:submit",
      async (
        payload: { pin?: string; questionId?: string; selectedIndex?: number },
        callback?: (response: { ok: boolean; message?: string }) => void
      ) => {
        const pin = payload?.pin?.trim();
        if (!pin) {
          callback?.({ ok: false, message: "pin is required" });
          return;
        }

        if (isRateLimited(socket.id, "answer:submit", RATE_LIMITS.ANSWER_MAX, RATE_LIMITS.ANSWER_WINDOW_MS)) {
          callback?.({ ok: false, message: "Juda tez yuborilmoqda. Birozdan keyin urinib ko'ring." });
          return;
        }

        const runtime = sessions.get(pin);
        if (!runtime) {
          callback?.({ ok: false, message: "Session not found" });
          return;
        }

        const playerId = socket.data.playerId as string | undefined;
        if (!playerId) {
          callback?.({ ok: false, message: "Player session not found" });
          return;
        }

        const currentQuestion = getCurrentQuestionPayload(runtime.context);
        if (!currentQuestion.ok) {
          callback?.({ ok: false, message: currentQuestion.error.message });
          return;
        }

        if (payload.questionId !== currentQuestion.data.questionId) {
          callback?.({ ok: false, message: "Question is no longer active" });
          return;
        }

        const selectedIndex = payload.selectedIndex;
        if (typeof selectedIndex !== "number" || !Number.isInteger(selectedIndex)) {
          callback?.({ ok: false, message: "selectedIndex must be integer" });
          return;
        }

        if (runtime.paused) {
          callback?.({ ok: false, message: "Session paused" });
          return;
        }

        const submitResult = submitAnswer(runtime.context, {
          playerId,
          selectedIndex,
          now: Date.now(),
        });

        if (!submitResult.ok) {
          callback?.({ ok: false, message: submitResult.error.message });
          return;
        }

        runtime.context = submitResult.data;

        const questionIndex = runtime.context.currentQuestionIndex;
        const dbQuestionId = runtime.dbQuestionIds[questionIndex];
        const runtimeQuestion = runtime.context.quiz.questions[questionIndex];

        if (!dbQuestionId || !runtimeQuestion) {
          callback?.({ ok: false, message: "Question mapping failed" });
          return;
        }

        const questionId = currentQuestion.data.questionId;
        const answer = runtime.context.answersByQuestionId[questionId]?.find(
          (item) => item.playerId === playerId
        );

        const responseTime = answer
          ? Math.max(0, answer.submittedAt - (runtime.context.questionStartedAt ?? answer.submittedAt))
          : 0;

        try {
          await createAnswerRecord({
            playerId,
            questionId: dbQuestionId,
            selectedIndex,
            isCorrect: selectedIndex === runtimeQuestion.correctIndex,
            responseTime,
          });
        } catch (error) {
          if (
            error instanceof Prisma.PrismaClientKnownRequestError &&
            error.code === "P2002"
          ) {
            callback?.({ ok: false, message: "1 user = 1 answer" });
            return;
          }
          callback?.({ ok: false, message: "Answer save failed" });
          return;
        }

        callback?.({ ok: true });
      }
    );

    socket.on("disconnect", () => {
      void (async () => {
        for (const key of socketRateWindow.keys()) {
          if (key.startsWith(`${socket.id}:`)) {
            socketRateWindow.delete(key);
          }
        }

        const pin = socket.data.pin as string | undefined;

        if (pin) {
          const runtime = sessions.get(pin);
          if (runtime) {
            if (runtime.context.hostId === socket.id) {
              clearHostDisconnectTimer(runtime);
              runtime.hostDisconnectedAt = Date.now();
              runtime.hostDisconnectTimer = setTimeout(() => {
                void (async () => {
                  const stale = sessions.get(pin);
                  if (!stale) {
                    return;
                  }

                  if (stale.context.hostId !== socket.id && stale.hostDisconnectedAt === null) {
                    return;
                  }

                  await endRuntimeSession(io, pin, stale);
                })();
              }, HOST_RECONNECT_GRACE_MS);
              return;
            }

            const playerId = socket.data.playerId as string | undefined;
            if (playerId) {
              runtime.context = removePlayer(runtime.context, playerId);
              emitLobby(io, pin);
              await deletePlayerRecord(playerId);
            }
          }
        }
      })();
    });
  });
}

const dev = process.env.NODE_ENV !== "production";
const hostname = "0.0.0.0";
const port = Number(process.env.PORT ?? 3000);

const app = next({ dev, hostname, port });
const handle = app.getRequestHandler();

app
  .prepare()
  .then(async () => {
    const httpServer = createServer((req, res) => {
      handle(req, res);
    });

    const io = new SocketIOServer(httpServer, {
      ...(allowedOrigins().length > 0
        ? {
            cors: {
              origin: allowedOrigins(),
            },
          }
        : dev
          ? {
              cors: {
                origin: "*",
              },
            }
          : {}),
    });

    const redisSetup = await configureRedisAdapter(io);
    console.log(`[realtime] ${redisSetup.message}`);

    bootstrapRealtime(io);

    httpServer.listen(port, hostname, () => {
      console.log(`> Ready on http://${hostname}:${port}`);
    });
  })
  .catch((error) => {
    console.error("Server startup failed", error);
    process.exit(1);
  });
