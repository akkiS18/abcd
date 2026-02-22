# DB Structure (MVP)

## Tables

- `quizzes`
  - `id`
  - `title`
  - `description`

- `questions`
  - `id`
  - `quiz_id`
  - `type`
  - `question`
  - `options` (jsonb)
  - `correct_index`
  - `time_limit`
  - `points`

- `sessions`
  - `id`
  - `pin`
  - `quiz_id`
  - `state`
  - `current_question_index`

- `players`
  - `id`
  - `session_id`
  - `nickname`
  - `score`

- `answers`
  - `id`
  - `player_id`
  - `question_id`
  - `selected_index`
  - `is_correct`
  - `response_time`

- `admin_tokens`
  - `id`
  - `token_hash` (sha256)
  - `label`
  - `created_at`
  - `last_used_at`
  - `expires_at`
  - `revoked_at`

## Rules in DB

- `sessions.pin` is unique (6 chars)
- `players` nickname is unique per session
- `answers` enforces 1 player = 1 answer per question via `unique (player_id, question_id)`
- enum constraints:
  - `question_type`: `multiple_choice | true_false`
  - `session_state`: `WAITING | PLAYING | REVEALING | ENDED`
