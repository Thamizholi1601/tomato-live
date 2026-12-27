import { UserRole } from '@prisma/client';

export interface AuthUser {
  userId: string;
  email: string;
  role: UserRole;
  riderId?: string;
  restaurantId?: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
      rawBody?: Buffer;
    }
  }
}

export interface ApiErrorBody {
  success: false;
  error: {
    code: string;
    message: string;
  };
}

export interface TrackingEventPayload {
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
