# MailFlow — Email Job Scheduler

MailFlow is a full-stack email scheduling platform built for the ReachInbox hiring assignment. Users can compose email campaigns, upload recipient lists, schedule emails, configure sending delays and hourly limits, and monitor scheduled, sent, and failed emails.

The application uses PostgreSQL for persistent email state and BullMQ with Redis for asynchronous scheduling and background processing. It includes multiple SMTP senders, idempotency checks, rate limiting, retries, and worker-restart recovery.

> **Delivery guarantee:** MailFlow reduces duplicate-processing risks through idempotency checks and atomic database claims. Exactly-once email delivery cannot be guaranteed because SMTP acceptance and database status updates are separate operations.

- **Live application:** Pending deployment
- **Backend API:** Pending deployment
- **Demo video:** Pending recording

---

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React, TypeScript, Vite, Tailwind CSS |
| Backend | Node.js, TypeScript, Express |
| Database | PostgreSQL, Prisma |
| Background jobs | BullMQ |
| Queue storage and rate limiting | Redis |
| Email delivery | Nodemailer, Ethereal Email |
| Authentication | Google OAuth |
| Local infrastructure | Docker Compose |

No cron-based scheduler is used. Email scheduling relies on BullMQ delayed jobs.

## Project Structure

```text
mailflow/
├── backend/
│   ├── prisma/                 # Database schema and migrations
│   └── src/
│       ├── server.ts           # Express API
│       ├── email.worker.ts     # Background email worker
│       ├── queues/              # BullMQ queue and enqueue logic
│       └── services/            # SMTP and rate-limiting services
├── frontend/
│   └── src/                     # React application
└── docker-compose.yml           # Local infrastructure
```

## Prerequisites

- Node.js and npm
- Docker Desktop
- Google OAuth client ID
- Ethereal Email SMTP account credentials

## Local Setup

### 1. Start PostgreSQL and Redis

From the repository root:

```bash
docker compose up -d
```

Ensure both services are running before starting the application.

### 2. Configure environment variables

Create local environment files from the examples:

**Windows Command Prompt**

```cmd
copy backend\.env.example backend\.env
copy frontend\.env.example frontend\.env
```

Update the values in each `.env` file. Never commit real credentials.

### 3. Configure the backend

```cmd
cd backend
npm install
npx prisma migrate dev
npx prisma generate
npm run dev
```

The API is expected at `http://localhost:4000` with the default configuration.

In a separate terminal, start the worker:

```cmd
cd backend
npm run worker
```

The API and worker are separate processes. Both must be running for scheduled email processing.

### 4. Configure the frontend

In another terminal:

```cmd
cd frontend
npm install
npm run dev
```

Open the frontend URL shown by Vite, normally `http://localhost:5173`.

Configure Google OAuth with the appropriate local and production origins. Confirm that the OAuth client ID used by the frontend matches the backend configuration.

## Environment Variables

### Backend — `backend/.env`

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string |
| `REDIS_URL` | Redis connection string |
| `PORT` | API port |
| `FRONTEND_URL` | Allowed frontend origin |
| `GOOGLE_CLIENT_ID` | Google OAuth client ID |
| `SMTP_HOST` | SMTP server hostname |
| `SMTP_PORT` | SMTP server port |
| `SMTP_SECURE` | Whether SMTP uses a secure connection |
| `SMTP_ACCOUNTS` | JSON array of sender objects containing `user` and `pass` |
| `WORKER_CONCURRENCY` | Worker concurrency setting |
| `MIN_DELAY_MS` | Minimum delay between sends from the same sender |
| `MAX_EMAILS_PER_HOUR_PER_SENDER` | Server-side hourly cap per sender |

Example `SMTP_ACCOUNTS` structure:

```json
[
  {
    "user": "your-ethereal-username",
    "pass": "your-ethereal-password"
  },
  {
    "user": "another-ethereal-username",
    "pass": "another-ethereal-password"
  }
]
```

Use real credentials only in your local or deployment environment configuration.

### Frontend — `frontend/.env`

| Variable | Purpose |
|---|---|
| `VITE_GOOGLE_CLIENT_ID` | Google OAuth client ID used by the frontend |

If the frontend uses a configurable API base URL, document its actual environment-variable name here after verifying the implementation.

## Architecture

### Email scheduling workflow

1. The frontend submits a campaign to the backend.
2. The backend validates the request and persists campaign and email records in PostgreSQL.
3. The backend creates BullMQ delayed jobs for the scheduled emails.
4. The worker processes jobs when they become due.
5. The worker applies sending delays and hourly rate limits, then sends emails through the configured SMTP accounts.
6. Email status changes are persisted and displayed in the dashboard.

PostgreSQL stores application state, while Redis and BullMQ manage job scheduling and background processing.

### Persistence and worker recovery

BullMQ stores queued jobs in Redis. When Redis persistence is configured correctly, queued jobs can survive service restarts.

The worker also has recovery logic to re-enqueue eligible scheduled emails whose jobs are missing. Recovery depends on the database, Redis, and the worker being available.

### Idempotency and duplicate prevention

MailFlow uses multiple safeguards:

- **Campaign level:** An idempotency key prevents repeated campaign-creation requests from creating additional campaigns.
- **Recipient level:** Database uniqueness constraints prevent duplicate recipients within a campaign.
- **Job level:** The email record ID is used as the BullMQ job ID.
- **Send level:** Atomic database claims reduce the risk of concurrent workers processing the same email.

These safeguards reduce duplicate processing but do not guarantee exactly-once delivery across SMTP and database operations.

### Rate limiting and concurrency

- Worker concurrency is configurable.
- A minimum sending delay is enforced per sender.
- Hourly sender limits are coordinated through Redis.
- Jobs that exceed the available sending capacity are delayed rather than intentionally discarded.

The effective hourly limit and delay depend on the campaign settings and configured server limits.

### Handling 1,000+ emails

Campaign email records can be persisted and scheduled as background jobs rather than sending all messages synchronously in an API request. The worker processes jobs according to its concurrency, sender-specific delay, and hourly rate limits.

Jobs that exceed available sending capacity can be rescheduled for later processing. Actual throughput depends on the configured limits, infrastructure capacity, and SMTP service constraints.

## API Reference

The following routes are documented from the project implementation; confirm their current request and response schemas before submission.

| Method | Route | Purpose |
|---|---|---|
| `GET` | `/api/health` | Health check |
| `POST` | `/api/auth/google` | Google authentication |
| `GET` | `/api/senders` | List configured sender accounts |
| `POST` | `/api/campaigns` | Create a campaign |
| `GET` | `/api/campaigns` | List campaigns |
| `GET` | `/api/campaigns/:id` | Retrieve campaign details |
| `PATCH` | `/api/campaigns/:id/pause` | Pause a campaign |
| `PATCH` | `/api/campaigns/:id/resume` | Resume a campaign |
| `PATCH` | `/api/campaigns/:id/cancel` | Cancel a campaign |
| `GET` | `/api/emails/scheduled` | List scheduled emails |
| `GET` | `/api/emails/sent` | List sent and failed emails |

Protected routes require the authentication mechanism implemented by the backend.

## Validation

Local checks previously performed include:

- Backend and frontend production builds
- Google login and sender listing
- Multi-sender email processing
- Campaign idempotency checks
- Sender-specific hourly rate limiting
- Retry timing
- Worker restart recovery
- Multi-recipient delivery-status verification

These are manual validation results, not a claim that automated tests cover every scenario.

## Limitations and Trade-offs

- **Exactly-once delivery:** Not guaranteed. A crash after SMTP accepts a message but before the database records success can result in a duplicate on retry.
- **Redis data loss:** Recovery can rebuild eligible jobs from PostgreSQL, but rate-limit reservation data may be lost.
- **Delayed delivery:** Rate-limited emails can be sent later than their originally scheduled time.
- **SMTP provider:** Ethereal Email is for testing and previewing messages; it does not deliver emails to real recipients.
- **Availability:** Scheduling and processing depend on the database, Redis, API, worker, and SMTP provider being available.

## Deployment

The hosted application and API links will be added after deployment and verification.

For production, configure the frontend, API, worker, PostgreSQL, Redis, and Google OAuth origins using deployment-specific environment variables. Keep the worker running continuously and ensure Redis persistence and eviction settings are appropriate for queued jobs.

## License

Created as a hiring-assignment submission.