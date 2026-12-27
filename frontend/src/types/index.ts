export type UserRole = 'CUSTOMER' | 'RESTAURANT' | 'RIDER' | 'ADMIN';

export type OrderStatus =
  | 'PENDING_PAYMENT'
  | 'PLACED'
  | 'ACCEPTED'
  | 'READY'
  | 'PICKED_UP'
  | 'DELIVERED'
  | 'CANCELLED';

export type PaymentStatus = 'PENDING' | 'SUCCEEDED' | 'FAILED';

export interface User {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  riderId?: string;
  restaurantId?: string;
}

export interface MenuItem {
  id: string;
  name: string;
  description: string | null;
  price: number;
  isAvailable: boolean;
}

export interface Restaurant {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  menuItems: MenuItem[];
}

export interface OrderItem {
  id: string;
  itemName: string;
  quantity: number;
  unitPrice: number;
}

export interface Order {
  id: string;
  customerId: string;
  restaurantId: string;
  assignedRiderId: string | null;
  status: OrderStatus;
  total: number;
  paymentStatus: PaymentStatus;
  deliveryLatitude: number | null;
  deliveryLongitude: number | null;
  deliveryAddress: string | null;
  createdAt: string;
  updatedAt: string;
  items?: OrderItem[];
  restaurant?: { id: string; name: string; latitude: number; longitude: number };
  assignedRider?: {
    id: string;
    name?: string;
    latitude: number;
    longitude: number;
    lastLocationAt: string | null;
    availabilityStatus: string;
  };
}

export interface TrackingSnapshot {
  order_id: string;
  rider_id: string | null;
  latitude: number | null;
  longitude: number | null;
  eta_minutes: number | null;
  distance_km: number | null;
  status: string;
  location_stale?: boolean;
  updated_at: string;
}

export interface RiderOffer {
  offer_id: string;
  order_id: string;
  status: string;
  expires_at: string;
  distance_km: number | null;
  order_total: number;
  restaurant_name: string;
}

export interface RiderProfile {
  id: string;
  latitude: number;
  longitude: number;
  capacity: number;
  activeOrderCount: number;
  availabilityStatus: string;
  lastLocationAt: string | null;
  user?: { name: string; email: string };
}

export interface SupportResponse {
  order_id: string;
  answer: string;
  mode: 'ai_tool_calling' | 'deterministic_fallback';
  tools_used: string[];
  data: {
    delay?: { reason: string; confidence: string; facts: string[] };
  };
}

export interface AdminMetrics {
  orders_by_status: Record<string, number>;
  riders_by_status: Record<string, number>;
  offers_by_status: Record<string, number>;
  dispatch_metrics: Record<string, number>;
  timestamp: string;
}
