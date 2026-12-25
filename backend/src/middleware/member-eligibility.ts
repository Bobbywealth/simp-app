import type { NextFunction, Response } from 'express';
import type { AuthedRequest } from './auth.js';
import { assertMemberEligibility, type MemberContext } from '../services/member-eligibility.service.js';
import { AppError } from '../utils/errors.js';

export type MemberRequest = AuthedRequest & { memberEligibility?: MemberContext };
export function memberContext(req: AuthedRequest): MemberContext {
  const context = (req as MemberRequest).memberEligibility;
  if (!context) throw new AppError('member_eligibility_required', 403, 'Complete onboarding to continue.');
  return context;
}
export async function requireMemberEligibility(req: MemberRequest, res: Response, next: NextFunction) {
  try {
    if (!req.userId) throw new AppError('missing_token', 401, 'Sign in to continue.');
    req.memberEligibility = await assertMemberEligibility(req.userId);
    next();
  } catch (error) {
    if (error instanceof AppError && error.code === 'legal_compliance_required') {
      // Retain the established legal modal contract alongside standard errors.
      res.status(451).json({ error: error.code, message: error.message, ...error.details, fieldErrors: {}, requestId: res.locals.requestId });
      return;
    }
    next(error);
  }
}
