import { z } from 'zod';
import { OrderStatus } from '@prisma/client';

const orderItemInputSchema = z.object({
  menuItemId: z.string().uuid().optional(),
  itemName: z.string().trim().min(1).max(120).optional(),
  name: z.string().trim().min(1).max(120).optional(),
  quantity: z.number().int().min(1).max(50),
  unitPrice: z.number().positive().finite().max(100_000).optional(),
  price: z.number().positive().finite().max(100_000).optional(),
}).refine(
  (item) => Boolean(item.menuItemId || item.itemName || item.name),
  { message: 'Each item must include menuItemId or itemName' }
);

export const createOrderSchema = z.object({
  restaurantId: z.string().uuid().optional(),
  restaurant_id: z.string().uuid().optional(),
  items: z.array(orderItemInputSchema).min(1).max(50),
  deliveryLatitude: z.number().min(-90).max(90).optional(),
  deliveryLongitude: z.number().min(-180).max(180).optional(),
  deliveryAddress: z.string().trim().max(300).optional(),
}).refine(
  (data) => Boolean(data.restaurantId || data.restaurant_id),
  { message: 'restaurantId is required' }
);

export const updateOrderStatusSchema = z.object({
  status: z.nativeEnum(OrderStatus),
  reason: z.string().trim().max(300).optional(),
});

export const orderIdParamSchema = z.object({
  id: z.string().uuid('Invalid order id'),
});

export type CreateOrderInput = z.infer<typeof createOrderSchema>;
export type UpdateOrderStatusInput = z.infer<typeof updateOrderStatusSchema>;
