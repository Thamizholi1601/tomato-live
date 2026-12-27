import React from 'react';
import { Clock, MapPin, Navigation, Wifi, WifiOff } from 'lucide-react';
import { Order } from '../types';
import { useOrderTracking } from '../hooks/useOrderTracking';
import { StatusBadge } from './StatusBadge';

interface TrackingPanelProps {
  order: Order;
  token: string;
}

const LIFECYCLE = ['PENDING_PAYMENT', 'PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED'];

export const TrackingPanel: React.FC<TrackingPanelProps> = ({ order, token }) => {
  const { tracking, connected, lastHeartbeat, error } = useOrderTracking(order.id, token);

  const currentStatus = tracking?.status || order.status;
  const activeStep = LIFECYCLE.indexOf(currentStatus);

  // Relative coordinate projection (no paid map API key required)
  const restLat = order.restaurant?.latitude ?? 13.0827;
  const restLng = order.restaurant?.longitude ?? 80.2707;
  const riderLat = tracking?.latitude ?? null;
  const riderLng = tracking?.longitude ?? null;

  const projectPoint = (lat: number, lng: number) => {
    const dx = (lng - restLng) * 2000;
    const dy = (restLat - lat) * 2000;
    return {
      x: Math.max(10, Math.min(90, 50 + dx)),
      y: Math.max(12, Math.min(88, 50 + dy)),
    };
  };

  const riderPt = riderLat !== null && riderLng !== null ? projectPoint(riderLat, riderLng) : null;
  const destPt =
    order.deliveryLatitude !== null && order.deliveryLongitude !== null
      ? projectPoint(order.deliveryLatitude, order.deliveryLongitude)
      : null;

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-slate-900">Live Order Tracking</h3>
            <StatusBadge status={currentStatus} />
          </div>
          <p className="mt-0.5 font-mono text-xs text-slate-500">{order.id}</p>
        </div>

        <div className="flex items-center gap-1.5 text-xs font-medium">
          {connected ? (
            <span className="inline-flex items-center gap-1 text-emerald-700">
              <Wifi className="h-3.5 w-3.5" /> SSE Live
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-amber-700">
              <WifiOff className="h-3.5 w-3.5" /> Reconnecting
            </span>
          )}
        </div>
      </div>

      {/* Lifecycle stepper */}
      <div className="mt-4 grid grid-cols-3 gap-2 sm:grid-cols-6">
        {LIFECYCLE.map((step, idx) => {
          const done = activeStep >= idx && currentStatus !== 'CANCELLED';
          return (
            <div
              key={step}
              className={`rounded-lg border px-2 py-1.5 text-center text-[10px] font-semibold leading-tight ${
                done
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-slate-200 bg-slate-50 text-slate-400'
              }`}
            >
              {step.replace(/_/g, ' ')}
            </div>
          );
        })}
      </div>

      {error && (
        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          {error}
        </div>
      )}

      {/* Key metrics */}
      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        <div className="rounded-lg bg-slate-50 p-3">
          <div className="flex items-center gap-1.5 text-xs text-slate-500">
            <Clock className="h-3.5 w-3.5" /> Live ETA
          </div>
          <div className="mt-1 text-lg font-bold text-slate-900">
            {tracking?.eta_minutes !== null && tracking?.eta_minutes !== undefined
              ? `${tracking.eta_minutes} min`
              : 'Unavailable'}
          </div>
          {tracking?.location_stale && tracking.rider_id && (
            <p className="text-[11px] text-amber-600">Rider location stale (&gt;60s)</p>
          )}
        </div>

        <div className="rounded-lg bg-slate-50 p-3">
          <div className="flex items-center gap-1.5 text-xs text-slate-500">
            <Navigation className="h-3.5 w-3.5" /> Distance
          </div>
          <div className="mt-1 text-lg font-bold text-slate-900">
            {tracking?.distance_km !== null && tracking?.distance_km !== undefined
              ? `${tracking.distance_km.toFixed(2)} km`
              : '—'}
          </div>
        </div>

        <div className="rounded-lg bg-slate-50 p-3">
          <div className="flex items-center gap-1.5 text-xs text-slate-500">
            <MapPin className="h-3.5 w-3.5" /> Rider Coordinates
          </div>
          <div className="mt-1 font-mono text-xs font-semibold text-slate-800">
            {riderLat !== null && riderLng !== null
              ? `${riderLat.toFixed(5)}, ${riderLng.toFixed(5)}`
              : 'No rider coordinates yet'}
          </div>
          {tracking?.rider_id && (
            <p className="mt-0.5 truncate font-mono text-[10px] text-slate-500">
              Rider: {tracking.rider_id}
            </p>
          )}
        </div>
      </div>

      {/* Coordinate-based spatial panel (no external paid map key required) */}
      <div className="relative mt-4 h-52 w-full overflow-hidden rounded-lg border border-slate-200 bg-slate-900">
        <div
          className="absolute inset-0 opacity-20"
          style={{
            backgroundImage:
              'linear-gradient(to right, #94a3b8 1px, transparent 1px), linear-gradient(to bottom, #94a3b8 1px, transparent 1px)',
            backgroundSize: '28px 28px',
          }}
        />
        {/* Restaurant pin */}
        <div
          className="absolute -translate-x-1/2 -translate-y-1/2"
          style={{ left: '50%', top: '50%' }}
        >
          <div className="flex h-7 w-7 items-center justify-center rounded-full bg-amber-500 text-xs font-bold text-slate-950 shadow-lg ring-4 ring-amber-500/25">
            R
          </div>
          <span className="mt-1 block whitespace-nowrap rounded bg-slate-950/80 px-1.5 py-0.5 text-[10px] text-amber-200">
            {order.restaurant?.name || 'Restaurant'}
          </span>
        </div>

        {/* Delivery destination pin */}
        {destPt && (
          <div
            className="absolute -translate-x-1/2 -translate-y-1/2"
            style={{ left: `${destPt.x}%`, top: `${destPt.y}%` }}
          >
            <div className="flex h-6 w-6 items-center justify-center rounded-full bg-emerald-500 text-[10px] font-bold text-white shadow ring-4 ring-emerald-500/25">
              C
            </div>
            <span className="mt-1 block whitespace-nowrap rounded bg-slate-950/80 px-1.5 py-0.5 text-[10px] text-emerald-200">
              Delivery
            </span>
          </div>
        )}

        {/* Live rider pin */}
        {riderPt ? (
          <div
            className="absolute -translate-x-1/2 -translate-y-1/2 transition-all duration-700"
            style={{ left: `${riderPt.x}%`, top: `${riderPt.y}%` }}
          >
            <div className="flex h-7 w-7 items-center justify-center rounded-full bg-tomato-500 text-xs font-bold text-white shadow-lg ring-4 ring-tomato-500/40">
              M
            </div>
            <span className="mt-1 block whitespace-nowrap rounded bg-slate-950/90 px-1.5 py-0.5 text-[10px] text-white">
              Rider
            </span>
          </div>
        ) : (
          <div className="absolute bottom-3 left-3 rounded bg-slate-950/80 px-2.5 py-1 text-xs text-slate-300">
            Waiting for live rider GPS telemetry...
          </div>
        )}

        {lastHeartbeat && (
          <div className="absolute right-2 top-2 rounded bg-slate-950/75 px-2 py-0.5 font-mono text-[10px] text-slate-300">
            Heartbeat: {new Date(lastHeartbeat).toLocaleTimeString()}
          </div>
        )}
      </div>
    </div>
  );
};
