# Tomato Live — API Reference

Interactive Swagger UI is served at **`/docs`** and the raw OpenAPI 3.0 JSON specification at **`/docs.json`**.

## Error Response Format

All error responses use one consistent envelope:

```json
{
  "success": false,
  "error": {
    "code": "ERROR_CODE",
    "message": "Human-readable explanation"
  }
}
```

## Authentication

Pass a JWT bearer token on protected endpoints:

```http
Authorization: Bearer <jwt-token>
```

For browser `EventSource` SSE connections on `GET /api/orders/:id/track`, `?token=<jwt-token>` is also accepted as a fallback because `EventSource` cannot set custom request headers.

## Endpoints Summary

| Method | Path | Auth / Role | Purpose |
| --- | --- | --- | --- |
| `GET` | `/health` | Public | API, PostgreSQL, and Redis health check |
| `GET` | `/api/health` | Public | Alias for `/health` |
| `GET` | `/docs` | Public | Swagger UI interactive documentation |
| `GET` | `/docs.json` | Public | OpenAPI 3.0 JSON schema |
| `POST` | `/api/auth/register` | Public | Register `CUSTOMER`, `RESTAURANT`, `RIDER`, or `ADMIN` |
| `POST` | `/api/auth/login` | Public | Authenticate and receive JWT |
| `GET` | `/api/auth/me` | Any authenticated | Get current user profile |
| `GET` | `/api/restaurants` | Public | List active restaurants & menu items |
| `POST` | `/api/orders` | `CUSTOMER` | Create order in `PENDING_PAYMENT` (requires `Idempotency-Key`) |
| `GET` | `/api/orders` | Any authenticated | List role-scoped orders |
| `GET` | `/api/orders/:id` | Owner / Assigned / `ADMIN` | Get order details |
| `POST` | `/api/orders/:id/status` | Role-scoped | Transition order status (`READY` enqueues async dispatch) |
| `GET` | `/api/orders/:id/track` | Owner / Assigned / `ADMIN` | Live SSE tracking stream (location, status, ETA, heartbeat) |
| `GET` | `/api/riders/:id` | Owning `RIDER` / `ADMIN` | Rider profile and capacity status |
| `POST` | `/api/riders/:id/location` | Owning `RIDER` | Update rider GPS coordinates in Redis GEO + PostgreSQL |
| `GET` | `/api/riders/:id/offers` | Owning `RIDER` / `ADMIN` | List valid non-expired `PENDING` offers (`offer_id`, `order_id`) |
| `POST` | `/api/riders/:id/offers/:offerId/accept` | Owning `RIDER` | Transaction-safe offer acceptance |
| `POST` | `/api/riders/:id/offers/:offerId/reject` | Owning `RIDER` | Reject offer and immediately re-dispatch |
| `GET` | `/api/riders/:id/orders` | Owning `RIDER` / `ADMIN` | List assigned orders |
| `POST` | `/api/payments/webhook` | HMAC `X-Signature` | Raw-body verified payment webhook with replay protection |
| `POST` | `/api/payments/mock-initiate` | `CUSTOMER` / `ADMIN` | Server-side mock webhook helper (when enabled) |
| `POST` | `/api/support/ask` | Owning `CUSTOMER` / `ADMIN` | Tool-calling AI customer support |
| `POST` | `/api/eval/actors` | `EVAL_MODE=true` only | Create riders, restaurants, customers with working JWTs |
| `GET` | `/api/admin/metrics` | `ADMIN` | Order, rider, offer, and dispatch metrics |
| `GET` | `/api/admin/riders` | `ADMIN` | List riders |
| `GET` | `/api/admin/orders` | `ADMIN` | List orders |
| `GET` | `/api/admin/dispatch` | `ADMIN` | List recent dispatch offers |

## Evaluation Endpoint Contracts

### 1. `POST /api/eval/actors` (only when `EVAL_MODE=true`)

Request:

```json
{
  "riders": 10,
  "restaurants": 2,
  "customers": 5,
  "near": { "lat": 13.0827, "lng": 80.2707 },
  "rider_capacity": 2
}
```

Response (`201`):

```json
{
  "riders": [{ "id": "rider-id", "token": "jwt-token", "capacity": 2 }],
  "restaurants": [{ "id": "restaurant-id", "token": "jwt-token" }],
  "customers": [{ "id": "customer-id", "token": "jwt-token" }]
}
```

### 2. `GET /api/riders/:id/offers`

Response (`200`):

```json
{
  "offers": [
    {
      "offer_id": "offer-id",
      "order_id": "order-id",
      "status": "PENDING",
      "expires_at": "2026-12-27T10:00:30.000Z",
      "distance_km": 0.42,
      "order_total": 100,
      "restaurant_name": "Eval Restaurant 1"
    }
  ]
}
```

### 3. `POST /api/payments/webhook`

Header:

```http
X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
```

Body:

```json
{
  "id": "event-id",
  "type": "payment.succeeded",
  "data": {
    "order_id": "order-id",
    "amount": 100
  }
}
```

- Verifies exact raw HTTP request bytes (mounted before global `express.json()`).
- Uses `crypto.timingSafeEqual` for signature comparison.
- Enforces `WEBHOOK_REPLAY_WINDOW_SECONDS` (default 300s).
- Rejects amount mismatch with `400 PAYMENT_AMOUNT_MISMATCH`.
- Deduplicates replayed `id` via unique `WebhookEvent.providerEventId` and returns `200` with `{ "received": true, "duplicate": true }` without creating duplicate payments or mutating order state twice.

## Order Lifecycle & Payment Prerequisite

```text
PENDING_PAYMENT --(payment.succeeded webhook)--> PLACED --> ACCEPTED --> READY --> PICKED_UP --> DELIVERED
```

- Creating an order places it in `PENDING_PAYMENT`.
- Restaurants **cannot** accept an order until a valid signed `payment.succeeded` webhook transitions it to `PLACED`.
- Marking an order `READY` commits the status update in PostgreSQL and enqueues an asynchronous BullMQ dispatch job (never runs dispatch inside the HTTP request).
- Cancellation rules: allowed for `PENDING_PAYMENT` (customer/admin), `PLACED` (customer/restaurant/admin), `ACCEPTED` (restaurant/admin), and `READY` (restaurant/admin). Forbidden after `PICKED_UP` or `DELIVERED`.
