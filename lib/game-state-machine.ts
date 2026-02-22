import type { QuizImport } from "@/lib/quiz-schema";

export type SessionState = "WAITING" | "PLAYING" | "REVEALING" | "ENDED";

export interface PlayerState {
  id: string;
  nickname: string;
  score: number;
}

export interface SubmittedAnswer {
  playerId: string;
  selectedIndex: number;
  submittedAt: number;
}

export interface SessionContext {
  pin: string;
  hostId: string;
  state: SessionState;
  quiz: QuizImport;
  currentQuestionIndex: number;
  players: PlayerState[];
  answersByQuestionId: Record<string, SubmittedAnswer[]>;
  startedAt: number | null;
  questionStartedAt: number | null;
  endedAt: number | null;
}

export interface StateMachineError {
  code:
    | "INVALID_STATE"
    | "DUPLICATE_PLAYER"
    | "PLAYER_NOT_FOUND"
    | "ALREADY_ANSWERED"
    | "JOIN_NOT_ALLOWED"
    | "NOTHING_TO_REVEAL"
    | "QUESTION_NOT_FOUND";
  message: string;
}

export type StateMachineResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: StateMachineError };

function fail<T>(error: StateMachineError): StateMachineResult<T> {
  return { ok: false, error };
}

function ok<T>(data: T): StateMachineResult<T> {
  return { ok: true, data };
}

function currentQuestion(session: SessionContext) {
  return session.quiz.questions[session.currentQuestionIndex];
}

function currentQuestionId(session: SessionContext): string {
  return `q_${session.currentQuestionIndex + 1}`;
}

export function calculateScoreIncrement(params: {
  correct: boolean;
  basePoints: number;
  submittedAt: number;
  questionStartedAt: number;
  timeLimit: number;
}): number {
  if (!params.correct) {
    return 0;
  }

  const elapsedSeconds = Math.max(0, (params.submittedAt - params.questionStartedAt) / 1000);
  const timeLeft = Math.max(0, params.timeLimit - elapsedSeconds);
  const speedBonus = Math.floor((timeLeft / params.timeLimit) * 500);

  return params.basePoints + speedBonus;
}

export function createSession(params: {
  pin: string;
  hostId: string;
  quiz: QuizImport;
  now?: number;
}): SessionContext {
  return {
    pin: params.pin,
    hostId: params.hostId,
    state: "WAITING",
    quiz: params.quiz,
    currentQuestionIndex: -1,
    players: [],
    answersByQuestionId: {},
    startedAt: null,
    questionStartedAt: null,
    endedAt: null,
  };
}

export function canJoin(session: SessionContext): boolean {
  return session.state === "WAITING";
}

export function canStart(session: SessionContext): boolean {
  return session.state === "WAITING";
}

export function canSubmitAnswer(session: SessionContext): boolean {
  return session.state === "PLAYING";
}

export function addPlayer(
  session: SessionContext,
  player: { id: string; nickname: string }
): StateMachineResult<SessionContext> {
  if (!canJoin(session)) {
    return fail({
      code: "JOIN_NOT_ALLOWED",
      message: "Players can only join while session is in WAITING state",
    });
  }

  const exists = session.players.some(
    (p) => p.id === player.id || p.nickname.toLowerCase() === player.nickname.toLowerCase()
  );

  if (exists) {
    return fail({ code: "DUPLICATE_PLAYER", message: "Player id or nickname already exists" });
  }

  return ok({
    ...session,
    players: [...session.players, { ...player, score: 0 }],
  });
}

export function startGame(session: SessionContext, now = Date.now()): StateMachineResult<SessionContext> {
  if (!canStart(session)) {
    return fail({
      code: "INVALID_STATE",
      message: "Game can only start from WAITING state",
    });
  }

  return ok({
    ...session,
    state: "PLAYING",
    startedAt: now,
    currentQuestionIndex: 0,
    questionStartedAt: now,
  });
}

export function submitAnswer(
  session: SessionContext,
  payload: { playerId: string; selectedIndex: number; now?: number }
): StateMachineResult<SessionContext> {
  if (!canSubmitAnswer(session)) {
    return fail({
      code: "INVALID_STATE",
      message: "Answers are accepted only while PLAYING",
    });
  }

  const playerExists = session.players.some((player) => player.id === payload.playerId);
  if (!playerExists) {
    return fail({ code: "PLAYER_NOT_FOUND", message: "Player is not part of this session" });
  }

  const question = currentQuestion(session);
  if (!question) {
    return fail({ code: "QUESTION_NOT_FOUND", message: "Current question does not exist" });
  }

  const questionId = currentQuestionId(session);
  const answers = session.answersByQuestionId[questionId] ?? [];

  const alreadyAnswered = answers.some((answer) => answer.playerId === payload.playerId);
  if (alreadyAnswered) {
    return fail({ code: "ALREADY_ANSWERED", message: "1 user = 1 answer" });
  }

  return ok({
    ...session,
    answersByQuestionId: {
      ...session.answersByQuestionId,
      [questionId]: [
        ...answers,
        {
          playerId: payload.playerId,
          selectedIndex: payload.selectedIndex,
          submittedAt: payload.now ?? Date.now(),
        },
      ],
    },
  });
}

export function revealQuestion(session: SessionContext): StateMachineResult<SessionContext> {
  if (session.state !== "PLAYING") {
    return fail({
      code: "NOTHING_TO_REVEAL",
      message: "Question reveal is possible only after PLAYING",
    });
  }

  const question = currentQuestion(session);
  if (!question || !question.timeLimit) {
    return fail({ code: "QUESTION_NOT_FOUND", message: "Current question does not exist" });
  }
  const timeLimit = question.timeLimit;

  const questionId = currentQuestionId(session);
  const questionAnswers = session.answersByQuestionId[questionId] ?? [];
  const startedAt = session.questionStartedAt ?? Date.now();
  const basePoints = question.points ?? 0;

  const scoreByPlayer = new Map<string, number>();
  questionAnswers.forEach((answer) => {
    const scoreDelta = calculateScoreIncrement({
      correct: answer.selectedIndex === question.correctIndex,
      basePoints,
      submittedAt: answer.submittedAt,
      questionStartedAt: startedAt,
      timeLimit,
    });

    if (scoreDelta <= 0) {
      return;
    }

    scoreByPlayer.set(answer.playerId, (scoreByPlayer.get(answer.playerId) ?? 0) + scoreDelta);
  });

  const nextPlayers = session.players.map((player) => ({
    ...player,
    score: player.score + (scoreByPlayer.get(player.id) ?? 0),
  }));

  return ok({
    ...session,
    state: "REVEALING",
    players: nextPlayers,
    questionStartedAt: null,
  });
}

export function moveToNextQuestionOrEnd(
  session: SessionContext,
  now = Date.now()
): StateMachineResult<SessionContext> {
  if (session.state !== "REVEALING") {
    return fail({
      code: "INVALID_STATE",
      message: "Next question transition is only valid in REVEALING state",
    });
  }

  const nextQuestionIndex = session.currentQuestionIndex + 1;
  const hasNextQuestion = nextQuestionIndex < session.quiz.questions.length;

  if (!hasNextQuestion) {
    return ok({
      ...session,
      state: "ENDED",
      questionStartedAt: null,
      endedAt: now,
    });
  }

  return ok({
    ...session,
    state: "PLAYING",
    currentQuestionIndex: nextQuestionIndex,
    questionStartedAt: now,
  });
}

export function forceEndGame(session: SessionContext, now = Date.now()): SessionContext {
  return {
    ...session,
    state: "ENDED",
    endedAt: now,
    questionStartedAt: null,
  };
}

export function getCurrentQuestionPayload(session: SessionContext): StateMachineResult<{
  questionId: string;
  question: string;
  options?: string[];
  timeLimit: number;
}> {
  if (session.state !== "PLAYING") {
    return fail({
      code: "INVALID_STATE",
      message: "Question payload can be built only in PLAYING state",
    });
  }

  const question = currentQuestion(session);
  if (!question || !question.timeLimit) {
    return fail({ code: "QUESTION_NOT_FOUND", message: "Current question is invalid" });
  }

  if (question.type === "multiple_choice") {
    return ok({
      questionId: currentQuestionId(session),
      question: question.question,
      options: question.options,
      timeLimit: question.timeLimit,
    });
  }

  return ok({
    questionId: currentQuestionId(session),
    question: question.question,
    timeLimit: question.timeLimit,
  });
}
