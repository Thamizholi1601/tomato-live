import crypto from 'crypto';

const BASE_URL = (process.argv[2] || process.env.API_BASE_URL || 'https://tomato-live-api-331m.onrender.com').replace(/\/+$/, '');
const WEBHOOK_SECRET = process.env.PAYMENT_WEBHOOK_SECRET || 'whsec_aiopen_r2_test';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@tomatolive.dev';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TomatoLive123!';

// Isolated coordinates far away (>100 km) from Chennai seeded/previous actors
// so our test rider is guaranteed to be the nearest eligible rider.
const TEST_LAT = 11.4 + Math.random() * 0.3;
const TEST_LNG = 77.4 + Math.random() * 0.3;

const results = [];
let failed = 0;

function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  if (!ok) failed += 1;
  const icon = ok ? 'PASS' : 'FAIL';
  console.log(`[${icon}] ${name}${detail ? ` — ${detail}` : ''}`);
}

function assert(name, condition, detail = '') {
  record(name, Boolean(condition), detail);
  return Boolean(condition);
}

function signWebhook(rawBody, timestampSec = Math.floor(Date.now() / 1000)) {
  const sig = crypto
    .createHmac('sha256', WEBHOOK_SECRET)
    .update(`${timestampSec}.${rawBody}`, 'utf8')
    .digest('hex');
  return `t=${timestampSec},v1=${sig}`;
}

async function req(path, { method = 'GET', token, headers = {}, body, rawBody } = {}) {
  const finalHeaders = { ...headers };
  if (token) finalHeaders.Authorization = `Bearer ${token}`;
  let payload;
  if (rawBody !== undefined) {
    payload = rawBody;
    if (!finalHeaders['Content-Type']) finalHeaders['Content-Type'] = 'application/json';
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    if (!finalHeaders['Content-Type']) finalHeaders['Content-Type'] = 'application/json';
  }

  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: finalHeaders,
    body: payload,
  });

  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // non-JSON response (e.g. HTML)
  }
  return { status: res.status, headers: res.headers, text, json };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readSSEFirstEvents(orderId, token, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const events = [];
  let buffer = '';

  try {
    const res = await fetch(`${BASE_URL}/api/orders/${orderId}/track`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' },
      signal: controller.signal,
    });
    if (!res.ok) {
      return { status: res.status, events };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();

    while (events.length < 2) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const chunks = buffer.split('\n\n');
      buffer = chunks.pop() || '';
      for (const chunk of chunks) {
        const lines = chunk.split('\n');
        const evtLine = lines.find((l) => l.startsWith('event:'));
        const dataLine = lines.find((l) => l.startsWith('data:'));
        if (evtLine && dataLine) {
          events.push({
            event: evtLine.slice(6).trim(),
            data: JSON.parse(dataLine.slice(5).trim()),
          });
        }
      }
    }
    return { status: res.status, events };
  } catch (err) {
    if (err.name === 'AbortError') return { status: 200, events };
    return { status: 0, events, error: err.message };
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

async function main() {
  console.log(`\n=== Tomato Live Public API E2E Verification ===`);
  console.log(`Target: ${BASE_URL}`);
  console.log(`Test Coords: (${TEST_LAT.toFixed(4)}, ${TEST_LNG.toFixed(4)})\n`);

  // 1. Health & Docs
  const health = await req('/health');
  assert(
    'GET /health returns 200 with DB & Redis up & eval_mode=true',
    health.status === 200 && health.json?.status === 'ok' && health.json?.database === 'up' && health.json?.redis === 'up' && health.json?.eval_mode === true,
    `status=${health.status} body=${health.text}`
  );

  const docs = await req('/docs/');
  assert('GET /docs/ serves Swagger UI (200)', docs.status === 200, `status=${docs.status}`);

  const docsJson = await req('/docs.json');
  assert('GET /docs.json serves OpenAPI spec', docsJson.status === 200 && docsJson.json?.openapi, `status=${docsJson.status} openapi=${docsJson.json?.openapi}`);

  // 2. Provision actors via required eval hook
  const actorsRes = await req('/api/eval/actors', {
    method: 'POST',
    body: {
      riders: 2,
      restaurants: 1,
      customers: 2,
      near: { lat: TEST_LAT, lng: TEST_LNG },
      rider_capacity: 2,
    },
  });
  if (!assert('POST /api/eval/actors creates 2 riders, 1 restaurant, 2 customers', actorsRes.status === 201 && actorsRes.json?.riders?.length === 2 && actorsRes.json?.restaurants?.length === 1 && actorsRes.json?.customers?.length === 2, `status=${actorsRes.status}`)) {
    console.error('Aborting: could not create eval actors:', actorsRes.text);
    process.exit(1);
  }

  const [rider1, rider2] = actorsRes.json.riders;
  const [restaurant] = actorsRes.json.restaurants;
  const [customer1, customer2] = actorsRes.json.customers;

  // Move rider2 slightly further away so rider1 is strictly nearest
  await req(`/api/riders/${rider1.id}/location`, {
    method: 'POST',
    token: rider1.token,
    body: { latitude: TEST_LAT + 0.0005, longitude: TEST_LNG + 0.0005 },
  });
  await req(`/api/riders/${rider2.id}/location`, {
    method: 'POST',
    token: rider2.token,
    body: { latitude: TEST_LAT + 0.02, longitude: TEST_LNG + 0.02 },
  });

  // 3. Verify JWT role profiles & Admin login
  const meCust = await req('/api/auth/me', { token: customer1.token });
  assert('CUSTOMER JWT valid with role=CUSTOMER', meCust.status === 200 && meCust.json?.role === 'CUSTOMER', `role=${meCust.json?.role}`);
  const meRest = await req('/api/auth/me', { token: restaurant.token });
  assert('RESTAURANT JWT valid with role=RESTAURANT', meRest.status === 200 && meRest.json?.role === 'RESTAURANT', `role=${meRest.json?.role}`);
  const meRider = await req('/api/auth/me', { token: rider1.token });
  assert('RIDER JWT valid with role=RIDER', meRider.status === 200 && meRider.json?.role === 'RIDER', `role=${meRider.json?.role}`);

  const adminLogin = await req('/api/auth/login', {
    method: 'POST',
    body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  const adminToken = adminLogin.json?.token;
  assert('ADMIN login returns JWT with role=ADMIN', adminLogin.status === 200 && adminLogin.json?.user?.role === 'ADMIN' && Boolean(adminToken), `status=${adminLogin.status}`);

  // 4. Unauthenticated & RBAC authorization checks
  const unauth = await req('/api/orders');
  assert('Unauthenticated GET /api/orders -> 401', unauth.status === 401, `status=${unauth.status}`);

  const custAdmin = await req('/api/admin/metrics', { token: customer1.token });
  assert('CUSTOMER blocked from /api/admin/metrics -> 403', custAdmin.status === 403, `status=${custAdmin.status}`);

  const restRiderLoc = await req(`/api/riders/${rider1.id}/location`, {
    method: 'POST',
    token: restaurant.token,
    body: { latitude: TEST_LAT, longitude: TEST_LNG },
  });
  assert('RESTAURANT blocked from updating rider location -> 403', restRiderLoc.status === 403, `status=${restRiderLoc.status}`);

  const wrongRiderLoc = await req(`/api/riders/${rider1.id}/location`, {
    method: 'POST',
    token: rider2.token,
    body: { latitude: TEST_LAT, longitude: TEST_LNG },
  });
  assert('RIDER2 blocked from updating RIDER1 location -> 403', wrongRiderLoc.status === 403, `status=${wrongRiderLoc.status}`);

  // 5. Order creation & Idempotency
  const missingIdem = await req('/api/orders', {
    method: 'POST',
    token: customer1.token,
    body: { restaurantId: restaurant.id, items: [{ itemName: 'Eval Dish', quantity: 1 }] },
  });
  assert('POST /api/orders without Idempotency-Key -> 400', missingIdem.status === 400, `status=${missingIdem.status} code=${missingIdem.json?.error?.code}`);

  const idemKey = `e2e-${crypto.randomUUID()}`;
  const orderPayload = {
    restaurantId: restaurant.id,
    items: [{ itemName: 'Eval Dish', quantity: 2, unitPrice: 1 }], // DB price is 100 -> total must be 200
    deliveryLatitude: TEST_LAT + 0.01,
    deliveryLongitude: TEST_LNG + 0.01,
    deliveryAddress: 'E2E Test Destination',
  };

  const order1 = await req('/api/orders', {
    method: 'POST',
    token: customer1.token,
    headers: { 'Idempotency-Key': idemKey },
    body: orderPayload,
  });
  const orderId = order1.json?.id;
  assert(
    'CUSTOMER creates order (PENDING_PAYMENT, server total=200)',
    order1.status === 201 && orderId && order1.json?.status === 'PENDING_PAYMENT' && order1.json?.total === 200,
    `status=${order1.status} orderStatus=${order1.json?.status} total=${order1.json?.total}`
  );

  const orderReplay = await req('/api/orders', {
    method: 'POST',
    token: customer1.token,
    headers: { 'Idempotency-Key': idemKey },
    body: orderPayload,
  });
  assert('Same Idempotency-Key + same payload returns original order', orderReplay.status === 201 && orderReplay.json?.id === orderId, `status=${orderReplay.status} sameId=${orderReplay.json?.id === orderId}`);

  const orderConflict = await req('/api/orders', {
    method: 'POST',
    token: customer1.token,
    headers: { 'Idempotency-Key': idemKey },
    body: { ...orderPayload, items: [{ itemName: 'Eval Dish', quantity: 3 }] },
  });
  assert('Same Idempotency-Key + changed payload -> 409', orderConflict.status === 409, `status=${orderConflict.status}`);

  // Cross-customer isolation
  const cust2Order = await req(`/api/orders/${orderId}`, { token: customer2.token });
  assert('CUSTOMER2 blocked from viewing CUSTOMER1 order -> 403', cust2Order.status === 403, `status=${cust2Order.status}`);

  // 6. Payment prerequisite guard
  const acceptBeforePay = await req(`/api/orders/${orderId}/status`, {
    method: 'POST',
    token: restaurant.token,
    body: { status: 'ACCEPTED' },
  });
  assert('RESTAURANT cannot accept PENDING_PAYMENT order -> 409', acceptBeforePay.status === 409 && acceptBeforePay.json?.error?.code === 'PAYMENT_REQUIRED', `status=${acceptBeforePay.status} code=${acceptBeforePay.json?.error?.code}`);

  // 7. Signed payment webhook security checks
  const forgedBody = JSON.stringify({ id: `evt_bad_${crypto.randomUUID()}`, type: 'payment.succeeded', data: { order_id: orderId, amount: 200 } });
  const forgedRes = await req('/api/payments/webhook', {
    method: 'POST',
    headers: { 'X-Signature': `t=${Math.floor(Date.now() / 1000)},v1=${'a'.repeat(64)}` },
    rawBody: forgedBody,
  });
  assert('Forged webhook signature rejected -> 401', forgedRes.status === 401, `status=${forgedRes.status}`);

  const origBody = JSON.stringify({ id: `evt_tam_${crypto.randomUUID()}`, type: 'payment.succeeded', data: { order_id: orderId, amount: 200 } });
  const origSig = signWebhook(origBody);
  const tamperedRes = await req('/api/payments/webhook', {
    method: 'POST',
    headers: { 'X-Signature': origSig },
    rawBody: origBody.replace('200', '201'),
  });
  assert('Tampered webhook body rejected -> 401', tamperedRes.status === 401, `status=${tamperedRes.status}`);

  const oldBody = JSON.stringify({ id: `evt_old_${crypto.randomUUID()}`, type: 'payment.succeeded', data: { order_id: orderId, amount: 200 } });
  const oldSig = signWebhook(oldBody, Math.floor(Date.now() / 1000) - 900);
  const oldRes = await req('/api/payments/webhook', {
    method: 'POST',
    headers: { 'X-Signature': oldSig },
    rawBody: oldBody,
  });
  assert('Expired webhook timestamp rejected -> 401', oldRes.status === 401, `status=${oldRes.status}`);

  const wrongAmtBody = JSON.stringify({ id: `evt_amt_${crypto.randomUUID()}`, type: 'payment.succeeded', data: { order_id: orderId, amount: 99 } });
  const wrongAmtRes = await req('/api/payments/webhook', {
    method: 'POST',
    headers: { 'X-Signature': signWebhook(wrongAmtBody) },
    rawBody: wrongAmtBody,
  });
  assert('Incorrect payment amount rejected -> 400', wrongAmtRes.status === 400, `status=${wrongAmtRes.status}`);

  // Valid payment.succeeded webhook
  const validEvtId = `evt_ok_${crypto.randomUUID()}`;
  const validBody = JSON.stringify({ id: validEvtId, type: 'payment.succeeded', data: { order_id: orderId, amount: 200 } });
  const validSig = signWebhook(validBody);
  const payOk = await req('/api/payments/webhook', {
    method: 'POST',
    headers: { 'X-Signature': validSig },
    rawBody: validBody,
  });
  assert('Valid payment.succeeded transitions order to PLACED', payOk.status === 200 && payOk.json?.order_status === 'PLACED', `status=${payOk.status} orderStatus=${payOk.json?.order_status}`);

  const replayPay = await req('/api/payments/webhook', {
    method: 'POST',
    headers: { 'X-Signature': validSig },
    rawBody: validBody,
  });
  assert('Replayed webhook handled idempotently (duplicate=true)', replayPay.status === 200 && replayPay.json?.duplicate === true, `status=${replayPay.status} duplicate=${replayPay.json?.duplicate}`);

  // 8. Restaurant transitions (RBAC + illegal jump + READY async dispatch)
  const custAccept = await req(`/api/orders/${orderId}/status`, {
    method: 'POST',
    token: customer1.token,
    body: { status: 'ACCEPTED' },
  });
  assert('CUSTOMER cannot mark order ACCEPTED -> 403', custAccept.status === 403, `status=${custAccept.status}`);

  const illegalJump = await req(`/api/orders/${orderId}/status`, {
    method: 'POST',
    token: restaurant.token,
    body: { status: 'DELIVERED' },
  });
  assert('Illegal transition PLACED -> DELIVERED rejected -> 409', illegalJump.status === 409, `status=${illegalJump.status}`);

  const acceptOk = await req(`/api/orders/${orderId}/status`, {
    method: 'POST',
    token: restaurant.token,
    body: { status: 'ACCEPTED' },
  });
  assert('RESTAURANT marks order ACCEPTED', acceptOk.status === 200 && acceptOk.json?.status === 'ACCEPTED', `status=${acceptOk.status}`);

  const readyOk = await req(`/api/orders/${orderId}/status`, {
    method: 'POST',
    token: restaurant.token,
    body: { status: 'READY' },
  });
  assert('RESTAURANT marks order READY (async dispatch enqueued)', readyOk.status === 200 && readyOk.json?.status === 'READY', `status=${readyOk.status}`);

  // 9. Poll GET /api/riders/:id/offers for async BullMQ offer (up to 15s)
  let foundOffer = null;
  let assignedRider = null;
  for (let i = 0; i < 15; i++) {
    await sleep(1000);
    for (const candidate of [rider1, rider2]) {
      const offersRes = await req(`/api/riders/${candidate.id}/offers`, { token: candidate.token });
      const match = offersRes.json?.offers?.find((o) => o.order_id === orderId);
      if (match) {
        foundOffer = match;
        assignedRider = candidate;
        break;
      }
    }
    if (foundOffer) break;
  }
  assert(
    'Async BullMQ worker delivers offer to nearest eligible rider',
    Boolean(foundOffer && assignedRider?.id === rider1.id),
    foundOffer ? `offer_id=${foundOffer.offer_id} rider=${assignedRider.id} (expected nearest ${rider1.id})` : 'No offer arrived within 15s'
  );

  if (foundOffer && assignedRider) {
    // 10. Wrong rider cannot accept offer
    const otherRider = assignedRider.id === rider1.id ? rider2 : rider1;
    const stealAttempt = await req(`/api/riders/${otherRider.id}/offers/${foundOffer.offer_id}/accept`, {
      method: 'POST',
      token: otherRider.token,
    });
    assert('Other rider blocked from accepting offer -> 403', stealAttempt.status === 403, `status=${stealAttempt.status}`);

    // Parallel double-accept race test on the LIVE server
    const [a1, a2] = await Promise.all([
      req(`/api/riders/${assignedRider.id}/offers/${foundOffer.offer_id}/accept`, { method: 'POST', token: assignedRider.token }),
      req(`/api/riders/${assignedRider.id}/offers/${foundOffer.offer_id}/accept`, { method: 'POST', token: assignedRider.token }),
    ]);
    const okCount = [a1, a2].filter((r) => r.status === 200).length;
    const conflictCount = [a1, a2].filter((r) => r.status === 409).length;
    assert('Parallel accept allows strictly 1 winner (other gets 409)', okCount === 1 && conflictCount === 1, `statuses=[${a1.status},${a2.status}]`);

    // 11. Rider updates location & Customer tracks via SSE
    const newLat = TEST_LAT + 0.004;
    const newLng = TEST_LNG + 0.004;
    const locRes = await req(`/api/riders/${assignedRider.id}/location`, {
      method: 'POST',
      token: assignedRider.token,
      body: { latitude: newLat, longitude: newLng },
    });
    assert('Assigned rider updates live GPS location', locRes.status === 200 && locRes.json?.availabilityStatus === 'ONLINE', `status=${locRes.status}`);

    const sseRes = await readSSEFirstEvents(orderId, customer1.token);
    const snap = sseRes.events.find((e) => e.event === 'snapshot' || e.event === 'location');
    assert(
      'CUSTOMER receives live SSE snapshot with real coords & ETA',
      sseRes.status === 200 && snap?.data?.rider_id === assignedRider.id && Math.abs(snap?.data?.latitude - newLat) < 0.0001 && snap?.data?.eta_minutes > 0,
      `status=${sseRes.status} events=${sseRes.events.length} lat=${snap?.data?.latitude} eta=${snap?.data?.eta_minutes}`
    );

    const sseOther = await readSSEFirstEvents(orderId, customer2.token, 3000);
    assert('CUSTOMER2 blocked from SSE stream -> 403', sseOther.status === 403, `status=${sseOther.status}`);

    // 12. AI Support grounded check & isolation
    const aiRes = await req('/api/support/ask', {
      method: 'POST',
      token: customer1.token,
      body: { orderId, question: 'Where is my order and what is the ETA?' },
    });
    assert(
      'AI support returns real status, rider_id, and tools_used',
      aiRes.status === 200 && aiRes.json?.data?.status?.status === 'READY' && aiRes.json?.data?.tracking?.rider_id === assignedRider.id && aiRes.json?.tools_used?.includes('get_order_tracking'),
      `status=${aiRes.status} mode=${aiRes.json?.mode}`
    );

    const aiOther = await req('/api/support/ask', {
      method: 'POST',
      token: customer2.token,
      body: { orderId, question: 'Where is this order?' },
    });
    assert('CUSTOMER2 blocked from AI support on CUSTOMER1 order -> 403', aiOther.status === 403, `status=${aiOther.status}`);

    // 13. Rider marks PICKED_UP -> cannot cancel -> marks DELIVERED
    const pickUp = await req(`/api/orders/${orderId}/status`, {
      method: 'POST',
      token: assignedRider.token,
      body: { status: 'PICKED_UP' },
    });
    assert('Assigned RIDER marks order PICKED_UP', pickUp.status === 200 && pickUp.json?.status === 'PICKED_UP', `status=${pickUp.status}`);

    const cancelAfterPickup = await req(`/api/orders/${orderId}/status`, {
      method: 'POST',
      token: restaurant.token,
      body: { status: 'CANCELLED' },
    });
    assert('Cannot CANCEL after PICKED_UP -> 409', cancelAfterPickup.status === 409, `status=${cancelAfterPickup.status}`);

    const delivered = await req(`/api/orders/${orderId}/status`, {
      method: 'POST',
      token: assignedRider.token,
      body: { status: 'DELIVERED' },
    });
    assert('Assigned RIDER marks order DELIVERED', delivered.status === 200 && delivered.json?.status === 'DELIVERED', `status=${delivered.status}`);

    const cancelAfterDeliver = await req(`/api/orders/${orderId}/status`, {
      method: 'POST',
      token: adminToken || restaurant.token,
      body: { status: 'CANCELLED' },
    });
    assert('Cannot CANCEL after DELIVERED -> 409', cancelAfterDeliver.status === 409, `status=${cancelAfterDeliver.status}`);

    // Verify rider capacity released back to 0
    const riderProfile = await req(`/api/riders/${assignedRider.id}`, { token: assignedRider.token });
    assert('Rider activeOrderCount released to 0 after DELIVERED', riderProfile.status === 200 && riderProfile.json?.activeOrderCount === 0, `activeOrderCount=${riderProfile.json?.activeOrderCount}`);
  }

  // 14. Admin metrics check
  if (adminToken) {
    const metrics = await req('/api/admin/metrics', { token: adminToken });
    assert('ADMIN can access GET /api/admin/metrics', metrics.status === 200 && metrics.json?.dispatch_metrics, `status=${metrics.status}`);
  }

  // 15. Final order read
  const finalOrder = await req(`/api/orders/${orderId}`, { token: customer1.token });
  assert('GET /api/orders/:id returns id, status=DELIVERED, total=200', finalOrder.status === 200 && finalOrder.json?.id === orderId && finalOrder.json?.status === 'DELIVERED' && finalOrder.json?.total === 200, `status=${finalOrder.json?.status} total=${finalOrder.json?.total}`);

  console.log(`\n=== Summary: ${results.length - failed}/${results.length} passed, ${failed} failed ===\n`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('E2E script crashed:', err);
  process.exit(1);
});
