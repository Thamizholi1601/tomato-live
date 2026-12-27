import { Request, Response, NextFunction } from 'express';
import jwt, { SignOptions } from 'jsonwebtoken';
import { UserRole } from '@prisma/client';
import { env } from '../config/env';
import { AuthUser } from '../types';
import { ForbiddenError, UnauthorizedError } from '../utils/errors';

export function signAuthToken(payload: AuthUser): string {
  const options: SignOptions = {
    expiresIn: env.JWT_EXPIRES_IN as SignOptions['expiresIn'],
    algorithm: 'HS256',
  };
  return jwt.sign(payload, env.JWT_SECRET, options);
}

export function verifyAuthToken(token: string): AuthUser {
  const decoded = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] }) as AuthUser;
  if (!decoded?.userId || !decoded?.role) {
    throw new UnauthorizedError('Invalid token payload', 'INVALID_TOKEN');
  }
  return decoded;
}

function extractToken(req: Request, allowQueryToken: boolean): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  // Browser EventSource cannot send Authorization headers, so SSE routes may allow ?token=
  if (allowQueryToken && typeof req.query.token === 'string' && req.query.token.trim()) {
    return req.query.token.trim();
  }
  return null;
}

export function authenticate(req: Request, _res: Response, next: NextFunction): void {
  try {
    const token = extractToken(req, false);
    if (!token) {
      throw new UnauthorizedError('Missing Authorization Bearer token', 'MISSING_TOKEN');
    }
    req.user = verifyAuthToken(token);
    next();
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      next(err);
      return;
    }
    next(new UnauthorizedError('Invalid or expired authentication token', 'INVALID_TOKEN'));
  }
}

/** Auth middleware variant for SSE endpoints that support EventSource ?token= fallback. */
export function authenticateSSE(req: Request, _res: Response, next: NextFunction): void {
  try {
    const token = extractToken(req, true);
    if (!token) {
      throw new UnauthorizedError('Missing authentication token', 'MISSING_TOKEN');
    }
    req.user = verifyAuthToken(token);
    next();
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      next(err);
      return;
    }
    next(new UnauthorizedError('Invalid or expired authentication token', 'INVALID_TOKEN'));
  }
}

export function authorize(...allowedRoles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new UnauthorizedError());
      return;
    }
    if (!allowedRoles.includes(req.user.role)) {
      next(
        new ForbiddenError(
          `Access denied. Required role: ${allowedRoles.join(' or ')}`,
          'INSUFFICIENT_ROLE'
        )
      );
      return;
    }
    next();
  };
}
