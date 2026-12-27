import bcrypt from 'bcryptjs';
import { RiderAvailability, UserRole } from '@prisma/client';
import { prisma } from '../config/prisma';
import { env } from '../config/env';
import { signAuthToken } from '../middleware/auth';
import { ConflictError, NotFoundError, UnauthorizedError } from '../utils/errors';
import { LoginInput, RegisterInput } from '../validators/auth';

export interface AuthResponse {
  token: string;
  user: {
    id: string;
    name: string;
    email: string;
    role: UserRole;
    riderId?: string;
    restaurantId?: string;
  };
}

export async function registerUser(input: RegisterInput): Promise<AuthResponse> {
  const existing = await prisma.user.findUnique({ where: { email: input.email } });
  if (existing) {
    throw new ConflictError('An account with this email already exists', 'EMAIL_ALREADY_EXISTS');
  }

  const passwordHash = await bcrypt.hash(input.password, env.BCRYPT_SALT_ROUNDS);

  const result = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        name: input.name,
        email: input.email,
        passwordHash,
        role: input.role,
      },
    });

    let riderId: string | undefined;
    let restaurantId: string | undefined;

    if (input.role === UserRole.RESTAURANT) {
      const restaurant = await tx.restaurant.create({
        data: {
          userId: user.id,
          name: input.restaurantName || `${input.name}'s Kitchen`,
          latitude: input.latitude ?? 13.0827,
          longitude: input.longitude ?? 80.2707,
          isActive: true,
        },
      });
      restaurantId = restaurant.id;
    } else if (input.role === UserRole.RIDER) {
      const rider = await tx.rider.create({
        data: {
          userId: user.id,
          latitude: input.latitude ?? 13.0827,
          longitude: input.longitude ?? 80.2707,
          capacity: input.capacity ?? 2,
          availabilityStatus: RiderAvailability.OFFLINE,
        },
      });
      riderId = rider.id;
    }

    return { user, riderId, restaurantId };
  });

  const token = signAuthToken({
    userId: result.user.id,
    email: result.user.email,
    role: result.user.role,
    riderId: result.riderId,
    restaurantId: result.restaurantId,
  });

  return {
    token,
    user: {
      id: result.user.id,
      name: result.user.name,
      email: result.user.email,
      role: result.user.role,
      riderId: result.riderId,
      restaurantId: result.restaurantId,
    },
  };
}

export async function loginUser(input: LoginInput): Promise<AuthResponse> {
  const user = await prisma.user.findUnique({
    where: { email: input.email },
    include: {
      rider: { select: { id: true } },
      restaurant: { select: { id: true } },
    },
  });

  if (!user) {
    throw new UnauthorizedError('Invalid email or password', 'INVALID_CREDENTIALS');
  }

  const valid = await bcrypt.compare(input.password, user.passwordHash);
  if (!valid) {
    throw new UnauthorizedError('Invalid email or password', 'INVALID_CREDENTIALS');
  }

  const token = signAuthToken({
    userId: user.id,
    email: user.email,
    role: user.role,
    riderId: user.rider?.id,
    restaurantId: user.restaurant?.id,
  });

  return {
    token,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      riderId: user.rider?.id,
      restaurantId: user.restaurant?.id,
    },
  };
}

export async function getCurrentUserProfile(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      createdAt: true,
      rider: {
        select: {
          id: true,
          latitude: true,
          longitude: true,
          capacity: true,
          activeOrderCount: true,
          availabilityStatus: true,
          lastLocationAt: true,
        },
      },
      restaurant: {
        select: {
          id: true,
          name: true,
          latitude: true,
          longitude: true,
          isActive: true,
        },
      },
    },
  });

  if (!user) {
    throw new NotFoundError('User not found', 'USER_NOT_FOUND');
  }

  return user;
}
