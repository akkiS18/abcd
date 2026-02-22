import { NextResponse } from "next/server";

import { extractAdminToken, validateAdminToken } from "@/lib/admin-auth";
import { QUIZ_IMPORT_JSON_SCHEMA, validateQuizImport } from "@/lib/quiz-schema";
import { createQuizRecord } from "@/lib/quiz-db";

export async function GET() {
  return NextResponse.json({
    schema: QUIZ_IMPORT_JSON_SCHEMA,
    supportedTypes: ["multiple_choice", "true_false"],
  });
}

export async function POST(request: Request) {
  const token = extractAdminToken(request);
  if (!token) {
    return NextResponse.json(
      {
        ok: false,
        errors: [{ path: "authorization", message: "Unauthorized" }],
      },
      { status: 401 }
    );
  }

  const auth = await validateAdminToken(token);
  if (!auth.ok) {
    return NextResponse.json(
      {
        ok: false,
        errors: [{ path: "authorization", message: "Unauthorized" }],
      },
      { status: 401 }
    );
  }

  let payload: unknown;

  try {
    payload = await request.json();
  } catch {
    return NextResponse.json(
      {
        ok: false,
        errors: [{ path: "body", message: "Invalid JSON body" }],
      },
      { status: 400 }
    );
  }

  // Accept both direct quiz JSON and wrapper `{ quiz: { ... } }`.
  const candidate =
    typeof payload === "object" &&
    payload !== null &&
    "quiz" in payload &&
    typeof (payload as { quiz?: unknown }).quiz === "object"
      ? (payload as { quiz: unknown }).quiz
      : payload;

  const result = validateQuizImport(candidate);

  if (!result.ok) {
    return NextResponse.json(
      {
        ok: false,
        errors: result.errors,
      },
      { status: 400 }
    );
  }

  let saved: { id: string };
  try {
    saved = await createQuizRecord(result.data);
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Database error while saving quiz";

    return NextResponse.json(
      {
        ok: false,
        errors: [
          {
            path: "database",
            message,
          },
        ],
      },
      { status: 500 }
    );
  }

  return NextResponse.json(
    {
      ok: true,
      quizId: saved.id,
      quiz: result.data,
      meta: {
        totalQuestions: result.data.questions.length,
        defaultTimeLimit: result.data.defaultTimeLimit ?? null,
      },
    },
    { status: 201 }
  );
}
