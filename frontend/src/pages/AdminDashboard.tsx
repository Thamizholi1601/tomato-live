import React, { useCallback, useEffect, useState } from 'react';
import { Activity, RefreshCw, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch, ApiError } from '../services/api';
import { AdminMetrics, Order, RiderProfile } from '../types';
import { StatusBadge } from '../components/StatusBadge';

export const AdminDashboard: React.FC = () => {
  const { token } = useAuth();
  const [metrics, setMetrics] = useState<AdminMetrics | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [riders, setRiders] = useState<RiderProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError(null);
    try {
      const [mRes, oRes, rRes] = await Promise.all([
        apiFetch<AdminMetrics>('/api/admin/metrics', { token }),
        apiFetch<{ orders: Order[] }>('/api/admin/orders', { token }),
        apiFetch<{ riders: RiderProfile[] }>('/api/admin/riders', { token }),
      ]);
      setMetrics(mRes);
      setOrders(oRes.orders);
      setRiders(rRes.riders);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load admin metrics');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadData();
    const interval = setInterval(() => void loadData(), 10_000);
    return () => clearInterval(interval);
  }, [loadData]);

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <ShieldCheck className="h-6 w-6 text-tomato-600" />
          <div>
            <h2 className="text-xl font-bold text-slate-900">Admin Operations Center</h2>
            <p className="text-sm text-slate-500">Live orders, rider fleet health, and BullMQ dispatch counters.</p>
          </div>
        </div>
        <button
          onClick={() => void loadData()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</div>
      )}

      {metrics && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-medium text-slate-500">Dispatch Attempts</div>
            <div className="mt-1 text-2xl font-bold text-slate-900">
              {metrics.dispatch_metrics.dispatch_attempts ?? 0}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-medium text-slate-500">Offers Accepted</div>
            <div className="mt-1 text-2xl font-bold text-emerald-700">
              {metrics.dispatch_metrics.offers_accepted ?? 0}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-medium text-slate-500">Offers Expired / Rejected</div>
            <div className="mt-1 text-2xl font-bold text-amber-700">
              {(metrics.dispatch_metrics.offers_expired ?? 0) + (metrics.dispatch_metrics.offers_rejected ?? 0)}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-medium text-slate-500">Webhooks Processed</div>
            <div className="mt-1 text-2xl font-bold text-blue-700">
              {metrics.dispatch_metrics.webhooks_processed ?? 0}
            </div>
          </div>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Riders Table */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="mb-3 flex items-center gap-2">
            <Activity className="h-4 w-4 text-tomato-600" />
            <h3 className="text-sm font-semibold text-slate-900">Riders ({riders.length})</h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2 pr-2">Rider</th>
                  <th className="py-2 pr-2">Status</th>
                  <th className="py-2 pr-2">Load</th>
                  <th className="py-2">Coords</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {riders.map((r) => (
                  <tr key={r.id}>
                    <td className="py-2 pr-2 font-medium text-slate-800">{r.user?.name || r.id.slice(0, 8)}</td>
                    <td className="py-2 pr-2"><StatusBadge status={r.availabilityStatus} /></td>
                    <td className="py-2 pr-2 font-mono">{r.activeOrderCount}/{r.capacity}</td>
                    <td className="py-2 font-mono text-slate-500">
                      {r.latitude.toFixed(4)}, {r.longitude.toFixed(4)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Orders Table */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <h3 className="mb-3 text-sm font-semibold text-slate-900">Recent Orders ({orders.length})</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2 pr-2">ID</th>
                  <th className="py-2 pr-2">Status</th>
                  <th className="py-2 pr-2">Payment</th>
                  <th className="py-2 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {orders.map((o) => (
                  <tr key={o.id}>
                    <td className="py-2 pr-2 font-mono text-slate-700">{o.id.slice(0, 8)}</td>
                    <td className="py-2 pr-2"><StatusBadge status={o.status} /></td>
                    <td className="py-2 pr-2"><StatusBadge status={o.paymentStatus} /></td>
                    <td className="py-2 text-right font-semibold">₹{o.total}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};
