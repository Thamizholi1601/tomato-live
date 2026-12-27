import React, { useCallback, useEffect, useState } from 'react';
import { CreditCard, Plus, RefreshCw, ShoppingBag } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch, ApiError } from '../services/api';
import { Order, Restaurant } from '../types';
import { StatusBadge } from '../components/StatusBadge';
import { TrackingPanel } from '../components/TrackingPanel';
import { SupportChat } from '../components/SupportChat';

export const CustomerDashboard: React.FC = () => {
  const { token } = useAuth();
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [selectedRestaurantId, setSelectedRestaurantId] = useState<string>('');
  const [cart, setCart] = useState<Record<string, number>>({});
  const [deliveryAddress, setDeliveryAddress] = useState('Anna Nagar, Chennai');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadData = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const [restRes, ordRes] = await Promise.all([
        apiFetch<{ restaurants: Restaurant[] }>('/api/restaurants'),
        apiFetch<{ orders: Order[] }>('/api/orders', { token }),
      ]);
      setRestaurants(restRes.restaurants);
      if (restRes.restaurants.length > 0 && !selectedRestaurantId) {
        setSelectedRestaurantId(restRes.restaurants[0].id);
      }
      setOrders(ordRes.orders);
      if (ordRes.orders.length > 0 && !selectedOrderId) {
        setSelectedOrderId(ordRes.orders[0].id);
      }
    } catch (err) {
      setMessage({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to load data',
      });
    } finally {
      setLoading(false);
    }
  }, [token, selectedRestaurantId, selectedOrderId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const activeRestaurant = restaurants.find((r) => r.id === selectedRestaurantId);
  const cartItems = (activeRestaurant?.menuItems || []).filter((m) => (cart[m.id] || 0) > 0);
  const previewTotal = cartItems.reduce((sum, item) => sum + item.price * (cart[item.id] || 0), 0);

  const handleCreateOrder = async () => {
    if (!token || !activeRestaurant || cartItems.length === 0) return;
    setSubmitting(true);
    setMessage(null);
    try {
      const idempotencyKey = crypto.randomUUID();
      const created = await apiFetch<Order>('/api/orders', {
        method: 'POST',
        token,
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({
          restaurantId: activeRestaurant.id,
          items: cartItems.map((m) => ({ menuItemId: m.id, quantity: cart[m.id] })),
          deliveryAddress,
          deliveryLatitude: activeRestaurant.latitude + 0.012,
          deliveryLongitude: activeRestaurant.longitude + 0.012,
        }),
      });
      setCart({});
      setSelectedOrderId(created.id);
      setMessage({ type: 'success', text: `Order created (${created.status}) — Total ₹${created.total}` });
      await loadData();
    } catch (err) {
      setMessage({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Order creation failed',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleSimulatePayment = async (orderId: string) => {
    if (!token) return;
    setSubmitting(true);
    setMessage(null);
    try {
      const res = await apiFetch<{ order_status: string; payment_status: string }>(
        '/api/payments/mock-initiate',
        {
          method: 'POST',
          token,
          body: JSON.stringify({ orderId, outcome: 'succeeded' }),
        }
      );
      setMessage({
        type: 'success',
        text: `Signed payment webhook processed: Order is now ${res.order_status} (${res.payment_status})`,
      });
      await loadData();
    } catch (err) {
      setMessage({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Payment failed',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelOrder = async (orderId: string) => {
    if (!token) return;
    setSubmitting(true);
    setMessage(null);
    try {
      await apiFetch(`/api/orders/${orderId}/status`, {
        method: 'POST',
        token,
        body: JSON.stringify({ status: 'CANCELLED', reason: 'Customer requested cancellation' }),
      });
      setMessage({ type: 'success', text: 'Order cancelled' });
      await loadData();
    } catch (err) {
      setMessage({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Cancel failed',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const selectedOrder = orders.find((o) => o.id === selectedOrderId) || null;

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Customer Dashboard</h2>
          <p className="text-sm text-slate-500">Create orders, confirm payment, track riders live via SSE, and ask AI support.</p>
        </div>
        <button
          onClick={() => void loadData()}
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

      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left: Create Order + Orders List */}
        <div className="space-y-6 lg:col-span-5">
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="mb-3 flex items-center gap-2">
              <ShoppingBag className="h-5 w-5 text-tomato-600" />
              <h3 className="text-sm font-semibold text-slate-900">Place New Order</h3>
            </div>

            {restaurants.length === 0 ? (
              <p className="text-sm text-slate-500">No active restaurants available yet. Run database seed.</p>
            ) : (
              <>
                <select
                  value={selectedRestaurantId}
                  onChange={(e) => {
                    setSelectedRestaurantId(e.target.value);
                    setCart({});
                  }}
                  className="mb-3 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-tomato-500 focus:outline-none"
                >
                  {restaurants.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>

                <div className="divide-y divide-slate-100 rounded-lg border border-slate-100">
                  {activeRestaurant?.menuItems.map((item) => (
                    <div key={item.id} className="flex items-center justify-between p-3">
                      <div>
                        <div className="text-sm font-medium text-slate-900">{item.name}</div>
                        <div className="text-xs text-slate-500">₹{item.price}</div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setCart((prev) => ({
                              ...prev,
                              [item.id]: Math.max(0, (prev[item.id] || 0) - 1),
                            }))
                          }
                          className="h-7 w-7 rounded border border-slate-300 text-sm font-bold text-slate-700 hover:bg-slate-50"
                        >
                          -
                        </button>
                        <span className="w-5 text-center text-sm font-semibold">{cart[item.id] || 0}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setCart((prev) => ({
                              ...prev,
                              [item.id]: (prev[item.id] || 0) + 1,
                            }))
                          }
                          className="h-7 w-7 rounded bg-tomato-600 text-sm font-bold text-white hover:bg-tomato-700"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <input
                  value={deliveryAddress}
                  onChange={(e) => setDeliveryAddress(e.target.value)}
                  placeholder="Delivery address"
                  className="mt-3 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-tomato-500 focus:outline-none"
                />

                <div className="mt-4 flex items-center justify-between">
                  <span className="text-sm text-slate-600">
                    Estimated Total: <strong className="text-slate-900">₹{previewTotal}</strong>
                    <span className="block text-[11px] text-slate-400">Server recalculates authoritative total</span>
                  </span>
                  <button
                    disabled={submitting || cartItems.length === 0}
                    onClick={() => void handleCreateOrder()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-tomato-600 px-4 py-2 text-sm font-semibold text-white hover:bg-tomato-700 disabled:opacity-50"
                  >
                    <Plus className="h-4 w-4" /> Order
                  </button>
                </div>
              </>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h3 className="mb-3 text-sm font-semibold text-slate-900">Your Orders ({orders.length})</h3>
            {orders.length === 0 ? (
              <p className="text-sm text-slate-500">No orders yet.</p>
            ) : (
              <div className="space-y-2.5">
                {orders.map((order) => (
                  <div
                    key={order.id}
                    onClick={() => setSelectedOrderId(order.id)}
                    className={`cursor-pointer rounded-lg border p-3 transition ${
                      selectedOrderId === order.id
                        ? 'border-tomato-500 bg-tomato-50/40'
                        : 'border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-semibold text-slate-900">
                        {order.restaurant?.name || 'Restaurant'}
                      </span>
                      <StatusBadge status={order.status} />
                    </div>
                    <div className="mt-1 flex items-center justify-between text-xs text-slate-600">
                      <span>₹{order.total} · Payment: {order.paymentStatus}</span>
                      <span className="font-mono text-[10px]">{order.id.slice(0, 8)}</span>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {order.status === 'PENDING_PAYMENT' && (
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleSimulatePayment(order.id);
                          }}
                          className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700"
                        >
                          <CreditCard className="h-3 w-3" /> Pay Now (Mock Webhook)
                        </button>
                      )}
                      {(order.status === 'PENDING_PAYMENT' || order.status === 'PLACED') && (
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleCancelOrder(order.id);
                          }}
                          className="rounded border border-rose-200 px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50"
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right: Live Tracking & AI Support */}
        <div className="space-y-6 lg:col-span-7">
          {selectedOrder && token ? (
            <>
              <TrackingPanel order={selectedOrder} token={token} />
              <SupportChat orderId={selectedOrder.id} token={token} />
            </>
          ) : (
            <div className="flex h-64 items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white text-sm text-slate-500">
              Select or create an order to view live SSE tracking and AI support.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
