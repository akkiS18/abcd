-- Minimal MVP schema for quiz game backend (PostgreSQL)

create type question_type as enum ('multiple_choice', 'true_false');
create type session_state as enum ('WAITING', 'PLAYING', 'REVEALING', 'ENDED');

create table quizzes (
  id uuid primary key,
  title text not null,
  description text,
  created_at timestamptz not null default now()
);

create table questions (
  id uuid primary key,
  quiz_id uuid not null references quizzes(id) on delete cascade,
  type question_type not null,
  question text not null,
  options jsonb,
  correct_index int not null check (correct_index >= 0),
  time_limit int not null check (time_limit > 0),
  points int not null check (points > 0),
  order_index int not null check (order_index >= 0),
  created_at timestamptz not null default now(),
  unique (quiz_id, order_index)
);

create table sessions (
  id uuid primary key,
  pin char(6) not null unique,
  quiz_id uuid not null references quizzes(id),
  state session_state not null default 'WAITING',
  current_question_index int not null default -1,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  ended_at timestamptz
);

create table players (
  id uuid primary key,
  session_id uuid not null references sessions(id) on delete cascade,
  nickname text not null,
  score int not null default 0 check (score >= 0),
  joined_at timestamptz not null default now(),
  unique (session_id, nickname)
);

create table answers (
  id uuid primary key,
  player_id uuid not null references players(id) on delete cascade,
  question_id uuid not null references questions(id) on delete cascade,
  selected_index int not null check (selected_index >= 0),
  is_correct boolean not null,
  response_time int not null check (response_time >= 0),
  created_at timestamptz not null default now(),
  unique (player_id, question_id)
);

create table admin_tokens (
  id uuid primary key,
  token_hash text not null unique,
  label text,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  expires_at timestamptz,
  revoked_at timestamptz
);

create index idx_questions_quiz_id on questions(quiz_id);
create index idx_sessions_pin on sessions(pin);
create index idx_sessions_quiz_id on sessions(quiz_id);
create index idx_players_session_id on players(session_id);
create index idx_answers_player_id on answers(player_id);
create index idx_answers_question_id on answers(question_id);
create index idx_admin_tokens_expires_at on admin_tokens(expires_at);
