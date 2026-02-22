import { NextResponse } from "next/server";

import { extractAdminToken, validateAdminToken } from "@/lib/admin-auth";
import { deleteQuizRecord, listQuizSummaries } from "@/lib/quiz-db";

export async function GET(request: Request) {
  const token = extractAdminToken(request);
  if (!token) {
    return NextResponse.json(
      {
        ok: false,
        error: "Unauthorized",
        quizzes: [],
      },
      { status: 401 }
    );
  }

  const auth = await validateAdminToken(token);
  if (!auth.ok) {
    return NextResponse.json(
      {
        ok: false,
        error: "Unauthorized",
        quizzes: [],
      },
      { status: 401 }
    );
  }

  try {
    const quizzes = await listQuizSummaries();

    return NextResponse.json({
      ok: true,
      quizzes,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Database error while loading quizzes";

    return NextResponse.json(
      {
        ok: false,
        error: message,
        quizzes: [],
      },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request) {
  const token = extractAdminToken(request);
  if (!token) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const auth = await validateAdminToken(token);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const quizId = searchParams.get("quizId")?.trim();

  if (!quizId) {
    return NextResponse.json({ ok: false, error: "quizId is required" }, { status: 400 });
  }

  try {
    const result = await deleteQuizRecord(quizId);

    if (!result.ok && result.reason === "NOT_FOUND") {
      return NextResponse.json({ ok: false, error: "Quiz not found" }, { status: 404 });
    }

    if (!result.ok && result.reason === "ACTIVE_SESSION_EXISTS") {
      return NextResponse.json(
        { ok: false, error: "Active session exists for this quiz" },
        { status: 409 }
      );
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Database error while deleting quiz";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
