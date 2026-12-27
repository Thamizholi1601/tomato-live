import React from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { Navbar } from './components/Navbar';
import { LoginPage } from './pages/LoginPage';
import { CustomerDashboard } from './pages/CustomerDashboard';
import { RestaurantDashboard } from './pages/RestaurantDashboard';
import { RiderDashboard } from './pages/RiderDashboard';
import { AdminDashboard } from './pages/AdminDashboard';

const AppContent: React.FC = () => {
  const { user, token } = useAuth();

  if (!user || !token) {
    return <LoginPage />;
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <Navbar />
      <main>
        {user.role === 'CUSTOMER' && <CustomerDashboard />}
        {user.role === 'RESTAURANT' && <RestaurantDashboard />}
        {user.role === 'RIDER' && <RiderDashboard />}
        {user.role === 'ADMIN' && <AdminDashboard />}
      </main>
    </div>
  );
};

export default function App() {
  return (
    <AuthProvider>
      <AppContent />
    </AuthProvider>
  );
}
