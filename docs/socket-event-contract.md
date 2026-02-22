# Socket Event Contract (MVP)

## Client -> Server

### `session:create`
```json
{
  "quizId": "string"
}
```

### `player:join`
```json
{
  "pin": "string",
  "nickname": "string"
}
```

### `game:start`
```json
{
  "pin": "string"
}
```

### `game:pause`
```json
{
  "pin": "string"
}
```

### `game:resume`
```json
{
  "pin": "string"
}
```

### `answer:submit`
```json
{
  "pin": "string",
  "questionId": "string",
  "selectedIndex": 0
}
```

## Server -> Client

### `session:created`
```json
{
  "pin": "string"
}
```

### `lobby:update`
```json
{
  "players": [
    {
      "id": "string",
      "nickname": "string"
    }
  ]
}
```

### `question:push`
```json
{
  "questionId": "string",
  "question": "string",
  "options": ["string"],
  "timeLimit": 20
}
```

### `question:reveal`
```json
{
  "correctIndex": 0,
  "isFinalReveal": false
}
```

### `game:countdown`
```json
{
  "secondsLeft": 3
}
```

### `game:paused`
```json
{
  "phase": "QUESTION"
}
```

### `game:resumed`
```json
{
  "phase": "QUESTION"
}
```

### `leaderboard:update`
```json
{
  "top": [
    {
      "nickname": "string",
      "score": 1200
    }
  ]
}
```

### `game:end`
```json
{
  "final": [
    {
      "nickname": "string",
      "score": 2400
    }
  ]
}
```
