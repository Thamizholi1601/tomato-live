import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, UtensilsCrossed } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch, ApiError } from '../services/api';
import { Order, OrderStatus } from '../types';
import { StatusBadge } from '../components/StatusBadge';

export const RestaurantDashboard: React.FC = () => {
  const { token } = useAuth();
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadOrders = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const res = await apiFetch<{ orders: Order[] }>('/api/orders', { token });
      setOrders(res.orders);
    } catch (err) {
      setMessage({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to load orders',
      });
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadOrders();
    const interval = setInterval(() => void loadOrders(), 8000);
    return () => clearInterval(interval);
  }, [loadOrders]);

  const updateStatus = async (orderId: string, status: OrderStatus) => {
    if (!token) return;
    setBusyId(orderId);
    setMessage(null);
    try {
      await apiFetch(`/api/orders/${orderId}/status`, {
        method: 'POST',
        token,
        body: JSON.stringify({ status }),
      });
      setMessage({
        type: 'success',
        text:
          status === 'READY'
            ? 'Order marked READY — asynchronous BullMQ dispatch job enqueued!'
            : `Order updated to ${status}`,
      });
      await loadOrders();
    } catch (err) {
      setMessage({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to update status',
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <UtensilsCrossed className="h-6 w-6 text-tomato-600" />
          <div>
            <h2 className="text-xl font-bold text-slate-900">Restaurant Kitchen Console</h2>
            <p className="text-sm text-slate-500">Accept paid orders and mark them READY to trigger rider dispatch.</p>
          </div>
        </div>
        <button
          onClick={() => void loadOrders()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </button>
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

      {orders.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-500">
          No incoming orders for your restaurant yet.
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {orders.map((order) => (
            <div key={order.id} className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-mono text-xs text-slate-500">{order.id}</div>
                  <div className="mt-0.5 text-lg font-bold text-slate-900">₹{order.total}</div>
                </div>
                <StatusBadge status={order.status} />
              </div>

              <div className="mt-2 text-xs text-slate-600">
                Payment: <strong className="text-slate-800">{order.paymentStatus}</strong>
                {order.assignedRiderId && (
                  <> · Rider: <span className="font-mono">{order.assignedRiderId.slice(0, 8)}</span></>
                )}
              </div>

              <ul className="mt-3 space-y-1 rounded-lg bg-slate-50 p-3 text-xs text-slate-700">
                {order.items?.map((item) => (
                  <li key={item.id} className="flex justify-between">
                    <span>{item.quantity}× {item.itemName}</span>
                    <span>₹{item.unitPrice * item.quantity}</span>
                  </li>
                ))}
              </ul>

              <div className="mt-4 flex flex-wrap gap-2">
                {order.status === 'PLACED' && (
                  <button
                    disabled={busyId === order.id}
                    onClick={() => void updateStatus(order.id, 'ACCEPTED')}
                    className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    Accept Order
                  </button>
                )}
                {order.status === 'ACCEPTED' && (
                  <button
                    disabled={busyId === order.id}
                    onClick={() => void updateStatus(order.id, 'READY')}
                    className="rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-50"
                  >
                    Mark READY &amp; Dispatch
                  </button>
                )}
                {(order.status === 'PLACED' || order.status === 'ACCEPTED' || order.status === 'READY') && (
                  <button
                    disabled={busyId === order.id}
                    onClick={() => void updateStatus(order.id, 'CANCELLED')}
                    className="rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                )}
                {order.status === 'PENDING_PAYMENT' && (
                  <span className="text-xs text-amber-700">Awaiting payment confirmation before acceptance.</span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
