import crypto from 'crypto';

export function signWebhook(secret: string, rawBody: string): string {
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`${ts}.${rawBody}`, 'utf8')
    .digest('hex');
  return `t=${ts},v1=${sig}`;
}

export interface SimOrderActor {
  id: string;
  token: string;
}

export async function createPaidReadyOrder(params: {
  baseUrl: string;
  webhookSecret: string;
  customer: SimOrderActor;
  restaurant: SimOrderActor;
}): Promise<string | null> {
  const { baseUrl, webhookSecret, customer, restaurant } = params;

  const createRes = await fetch(`${baseUrl}/api/orders`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${customer.token}`,
      'Idempotency-Key': `sim-${crypto.randomUUID()}`,
    },
    body: JSON.stringify({
      restaurantId: restaurant.id,
      items: [{ itemName: 'Eval Dish', quantity: 1 }],
    }),
  });

  if (!createRes.ok) return null;
  const order = (await createRes.json()) as { id: string; total: number };

  // Confirm payment via properly HMAC-signed webhook
  const webhookBody = JSON.stringify({
    id: `evt_sim_${crypto.randomUUID()}`,
    type: 'payment.succeeded',
    data: { order_id: order.id, amount: order.total },
  });

  const payRes = await fetch(`${baseUrl}/api/payments/webhook`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Signature': signWebhook(webhookSecret, webhookBody),
    },
    body: webhookBody,
  });
  if (!payRes.ok) return null;

  // Restaurant accepts & marks READY (enqueues async dispatch job)
  const acceptRes = await fetch(`${baseUrl}/api/orders/${order.id}/status`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${restaurant.token}`,
    },
    body: JSON.stringify({ status: 'ACCEPTED' }),
  });
  if (!acceptRes.ok) return null;

  const readyRes = await fetch(`${baseUrl}/api/orders/${order.id}/status`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${restaurant.token}`,
    },
    body: JSON.stringify({ status: 'READY' }),
  });
  if (!readyRes.ok) return null;

  return order.id;
}
