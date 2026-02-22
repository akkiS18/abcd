import { Prisma, QuestionType, SessionState } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import type { QuizImport } from "@/lib/quiz-schema";

export interface QuizSummary {
  id: string;
  title: string;
  description: string;
  defaultTimeLimit: number | null;
  questionCount: number;
  createdAt: string;
}

export interface QuizWithQuestions {
  id: string;
  quiz: QuizImport;
  questionIds: string[];
}

function toQuestionType(type: "multiple_choice" | "true_false"): QuestionType {
  return type === "multiple_choice" ? QuestionType.multiple_choice : QuestionType.true_false;
}

function fromQuestionType(type: QuestionType): "multiple_choice" | "true_false" {
  return type === QuestionType.multiple_choice ? "multiple_choice" : "true_false";
}

function toJsonOptions(
  options: string[] | undefined
): Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput | undefined {
  return options ? options : undefined;
}

function fromJsonOptions(options: Prisma.JsonValue | null): string[] | undefined {
  if (!options) {
    return undefined;
  }

  if (!Array.isArray(options)) {
    return undefined;
  }

  const values = options.filter((item): item is string => typeof item === "string");
  return values.length > 0 ? values : undefined;
}

export async function createQuizRecord(quiz: QuizImport): Promise<{ id: string }> {
  const created = await prisma.quiz.create({
    data: {
      title: quiz.title,
      description: quiz.description,
      defaultTimeLimit: quiz.defaultTimeLimit ?? null,
      questions: {
        create: quiz.questions.map((question, index) => ({
          type: toQuestionType(question.type),
          question: question.question,
          options: toJsonOptions(question.type === "multiple_choice" ? question.options : undefined),
          correctIndex: question.correctIndex,
          timeLimit: question.timeLimit ?? quiz.defaultTimeLimit ?? 20,
          points: question.points ?? 1000,
          orderIndex: index,
        })),
      },
    },
    select: {
      id: true,
    },
  });

  return { id: created.id };
}

export async function listQuizSummaries(): Promise<QuizSummary[]> {
  const quizzes = await prisma.quiz.findMany({
    orderBy: { createdAt: "desc" },
    include: {
      questions: {
        select: {
          id: true,
          timeLimit: true,
        },
      },
    },
  });

  return quizzes.map((quiz) => {
    return {
      id: quiz.id,
      title: quiz.title,
      description: quiz.description ?? "",
      defaultTimeLimit: quiz.defaultTimeLimit ?? null,
      questionCount: quiz.questions.length,
      createdAt: quiz.createdAt.toISOString(),
    };
  });
}

export async function findQuizById(quizId: string): Promise<QuizWithQuestions | null> {
  const record = await prisma.quiz.findUnique({
    where: { id: quizId },
    include: {
      questions: {
        orderBy: { orderIndex: "asc" },
      },
    },
  });

  if (!record) {
    return null;
  }

  const questionIds = record.questions.map((question) => question.id);

  const quiz: QuizImport = {
    title: record.title,
    ...(record.description ? { description: record.description } : {}),
    ...(record.defaultTimeLimit ? { defaultTimeLimit: record.defaultTimeLimit } : {}),
    questions: record.questions.map((question) => {
      const base = {
        type: fromQuestionType(question.type),
        question: question.question,
        correctIndex: question.correctIndex,
        timeLimit: question.timeLimit,
        points: question.points,
      };

      if (question.type === QuestionType.multiple_choice) {
        return {
          ...base,
          type: "multiple_choice" as const,
          options: fromJsonOptions(question.options) ?? ["Option A", "Option B"],
        };
      }

      return {
        ...base,
        type: "true_false" as const,
        correctIndex: base.correctIndex as 0 | 1,
      };
    }),
  };

  return {
    id: record.id,
    quiz,
    questionIds,
  };
}

export async function createSessionRecord(params: {
  pin: string;
  quizId: string;
}): Promise<{ id: string }> {
  const created = await prisma.session.create({
    data: {
      pin: params.pin,
      quizId: params.quizId,
      state: SessionState.WAITING,
      currentQuestionIndex: -1,
    },
    select: {
      id: true,
    },
  });

  return { id: created.id };
}

export async function updateSessionRecord(params: {
  sessionId: string;
  state: SessionState;
  currentQuestionIndex?: number;
  startedAt?: Date | null;
  endedAt?: Date | null;
}): Promise<void> {
  await prisma.session.update({
    where: { id: params.sessionId },
    data: {
      state: params.state,
      ...(typeof params.currentQuestionIndex === "number"
        ? { currentQuestionIndex: params.currentQuestionIndex }
        : {}),
      ...(params.startedAt !== undefined ? { startedAt: params.startedAt } : {}),
      ...(params.endedAt !== undefined ? { endedAt: params.endedAt } : {}),
    },
  });
}

export async function createPlayerRecord(params: {
  sessionId: string;
  nickname: string;
}): Promise<{ id: string }> {
  const created = await prisma.player.create({
    data: {
      sessionId: params.sessionId,
      nickname: params.nickname,
    },
    select: {
      id: true,
    },
  });

  return created;
}

export async function deletePlayerRecord(playerId: string): Promise<void> {
  await prisma.player.delete({ where: { id: playerId } }).catch(() => undefined);
}

export async function upsertScores(params: {
  sessionId: string;
  players: { id: string; score: number }[];
}): Promise<void> {
  await prisma.$transaction(
    params.players.map((player) =>
      prisma.player.updateMany({
        where: {
          id: player.id,
          sessionId: params.sessionId,
        },
        data: { score: player.score },
      })
    )
  );
}

export async function createAnswerRecord(params: {
  playerId: string;
  questionId: string;
  selectedIndex: number;
  isCorrect: boolean;
  responseTime: number;
}): Promise<void> {
  await prisma.answer.create({
    data: {
      playerId: params.playerId,
      questionId: params.questionId,
      selectedIndex: params.selectedIndex,
      isCorrect: params.isCorrect,
      responseTime: params.responseTime,
    },
  });
}

export async function deleteQuizRecord(quizId: string): Promise<{
  ok: boolean;
  reason?: "NOT_FOUND" | "ACTIVE_SESSION_EXISTS";
}> {
  const quiz = await prisma.quiz.findUnique({
    where: { id: quizId },
    select: { id: true },
  });

  if (!quiz) {
    return { ok: false, reason: "NOT_FOUND" };
  }

  const activeSessionCount = await prisma.session.count({
    where: {
      quizId,
      state: {
        in: [SessionState.WAITING, SessionState.PLAYING, SessionState.REVEALING],
      },
    },
  });

  if (activeSessionCount > 0) {
    return { ok: false, reason: "ACTIVE_SESSION_EXISTS" };
  }

  await prisma.$transaction([
    prisma.session.deleteMany({ where: { quizId } }),
    prisma.quiz.delete({ where: { id: quizId } }),
  ]);

  return { ok: true };
}
