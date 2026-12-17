# Vela Web (PWA) — Current Status & Roadmap

**Last Updated:** 2026-12-17 (Session 2 — Live on Railway + Perf + P0 Complete)  
**Workspace:** `c:\Users\kraff\Downloads\Vela-Antigravity`  
**Git Status:** Pushed to standalone repo `https://github.com/drkraff/vela-web` (`main`) — **never** push to `drkraff/quoteSnap`, which belongs to the native mobile app.

> **How to use this file in a new chat:** Attach `@CURRENT_STATUS.md` and tell the agent what you want to tackle next (e.g., Railway deployment, spec backlog items, or new feature ideas).

---

## 1. What We Built Today (Done & Verified)

### Architecture & Decisions Locked In
- **Product:** **Vela** (formerly QuoteSnap) — mobile-first Progressive Web App installable via **Add to Home Screen** on both **iPhone (Safari)** and **Android (Chrome)** with no app store download.
- **Monorepo Layout:**
  - `apps/backend/` — Reused Express + Postgres + `pg-boss` + Cloudflare R2 + xAI/OpenAI voice backend from `drkraff/quoteSnap` (migrated up to `034`), with targeted Web upgrades.
  - `apps/web/` — Brand-new React 18 + Vite + TypeScript + Tailwind CSS + `vite-plugin-pwa` + Dexie (IndexedDB) + `jsPDF` PWA.
- **Single-Service Railway Deployment:** `npm run build` compiles `apps/web` → `apps/web/dist` and `apps/backend` → `apps/backend/dist`. `npm start` runs pending SQL migrations and boots Express serving API routes, `/q/:token` public approval pages, and the built PWA on the **same HTTPS origin** (zero CORS friction; optional `CORS_ORIGIN` also supported for split hosting).
- **Database Safety:** All backend changes are strictly additive/backward-compatible (`034_quote_job_title.sql` is nullable; `PUT /quotes/:id` preserves omitted `jobTitle` so the native phone app never wipes it). Deploying to its own Railway service/DB keeps Web 100% isolated from the native app's DB.

### Backend Upgrades Completed (`apps/backend`)
- Added append-only migration `034_quote_job_title.sql` (`quotes.job_title VARCHAR(200)`) and wired `jobTitle` through quote CRUD, `toCustomerQuotePayload`, and `/q/:token` snapshot parsing.
- Fixed browser audio format handling in `voice/audio-upload.ts`, `routes/voice.ts`, `workers/voice-processor.ts`, and `voice/voice-client.ts` so `audio/webm` (Chrome/Android) and `audio/mp4` (Safari/iOS) keep their real MIME type and file extension through R2 and STT (xAI / Whisper + Hebrew fallback) without affecting native `.m4a` uploads.
- Added `http/web-app.ts` (`applyCors` + `mountWebApp` static PWA hosting + SPA fallback excluding API prefixes and `/q/`).
- Added unit tests (`http/web-app.test.ts`); **134/134** targeted backend tests + `tsc --noEmit` + `npm run build:backend` passed.

### Frontend PWA Completed (`apps/web`)
- **Offline Engine & State:** Dexie IndexedDB (`db/vela-db.ts`) caching quotes, catalog, rate card, and raw voice recording `Blob`s locally *before* upload; JWT auto-refresh (`api/client.ts`); single-flight sync queue with exponential backoff (`5s → 15s → 60s → 5m → 15m → dead_letter`), `SYNC-05` conflict banner, `SYNC-06` freeze-on-send, and an offline **Interactive Preview (Demo Mode)** seeded with the mockup example data.
- **Screens Implemented (faithful to the proposed dark-mode mockups):**
  - **Auth & Onboarding:** Login/Register (email or phone) + 3-step Onboarding (US/Israel locale, USD/ILS, imperial/metric, Sales tax/VAT, Trade, Hourly rate, optional Markup %, skippable catalog seed & paste import).
  - **Quotes List (`/`):** `Active` / `Archived` / `N need follow-up` pills (with snooze/dismiss), quote cards with status badges, Duplicate, Archive/Unarchive, Delete never-synced empty drafts, sticky `Record a quote` + `or type a quote` dock, and 2-tab bottom nav (`Quotes` | `My Catalog`).
  - **Voice Recorder (`/record`):** Live Web Audio orange waveform, timer, Pause/Resume, Cancel, automatic iOS/Android `MediaRecorder` MIME detection, mic-denied recovery UI.
  - **Building Quote (`/building/:id`):** 3-step live progress card, `1.5s` polling, `Back to quotes`, `ai_failed` retry/manual fallback.
  - **Draft Quote Editor (`/draft/:id`):** Tappable Customer/Job header sheet, room sections with subtotals, line cards with amber `Check qty` / red `Needs input` badges (footer link smooth-scrolls to flagged line), missing-price orange accent state (`Add price` pill + dynamic `+ Add the missing price` / `Send without it` CTA), dashed `+ Add line` (custom or Catalog picker), collapsible quote-level Rooms / Assumptions / Exclusions / Job private notes & photos, and overflow menu (Import line from photo stub, Duplicate, Archive).
  - **Line Item Edit Bottom Sheet:** Editable title & unit pills, `QUANTITY` stepper (supports `0.5 hr`), orange-bordered `PRICE EACH`, collapsible `Cost × markup` calculator, provenance caption, `Move to room`, `Add photo` (job evidence), `Private note`, `Add an alternate option` (base/alt swap), and `Remove line`.
  - **Send Quote (`/send/:id`) & Frozen Detail (`/view/:id`):** Privacy summary, optional `CUSTOMER PHONE` with `Saved` badge, `Text quote` (iOS `&body=` / Android `?body=` native SMS link), `Copy link`, client-side customer-allowlisted `Share PDF` (`jsPDF` via `toCustomerQuotePayload`), and `Mark quote sent?` freeze prompt.
  - **My Catalog (`/my-catalog`):** Segmented `Catalog` (grouped CRUD + soft-archive with Undo), `My Rates` (search + unit filter + edit/delete), and `Import` (paste old quotes parser).
  - **Profile & Settings (`/settings`):** Locale/pricing defaults, On-device Stats (`30d` / `Month` / `All`), Sync queue & dead-letter Retry, Send Feedback, and Log out.

### Verification Done Today
- `npm run typecheck:backend` + `npm run build:backend` + 134 targeted backend tests: **PASS**.
- `npm run typecheck:web` + `npm run test:web` (10 Vitest unit tests) + `npm run build` (including PWA `sw.js` & `manifest.webmanifest`): **PASS**.
- **Mobile Browser QA (`390×844`):** Caught and fixed a fixed-bottom-bar `100dvh` overlay bug (`.vela-shell` vs `.vela-container`), removed horizontal desktop scrollbars on unit pills, fixed `"1 quote"` pluralization, and re-verified every screen with real pointer clicks and zero console errors.

### Live Railway Deployment & Session 2 Upgrades (Done & Verified)
- **Live on Railway:** Deployed `drkraff/vela-web` (`main`) + Postgres on Railway (`PORT=8080`, `/ready` returning `{"status":"ready"}`, migrations `001`–`034` applied). Fixed `webDistDir` path resolution in `apps/backend/src/index.ts`.
- **Voice Pricing & Auth UAT Fixes:**
  - Clarified `quote-extract.ts` prompt so spoken prices always populate `spokenUnitPriceCents` even on catalog-matched items, and intro job-overview sentences stay in `clientSentence` instead of generating extra catalog lines.
  - Added exact case-insensitive catalog name fallback in `voice-validation.ts` + `voice-processor.ts` when the model omits/mangles catalog UUIDs.
  - Fixed `spoken-extract.ts` generic-verb collisions (`install`/`replace`) and clause bleed-over across items.
  - Made email registration/login case-insensitive (`LOWER(email)`) in `routes/auth.ts`.
- **Performance Optimizations:**
  - Lazy-loaded `jsPDF` on-demand (`await import("jspdf")`) and `React.lazy` route-split secondary screens — cutting initial startup JS by **~58%** (`794 kB / 245 kB gzip` → `~330 kB / ~105 kB gzip`).
  - Converted `VoiceRecordScreen.tsx` waveform to GPU-composited `transform: scaleY()` via DOM refs (0 React re-renders/sec while recording).
  - Guarded `online`/`offline` listeners in `use-vela-store.ts` and excluded unused `html2canvas`/`purify` from PWA precache.
- **Vela Dark-Mode PDF & `/q/:token` Approval Page:**
  - Redesigned `buildCustomerQuotePdf` (`apps/web/src/domain/share.ts`) and public `/q/:token` (`apps/backend/src/quotes/approval-page.ts`) to match Vela's dark-mode card UI (`#0F0F0F` / `#181818` / `#1E1E1E` / `#FF6B2C`).
  - Added `"Other items"` header above ungrouped lines in `DraftQuoteScreen.tsx` and eliminated duplicate room-name subtitle in `quote-logic.ts`.

---

## 2. Spec Backlog (On Spec Sheet / Repo Plan, Not Yet Implemented)

### Remaining v1 Spec Items
- [ ] **`ONBD-04` — Offline Starter Catalog Fallback:** Bundle default Plumbing, Electrical, and HVAC starter catalog templates inside `apps/web` so onboarding seeding works completely offline and syncs later.
- [ ] **`FAIL-07` — Crash / Tab-Close Recovery Banner:** Persist an active-draft checkpoint in IndexedDB and show a *"Resume where you left off"* banner on Quotes if the browser tab was killed mid-edit or mid-recording.
- [ ] **`ONBD-03` — 90s Low-Signal LTE Onboarding Benchmark:** Measure and optimize cold-start onboarding + first quote timing on throttled mobile connections.
- [ ] **`SMS-01` / `SMS-03` / `FAIL-06` — Automated Twilio SMS Delivery & Retry:** Optional server-side SMS sending (currently handled cleanly via zero-cost native `sms:` composer).
- [ ] **`SMS-08` / `FAIL-08` — Instant Approval Push Notifications:** For the PWA, implement **Web Push API (VAPID)** (supported on Android Chrome and iOS 16.4+ Home Screen PWAs) so contractors get an instant push alert when a customer taps **Approve** or **Decline** on `/q/:token`.

### v2 Spec Roadmap Items (Post-MVP)
- [ ] **`PHOTO-01` — Photo-to-Quote (GPT-4o Vision):** Analyze job-site photos into suggested line items (blank prices, contractor-confirmed) with PII scrubbing (blur/reject faces & license plates) and retention/consent policy.
- [ ] **Contractor Branding:** Custom logo upload rendered on both the client-side PDF and `/q/:token` approval page alongside business name & trade.
- [ ] **Account Management:** Self-serve account deletion with 30-day data purge (GDPR/CCPA) and CSV quote history export.
- [ ] **Schema Migration Hardening:** Versioned IndexedDB (`Dexie`) upgrade paths as local tables evolve so saved drafts never get wiped on PWA updates.

---

## 3. New Features Backlog (Beyond the Spec — Quick Wins & Voice-AI Research)

### Immediate UX Quick Wins (Low Effort, High Impact) — ALL DONE
- [x] **Vela Dark-Mode `/q/:token` Approval Page:** Restyled public customer approval page to match Vela dark UI & PDF.
- [x] **WhatsApp Share Button on Send Screen:** One-tap `https://wa.me/<phone>?text=...` with US/IL E.164 normalization and contact-picker fallback.
- [x] **Smart One-Tap Follow-Up Messages:** Added **Text follow-up** & **WhatsApp** buttons on `N need follow-up` pre-filled with a polite nudge + approval link (auto-snoozes 3 days).
- [x] **Saved Audio Playback on `ai_failed` Quotes:** Reusable `SavedAudioPlayer` on `BuildingQuoteScreen` and `DraftQuoteScreen` (with automatic `URL.revokeObjectURL` cleanup).
- [x] **"Add to Home Screen" Install Helper:** `InstallBanner` with native Android `beforeinstallprompt` button + dismissible iOS Safari tip that auto-hides in standalone mode.
- [x] **Unit Pill Wrap Polish:** Wrapped unit pills cleanly in `LineItemEditSheet.tsx` so `"Flat / Job"` never clips on `390px` screens.

### High-Impact Ideas Researched from Best-in-Class Voice-to-Structured-Output Apps
*(Benchmarked against **Cleft**, **Voicenotes**, **AudioPen**, **Letterly**, **Handoff AI**, **QuoteIQ**, and clinical AI scribe UX patterns)*

1. **Append Audio / Voice-Patch an Existing Draft** *(inspired by Cleft & Voicenotes)*
   - Contractors rarely remember every item in one continuous monologue — they walk into the next room or open a panel and spot another issue.
   - Add a **"+ Speak to add"** mic button right inside an open Draft (or inside a specific Room section) so you can say *"Also add two quarter-turn shutoff valves in the bathroom and bump labor to 4 hours"* and the AI appends/patches lines cleanly without overwriting your existing work.
2. **Verbatim Transcript Citation & "Click to Verify" Audio Scrub** *(inspired by clinical AI scribes & AudioPen)*
   - Store the raw transcript (and optionally word/segment timestamps) contractor-side only.
   - In the **Line Item Edit Sheet** (especially on amber `Check qty` / red `Needs input` items), show the exact quoted phrase the contractor said (*"…put in a couple shutoff valves…"*) with a 1-tap play button to hear that 3-second clip — lets contractors audit AI interpretation in under 3 seconds.
3. **Auto-Extract Customer Name & Job Title from Voice** *(inspired by Handoff & Letterly)*
   - Extend the backend voice extraction tool schema to capture optional `customerName` and `jobTitle` when spoken (*"Quote for Maria Alvarez, kitchen and bath rough-in…"*), automatically populating the mockup header with zero typing while keeping strict null fallbacks when not mentioned.
4. **Live Streaming Preview While Recording** *(reduces perceived wait time)*
   - Show lightweight real-time speech preview (or interim captions) while speaking so contractors in noisy basements immediately see that the mic is picking up their words cleanly before tapping finish.
5. **Personal Trade Jargon & Bilingual Vocabulary Hints** *(inspired by AudioPen / Superwhisper)*
   - Let contractors save 10–20 brand names, part slang, or Hebrew/English mixed terms they say often (*PEX-A, SharkBite, Grohe, Geberit, Rheem, ניאגרה סמויה*) and pass them as safe recognition hints (without biasing prices or hallucinating items).
6. **Clean Rewrite for Customer-Facing Assumptions & Exclusions** *(inspired by AudioPen & Letterly)*
   - Contractors speak bluntly on site (*"tell her I'm not patching drywall if I have to cut behind the sink"*). Add an optional 1-tap **"Polish wording"** button on the `Assumptions` / `Not included` fields to turn rough speech into crisp, professional customer-facing copy while keeping private notes raw.
7. **Conversational Search Across Past Quotes ("Ask My Quotes")** *(inspired by Voicenotes)*
   - Search bar / quick query across your own history (*"What did I quote for a water heater swap last month?"* or *"Show Maria's quotes"*) so contractors can check past pricing in seconds while talking to a homeowner.
8. **Hands-Free Voice Edits on Draft** *(voice command patching)*
   - Quick mic button in the draft footer to speak edits when hands are wet or gloved (*"Set shutoff valves to 32 dollars each"*, *"Remove toilet reset"*, *"Move disposal to kitchen"*).
9. [x] **Home-Screen Quick-Record Shortcut (`manifest.webmanifest` `shortcuts`)** — Added `"Record a quote"` → `/record` shortcut to `apps/web/vite.config.ts`.
