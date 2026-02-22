import test from "node:test";
import assert from "node:assert/strict";

import {
  calculateScoreIncrement,
  createSession,
  moveToNextQuestionOrEnd,
  revealQuestion,
  startGame,
  submitAnswer,
} from "@/lib/game-state-machine";
import type { QuizImport } from "@/lib/quiz-schema";

const quizFixture: QuizImport = {
  title: "Fixture Quiz",
  defaultTimeLimit: 10,
  questions: [
    {
      type: "multiple_choice",
      question: "2 + 2 ?",
      options: ["3", "4", "5", "6"],
      correctIndex: 1,
      timeLimit: 10,
      points: 1000,
    },
    {
      type: "true_false",
      question: "Sky is blue",
      correctIndex: 0,
      timeLimit: 10,
      points: 1000,
    },
  ],
};

test("score increment returns 0 for wrong answer", () => {
  const delta = calculateScoreIncrement({
    correct: false,
    basePoints: 1000,
    submittedAt: 5_000,
    questionStartedAt: 0,
    timeLimit: 10,
  });
  assert.equal(delta, 0);
});

test("score increment gives base + bonus for fast correct answer", () => {
  const delta = calculateScoreIncrement({
    correct: true,
    basePoints: 1000,
    submittedAt: 2_000,
    questionStartedAt: 0,
    timeLimit: 10,
  });

  assert.equal(delta, 1400);
});

test("full flow WAITING -> PLAYING -> REVEALING -> PLAYING -> ENDED", () => {
  const created = createSession({
    pin: "123456",
    hostId: "host-1",
    quiz: quizFixture,
    now: 0,
  });

  const withPlayers = {
    ...created,
    players: [
      { id: "p1", nickname: "Ali", score: 0 },
      { id: "p2", nickname: "Vali", score: 0 },
    ],
  };

  const started = startGame(withPlayers, 0);
  assert.equal(started.ok, true);
  if (!started.ok) return;
  assert.equal(started.data.state, "PLAYING");
  assert.equal(started.data.currentQuestionIndex, 0);

  const p1Answer = submitAnswer(started.data, { playerId: "p1", selectedIndex: 1, now: 1_000 });
  assert.equal(p1Answer.ok, true);
  if (!p1Answer.ok) return;

  const p2Answer = submitAnswer(p1Answer.data, { playerId: "p2", selectedIndex: 0, now: 2_000 });
  assert.equal(p2Answer.ok, true);
  if (!p2Answer.ok) return;

  const revealed = revealQuestion(p2Answer.data);
  assert.equal(revealed.ok, true);
  if (!revealed.ok) return;
  assert.equal(revealed.data.state, "REVEALING");

  const nextQuestion = moveToNextQuestionOrEnd(revealed.data, 12_000);
  assert.equal(nextQuestion.ok, true);
  if (!nextQuestion.ok) return;
  assert.equal(nextQuestion.data.state, "PLAYING");
  assert.equal(nextQuestion.data.currentQuestionIndex, 1);

  const endReveal = revealQuestion(nextQuestion.data);
  assert.equal(endReveal.ok, true);
  if (!endReveal.ok) return;

  const ended = moveToNextQuestionOrEnd(endReveal.data, 22_000);
  assert.equal(ended.ok, true);
  if (!ended.ok) return;
  assert.equal(ended.data.state, "ENDED");
  assert.equal(ended.data.currentQuestionIndex, 1);
});
