const EARTH_RADIUS_KM = 6371;

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/** Calculates great-circle distance in kilometers between two GPS coordinates. */
export function haversineDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Number((EARTH_RADIUS_KM * c).toFixed(3));
}

/**
 * Computes estimated delivery time in minutes from distance and average rider speed.
 * Adds a small pickup buffer when the rider has not yet picked up the order.
 * Returns null if distance cannot be determined honestly.
 */
export function estimateEtaMinutes(
  distanceKm: number | null | undefined,
  avgSpeedKmh: number,
  options?: { includePickupBuffer?: boolean; minMinutes?: number }
): number | null {
  if (distanceKm === null || distanceKm === undefined || !Number.isFinite(distanceKm) || distanceKm < 0) {
    return null;
  }
  const safeSpeed = avgSpeedKmh > 0 ? avgSpeedKmh : 25;
  const travelMinutes = (distanceKm / safeSpeed) * 60;
  const buffer = options?.includePickupBuffer ? 3 : 1;
  const minMinutes = options?.minMinutes ?? 1;
  return Math.max(minMinutes, Math.ceil(travelMinutes + buffer));
}

export function isLocationFresh(lastLocationAt: Date | null | undefined, staleSeconds: number): boolean {
  if (!lastLocationAt) return false;
  const ageMs = Date.now() - lastLocationAt.getTime();
  return ageMs <= staleSeconds * 1000;
}

export function getLocationAgeSeconds(lastLocationAt: Date | null | undefined): number | null {
  if (!lastLocationAt) return null;
  return Math.max(0, Math.round((Date.now() - lastLocationAt.getTime()) / 1000));
}

/** Converts Prisma Decimal or number to a 2-decimal JS number for JSON responses. */
export function toMoney(value: { toString(): string } | number | string): number {
  const num = Number(value.toString());
  return Number(num.toFixed(2));
}
