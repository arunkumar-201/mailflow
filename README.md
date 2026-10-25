# MailFlow: Email Job Scheduler

MailFlow is a full-stack email scheduler and dashboard built for the ReachInbox (Outbox Labs) Software Development Intern assignment. Users upload a lead list, write an email, set a start time, a delay between sends and an hourly limit, and MailFlow sends the emails through BullMQ delayed jobs. Scheduled emails survive restarts, and sending is protected against duplicates and rate-limited per sender.

| | |
|---|---|
| **Frontend** | https://mailflow-xi.vercel.app |
| **Backend API** | https://mailflow-sem9.onrender.com |
| **Health check** | https://mailflow-sem9.onrender.com/api/health |
| **Demo video** | [Add your demo video link here] |

The backend runs on Render's free tier, which can sleep when idle, so the first request after a quiet period may take a while.

---

## Contents

1. [Tech stack](#tech-stack)
2. [Features implemented](#features-implemented)
3. [Architecture](#architecture)
4. [How scheduling works](#how-scheduling-works)
5. [Persistence across restarts](#persistence-across-restarts)
6. [Idempotency and duplicate prevention](#idempotency-and-duplicate-prevention)
7. [Rate limiting, delay and concurrency](#rate-limiting-delay-and-concurrency)
8. [Behavior under load](#behavior-under-load)
9. [Local setup](#local-setup)
10. [Ethereal Email setup](#ethereal-email-setup)
11. [Environment variables](#environment-variables)
12. [API reference](#api-reference)
13. [Verified scenarios](#verified-scenarios)
14. [Deployment](#deployment)
15. [Assumptions, shortcuts and trade-offs](#assumptions-shortcuts-and-trade-offs)

---

## Tech stack

| Layer | Technology |
|---|---|
| Backend | TypeScript, Node.js, Express.js |
| Queue | BullMQ on Redis |
| Database | PostgreSQL with Prisma ORM |
| Email | Nodemailer with Ethereal Email (fake SMTP), multiple sender accounts |
| Validation | Zod |
| Authentication | Google OAuth; the ID token is verified on the backend with `google-auth-library` |
| Frontend | React, TypeScript, Vite, Tailwind CSS, React Router, Axios, PapaParse |
| Local infrastructure | Docker Compose (Redis and PostgreSQL) |

**No cron jobs are used.** Scheduling relies only on BullMQ delayed jobs.

---

## Features implemented

### Backend

| Requirement | Implementation |
|---|---|
| Scheduler | One BullMQ delayed job per email, with no cron |
| Persistence | State in PostgreSQL, jobs in Redis, and a recovery pass that rebuilds missing jobs from the database |
| Idempotency | `Idempotency-Key` on campaign creation, unique constraints, deterministic job IDs and an atomic claim before sending |
| Multiple senders | Several Ethereal accounts, assigned round-robin |
| Worker concurrency | Configurable through `WORKER_CONCURRENCY` |
| Delay between emails | Per-sender minimum delay, configurable through `MIN_DELAY_MS` (default 2 seconds) |
| Hourly limit | Rolling one-hour window per sender, stored in Redis and enforced by an atomic Lua script |
| Over-limit behavior | Jobs are rescheduled into a later slot, never dropped or failed |
| Retries | 3 attempts with exponential backoff |
| Authentication | Google ID token required on every API call except the health check |
| Campaign controls | Pause, resume and cancel endpoints |

### Frontend

| Requirement | Implementation |
|---|---|
| Google login | Real Google OAuth, redirects to the dashboard after login |
| Header | Name, email and avatar in the sidebar user card, with logout |
| Dashboard | Scheduled and Sent views with live counts, search and refresh |
| Compose | Subject, body, CSV or text lead upload with detected count, start time, delay and hourly limit |
| Scheduled list | Recipient, subject, scheduled time and status |
| Sent list | Recipient, subject, sent time and status (sent or failed) |
| UX | Loading skeletons, empty states, error toasts, session-expiry handling |
| Code quality | Typed API responses, reusable UI components, hooks for data fetching |

---

## Architecture

```text
React + TypeScript frontend (Vercel)
              |
              v
       Express REST API (Render)
              |
        +-----+------+
        |            |
        v            v
   PostgreSQL     Redis / BullMQ
   (Neon)         (Upstash)
        ^            |
        |            v
        +------ Background worker ------> Ethereal SMTP
```

PostgreSQL is the source of truth for email state. Redis and BullMQ are the source of truth for timing and rate limiting. The API and the worker are separate processes that share the same database and Redis.

### Project structure

```text
mailflow/
├── backend/
│   ├── prisma/                  schema and migrations
│   └── src/
│       ├── server.ts            Express API
│       ├── email.worker.ts      BullMQ worker and recovery loop
│       ├── queues/              queue definition and enqueue helper
│       └── services/            SMTP senders and Redis rate limiter
├── frontend/
│   └── src/                     api, hooks, components, pages, types
└── docker-compose.yml           Redis and PostgreSQL for local development
```

---

## How scheduling works

1. The frontend sends `POST /api/campaigns` with the subject, body, recipients, start time, delay and hourly limit, plus an `Idempotency-Key` header.
2. The API validates the request, removes duplicate recipients, and stores one `Campaign` and one `Email` row per recipient in PostgreSQL. Each email gets `scheduledAt = startAt + index × delaySeconds` and a sender assigned round-robin.
3. For each email the API adds a BullMQ delayed job with `jobId = email.id` and `delay = scheduledAt − now`.
4. When a job becomes due, a worker reserves a send slot, claims the email, sends it through its assigned sender, and records `SENT` or `FAILED`.

---

## Persistence across restarts

- Delayed jobs are stored in Redis, so stopping the API or the worker does not remove them. A restarted worker resumes processing them at the correct time.
- The worker also runs a **recovery pass** at startup and then every 5 minutes. It reads emails still marked `SCHEDULED` in PostgreSQL and re-adds any job that is missing, for example after a Redis data loss. This is a safety net and not the scheduler.
- Because the job ID equals the email ID, re-adding a job that already exists has no effect, so recovery cannot create duplicates.
- Emails already marked `SENT` are never re-queued, so nothing restarts from the beginning.

---

## Idempotency and duplicate prevention

| Level | Mechanism |
|---|---|
| Campaign | `Idempotency-Key` is stored with a unique constraint. Repeating a request returns the existing campaign. Simultaneous requests are handled through the unique-constraint error. |
| Recipient | `@@unique([campaignId, recipient])` prevents the same address twice in one campaign. |
| Job | `jobId = email.id` allows only one BullMQ job per email. |
| Send | The worker skips emails already `SENT` or `FAILED`, then performs an atomic claim (`SCHEDULED` to `PROCESSING`). If two workers race, only one succeeds. A `PROCESSING` row that has not been updated for two minutes is treated as a crashed attempt and can be claimed again. |

---

## Rate limiting, delay and concurrency

**Concurrency.** Each worker processes up to `WORKER_CONCURRENCY` jobs in parallel (default 5). Several worker processes can run at the same time, and the claim and slot logic keep them safe.

**Delay between emails.** Each sender has its own "last slot" key in Redis. The next send for that sender is at least `max(campaign delay, MIN_DELAY_MS)` after the previous one. The default minimum is **2 seconds between sends from the same sender**.

**Emails per hour.** For each sender, a Redis sorted set holds the send times already reserved. An atomic Lua script removes entries older than one hour and finds the earliest slot that keeps the sender within `min(campaign hourly limit, MAX_EMAILS_PER_HOUR_PER_SENDER)` over a **rolling one-hour window**. Because the script runs atomically inside Redis and the state lives in Redis, it is safe across multiple workers and API instances.

**When the limit is reached.** The job is not dropped and not failed. The worker moves it to its reserved later slot with BullMQ's `moveToDelayed`. Reservations are stored per email ID, so a retry reuses the same slot, and slots are handed out in order, which preserves ordering as far as possible.

**Trade-offs.**
- A rolling window is stricter and smoother than fixed hour buckets, but it needs a sorted set per sender instead of one counter.
- The delay is shared per sender, so two campaigns using the same sender also space each other.
- If Redis loses its data, jobs are rebuilt from PostgreSQL but the hourly counters reset, so a sender could briefly exceed its limit.

---

## Behavior under load

When 1000 or more emails are scheduled for roughly the same time, all of them are saved and queued immediately as delayed jobs. As each job becomes due, the worker reserves a slot:

- Jobs within the sender's limit are sent at the configured delay.
- Jobs beyond the limit are rescheduled into later slots of the rolling window and sent as capacity frees up.
- Nothing is lost, and no sender exceeds its hourly limit.

Campaign creation inserts and enqueues emails in chunks of 100 to avoid opening thousands of parallel database operations.

---

## Local setup

### Prerequisites

- Node.js 20 or newer
- Docker Desktop
- A Google OAuth Client ID (Google Cloud Console, Credentials, OAuth client ID, Web application). Add `http://localhost:5173` under **Authorized JavaScript origins**.
- At least two Ethereal accounts (see below)

### 1. Start Redis and PostgreSQL

```bash
docker compose up -d
```

Redis runs with append-only persistence and a named volume, so queued jobs survive container restarts.

### 2. Backend

```bash
cd backend
npm install
cp .env.example .env          # then fill in the values
npx prisma generate
npx prisma migrate deploy
npm run dev                   # API on http://localhost:4000
```

### 3. Worker

In a second terminal:

```bash
cd backend
npm run worker
```

The API and the worker are separate processes, and both must be running.

### 4. Frontend

```bash
cd frontend
npm install
cp .env.example .env          # then fill in the values
npm run dev                   # http://localhost:5173
```

### 5. Check the backend

Open `http://localhost:4000/api/health`. It returns `{"status":"ok"}` when the API is running.

---

## Ethereal Email setup

1. Go to https://ethereal.email/create and create an account. Copy the username and password.
2. Repeat once more so that you have at least two sender accounts.
3. Put them in `backend/.env` as a single line of JSON:

```env
SMTP_HOST=smtp.ethereal.email
SMTP_PORT=587
SMTP_SECURE=false
SMTP_ACCOUNTS=[{"user":"first@ethereal.email","pass":"password1"},{"user":"second@ethereal.email","pass":"password2"}]
```

4. After emails are sent, log in at https://ethereal.email/login with a sender account and open **Messages** to see what that account sent.

Ethereal is a test service. It captures messages and never delivers them to real inboxes.

---

## Environment variables

### Backend (`backend/.env`)

| Variable | Description | Default |
|---|---|---|
| `DATABASE_URL` | PostgreSQL connection string | none |
| `REDIS_URL` | Redis connection string | `redis://localhost:6379` |
| `PORT` | API port | `4000` |
| `FRONTEND_URL` | Allowed CORS origin | `http://localhost:5173` |
| `GOOGLE_CLIENT_ID` | Google OAuth client ID | none |
| `SMTP_HOST` | SMTP host | `smtp.ethereal.email` |
| `SMTP_PORT` | SMTP port | `587` |
| `SMTP_SECURE` | Use TLS from the start of the connection | `false` |
| `SMTP_ACCOUNTS` | JSON array of sender accounts (`user`, `pass`) | none |
| `WORKER_CONCURRENCY` | Jobs processed in parallel per worker | `5` |
| `MIN_DELAY_MS` | Minimum delay between sends from one sender | `2000` |
| `MAX_EMAILS_PER_HOUR_PER_SENDER` | Hourly cap per sender | `50` |

### Frontend (`frontend/.env`)

| Variable | Description |
|---|---|
| `VITE_API_URL` | API base URL including `/api` |
| `VITE_GOOGLE_CLIENT_ID` | Same Google client ID as the backend |

Real credentials are never committed. Use `.env.example` as the template.

---

## API reference

All `/api` routes except the health check and `auth/google` require `Authorization: Bearer <Google ID token>`.

| Method | Route | Description |
|---|---|---|
| GET | `/api/health` | Health check |
| POST | `/api/auth/google` | Verifies a Google credential and returns the user |
| GET | `/api/senders` | Configured sender accounts |
| POST | `/api/campaigns` | Creates a campaign and schedules its emails (requires `Idempotency-Key`) |
| GET | `/api/campaigns` | Paginated campaigns with email status counts |
| GET | `/api/campaigns/:id` | One campaign with its emails |
| PATCH | `/api/campaigns/:id/pause` | Pause a campaign |
| PATCH | `/api/campaigns/:id/resume` | Resume a campaign |
| PATCH | `/api/campaigns/:id/cancel` | Cancel a campaign |
| GET | `/api/emails/scheduled` | Paginated scheduled emails (`page`, `limit`) |
| GET | `/api/emails/sent` | Paginated sent and failed emails |

Campaigns are owned by the Google account that created them, and each account only sees its own data.

---

## Verified scenarios

| Scenario | Result |
|---|---|
| Multiple senders | Emails alternate between the configured Ethereal accounts, and each account's Messages list shows its own mail |
| Restart safety | Emails scheduled in the future were stopped mid-wait (API and worker restarted) and were each sent once at the correct time |
| Rate limit | With an hourly limit lower than the batch size, emails within the limit were sent and the rest stayed scheduled and were delayed, not lost |
| Delay between sends | Sends from the same sender are spaced by at least the configured delay |
| Duplicate requests | Repeating a campaign request with the same `Idempotency-Key` does not create a second campaign |

---

## Deployment

| Component | Service |
|---|---|
| Frontend | Vercel |
| API | Render |
| PostgreSQL | Neon |
| Redis | Upstash |
| Background worker | Hostless |

Notes:

- The API and the worker must use the same `DATABASE_URL` and `REDIS_URL`.
- `FRONTEND_URL` on the API must match the deployed frontend URL exactly, with no trailing slash, and the frontend URL must be listed under Authorized JavaScript origins in the Google OAuth client.
- The worker must run continuously, because delayed emails are only sent while a worker is running.
- Free-tier services have resource limits and can sleep when idle.

---

## Assumptions, shortcuts and trade-offs

- **Delivery is at-least-once.** SMTP acceptance and the database update that records it are two separate steps and cannot be made atomic. If the worker crashes after the SMTP server accepts a message and before the row is marked `SENT`, recovery may send it again. The atomic claim, the status checks and the heartbeat on active claims make this unlikely, but they do not remove it completely.
- **The dashboard shows each email's originally scheduled time.** If the rate limit pushes an email to a later slot, it is actually sent later, and the sent time is recorded when delivery happens.
- **The effective limit is the smaller of the campaign's hourly limit and the server cap**, and the effective delay is the larger of the campaign's delay and `MIN_DELAY_MS`.
- **Google ID tokens expire after about an hour.** The frontend signs the user out on an expired token and asks them to sign in again. There are no refresh tokens or server sessions.
- **Email and password login is not implemented.** The login screen shows the form from the design in a disabled state, since Google OAuth is the required method.
- **Emails go to Ethereal only.** A `SENT` status and a message in Ethereal's Messages list show that the SMTP server accepted the email. They do not show delivery to a real inbox.
- **No automated test suite is included.** The scenarios above were verified manually.

---

## Author

Arun Kumar Danda · GitHub: https://github.com/arunkumar-201
