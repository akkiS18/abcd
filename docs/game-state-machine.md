# Game State Machine (MVP)

## State flow

`WAITING -> PLAYING -> REVEALING -> PLAYING (next question) -> ENDED`

## Rules

### WAITING
- Player join: allowed
- Host start: allowed

### PLAYING
- Question is broadcast to players
- Timer is controlled by server
- 1 user = 1 answer

## Scoring

If answer is correct:

`score += basePoints + floor((timeLeft / timeLimit) * 500)`

- `basePoints = question.points`
- Faster answer gives higher bonus

### REVEALING
- Answers are no longer accepted
- Correct answer is revealed
- Leaderboard is updated

### ENDED
- Join is not allowed
- Final leaderboard is returned
