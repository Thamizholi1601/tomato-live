import React, { useCallback, useEffect, useState } from 'react';
import { Bike, Check, MapPin, RefreshCw, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch, ApiError } from '../services/api';
import { Order, RiderOffer, RiderProfile } from '../types';
import { StatusBadge } from '../components/StatusBadge';

export const RiderDashboard: React.FC = () => {
  const { user, token } = useAuth();
  const riderId = user?.riderId;

  const [profile, setProfile] = useState<RiderProfile | null>(null);
  const [offers, setOffers] = useState<RiderOffer[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [lat, setLat] = useState('13.0842');
  const [lng, setLng] = useState('80.2721');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadData = useCallback(async () => {
    if (!token || !riderId) return;
    setLoading(true);
    try {
      const [profRes, offerRes, ordRes] = await Promise.all([
        apiFetch<RiderProfile>(`/api/riders/${riderId}`, { token }),
        apiFetch<{ offers: RiderOffer[] }>(`/api/riders/${riderId}/offers`, { token }),
        apiFetch<{ orders: Order[] }>(`/api/riders/${riderId}/orders`, { token }),
      ]);
      setProfile(profRes);
      setOffers(offerRes.offers);
      setOrders(ordRes.orders);
    } catch (err) {
      setMessage({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to load rider data',
      });
    } finally {
      setLoading(false);
    }
  }, [token, riderId]);

  useEffect(() => {
    void loadData();
    const interval = setInterval(() => void loadData(), 5000);
    return () => clearInterval(interval);
  }, [loadData]);

  const sendLocationPing = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !riderId) return;
    setBusy(true);
    setMessage(null);
    try {
      await apiFetch(`/api/riders/${riderId}/location`, {
        method: 'POST',
        token,
        body: JSON.stringify({ latitude: Number(lat), longitude: Number(lng) }),
      });
      setMessage({ type: 'success', text: 'Location ping sent to Redis GEO & PostgreSQL!' });
      await loadData();
    } catch (err) {
      setMessage({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to update location',
      });
    } finally {
      setBusy(false);
    }
  };

  const respondOffer = async (offerId: string, action: 'accept' | 'reject') => {
    if (!token || !riderId) return;
    setBusy(true);
    setMessage(null);
    try {
      await apiFetch(`/api/riders/${riderId}/offers/${offerId}/${action}`, {
        method: 'POST',
        token,
      });
      setMessage({
        type: 'success',
        text: action === 'accept' ? 'Offer accepted! Order assigned to you.' : 'Offer rejected — re-dispatch triggered.',
      });
      await loadData();
    } catch (err) {
      setMessage({
        type: 'error',
        text: err instanceof ApiError ? err.message : `Failed to ${action} offer`,
      });
    } finally {
      setBusy(false);
    }
  };

  const advanceOrder = async (orderId: string, status: 'PICKED_UP' | 'DELIVERED') => {
    if (!token) return;
    setBusy(true);
    setMessage(null);
    try {
      await apiFetch(`/api/orders/${orderId}/status`, {
        method: 'POST',
        token,
        body: JSON.stringify({ status }),
      });
      setMessage({ type: 'success', text: `Order updated to ${status}` });
      await loadData();
    } catch (err) {
      setMessage({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Status update failed',
      });
    } finally {
      setBusy(false);
    }
  };

  if (!riderId) {
    return (
      <div className="mx-auto max-w-4xl p-6 text-sm text-rose-700">
        No rider profile is linked to this account.
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Bike className="h-6 w-6 text-tomato-600" />
          <div>
            <h2 className="text-xl font-bold text-slate-900">Rider Console</h2>
            <p className="font-mono text-xs text-slate-500">Rider ID: {riderId}</p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          {profile && (
            <>
              <StatusBadge status={profile.availabilityStatus} />
              <span className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700">
                Capacity: {profile.activeOrderCount}/{profile.capacity}
              </span>
            </>
          )}
          <button
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      {message && (
        <div
          className={`rounded-lg border px-4 py-3 text-sm ${
            message.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          {message.text}
        </div>
      )}

      {/* Location Ping Form */}
      <form onSubmit={sendLocationPing} className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-3 flex items-center gap-2">
          <MapPin className="h-5 w-5 text-tomato-600" />
          <h3 className="text-sm font-semibold text-slate-900">Send GPS Location Ping</h3>
        </div>
        <div className="grid gap-3 sm:grid-cols-4">
          <input
            type="number"
            step="any"
            required
            value={lat}
            onChange={(e) => setLat(e.target.value)}
            placeholder="Latitude"
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
          />
          <input
            type="number"
            step="any"
            required
            value={lng}
            onChange={(e) => setLng(e.target.value)}
            placeholder="Longitude"
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
          />
          <button
            type="button"
            onClick={() => {
              setLat((prev) => (Number(prev) + 0.001).toFixed(5));
              setLng((prev) => (Number(prev) + 0.001).toFixed(5));
            }}
            className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Step +0.001°
          </button>
          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-tomato-600 px-4 py-2 text-sm font-semibold text-white hover:bg-tomato-700 disabled:opacity-50"
          >
            Update Location
          </button>
        </div>
      </form>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Pending Offers */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <h3 className="mb-3 text-sm font-semibold text-slate-900">Active Dispatch Offers ({offers.length})</h3>
          {offers.length === 0 ? (
            <p className="text-sm text-slate-500">No pending offers. Stay online with fresh location pings.</p>
          ) : (
            <div className="space-y-3">
              {offers.map((offer) => (
                <div key={offer.offer_id} className="rounded-lg border border-violet-200 bg-violet-50/40 p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold text-slate-900">{offer.restaurant_name}</span>
                    <span className="text-xs font-semibold text-violet-700">₹{offer.order_total}</span>
                  </div>
                  <p className="mt-1 font-mono text-[11px] text-slate-600">
                    Order: {offer.order_id.slice(0, 8)} · Dist: {offer.distance_km ?? '—'} km
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Expires: {new Date(offer.expires_at).toLocaleTimeString()}
                  </p>
                  <div className="mt-3 flex gap-2">
                    <button
                      disabled={busy}
                      onClick={() => void respondOffer(offer.offer_id, 'accept')}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      <Check className="h-3.5 w-3.5" /> Accept
                    </button>
                    <button
                      disabled={busy}
                      onClick={() => void respondOffer(offer.offer_id, 'reject')}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-300 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                    >
                      <X className="h-3.5 w-3.5" /> Reject
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Assigned Orders */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <h3 className="mb-3 text-sm font-semibold text-slate-900">Assigned Deliveries ({orders.length})</h3>
          {orders.length === 0 ? (
            <p className="text-sm text-slate-500">No orders assigned yet.</p>
          ) : (
            <div className="space-y-3">
              {orders.map((order) => (
                <div key={order.id} className="rounded-lg border border-slate-200 p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold text-slate-900">{order.restaurant?.name}</span>
                    <StatusBadge status={order.status} />
                  </div>
                  <p className="mt-1 text-xs text-slate-600">
                    ₹{order.total} · {order.deliveryAddress || 'Customer delivery'}
                  </p>
                  <div className="mt-3 flex gap-2">
                    {order.status === 'READY' && (
                      <button
                        disabled={busy}
                        onClick={() => void advanceOrder(order.id, 'PICKED_UP')}
                        className="rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-cyan-700 disabled:opacity-50"
                      >
                        Mark PICKED UP
                      </button>
                    )}
                    {order.status === 'PICKED_UP' && (
                      <button
                        disabled={busy}
                        onClick={() => void advanceOrder(order.id, 'DELIVERED')}
                        className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                      >
                        Mark DELIVERED
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
