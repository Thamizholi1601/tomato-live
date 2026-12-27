import { useEffect, useState } from 'react';
import { TrackingSnapshot } from '../types';
import { API_BASE_URL } from '../services/api';

export function useOrderTracking(orderId: string | null, token: string | null) {
  const [tracking, setTracking] = useState<TrackingSnapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [lastHeartbeat, setLastHeartbeat] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!orderId || !token) {
      setTracking(null);
      setConnected(false);
      return;
    }

    const url = `${API_BASE_URL}/api/orders/${orderId}/track?token=${encodeURIComponent(token)}`;
    const es = new EventSource(url);

    es.onopen = () => {
      setConnected(true);
      setError(null);
    };

    const handlePayload = (evt: MessageEvent) => {
      try {
        const data = JSON.parse(evt.data) as TrackingSnapshot;
        setTracking(data);
        setConnected(true);
        setError(null);
      } catch {
        // Ignore malformed event
      }
    };

    es.addEventListener('snapshot', handlePayload);
    es.addEventListener('location', handlePayload);
    es.addEventListener('status', handlePayload);
    es.addEventListener('heartbeat', (evt: MessageEvent) => {
      try {
        const parsed = JSON.parse(evt.data) as { timestamp: string };
        setLastHeartbeat(parsed.timestamp);
      } catch {
        setLastHeartbeat(new Date().toISOString());
      }
    });

    es.onerror = () => {
      setConnected(false);
      setError('Live connection interrupted. Retrying automatically...');
    };

    return () => {
      es.close();
      setConnected(false);
    };
  }, [orderId, token]);

  return { tracking, connected, lastHeartbeat, error };
}
