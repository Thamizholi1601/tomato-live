import React, { useState } from 'react';
import { Radio } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { ApiError } from '../services/api';
import { UserRole } from '../types';

export const LoginPage: React.FC = () => {
  const { login, register, isLoading } = useAuth();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<UserRole>('CUSTOMER');
  const [restaurantName, setRestaurantName] = useState('');
  const [capacity, setCapacity] = useState(2);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      if (mode === 'login') {
        await login(email, password);
      } else {
        await register({
          name,
          email,
          password,
          role,
          restaurantName: role === 'RESTAURANT' ? restaurantName : undefined,
          capacity: role === 'RIDER' ? capacity : undefined,
        });
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Authentication failed');
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-100 via-white to-tomato-50 p-4">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 shadow-lg">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-tomato-600 text-white shadow">
            <Radio className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900">Tomato Live</h1>
            <p className="text-xs text-slate-500">Real-time Order Dispatch &amp; Tracking</p>
          </div>
        </div>

        <div className="mb-5 grid grid-cols-2 rounded-lg bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError(null);
            }}
            className={`rounded-md py-1.5 text-sm font-medium transition ${
              mode === 'login' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Sign in
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('register');
              setError(null);
            }}
            className={`rounded-md py-1.5 text-sm font-medium transition ${
              mode === 'register' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Create account
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === 'register' && (
            <>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Full Name</label>
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-tomato-500 focus:outline-none focus:ring-2 focus:ring-tomato-200"
                  placeholder="Aarav Sharma"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Role</label>
                <select
                  value={role}
                  onChange={(e) => setRole(e.target.value as UserRole)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-tomato-500 focus:outline-none focus:ring-2 focus:ring-tomato-200"
                >
                  <option value="CUSTOMER">Customer</option>
                  <option value="RESTAURANT">Restaurant</option>
                  <option value="RIDER">Rider</option>
                  <option value="ADMIN">Admin</option>
                </select>
              </div>
              {role === 'RESTAURANT' && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Restaurant Name</label>
                  <input
                    value={restaurantName}
                    onChange={(e) => setRestaurantName(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-tomato-500 focus:outline-none focus:ring-2 focus:ring-tomato-200"
                    placeholder="Spice Garden Kitchen"
                  />
                </div>
              )}
              {role === 'RIDER' && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Carrying Capacity</label>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={capacity}
                    onChange={(e) => setCapacity(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-tomato-500 focus:outline-none focus:ring-2 focus:ring-tomato-200"
                  />
                </div>
              )}
            </>
          )}

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Email</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-tomato-500 focus:outline-none focus:ring-2 focus:ring-tomato-200"
              placeholder="you@tomatolive.dev"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Password</label>
            <input
              type="password"
              required
              minLength={mode === 'register' ? 8 : 1}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-tomato-500 focus:outline-none focus:ring-2 focus:ring-tomato-200"
              placeholder="••••••••"
            />
          </div>

          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={isLoading}
            className="w-full rounded-lg bg-tomato-600 py-2.5 text-sm font-semibold text-white transition hover:bg-tomato-700 disabled:opacity-60"
          >
            {isLoading ? 'Please wait...' : mode === 'login' ? 'Sign in' : 'Create account'}
          </button>
        </form>

        <div className="mt-6 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
          <div className="font-semibold text-slate-800">Seeded Demo Accounts</div>
          <p className="mt-1 font-mono text-[11px]">
            customer1@tomatolive.dev<br />
            spice@tomatolive.dev (Restaurant)<br />
            rider1@tomatolive.dev (Rider)<br />
            admin@tomatolive.dev (Admin)
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            See README.md for the demo password configured by <code>SEED_DEMO_PASSWORD</code>.
          </p>
        </div>
      </div>
    </div>
  );
};
