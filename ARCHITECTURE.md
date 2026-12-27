# Tomato Live — Architecture Document

This document explains the system architecture, database schema, concurrency guarantees, asynchronous dispatch engine, security controls, and scalability trade-offs for **Tomato Live**.

---

## 1. System Architecture

```mermaid
flowchart LR
  subgraph Clients
    Cust["Customer Dashboard (React)"]
    Rest["Restaurant Console (React)"]
    Rider["Rider Console (React)"]
    Admin["Admin Center (React)"]
    Sim["Load Simulator / Evaluator"]
    PGW["Payment Provider Webhook"]
  end

  subgraph RenderServices["Backend Services"]
    API["Express API + SSE Server\n(src/server.ts)"]
    Worker["BullMQ Dispatch Worker\n(src/worker.ts)"]
  end

  subgraph DataLayer["Managed Data Layer"]
    PG[("PostgreSQL\n(Authoritative State)")]
    Redis[("Redis\n(GEO + Pub/Sub + BullMQ)")]
  end

  AI["OpenAI-Compatible LLM API\n(Optional; Deterministic Fallback)"]

  Cust --> API
  Rest --> API
  Rider --> API
  Admin --> API
  Sim --> API
  PGW -->|"HMAC-SHA256 raw body"| API

  API -->|"Transactions & Locks"| PG
  API -->|"GEOADD / Enqueue / Publish"| Redis
  API -->|"Tool Calling"| AI

  Worker -->|"Consume Dispatch / Timeout / Sweeper"| Redis
  Worker -->|"SELECT FOR UPDATE / Atomic Updates"| PG
  Worker -->|"GEOSEARCH / Publish Events"| Redis
  Redis -.->|"Pub/Sub Fanout"| API
  API -.->|"SSE Tracking Stream"| Cust
```

---

## 2. Backend Module Responsibilities

| Module | Responsibility |
| --- | --- |
| `src/config/` | Zod-validated environment variables, Prisma client, Redis clients/options, Pino logger, OpenAPI spec |
| `src/middleware/` | JWT auth (`authenticate`, `authenticateSSE`), RBAC (`authorize`), Zod validation, consistent error & 404 handlers |
| `src/routes/` | Express routers for auth, restaurants, orders, riders, payments (raw body before JSON), AI support, admin, and conditional eval |
| `src/controllers/` | Thin HTTP & SSE transport adapters delegating business logic to services |
| `src/services/` | Core domain logic: `authService`, `orderService`, `paymentService`, `riderService`, `dispatchService`, `supportService`, `supportTools`, `metricsService` |
| `src/queues/` | BullMQ queue definitions (`dispatch-order`, `dispatch-timeout`, `rider-cleanup`, `location-retention`) and repeatable job registration |
| `src/workers/` | BullMQ worker consumers for async dispatch, 30s timeouts, 60s stale-rider sweeper, and 24h location history retention |
| `src/events/` | Shared Redis Pub/Sub multiplexer (`trackingPubSub`) ensuring 1 subscriber connection per API process for thousands of SSE streams |
| `src/integrations/` | `MockPaymentProvider` signing demo webhook payloads server-side without exposing secrets to the browser |
| `src/utils/` | Error hierarchy, HMAC-SHA256 timing-safe verification, canonical JSON hashing, Haversine distance & ETA, order state machine |

---

## 3. Database Entity-Relationship Diagram

```mermaid
erDiagram
  User ||--o| Restaurant : owns
  User ||--o| Rider : owns
  User ||--o{ Order : places
  User ||--o{ IdempotencyRecord : owns
  Restaurant ||--o{ MenuItem : offers
  Restaurant ||--o{ Order : receives
  Rider ||--o{ Order : delivers
  Rider ||--o{ RiderLocation : records
  Rider ||--o{ DispatchOffer : receives
  Order ||--o{ OrderItem : contains
  Order ||--o{ DispatchOffer : dispatches
  Order ||--o{ Payment : settles
  Order ||--o{ OrderStatusHistory : logs
  WebhookEvent
```

### Critical Database-Level Constraints (in Migration SQL)

1. **`Rider_capacity_positive`**: `CHECK ("capacity" > 0)`
2. **`Rider_active_order_count_bounds`**: `CHECK ("activeOrderCount" >= 0 AND "activeOrderCount" <= "capacity")`
3. **`dispatch_offers_one_accepted_per_order`**: partial unique index on `"DispatchOffer"("orderId") WHERE "status" = 'ACCEPTED'`
4. **`dispatch_offers_one_pending_per_order`**: partial unique index on `"DispatchOffer"("orderId") WHERE "status" = 'PENDING'`
5. **`IdempotencyRecord_key_customerId_key`**: unique composite `(key, customerId)`
6. **`WebhookEvent_providerEventId_key`**: unique `providerEventId`
7. **`Payment_providerEventId_key`**: unique `providerEventId`

---

## 4. Order Lifecycle State Machine

```mermaid
stateDiagram-v2
  [*] --> PENDING_PAYMENT : POST /api/orders
  PENDING_PAYMENT --> PLACED : Verified payment.succeeded webhook
  PENDING_PAYMENT --> CANCELLED : Customer / Admin
  PLACED --> ACCEPTED : Restaurant / Admin
  PLACED --> CANCELLED : Customer / Restaurant / Admin
  ACCEPTED --> READY : Restaurant / Admin (enqueues BullMQ dispatch)
  ACCEPTED --> CANCELLED : Restaurant / Admin
  READY --> PICKED_UP : Assigned Rider / Admin
  READY --> CANCELLED : Restaurant / Admin (releases rider capacity)
  PICKED_UP --> DELIVERED : Assigned Rider / Admin (releases rider capacity)
  DELIVERED --> [*]
  CANCELLED --> [*]
```

---

## 5. Asynchronous Dispatch Sequence

```mermaid
sequenceDiagram
  autonumber
  participant R as Restaurant
  participant API as Express API
  participant DB as PostgreSQL
  participant Q as BullMQ / Redis
  participant W as Dispatch Worker
  participant RD as Rider

  R->>API: POST /api/orders/:id/status { status: "READY" }
  API->>DB: TX: Lock Order, set READY, log history
  API->>Q: Enqueue dispatch-order job (async)
  API-->>R: 200 OK (never dispatches in HTTP)

  W->>Q: Consume dispatch-order job
  W->>Q: GEOSEARCH riders:geo BYRADIUS 5..25 km ASC
  W->>DB: Verify ONLINE, fresh ping (<=60s), activeOrderCount < capacity
  W->>DB: TX: Lock Order FOR UPDATE + create PENDING offer (expires +30s)
  W->>Q: Schedule delayed dispatch-timeout (30,000 ms)
  W->>Q: Publish offer notification to rider:offers:<riderId>

  alt Rider accepts within 30s
    RD->>API: POST /api/riders/:id/offers/:offerId/accept
    API->>DB: TX: Lock Offer -> Order -> Rider FOR UPDATE
    API->>DB: Atomic conditional UPDATEs (Order, Rider, Offer)
    API-->>RD: 200 OK (assigned)
  else Rider rejects
    RD->>API: POST /api/riders/:id/offers/:offerId/reject
    API->>DB: Mark REJECTED
    API->>Q: Enqueue next dispatch-order (excluded rider)
  else 30s Timeout fires
    W->>Q: Consume dispatch-timeout job
    W->>DB: TX: Lock Offer -> Order FOR UPDATE
    Note over W,DB: If already ACCEPTED/assigned -> no-op!
    W->>DB: Mark EXPIRED
    W->>Q: Enqueue next dispatch-order (excluded rider)
  end
```

---

## 6. Payment Webhook Security Sequence

```mermaid
sequenceDiagram
  participant PGW as Payment Provider
  participant API as Express (/api/payments/webhook)
  participant DB as PostgreSQL
  participant Redis as Redis Pub/Sub

  PGW->>API: POST raw JSON + X-Signature: t=...,v1=...
  Note over API: express.raw() captures exact bytes BEFORE express.json()
  API->>API: Parse t & v1; check |now - t| <= 300s
  API->>API: Compute HMAC-SHA256(secret, t + "." + rawBody)
  API->>API: crypto.timingSafeEqual(expected, actual)
  API->>DB: TX: Check WebhookEvent(providerEventId)
  alt Duplicate event ID
    API-->>PGW: 200 { received: true, duplicate: true }
  else New valid event
    API->>DB: Lock Order FOR UPDATE; validate amount == total
    API->>DB: Insert WebhookEvent + Payment; PENDING_PAYMENT -> PLACED
    API->>Redis: Publish order:tracking:<orderId> status update
    API-->>PGW: 200 { received: true, order_status: "PLACED" }
  end
```

---

## 7. Real-Time SSE Tracking & AI Tool-Calling Flow

### SSE Tracking (`GET /api/orders/:id/track`)
1. Authenticates JWT (`Authorization: Bearer` header or `?token=` fallback for browser `EventSource`).
2. Verifies ownership (customer owns order, restaurant owns order, assigned rider, or `ADMIN`).
3. Immediately emits `snapshot` and `location` from PostgreSQL (never fabricates coordinates).
4. Subscribes via the single shared `trackingPubSub` Redis subscriber connection (`order:tracking:<orderId>`).
5. Sends `heartbeat` every 15s and unsubscribes on client `close`/`error`.

### AI Customer Support (`POST /api/support/ask`)
1. Verifies ownership of `orderId` **before** calling any AI model or tool.
2. Exposes three server-side tools with exact names:
   - `get_order_status`
   - `get_order_tracking`
   - `classify_delay_reason` (`PAYMENT_DELAY`, `RESTAURANT_PREPARATION_DELAY`, `RIDER_UNAVAILABLE`, `DISPATCH_DELAY`, `RIDER_MOVEMENT_DELAY`, `UNKNOWN`)
3. Forces the server-verified `orderId` on every tool call so prompt injection can never read another customer's order.
4. When `AI_API_KEY` is configured, uses an OpenAI-compatible tool-calling loop; otherwise uses a transparent deterministic formatter backed by the exact same three real-data tools.

---

## 8. Deep-Dive Answers to Core Engineering Questions

### 1. How is double assignment prevented?
Defense-in-depth across four layers:
1. **Consistent row-level locking (`FOR UPDATE`)** in strict order: `DispatchOffer` → `Order` → `Rider` inside a single PostgreSQL transaction (structurally avoids deadlocks, plus automatic retry on `40P01`/`40001`).
2. **Conditional SQL updates**: `UPDATE "Order" SET "assignedRiderId" = $riderId WHERE id = $orderId AND "assignedRiderId" IS NULL AND status = 'READY'` — checking `rowCount === 1`.
3. **Partial unique indexes**: `dispatch_offers_one_accepted_per_order` and `dispatch_offers_one_pending_per_order` make duplicate accepted or pending offers physically impossible even if application code had a bug.
4. **Atomic capacity guard**: `UPDATE "Rider" SET "activeOrderCount" = "activeOrderCount" + 1 ... WHERE id = $riderId AND "activeOrderCount" < "capacity"` backed by `CHECK ("activeOrderCount" <= "capacity")`.

### 2. What happens when a rider accepts after 30 seconds?
Inside the accept transaction, PostgreSQL itself evaluates `("expiresAt" <= NOW()) AS "isExpired"` using the authoritative database clock (never the client clock or Node event loop clock). If expired, the offer is transitioned to `EXPIRED`, a fresh re-dispatch job is enqueued for the next eligible rider after commit, and the late rider receives `409 OFFER_EXPIRED`. If the BullMQ timeout worker runs first, it marks the offer `EXPIRED` and re-dispatches; if the rider accepted just before timeout, the timeout worker sees `status !== 'PENDING'` / `assignedRiderId !== null` and exits without touching the assigned order.

### 3. How do rider location writes scale at 50,000 orders/day?
- High-frequency 5-second pings update **Redis GEO** (`GEOADD riders:geo lng lat riderId`) in $O(\log N)$ memory and a single authoritative row update on `Rider`.
- Historical rows in `RiderLocation` are **sampled** (written at most every 15 seconds OR when the rider moves ≥ 50 meters) to avoid write amplification.
- A repeatable BullMQ retention job prunes `RiderLocation` rows older than 24 hours.
- A repeatable 15-second sweeper detects riders silent > 60 seconds, marks them `OFFLINE` in PostgreSQL, and removes them from Redis GEO so offline riders are never offered orders.
- SSE broadcasts use a **single Redis subscriber multiplexer** per Node process instead of one Redis connection per customer.

### 4. How does the dispatch worker handle simultaneous jobs?
- BullMQ runs configurable worker concurrency (`DISPATCH_CONCURRENCY`, default 10) in a separate worker process (`src/worker.ts`) decoupled from HTTP traffic.
- Jobs are durable in Redis with deterministic `jobId`s and exponential retry backoff.
- Every `processDispatchJob` execution is **idempotent**: it checks PostgreSQL state before creating an offer, locks the `Order` row `FOR UPDATE`, and relies on the partial unique index `dispatch_offers_one_pending_per_order`.
- When all nearby riders are busy/unavailable, the job re-queues itself with bounded exponential backoff (up to 30s delay, `DISPATCH_MAX_ATTEMPTS`) while keeping the order in `READY` status so no order is silently dropped.

### 5. How are payment webhook replay attacks prevented?
Three independent defenses:
1. **Exact raw-body HMAC-SHA256 verification**: `express.raw()` captures untouched bytes on `/api/payments/webhook` before `express.json()` runs globally.
2. **Timing-safe comparison + timestamp replay window**: `crypto.timingSafeEqual` prevents timing side-channels, and timestamps outside `±WEBHOOK_REPLAY_WINDOW_SECONDS` (default ±300s) are rejected with `401 WEBHOOK_TIMESTAMP_EXPIRED`.
3. **Unique `WebhookEvent.providerEventId`**: recorded inside the same PostgreSQL transaction as `Payment` and `Order` updates. Replaying the same event ID never creates a duplicate payment or mutates order state a second time.

---

## 9. Scalability & Engineering Trade-offs

- **PostgreSQL as source of truth vs Redis GEO for speed**: Redis GEO gives sub-millisecond radius queries, but can drift briefly if a process crashes; re-validating eligibility and capacity in PostgreSQL guarantees correctness without sacrificing speed.
- **SSE over WebSockets**: Order tracking is primarily server-to-client push. SSE works cleanly over standard HTTP/1.1 & HTTP/2, traverses reverse proxies effortlessly with `X-Accel-Buffering: no`, and has built-in browser reconnect.
- **Deterministic AI fallback**: When no external LLM key is configured (e.g., local grading environments), the support endpoint remains completely honest and useful by formatting output from the exact same three database-backed tools rather than fabricating answers.
- **Modular monolith + separate worker**: Running API and BullMQ worker from the same codebase simplifies deployment, shared types, and interview clarity while scaling dispatch throughput independently of HTTP latency.
