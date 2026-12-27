import Redis from 'ioredis';
import {
  createRedisConnection,
  ORDER_TRACKING_CHANNEL_PREFIX,
  RIDER_OFFER_CHANNEL_PREFIX,
  redisClient,
} from '../config/redis';
import { logger } from '../config/logger';
import { TrackingEventPayload } from '../types';

export type TrackingMessage =
  | { event: 'location'; data: TrackingEventPayload }
  | { event: 'status'; data: TrackingEventPayload }
  | { event: 'snapshot'; data: TrackingEventPayload };

type Listener = (msg: TrackingMessage) => void;

/**
 * Shared Redis Pub/Sub multiplexer for Server-Sent Events (SSE).
 * Uses ONE dedicated subscriber Redis connection per API process so thousands
 * of concurrent SSE clients do not exhaust Redis connection limits.
 */
class TrackingPubSubManager {
  private subscriber: Redis | null = null;
  private listeners = new Map<string, Set<Listener>>();
  private initializing = false;

  private ensureSubscriber(): Redis {
    if (this.subscriber) {
      return this.subscriber;
    }
    this.initializing = true;
    const sub = createRedisConnection('sse-subscriber');
    sub.on('message', (channel: string, rawMessage: string) => {
      const channelListeners = this.listeners.get(channel);
      if (!channelListeners || channelListeners.size === 0) return;

      let parsed: TrackingMessage;
      try {
        parsed = JSON.parse(rawMessage) as TrackingMessage;
      } catch {
        return;
      }

      for (const listener of channelListeners) {
        try {
          listener(parsed);
        } catch (err) {
          logger.warn({ err: (err as Error).message }, 'SSE listener threw error');
        }
      }
    });
    this.subscriber = sub;
    this.initializing = false;
    return sub;
  }

  async subscribeOrder(orderId: string, listener: Listener): Promise<() => Promise<void>> {
    const channel = `${ORDER_TRACKING_CHANNEL_PREFIX}${orderId}`;
    const sub = this.ensureSubscriber();

    let set = this.listeners.get(channel);
    if (!set) {
      set = new Set();
      this.listeners.set(channel, set);
      await sub.subscribe(channel);
    }
    set.add(listener);

    let cleanedUp = false;
    return async () => {
      if (cleanedUp) return;
      cleanedUp = true;
      const current = this.listeners.get(channel);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.listeners.delete(channel);
        if (this.subscriber && !this.initializing) {
          try {
            await this.subscriber.unsubscribe(channel);
          } catch (err) {
            logger.debug({ channel, err: (err as Error).message }, 'Unsubscribe error');
          }
        }
      }
    };
  }

  async close(): Promise<void> {
    if (this.subscriber) {
      const sub = this.subscriber;
      this.subscriber = null;
      this.listeners.clear();
      await sub.quit().catch(() => sub.disconnect());
    }
  }
}

export const trackingPubSub = new TrackingPubSubManager();

export async function publishOrderTrackingEvent(
  orderId: string,
  message: TrackingMessage
): Promise<void> {
  const channel = `${ORDER_TRACKING_CHANNEL_PREFIX}${orderId}`;
  try {
    await redisClient.publish(channel, JSON.stringify(message));
  } catch (err) {
    logger.warn({ orderId, err: (err as Error).message }, 'Failed to publish tracking event');
  }
}

export async function publishRiderOfferNotification(
  riderId: string,
  payload: { offer_id: string; order_id: string; expires_at: string; distance_km: number | null }
): Promise<void> {
  const channel = `${RIDER_OFFER_CHANNEL_PREFIX}${riderId}`;
  try {
    await redisClient.publish(channel, JSON.stringify(payload));
  } catch (err) {
    logger.debug({ riderId, err: (err as Error).message }, 'Failed to publish rider offer notification');
  }
}
