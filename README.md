# Vela Web (PWA)

Mobile-first Progressive Web App for **Vela** (voice-to-quote for solo trade contractors), powered by the existing Vela Express + Postgres + pg-boss + R2 backend and installable directly to iPhone and Android home screens with no app store download.

## Workspace layout

- `apps/web/` — React 18 + Vite + Tailwind CSS + PWA (`vite-plugin-pwa`) + Dexie IndexedDB offline engine
- `apps/backend/` — Express API, Postgres migrations (`001`–`034`), voice pipeline (xAI Grok / OpenAI Whisper + GPT-4o), private R2 media, `/q/:token` public customer approval pages, and static hosting for `apps/web/dist`

## Local development

```bash
npm install

# 1. Start Postgres (optional if pointing to Railway DATABASE_URL)
docker compose up -d

# 2. Run migrations & backend API (port 3000)
npm run migrate
npm run dev:backend

# 3. Start Vite PWA dev server (port 5173, proxies API to :3000)
npm run dev:web
```

You can also click **Try interactive preview (example data)** on the sign-in screen to test every screen locally in IndexedDB without a database.

## Production build & Railway deployment (Single Service)

Railway builds both the PWA and backend in one step and serves them from the same HTTPS origin (no CORS config needed):

| Setting | Value |
| --- | --- |
| **Root Directory** | *(repo root)* |
| **Build Command** | `npm run build` |
| **Start Command** | `npm start` *(runs pending SQL migrations, then starts Express serving API + PWA)* |

### Required environment variables on Railway

- `DATABASE_URL` — Postgres connection string
- `JWT_ACCESS_SECRET` — strong random secret for JWT signing
- `PUBLIC_BASE_URL` — your Railway HTTPS origin, e.g. `https://vela-web.up.railway.app`
- `XAI_API_KEY` or `OPENAI_API_KEY` (and optional `VOICE_PROVIDER=xai|openai`)
- `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` (for voice uploads & job evidence photos)
- Optional: `CORS_ORIGIN` (only needed if hosting `apps/web` on a separate domain)

## Add to Home Screen on your phone

1. Open your HTTPS Railway URL in **Safari (iPhone)** or **Chrome (Android)**.
2. **iPhone (Safari):** tap the **Share** button → **Add to Home Screen** → **Add**.
3. **Android (Chrome):** tap the **⋮ menu** → **Add to Home screen** / **Install app**.

Vela launches full-screen like a native app with its home-screen icon, caches quotes/catalog in IndexedDB, and saves voice recordings locally if signal drops.

## Tests

```bash
npm run typecheck:backend
npm run typecheck:web
npm run test:web
npm run build
```
