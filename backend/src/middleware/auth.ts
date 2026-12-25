import type { AccountStatus, UserRole } from '@prisma/client';
import type { NextFunction, Request, Response } from 'express';
import { prisma } from '../config/db.js';
import { verifyAccessToken } from '../utils/jwt.js';
import { requireActiveAccessSession } from '../services/session-access.service.js';
import { AppError } from '../utils/errors.js';

export interface AuthedRequest extends Request {
  userId?: string;
  userRole?: UserRole;
  accountStatus?: AccountStatus;
  sessionFamilyId?: string;
}

// Compatibility for existing admin/demo callers; auth state is no longer cached.
export function invalidateUserAuthCache(_userId: string) {}

export async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    return res.status(401).json({
      error: 'missing_token',
      message: 'Sign in to continue.',
      fieldErrors: {},
      requestId: res.locals.requestId,
    });
  }

  const token = header.slice('Bearer '.length).trim();
  let claims;
  try {
    claims = verifyAccessToken(token);
    if (claims.typ !== 'access') throw new Error('invalid token type');
  } catch {
    return res.status(401).json({ error:'invalid_token',message:'Your session expired. Please sign in again.',fieldErrors:{},requestId:res.locals.requestId });
  }
  try {
    const user = await requireActiveAccessSession(claims.sub, claims.sid);
    req.userId=user.id;
    req.userRole=user.role;
    req.accountStatus=user.status;
    req.sessionFamilyId=claims.sid;
    return next();
  } catch (error) {
    if (error instanceof AppError) return res.status(error.status).json({ error:error.code,message:error.message,fieldErrors:{},requestId:res.locals.requestId });
    // A transient database failure is not a revoked credential.
    return next(error);
  }
}

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (!req.userRole || !allowedRoles.includes(req.userRole)) {
      return res.status(403).json({
        error: 'insufficient_role',
        message: 'You do not have permission to access this resource.',
        fieldErrors: {},
        requestId: res.locals.requestId,
      });
    }
    return next();
  };
}

export async function requireVerifiedEmail(req: AuthedRequest, res: Response, next: NextFunction) {
  const user = await prisma.user.findUnique({
    where: { id: req.userId! },
    select: { emailVerified: true },
  });
  if (!user?.emailVerified) {
    return res.status(403).json({
      error: 'email_verification_required',
      message: 'Verify your email to use this feature.',
      fieldErrors: {},
      requestId: res.locals.requestId,
    });
  }
  return next();
}
