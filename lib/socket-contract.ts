export const CLIENT_TO_SERVER_EVENTS = {
  SESSION_CREATE: "session:create",
  PLAYER_JOIN: "player:join",
  GAME_START: "game:start",
  GAME_PAUSE: "game:pause",
  GAME_RESUME: "game:resume",
  ANSWER_SUBMIT: "answer:submit",
} as const;

export const SERVER_TO_CLIENT_EVENTS = {
  SESSION_CREATED: "session:created",
  LOBBY_UPDATE: "lobby:update",
  QUESTION_PUSH: "question:push",
  QUESTION_REVEAL: "question:reveal",
  GAME_COUNTDOWN: "game:countdown",
  GAME_PAUSED: "game:paused",
  GAME_RESUMED: "game:resumed",
  LEADERBOARD_UPDATE: "leaderboard:update",
  GAME_END: "game:end",
} as const;

export interface SessionCreatePayload {
  quizId: string;
}

export interface PlayerJoinPayload {
  pin: string;
  nickname: string;
}

export interface GameStartPayload {
  pin: string;
}

export interface AnswerSubmitPayload {
  pin: string;
  questionId: string;
  selectedIndex: number;
}

export interface GamePausePayload {
  pin: string;
}

export interface GameResumePayload {
  pin: string;
}

export interface SessionCreatedPayload {
  pin: string;
}

export interface LobbyPlayer {
  id: string;
  nickname: string;
}

export interface LobbyUpdatePayload {
  players: LobbyPlayer[];
}

export interface QuestionPushPayload {
  questionId: string;
  question: string;
  options?: string[];
  timeLimit: number;
}

export interface QuestionRevealPayload {
  correctIndex: number;
  isFinalReveal: boolean;
}

export interface GameCountdownPayload {
  secondsLeft: number;
}

export interface GamePausedPayload {
  phase: "COUNTDOWN" | "QUESTION" | "REVEAL";
  secondsLeft: number;
}

export interface GameResumedPayload {
  phase: "COUNTDOWN" | "QUESTION" | "REVEAL";
}

export interface LeaderboardEntry {
  nickname: string;
  score: number;
}

export interface LeaderboardUpdatePayload {
  top: LeaderboardEntry[];
}

export interface GameEndPayload {
  final: LeaderboardEntry[];
}

export interface ClientToServerEventMap {
  "session:create": (payload: SessionCreatePayload) => void;
  "player:join": (payload: PlayerJoinPayload) => void;
  "game:start": (payload: GameStartPayload) => void;
  "game:pause": (payload: GamePausePayload) => void;
  "game:resume": (payload: GameResumePayload) => void;
  "answer:submit": (payload: AnswerSubmitPayload) => void;
}

export interface ServerToClientEventMap {
  "session:created": (payload: SessionCreatedPayload) => void;
  "lobby:update": (payload: LobbyUpdatePayload) => void;
  "question:push": (payload: QuestionPushPayload) => void;
  "question:reveal": (payload: QuestionRevealPayload) => void;
  "game:countdown": (payload: GameCountdownPayload) => void;
  "game:paused": (payload: GamePausedPayload) => void;
  "game:resumed": (payload: GameResumedPayload) => void;
  "leaderboard:update": (payload: LeaderboardUpdatePayload) => void;
  "game:end": (payload: GameEndPayload) => void;
}
