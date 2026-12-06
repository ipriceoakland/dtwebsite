# Deltatime (Δt)

Deltatime is a full-stack reminder web app where you schedule and manage reminders the way you'd text them — no clunky date pickers required.

## What Makes It Stand Out

- **Custom Natural-Language Parser (No LLM API needed)**: Built from scratch in TypeScript to parse free-form text like *"Remind me Friday at 4 PM to send the draft"*, *"stretch in 1h 30m"*, *"quarter to 6"*, or *"the 15th at 9am"*, while keeping task text clean (even preserving phrasal verbs like *"turn the light on"* and ignoring fractions like *"1/2 gallon"*).
- **Conversational Chat Commands**: Add, list, undo, or remove reminders directly from chat (*"cancel call Mom"*, *"remove my 4pm reminder"*, *"what do I have tomorrow?"*), complete with fuzzy matching and numbered disambiguation when multiple reminders match.
- **Real Web Push Notifications**: End-to-end VAPID Web Push with a browser service worker, scheduled cron delivery, database locking so reminders never double-send, per-device retry handling, and iOS Home Screen web app support.
- **Full-Stack Auth & Storage**: Cloudflare Workers API backed by Cloudflare D1 (SQLite) with Google OAuth 2.0 (PKCE), hashed session cookies, and origin protection.
- **Desktop + Mobile UI**: Resizable split-pane calendar, chat, and upcoming list on desktop; dedicated tabbed interface on mobile; plus a landing page with a live parser preview before you even sign in.

## Tech Stack

- **Frontend**: Next.js, React, TypeScript, CSS, Web Push Service Worker (deployed with Vinext / Cloudflare)
- **Backend**: Cloudflare Workers, Cloudflare D1 (SQLite), Google OAuth 2.0, `web-push`
- **Testing**: Node test runner (`tests/`) and Vitest + Cloudflare Workers test pool (`backend/test/`)

## Project Structure

- `app/` — Landing page, calendar dashboard, reminder form, notification settings, and natural-language/chat parsers
- `backend/` — Cloudflare Worker API, Google auth, Web Push delivery, scheduled cron worker, and D1 SQL migrations
- `public/` — Web app manifest, icons, and push service worker (`deltatime-push.js`)
- `tests/` — Unit tests for the reminder and chat parsers

## Running Locally

```bash
# frontend
npm install
npm run dev

# backend worker
cd backend
npm install
npm run dev

# parser tests
node --experimental-strip-types --test tests/parse-reminder.test.ts tests/parse-chat.test.ts
```
