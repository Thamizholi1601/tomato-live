import { z } from 'zod';

export const riderIdParamSchema = z.object({
  id: z.string().uuid('Invalid rider id'),
});

export const offerParamsSchema = z.object({
  id: z.string().uuid('Invalid rider id'),
  offerId: z.string().uuid('Invalid offer id'),
});

export const updateLocationSchema = z
  .object({
    latitude: z.number().min(-90).max(90).finite().optional(),
    longitude: z.number().min(-180).max(180).finite().optional(),
    lat: z.number().min(-90).max(90).finite().optional(),
    lng: z.number().min(-180).max(180).finite().optional(),
  })
  .transform((data) => ({
    latitude: data.latitude ?? data.lat,
    longitude: data.longitude ?? data.lng,
  }))
  .refine(
    (data): data is { latitude: number; longitude: number } =>
      typeof data.latitude === 'number' && typeof data.longitude === 'number',
    { message: 'Valid latitude (-90..90) and longitude (-180..180) are required' }
  );

export type UpdateLocationInput = { latitude: number; longitude: number };
