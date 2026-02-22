This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

## Environment

Required:

- `DATABASE_URL`

Optional:

- `PORT` (default `3000`)
- `SOCKET_ALLOWED_ORIGINS` (comma separated, recommended for production)
  - Example: `https://quiz.example.com,https://admin.example.com`
- `HOST_RECONNECT_GRACE_MS` (default `30000`)
  - Host uzilib qolsa shu muddat ichida qayta ulana oladi.
- `REDIS_URL` (optional, multi-instance realtime uchun)
  - Masalan: `redis://127.0.0.1:6379`

## Admin token (MVP auth)

Generate a new admin token and save it into DB:

```bash
npm run admin:token -- --label "teacher-1"
```

Optional expiry:

```bash
npm run admin:token -- --label "teacher-1" --expires-days 30
```

Use the printed token in the admin page input (`/`).
Token brauzerda `httpOnly` cookie sifatida saqlanadi (JavaScript orqali o'qilmaydi).

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Production Notes

- This project uses a custom Node server (`server.ts`) with Socket.IO.
- Deploy as a persistent Node process (VM/VPS, Railway, Fly, Render, etc.).
- If you use Vercel for frontend, run Socket server separately and route clients there.
- Multi-instance realtime uchun:
  - `REDIS_URL` ni yoqing (Socket.IO Redis adapter ishlaydi).
  - Load balancerda sticky session tavsiya etiladi.
  - Redis paketlari o'rnatilgan bo'lishi kerak: `redis`, `@socket.io/redis-adapter`.
- Admin auth flow:
  - `POST /api/admin/session` -> login + `httpOnly` cookie set
  - `GET /api/admin/session` -> cookie session check
  - `DELETE /api/admin/session` -> logout + cookie clear
- AWS deploy qo'llanma: `docs/deploy-aws.md`

### Healthcheck

- `GET /api/health`

### Stress Test (50+ talabalar)

1. Admin paneldan session yarating va `PIN` oling.
2. Quyidagini ishga tushiring:

```bash
npm run stress:join -- --pin=123456 --clients=50 --url=http://localhost:3000
```

Qo'shimcha flaglar:

- `--hold-ms=15000` (ulanishdan keyin qancha ushlab turish)
- `--submit-on-question=true` (savol kelsa random javob yuborish)
- `--prefix=stress_user_` (nickname prefiksi)
- `--transport=websocket|polling|both` (default: `websocket`)

Eslatma:

- Local test uchun serverni albatta `npm run dev` bilan ishga tushiring (`npm run dev:next` emas).
