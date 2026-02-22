export type QuizQuestionType = "multiple_choice" | "true_false";

export interface QuizBaseQuestion {
  type: QuizQuestionType;
  question: string;
  timeLimit?: number;
  points?: number;
}

export interface MultipleChoiceQuestion extends QuizBaseQuestion {
  type: "multiple_choice";
  options: string[];
  correctIndex: number;
}

export interface TrueFalseQuestion extends QuizBaseQuestion {
  type: "true_false";
  // 0 => True, 1 => False
  correctIndex: 0 | 1;
}

export type QuizQuestion = MultipleChoiceQuestion | TrueFalseQuestion;

export interface QuizImport {
  title: string;
  description?: string;
  defaultTimeLimit?: number;
  questions: QuizQuestion[];
}

export interface QuizValidationError {
  path: string;
  message: string;
}

export type QuizValidationResult =
  | { ok: true; data: QuizImport }
  | { ok: false; errors: QuizValidationError[] };

export const QUIZ_IMPORT_JSON_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "QuizImport",
  type: "object",
  additionalProperties: false,
  required: ["title", "questions"],
  properties: {
    title: { type: "string", minLength: 1 },
    description: { type: "string", minLength: 1 },
    defaultTimeLimit: { type: "integer", minimum: 1 },
    questions: {
      type: "array",
      minItems: 2,
      items: {
        oneOf: [
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "question", "options", "correctIndex"],
            properties: {
              type: { const: "multiple_choice" },
              question: { type: "string", minLength: 1 },
              options: {
                type: "array",
                minItems: 2,
                items: { type: "string", minLength: 1 },
              },
              correctIndex: { type: "integer", minimum: 0 },
              timeLimit: { type: "integer", minimum: 1 },
              points: { type: "integer", minimum: 1 },
            },
          },
          {
            type: "object",
            additionalProperties: false,
            required: ["type", "question", "correctIndex"],
            properties: {
              type: { const: "true_false" },
              question: { type: "string", minLength: 1 },
              correctIndex: { type: "integer", enum: [0, 1] },
              timeLimit: { type: "integer", minimum: 1 },
              points: { type: "integer", minimum: 1 },
            },
          },
        ],
      },
    },
  },
} as const;

const MIN_QUESTION_COUNT = 2;
const MIN_MCQ_OPTION_COUNT = 2;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function toNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeBaseQuestion(
  raw: Record<string, unknown>,
  path: string,
  defaultTimeLimit: number | undefined,
  errors: QuizValidationError[]
): Pick<QuizBaseQuestion, "question" | "timeLimit" | "points"> | null {
  const question = toNonEmptyString(raw.question);
  if (!question) {
    errors.push({ path: `${path}.question`, message: "question must be a non-empty string" });
  }

  const hasQuestionTime = Object.prototype.hasOwnProperty.call(raw, "timeLimit");
  let timeLimit: number | undefined;

  if (hasQuestionTime) {
    if (!isPositiveInt(raw.timeLimit)) {
      errors.push({ path: `${path}.timeLimit`, message: "timeLimit must be a positive integer" });
    } else {
      timeLimit = raw.timeLimit;
    }
  } else {
    timeLimit = defaultTimeLimit;
    if (timeLimit === undefined) {
      errors.push({
        path: `${path}.timeLimit`,
        message: "timeLimit is required when defaultTimeLimit is not set",
      });
    }
  }

  let points: number | undefined;
  if (Object.prototype.hasOwnProperty.call(raw, "points")) {
    if (!isPositiveInt(raw.points)) {
      errors.push({ path: `${path}.points`, message: "points must be a positive integer" });
    } else {
      points = raw.points;
    }
  }

  if (!question) {
    return null;
  }

  return { question, timeLimit, points };
}

export function validateQuizImport(input: unknown): QuizValidationResult {
  const errors: QuizValidationError[] = [];

  if (!isRecord(input)) {
    return {
      ok: false,
      errors: [{ path: "root", message: "Quiz payload must be a JSON object" }],
    };
  }

  const title = toNonEmptyString(input.title);
  if (!title) {
    errors.push({ path: "title", message: "title must be a non-empty string" });
  }

  let description: string | undefined;
  if (Object.prototype.hasOwnProperty.call(input, "description")) {
    const normalized = toNonEmptyString(input.description);
    if (!normalized) {
      errors.push({ path: "description", message: "description must be a non-empty string when provided" });
    } else {
      description = normalized;
    }
  }

  let defaultTimeLimit: number | undefined;
  if (Object.prototype.hasOwnProperty.call(input, "defaultTimeLimit")) {
    if (!isPositiveInt(input.defaultTimeLimit)) {
      errors.push({ path: "defaultTimeLimit", message: "defaultTimeLimit must be a positive integer" });
    } else {
      defaultTimeLimit = input.defaultTimeLimit;
    }
  }

  if (!Array.isArray(input.questions)) {
    errors.push({ path: "questions", message: "questions must be an array" });
  }

  const normalizedQuestions: QuizQuestion[] = [];

  if (Array.isArray(input.questions)) {
    if (input.questions.length < MIN_QUESTION_COUNT) {
      errors.push({
        path: "questions",
        message: `questions must contain at least ${MIN_QUESTION_COUNT} items`,
      });
    }

    input.questions.forEach((questionRaw, index) => {
      const path = `questions[${index}]`;

      if (!isRecord(questionRaw)) {
        errors.push({ path, message: "question must be an object" });
        return;
      }

      const type = questionRaw.type;
      if (type !== "multiple_choice" && type !== "true_false") {
        errors.push({
          path: `${path}.type`,
          message: "type must be either 'multiple_choice' or 'true_false'",
        });
        return;
      }

      const base = normalizeBaseQuestion(questionRaw, path, defaultTimeLimit, errors);
      if (!base) {
        return;
      }

      if (type === "multiple_choice") {
        if (!Array.isArray(questionRaw.options)) {
          errors.push({ path: `${path}.options`, message: "options must be an array" });
          return;
        }

        if (questionRaw.options.length < MIN_MCQ_OPTION_COUNT) {
          errors.push({
            path: `${path}.options`,
            message: `options must contain at least ${MIN_MCQ_OPTION_COUNT} items`,
          });
          return;
        }

        const options: string[] = [];
        questionRaw.options.forEach((optionRaw, optionIndex) => {
          const option = toNonEmptyString(optionRaw);
          if (!option) {
            errors.push({
              path: `${path}.options[${optionIndex}]`,
              message: "option must be a non-empty string",
            });
            return;
          }
          options.push(option);
        });

        if (!Number.isInteger(questionRaw.correctIndex)) {
          errors.push({
            path: `${path}.correctIndex`,
            message: "correctIndex must be an integer",
          });
          return;
        }

        const correctIndex = questionRaw.correctIndex as number;
        if (correctIndex < 0 || correctIndex >= questionRaw.options.length) {
          errors.push({
            path: `${path}.correctIndex`,
            message: "correctIndex must match an index inside options",
          });
          return;
        }

        if (options.length === questionRaw.options.length) {
          normalizedQuestions.push({
            type,
            question: base.question,
            options,
            correctIndex,
            timeLimit: base.timeLimit,
            points: base.points,
          });
        }

        return;
      }

      if (questionRaw.correctIndex !== 0 && questionRaw.correctIndex !== 1) {
        errors.push({
          path: `${path}.correctIndex`,
          message: "true_false correctIndex must be 0 (True) or 1 (False)",
        });
        return;
      }

      normalizedQuestions.push({
        type,
        question: base.question,
        correctIndex: questionRaw.correctIndex,
        timeLimit: base.timeLimit,
        points: base.points,
      });
    });
  }

  if (errors.length > 0 || !title) {
    return { ok: false, errors };
  }

  const quiz: QuizImport = {
    title,
    questions: normalizedQuestions,
    ...(description ? { description } : {}),
    ...(defaultTimeLimit ? { defaultTimeLimit } : {}),
  };

  return { ok: true, data: quiz };
}

export function assertQuizImport(input: unknown): QuizImport {
  const result = validateQuizImport(input);

  if (!result.ok) {
    const message = result.errors
      .map((error) => `${error.path}: ${error.message}`)
      .join("; ");

    throw new Error(`Invalid quiz payload: ${message}`);
  }

  return result.data;
}
