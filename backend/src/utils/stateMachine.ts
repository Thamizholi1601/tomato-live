import { OrderStatus, UserRole } from '@prisma/client';
import { ForbiddenError } from './errors';

/**
 * Authoritative Order State Machine
 *
 * Happy path:
 *   PENDING_PAYMENT --(payment.succeeded webhook)--> PLACED
 *   PLACED --(RESTAURANT/ADMIN)--> ACCEPTED
 *   ACCEPTED --(RESTAURANT/ADMIN)--> READY  [enqueues async dispatch job]
 *   READY --(assigned RIDER/ADMIN)--> PICKED_UP
 *   PICKED_UP --(assigned RIDER/ADMIN)--> DELIVERED
 *
 * Cancellation rules:
 *   PENDING_PAYMENT -> CANCELLED (owning CUSTOMER, ADMIN)
 *   PLACED          -> CANCELLED (owning CUSTOMER, owning RESTAURANT, ADMIN)
 *   ACCEPTED        -> CANCELLED (owning RESTAURANT, ADMIN)
 *   READY           -> CANCELLED (owning RESTAURANT, ADMIN)
 *   PICKED_UP       -> NOT allowed (food already in transit)
 *   DELIVERED       -> NOT allowed (terminal)
 *   CANCELLED       -> NOT allowed (terminal)
 */
export const ALLOWED_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  [OrderStatus.PENDING_PAYMENT]: [OrderStatus.PLACED, OrderStatus.CANCELLED],
  [OrderStatus.PLACED]: [OrderStatus.ACCEPTED, OrderStatus.CANCELLED],
  [OrderStatus.ACCEPTED]: [OrderStatus.READY, OrderStatus.CANCELLED],
  [OrderStatus.READY]: [OrderStatus.PICKED_UP, OrderStatus.CANCELLED],
  [OrderStatus.PICKED_UP]: [OrderStatus.DELIVERED],
  [OrderStatus.DELIVERED]: [],
  [OrderStatus.CANCELLED]: [],
};

export function isLegalTransition(from: OrderStatus, to: OrderStatus): boolean {
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}

export function assertRoleCanTransition(
  role: UserRole,
  from: OrderStatus,
  to: OrderStatus
): void {
  // Payment transition is NEVER allowed via HTTP status endpoint
  if (from === OrderStatus.PENDING_PAYMENT && to === OrderStatus.PLACED) {
    throw new ForbiddenError(
      'Orders can only transition from PENDING_PAYMENT to PLACED via a verified payment.succeeded webhook',
      'PAYMENT_REQUIRED'
    );
  }

  if (role === UserRole.ADMIN) {
    return;
  }

  if (to === OrderStatus.ACCEPTED || to === OrderStatus.READY) {
    if (role !== UserRole.RESTAURANT) {
      throw new ForbiddenError('Only the restaurant can mark an order ACCEPTED or READY');
    }
    return;
  }

  if (to === OrderStatus.PICKED_UP || to === OrderStatus.DELIVERED) {
    if (role !== UserRole.RIDER) {
      throw new ForbiddenError('Only the assigned rider can mark an order PICKED_UP or DELIVERED');
    }
    return;
  }

  if (to === OrderStatus.CANCELLED) {
    if (from === OrderStatus.PENDING_PAYMENT && role === UserRole.CUSTOMER) return;
    if (from === OrderStatus.PLACED && (role === UserRole.CUSTOMER || role === UserRole.RESTAURANT)) return;
    if ((from === OrderStatus.ACCEPTED || from === OrderStatus.READY) && role === UserRole.RESTAURANT) return;
    throw new ForbiddenError(`Role ${role} is not permitted to cancel an order in ${from} status`);
  }

  throw new ForbiddenError(`Role ${role} cannot perform transition ${from} -> ${to}`);
}
