import { createRiderMover, SimRider } from './riders';
import { createPaidReadyOrder } from './orders';

interface CliConfig {
  baseUrl: string;
  webhookSecret: string;
  riders: number;
  restaurants: number;
  customers: number;
  orders: number;
  durationSec: number;
  riderCapacity: number;
  rejectRate: number;
  ignoreRate: number;
}

function parseArg(name: string, fallback: string): string {
  const prefix = `--${name}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : fallback;
}

function loadConfig(): CliConfig {
  return {
    baseUrl: (process.env.API_BASE_URL || parseArg('url', 'http://localhost:4000')).replace(/\/+$/, ''),
    webhookSecret: process.env.PAYMENT_WEBHOOK_SECRET || parseArg('secret', 'whsec_aiopen_r2_test'),
    riders: Number(parseArg('riders', '100')),
    restaurants: Number(parseArg('restaurants', '5')),
    customers: Number(parseArg('customers', '25')),
    orders: Number(parseArg('orders', '200')),
    durationSec: Number(parseArg('duration', '120')),
    riderCapacity: Number(parseArg('capacity', '2')),
    rejectRate: Number(parseArg('reject-rate', '0.1')),
    ignoreRate: Number(parseArg('ignore-rate', '0.05')),
  };
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const cfg = loadConfig();
  console.log('=== Tomato Live Dispatch & Stress Simulator ===');
  console.log(JSON.stringify({ ...cfg, webhookSecret: '[REDACTED]' }, null, 2));

  const baseLat = 13.0827;
  const baseLng = 80.2707;

  // 1. Provision actors via evaluation endpoint
  const actorsRes = await fetch(`${cfg.baseUrl}/api/eval/actors`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      riders: cfg.riders,
      restaurants: cfg.restaurants,
      customers: cfg.customers,
      near: { lat: baseLat, lng: baseLng },
      rider_capacity: cfg.riderCapacity,
    }),
  });

  if (!actorsRes.ok) {
    throw new Error(`Failed to create eval actors: HTTP ${actorsRes.status} ${await actorsRes.text()}`);
  }

  const actors = (await actorsRes.json()) as {
    riders: Array<{ id: string; token: string; capacity: number }>;
    restaurants: Array<{ id: string; token: string }>;
    customers: Array<{ id: string; token: string }>;
  };

  const simRiders: SimRider[] = actors.riders.map((r, i) => ({
    ...r,
    lat: baseLat + (Math.cos(i) * 0.005),
    lng: baseLng + (Math.sin(i) * 0.005),
    activeOrders: 0,
  }));

  const mover = createRiderMover(simRiders, cfg.baseUrl);

  // Track invariants strictly
  const orderAssignments = new Map<string, string[]>(); // orderId -> riderIds that succeeded
  const riderLoad = new Map<string, number>();
  let ordersCreated = 0;
  let ordersFailed = 0;
  let offersSeen = 0;
  let offersAccepted = 0;
  let offersRejected = 0;
  let offersIgnoredForTimeout = 0;
  let acceptConflicts = 0;
  let maxRiderLoadSeen = 0;

  // 2. Spawn orders across simulation window
  const createdOrderIds: string[] = [];
  const createOrdersPromise = (async () => {
    const batchSize = 10;
    for (let i = 0; i < cfg.orders; i += batchSize) {
      const count = Math.min(batchSize, cfg.orders - i);
      const batchResults = await Promise.all(
        Array.from({ length: count }, (_, j) => {
          const idx = i + j;
          const customer = actors.customers[idx % actors.customers.length];
          const restaurant = actors.restaurants[idx % actors.restaurants.length];
          return createPaidReadyOrder({
            baseUrl: cfg.baseUrl,
            webhookSecret: cfg.webhookSecret,
            customer,
            restaurant,
          });
        })
      );

      for (const id of batchResults) {
        if (id) {
          ordersCreated += 1;
          createdOrderIds.push(id);
        } else {
          ordersFailed += 1;
        }
      }
      await sleep(250);
    }
  })();

  // 3. Move riders & poll/respond to offers until duration expires
  const startedAt = Date.now();
  const deadline = startedAt + cfg.durationSec * 1000;
  const handledOffers = new Set<string>();

  while (Date.now() < deadline) {
    await mover.pingAllRiders();

    await Promise.all(
      simRiders.map(async (r) => {
        try {
          const res = await fetch(`${cfg.baseUrl}/api/riders/${r.id}/offers`, {
            headers: { Authorization: `Bearer ${r.token}` },
          });
          if (!res.ok) return;
          const body = (await res.json()) as {
            offers: Array<{ offer_id: string; order_id: string }>;
          };

          for (const offer of body.offers) {
            if (handledOffers.has(offer.offer_id)) continue;
            handledOffers.add(offer.offer_id);
            offersSeen += 1;

            const roll = Math.random();
            if (roll < cfg.ignoreRate) {
              // Intentionally ignore to exercise 30-second offer timeout
              offersIgnoredForTimeout += 1;
              continue;
            }

            if (roll < cfg.ignoreRate + cfg.rejectRate) {
              const rejRes = await fetch(
                `${cfg.baseUrl}/api/riders/${r.id}/offers/${offer.offer_id}/reject`,
                {
                  method: 'POST',
                  headers: { Authorization: `Bearer ${r.token}` },
                }
              );
              if (rejRes.ok) offersRejected += 1;
              continue;
            }

            const accRes = await fetch(
              `${cfg.baseUrl}/api/riders/${r.id}/offers/${offer.offer_id}/accept`,
              {
                method: 'POST',
                headers: { Authorization: `Bearer ${r.token}` },
              }
            );

            if (accRes.ok) {
              offersAccepted += 1;
              const arr = orderAssignments.get(offer.order_id) || [];
              arr.push(r.id);
              orderAssignments.set(offer.order_id, arr);

              const nextLoad = (riderLoad.get(r.id) || 0) + 1;
              riderLoad.set(r.id, nextLoad);
              maxRiderLoadSeen = Math.max(maxRiderLoadSeen, nextLoad);

              // Advance delivery lifecycle ~20% of the time so capacity frees up realistically
              if (Math.random() < 0.3) {
                const picked = await fetch(`${cfg.baseUrl}/api/orders/${offer.order_id}/status`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${r.token}` },
                  body: JSON.stringify({ status: 'PICKED_UP' }),
                });
                if (picked.ok) {
                  const deliv = await fetch(`${cfg.baseUrl}/api/orders/${offer.order_id}/status`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${r.token}` },
                    body: JSON.stringify({ status: 'DELIVERED' }),
                  });
                  if (deliv.ok) {
                    riderLoad.set(r.id, Math.max(0, (riderLoad.get(r.id) || 1) - 1));
                  }
                }
              }
            } else if (accRes.status === 409) {
              acceptConflicts += 1;
            }
          }
        } catch {
          // Transient client error ignored in simulator loop
        }
      })
    );

    if (ordersCreated >= cfg.orders && offersAccepted >= createdOrderIds.length) {
      break;
    }
    await sleep(3000);
  }

  await createOrdersPromise;

  // 4. Verify invariants
  let doubleAssignments = 0;
  for (const [, assignees] of orderAssignments.entries()) {
    if (assignees.length > 1) doubleAssignments += 1;
  }
  let overCapacityRiders = 0;
  for (const [riderId, load] of riderLoad.entries()) {
    const cap = simRiders.find((r) => r.id === riderId)?.capacity ?? cfg.riderCapacity;
    if (load > cap) overCapacityRiders += 1;
  }

  const moverStats = mover.getStats();
  console.log('\n=== Simulation Report ===');
  console.log(
    JSON.stringify(
      {
        duration_seconds: Math.round((Date.now() - startedAt) / 1000),
        orders_created: ordersCreated,
        orders_failed: ordersFailed,
        location_updates_sent: moverStats.locationUpdates,
        location_update_errors: moverStats.locationErrors,
        offers_seen: offersSeen,
        offers_accepted: offersAccepted,
        offers_rejected: offersRejected,
        offers_ignored_for_timeout: offersIgnoredForTimeout,
        accept_conflicts_409: acceptConflicts,
        unique_orders_assigned: orderAssignments.size,
        max_concurrent_rider_load: maxRiderLoadSeen,
        invariants: {
          double_assignments: doubleAssignments,
          over_capacity_riders: overCapacityRiders,
          passed: doubleAssignments === 0 && overCapacityRiders === 0,
        },
      },
      null,
      2
    )
  );

  if (doubleAssignments > 0 || overCapacityRiders > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Simulator failed:', err);
  process.exit(1);
});
