# AWS Deploy Guide (Socket.IO + Next custom server)

## 1) Qayerga deploy qilish mumkin

- `EC2` (eng oddiy va to'liq nazorat)
- `ECS/Fargate` (container asosida)
- `Elastic Beanstalk` (Node app sifatida)

Bu loyiha `server.ts` bilan ishlaydi, shuning uchun static hosting (`S3-only`) mos emas.

## 2) Kerakli narsalar

- Node.js 20+
- PostgreSQL (Neon yoki RDS)
- PM2 yoki systemd (process manager)
- Nginx (reverse proxy, ixtiyoriy lekin tavsiya)

## 3) Environment

`.env` ga kamida:

```env
DATABASE_URL=...
PORT=3000
SOCKET_ALLOWED_ORIGINS=https://your-domain.com
HOST_RECONNECT_GRACE_MS=30000
```

Multi-instance bo'lsa:

```env
REDIS_URL=redis://...
```

## 4) Build va start

```bash
npm ci
npm run build
npm run start
```

## 5) Nginx (WebSocket uchun muhim)

`Upgrade` header o'tishi shart:

```nginx
location /socket.io/ {
  proxy_pass http://127.0.0.1:3000;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_set_header Host $host;
}

location / {
  proxy_pass http://127.0.0.1:3000;
  proxy_set_header Host $host;
}
```

## 6) Load balancer tavsiya

- Bitta instance: sticky session shart emas
- Ko'p instance:
  - sticky session tavsiya
  - `REDIS_URL` bilan socket adapter yoqilgan bo'lishi kerak

## 7) Healthcheck

```bash
GET /api/health
```

## 8) Tez tekshiruv

1. Admin login ishlasin
2. Session create/start ishlasin
3. Talaba join ishlasin
4. Stress test:

```bash
npm run stress:join -- --pin=123456 --clients=50 --url=https://your-domain.com --transport=both
```
