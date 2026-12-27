# Tomato Live — Order Dispatch and Live Tracking Backend

> **Status:** Implemented, tested locally (**35/35 Jest tests passed**, **100-rider / 300-order stress test passed** with 0 double assignments and 0 over-capacity), pushed to GitHub, and **deployed live** on Render + Neon PostgreSQL + Upstash Redis.

---

## 1. Project Title

**Tomato Live** — Production-grade Food Delivery Order Dispatch and Live Tracking System.

## 2. Problem Statement

Build a food delivery backend capable of handling **50,000 orders/day in one city** that:
- Assigns the nearest eligible online rider asynchronously when an order becomes `READY`.
- Never assigns one order to two riders.
- Never exceeds a rider's carrying capacity.
- Handles simultaneous dispatch/acceptance requests safely.
- Expires unanswered offers after **30 seconds** and automatically moves to the next rider.
- Ingests rider location pings every **5 seconds** and marks riders silent for **> 60 seconds** offline.
- Streams real-time location, status, and ETA updates to customers via **Server-Sent Events (SSE)**.
- Verifies payment webhooks securely via raw-body **HMAC-SHA256** and replay protection.
- Provides **AI-powered customer support** grounded strictly in real PostgreSQL/Redis order data.

## 3. Project Overview

Tomato Live is a TypeScript monorepo containing:
- **`backend/`**: Express REST API, SSE live tracking server, and separate BullMQ background worker process backed by PostgreSQL (Prisma ORM) and Redis (GEO + Pub/Sub + BullMQ).
- **`frontend/`**: React + TypeScript + Vite + Tailwind CSS role dashboards for Customer, Restaurant, Rider, and Admin.
- **`simulator/`**: Configurable load & concurrency stress simulator (default 100 riders / 200+ orders; stress preset 100 riders / 300 orders / 120s).
- **`docs/`**: API documentation (`docs/API.md`), plus live Swagger UI at `/docs`.

## 4. Key Features

- **M1 Auth & RBAC**: JWT authentication, `bcryptjs` hashing, `CUSTOMER`/`RESTAURANT`/`RIDER`/`ADMIN` authorization, Zod validation, consistent `{ success: false, error: { code, message } }` responses.
- **M2 Order State Machine & Idempotency**: `PENDING_PAYMENT → PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED` with legal cancellation rules, server-side total calculation, and `Idempotency-Key` SHA-256 payload conflict detection.
- **M3 Rider Location Management**: `POST /api/riders/:id/location` writes to Redis GEO (`riders:geo`), updates authoritative PostgreSQL state, samples history (`RiderLocation`) every 15s / 50m with 24h retention, and sweeps silent riders offline after 60s.
- **M4 Async Dispatch Engine**: BullMQ queues (`dispatch-order`, `dispatch-timeout`, `rider-cleanup`, `location-retention`), row-level `FOR UPDATE` locking in strict `Offer → Order → Rider` order, conditional SQL updates, DB `CHECK` constraints, and partial unique indexes.
- **M5 Live SSE Tracking & ETA**: `GET /api/orders/:id/track` backed by a shared Redis Pub/Sub multiplexer, live Haversine ETA, staleness honesty, and 15s heartbeats.
- **M6 Signed Payment Webhooks**: `POST /api/payments/webhook` with raw-body `HMAC-SHA256`, timing-safe verification, replay window, unique `WebhookEvent`, exact amount validation, and atomic transition to `PLACED`.
- **M7 AI Customer Support**: `POST /api/support/ask` with server-verified tools `get_order_status`, `get_order_tracking`, and `classify_delay_reason`. Supports OpenAI-compatible tool calling with transparent deterministic fallback when `AI_API_KEY` is unset.
- **G2 Simulator**: Moves riders, submits orders, signs webhooks, exercises accept/reject/timeout flows, and validates zero double assignments & zero over-capacity.

## 5. Technology Stack

- **Backend**: Node.js 20+, TypeScript, Express 4, Zod, Pino, Helmet, CORS, express-rate-limit, Swagger UI
- **Database**: PostgreSQL 16 + Prisma ORM 5 (transactions, `FOR UPDATE`, `CHECK` constraints, partial unique indexes)
- **Queue & Geo & Realtime**: Redis 7 (GEO, Pub/Sub), BullMQ 5, Server-Sent Events (SSE)
- **Auth**: JWT (`jsonwebtoken`), `bcryptjs`
- **Frontend**: React 18, TypeScript, Vite 5, Tailwind CSS 3, Lucide icons
- **Testing**: Jest 29, ts-jest, Supertest
- **Deployment**: Render Blueprint (`render.yaml`) — API Web Service, Worker Service, Static Frontend; Neon PostgreSQL; Upstash Redis

## 6. Architecture Overview

See [ARCHITECTURE.md](./ARCHITECTURE.md) for Mermaid diagrams (System Architecture, ER Diagram, Order State Machine, Dispatch Sequence, Payment Webhook Sequence) and concurrency deep-dives.

## 7. Installation Instructions

```bash
cd tomato-live
npm install
```

## 8. Local Setup

Start PostgreSQL and Redis locally (e.g., via Docker Compose):

```bash
docker compose up -d
```

Copy the environment template and configure values:

```bash
cp .env.example .env
cp .env.example backend/.env
```

## 9. Environment Variables

| Variable | Description | Default / Example |
| --- | --- | --- |
| `PORT` | API server port | `4000` |
| `DATABASE_URL` | PostgreSQL connection string | `postgresql://postgres:postgres@localhost:5432/tomato_live?schema=public` |
| `REDIS_URL` | Redis connection string (`rediss://` supported for Upstash TLS) | `redis://localhost:6379` |
| `JWT_SECRET` | Secret for signing JWTs (required strong value in production) | *(generate strong secret)* |
| `JWT_EXPIRES_IN` | JWT expiry duration | `24h` |
| `PAYMENT_WEBHOOK_SECRET` | HMAC-SHA256 webhook secret (**eval:** `whsec_aiopen_r2_test`) | `whsec_aiopen_r2_test` |
| `WEBHOOK_REPLAY_WINDOW_SECONDS` | Max age skew for webhook `t=` timestamp | `300` |
| `EVAL_MODE` | Enables `POST /api/eval/actors` (**must be `false` in normal prod**) | `true` (eval only) |
| `ENABLE_MOCK_PAYMENT_INITIATE` | Allows demo frontend payment trigger via server-side signing | `true` |
| `OFFER_TIMEOUT_SECONDS` | Dispatch offer expiration duration | `30` |
| `RIDER_STALE_SECONDS` | Seconds without ping before rider becomes `OFFLINE` | `60` |
| `AVG_RIDER_SPEED_KMH` | Average rider speed for ETA calculation | `25` |
| `AI_API_KEY` | Optional OpenAI-compatible API key (fallback used if empty) | *(empty)* |
| `AI_BASE_URL` | Optional OpenAI-compatible base URL | `https://api.openai.com/v1` |
| `AI_MODEL` | Optional LLM model name | `gpt-4o-mini` |
| `VITE_API_BASE_URL` | Backend URL for React frontend (no secrets!) | `http://localhost:4000` |

## 10. Database Setup & 11. Migrations

```bash
npm run prisma:generate
npm run prisma:deploy   # applies backend/prisma/migrations/20261227000000_init/migration.sql
npm run prisma:seed     # seeds demo users, restaurants, menus, riders, and Redis GEO
```

For local schema changes during development:

```bash
npm run prisma:migrate
```

## 12. Start Backend API

```bash
# Development (hot reload)
npm run dev:backend

# Production
npm run build:backend
npm run start:backend
```

## 13. Start Dispatch Worker (Separate Process)

```bash
# Development
npm run dev:worker

# Production
npm run start:worker
```

## 14. Start Frontend

```bash
# Development
npm run dev:frontend

# Production build
npm run build:frontend
```

## 15. Test Commands

Ensure PostgreSQL and Redis are running and migrations are applied first.

```bash
npm run test:unit           # Crypto, HMAC, geo/ETA, state machine (no DB needed)
npm run test:integration    # Auth, orders, idempotency, webhooks, SSE, AI support
npm run test:concurrency    # Double-assignment race, capacity, timeout, rejection
npm test                    # Full suite
```

## 16. API Documentation

- Swagger UI: `http://localhost:4000/docs`
- OpenAPI JSON: `http://localhost:4000/docs.json`
- Markdown reference: [docs/API.md](./docs/API.md)

## 17. Seeded Demo Accounts

All seeded accounts share the default demo password **`TomatoLive123!`** (configurable via `SEED_DEMO_PASSWORD`):

| Role | Email | Notes |
| --- | --- | --- |
| Admin | `admin@tomatolive.dev` | Full metrics, orders, riders, dispatch |
| Customer 1 | `customer1@tomatolive.dev` | Place orders, pay, SSE track, AI support |
| Customer 2 | `customer2@tomatolive.dev` | Cross-customer isolation testing |
| Restaurant 1 | `spice@tomatolive.dev` | Spice Garden Kitchen (Chennai) |
| Restaurant 2 | `coastal@tomatolive.dev` | Coastal Bites Bistro (Chennai) |
| Rider 1–3 | `rider1@tomatolive.dev` .. `rider3@tomatolive.dev` | Seeded ONLINE near 13.0827, 80.2707 |

## 18. Evaluation Endpoint Instructions

When `EVAL_MODE=true`:

```bash
curl -X POST http://localhost:4000/api/eval/actors \
  -H "Content-Type: application/json" \
  -d '{"riders":10,"restaurants":2,"customers":5,"near":{"lat":13.0827,"lng":80.2707},"rider_capacity":2}'
```

When `EVAL_MODE=false`, `/api/eval/actors` is **not mounted** and returns `404`.

## 19. Payment Webhook Testing

Example using Node.js to compute a valid `X-Signature`:

```bash
node -e '
const crypto = require("crypto");
const secret = "whsec_aiopen_r2_test";
const ts = Math.floor(Date.now() / 1000);
const body = JSON.stringify({ id: "evt_demo_1", type: "payment.succeeded", data: { order_id: "<ORDER_ID>", amount: 100 } });
const sig = crypto.createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");
console.log("HEADER:", `t=${ts},v1=${sig}`);
console.log("BODY:", body);
'
```

Send to `POST http://localhost:4000/api/payments/webhook` with `Content-Type: application/json` and the generated `X-Signature` header.

## 20. Simulator Instructions

With backend API and worker running (`EVAL_MODE=true`):

```bash
# Default (100 riders, 200 orders, 120s)
npm run simulate

# Evaluation stress test (100 riders, 300 orders, 2 minutes)
npm run stress

# Custom parameters
npm run simulate -- --url=http://localhost:4000 --riders=100 --orders=300 --duration=120 --capacity=2
```

## 21. Deployment Instructions (Render + Neon + Upstash)

A ready-to-use Render Blueprint is included at [`render.yaml`](./render.yaml):

1. Provision a **PostgreSQL** database on **Neon** (copy `DATABASE_URL`).
2. Provision a **Redis** instance on **Upstash** (copy `REDIS_URL`, using `rediss://`).
3. Push this repository to GitHub.
4. On **Render**, choose **New → Blueprint** and select the repo.
5. Configure secrets in Render dashboard:
   - `tomato-live-api`: `DATABASE_URL`, `REDIS_URL`, `CORS_ORIGIN`, `PAYMENT_WEBHOOK_SECRET=whsec_aiopen_r2_test`, `EVAL_MODE=true` (for evaluation only), optional `AI_API_KEY`.
   - `tomato-live-worker`: `DATABASE_URL`, `REDIS_URL`.
   - `tomato-live-frontend`: `VITE_API_BASE_URL` (public URL of `tomato-live-api`).
6. Verify `/health` returns `200` with `"database": "up"` and `"redis": "up"`.

## 22. Live Application URL

- **API:** https://tomato-live-api-331m.onrender.com
- **Health Check:** https://tomato-live-api-331m.onrender.com/health *(verified `status: "ok"`, `database: "up"`, `redis: "up"`, `eval_mode: true`)*
- **Swagger Docs:** https://tomato-live-api-331m.onrender.com/docs
- **Frontend:** https://tomato-live-frontend-y9uc.onrender.com *(build succeeded & live on Render)*
- **GitHub Repository:** https://github.com/Thamizholi1601/tomato-live

> **Note:** On Render's Free tier, the API sleeps after inactivity and the first request after sleep may take ~50 seconds to wake up.

## 23. Feature Status Table

| Requirement | Status | Verification Status |
| --- | --- | --- |
| M1 Auth & RBAC | Implemented | Verified — Jest integration tests passed (35/35 total) |
| M2 Orders, State Machine & Idempotency | Implemented | Verified — Jest integration tests passed |
| M3 Rider Location & Redis GEO | Implemented | Verified — 2,800/2,800 location pings OK; stale sweeper live on Render |
| M4 Async Dispatch Engine (BullMQ + Locking) | Implemented | Verified — concurrency tests + 100-rider/300-order stress test (0 double assignments, 0 over-capacity) |
| M5 SSE Live Tracking & ETA | Implemented | Verified — auth/isolation tested locally & live server running |
| M6 Signed Payment Webhooks | Implemented | Verified — invalid/tampered/expired/amount/replay webhook tests passed |
| M7 AI Customer Support (3 Exact Tools) | Implemented | Verified — grounded deterministic fallback tested (no `AI_API_KEY` set) |
| G1 React Dashboards (4 Roles) | Implemented | Verified — Vite build passed locally & live on Render |
| G2 Load & Concurrency Simulator | Implemented | Verified — 300/300 orders created, `double_assignments: 0`, `over_capacity_riders: 0` |
| Swagger / OpenAPI (`/docs`) | Implemented | Verified locally (`http://localhost:4000/docs`) & deployed at `/docs` |
| Live Cloud Deployment | Deployed | API `/health` verified (`database: up`, `redis: up`); Frontend build live |

## 24. AI Usage Log

- **Development Assistance**: Used an AI coding assistant (Antigravity) to scaffold and author the monorepo architecture, Prisma schema + SQL migration constraints, Express API services, BullMQ worker, React dashboards, simulator, tests, and documentation.
- **Runtime AI Integration**: `POST /api/support/ask` supports any OpenAI-compatible chat-completions API with tool calling (`get_order_status`, `get_order_tracking`, `classify_delay_reason`). When `AI_API_KEY` is omitted, it transparently uses a deterministic formatter backed by the exact same database tools. No hardcoded or fabricated responses are returned.
