import { OrderStatus, UserRole } from '@prisma/client';
import {
  canonicalJson,
  generateWebhookSignature,
  sha256Hex,
  verifyWebhookSignature,
} from '../../src/utils/crypto';
import {
  estimateEtaMinutes,
  haversineDistanceKm,
  isLocationFresh,
} from '../../src/utils/geo';
import {
  assertRoleCanTransition,
  isLegalTransition,
} from '../../src/utils/stateMachine';

describe('Webhook HMAC-SHA256 verification', () => {
  const secret = 'whsec_aiopen_r2_test';
  const rawBody = Buffer.from(
    JSON.stringify({
      id: 'evt_test_1',
      type: 'payment.succeeded',
      data: { order_id: '00000000-0000-0000-0000-000000000001', amount: 100 },
    }),
    'utf8'
  );

  it('accepts a valid signature within replay window', () => {
    const now = 1_735_300_000;
    const { header } = generateWebhookSignature(secret, rawBody, now);
    const result = verifyWebhookSignature(rawBody, header, secret, 300, now + 10);
    expect(result.valid).toBe(true);
  });

  it('rejects a modified request body', () => {
    const now = 1_735_300_000;
    const { header } = generateWebhookSignature(secret, rawBody, now);
    const tampered = Buffer.from(rawBody.toString('utf8').replace('100', '999'), 'utf8');
    const result = verifyWebhookSignature(tampered, header, secret, 300, now);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe('SIGNATURE_MISMATCH');
  });

  it('rejects a forged signature', () => {
    const now = 1_735_300_000;
    const forged = `t=${now},v1=${'a'.repeat(64)}`;
    const result = verifyWebhookSignature(rawBody, forged, secret, 300, now);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe('SIGNATURE_MISMATCH');
  });

  it('rejects an expired timestamp outside replay window', () => {
    const now = 1_735_300_000;
    const { header } = generateWebhookSignature(secret, rawBody, now - 600);
    const result = verifyWebhookSignature(rawBody, header, secret, 300, now);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe('TIMESTAMP_OUT_OF_WINDOW');
  });

  it('rejects missing or malformed X-Signature header', () => {
    expect(verifyWebhookSignature(rawBody, undefined, secret, 300).reason).toBe('MISSING_HEADER');
    expect(verifyWebhookSignature(rawBody, 'invalid-header', secret, 300).reason).toBe('MALFORMED_HEADER');
  });
});

describe('Canonical JSON hashing for idempotency', () => {
  it('produces identical hashes regardless of object key order', () => {
    const a = canonicalJson({ b: 2, a: { y: 1, x: 3 } });
    const b = canonicalJson({ a: { x: 3, y: 1 }, b: 2 });
    expect(sha256Hex(a)).toBe(sha256Hex(b));
  });

  it('produces different hashes for changed payload values', () => {
    const a = sha256Hex(canonicalJson({ restaurantId: 'r1', items: [{ quantity: 1 }] }));
    const b = sha256Hex(canonicalJson({ restaurantId: 'r1', items: [{ quantity: 2 }] }));
    expect(a).not.toBe(b);
  });
});

describe('Geo and ETA utilities', () => {
  it('calculates reasonable Haversine distance', () => {
    const d = haversineDistanceKm(13.0827, 80.2707, 13.0927, 80.2707);
    expect(d).toBeGreaterThan(1.0);
    expect(d).toBeLessThan(1.2);
  });

  it('returns null ETA when distance is missing', () => {
    expect(estimateEtaMinutes(null, 25)).toBeNull();
    expect(estimateEtaMinutes(undefined, 25)).toBeNull();
  });

  it('estimates positive ETA for valid distance', () => {
    const eta = estimateEtaMinutes(5, 25, { includePickupBuffer: false });
    expect(eta).toBe(13); // 12 min travel + 1 min buffer
  });

  it('detects stale rider location past 60s', () => {
    const fresh = new Date(Date.now() - 10_000);
    const stale = new Date(Date.now() - 75_000);
    expect(isLocationFresh(fresh, 60)).toBe(true);
    expect(isLocationFresh(stale, 60)).toBe(false);
    expect(isLocationFresh(null, 60)).toBe(false);
  });
});

describe('Order state machine rules', () => {
  it('allows legal forward lifecycle transitions', () => {
    expect(isLegalTransition(OrderStatus.PENDING_PAYMENT, OrderStatus.PLACED)).toBe(true);
    expect(isLegalTransition(OrderStatus.PLACED, OrderStatus.ACCEPTED)).toBe(true);
    expect(isLegalTransition(OrderStatus.ACCEPTED, OrderStatus.READY)).toBe(true);
    expect(isLegalTransition(OrderStatus.READY, OrderStatus.PICKED_UP)).toBe(true);
    expect(isLegalTransition(OrderStatus.PICKED_UP, OrderStatus.DELIVERED)).toBe(true);
  });

  it('blocks illegal jumps and cancellation after delivery', () => {
    expect(isLegalTransition(OrderStatus.PENDING_PAYMENT, OrderStatus.ACCEPTED)).toBe(false);
    expect(isLegalTransition(OrderStatus.PLACED, OrderStatus.DELIVERED)).toBe(false);
    expect(isLegalTransition(OrderStatus.PICKED_UP, OrderStatus.CANCELLED)).toBe(false);
    expect(isLegalTransition(OrderStatus.DELIVERED, OrderStatus.CANCELLED)).toBe(false);
  });

  it('forbids manual PENDING_PAYMENT -> PLACED transition via status endpoint', () => {
    expect(() =>
      assertRoleCanTransition(UserRole.RESTAURANT, OrderStatus.PENDING_PAYMENT, OrderStatus.PLACED)
    ).toThrow();
    expect(() =>
      assertRoleCanTransition(UserRole.ADMIN, OrderStatus.PENDING_PAYMENT, OrderStatus.PLACED)
    ).toThrow();
  });

  it('enforces role boundaries on transitions', () => {
    expect(() =>
      assertRoleCanTransition(UserRole.CUSTOMER, OrderStatus.PLACED, OrderStatus.ACCEPTED)
    ).toThrow();
    expect(() =>
      assertRoleCanTransition(UserRole.RESTAURANT, OrderStatus.READY, OrderStatus.PICKED_UP)
    ).toThrow();
    expect(() =>
      assertRoleCanTransition(UserRole.RIDER, OrderStatus.READY, OrderStatus.PICKED_UP)
    ).not.toThrow();
  });
});
