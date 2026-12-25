import crypto from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { PushPlatform } from '@prisma/client';
import { prisma } from '../config/db.js';
import { env } from '../config/env.js';
import { createAuthActionToken, consumeAuthActionToken, reserveEmailActionToken } from './auth-token.service.js';
import { assertEmailConfigured, sendPasswordResetEmail, sendVerificationEmail } from './email.service.js';
import { hashPassword, verifyPassword } from '../utils/password.js';
import { AppError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { revokeSessionAndNativePush } from './native-push-registration.service.js';
import { lockSessionUser, revokeFamilyRowsLocked } from './session-revocation.service.js';
import { activeFamilyWhere, disconnectSessionFamily, disconnectUserSessions } from './session-access.service.js';
import { verifyAppleIdentityToken } from './apple-auth.service.js';
import {
  signAccessToken,
  signRefreshToken,
  refreshTtlMs,
  verifyRefreshToken,
} from '../utils/jwt.js';
import type { DeviceInput, LoginInput, SignupInput } from '../validation/auth.js';

export class AuthError extends AppError {
  constructor(code: string, status = 400, message?: string) {
    super(code, status, message ?? code);
  }
}

export type SessionContext = {
  ip?: string;
  userAgent?: string;
  device?: DeviceInput;
};

const DUMMY_PASSWORD_HASH = '$2a$12$QJ8f/6I0iDq2aOrxcmrKQ.O8t/p8SFVxZSI2ldmEwKdSoK7VglsSa';
const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');
const hashIp = (ip: string | undefined) =>
  ip
    ? crypto
        .createHmac('sha256', env.IP_HASH_SECRET ?? env.JWT_ACCESS_SECRET)
        .update(ip)
        .digest('hex')
    : undefined;

function assertAccountCanAuthenticate(user: {
  status: 'ACTIVE' | 'SUSPENDED' | 'BANNED' | 'DELETED';
  suspendedUntil: Date | null;
}) {
  if (user.status === 'SUSPENDED' && user.suspendedUntil && user.suspendedUntil <= new Date()) {
    return;
  }
  if (user.status === 'BANNED') {
    throw new AuthError('account_banned', 403, 'This account has been banned.');
  }
  if (user.status !== 'ACTIVE') {
    throw new AuthError('account_suspended', 403, 'This account is currently suspended.');
  }
}

export async function signup(input: SignupInput, context: SessionContext = {}) {
  const existing = await prisma.user.findUnique({ where: { email: input.email } });
  if (existing) {
    throw new AuthError('email_taken', 409, 'Email is already registered.');
  }

  const passwordHash = await hashPassword(input.password);
  let user;
  try {
    user = await prisma.user.create({
      data: {
        email: input.email,
        passwordHash,
        onboardingState: { displayName: input.displayName },
        onboardingStep: 1,
        notificationPreference: { create: {} },
        discoveryPreference: { create: {} },
      },
    });
  } catch (error) {
    // Race: another concurrent signup won the unique index. Surface the same
    // friendly error rather than leaking the raw Prisma exception.
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002' &&
      Array.isArray(error.meta?.target) &&
      (error.meta.target as string[]).includes('email')
    ) {
      throw new AuthError('email_taken', 409, 'Email is already registered.');
    }
    throw error;
  }

  let verificationEmailSent = false;
  try {
    assertEmailConfigured();
    const verificationToken = await reserveEmailActionToken(
      user.id, 'EMAIL_VERIFICATION', 24 * 60 * 60 * 1_000,
    );
    if (verificationToken) {
      await sendVerificationEmail(user.email, verificationToken);
      verificationEmailSent = true;
    }
  } catch {
    // Account creation succeeded; the owner can sign in and retry verification.
    logger.warn({ event: 'verification_email_deferred' });
  }

  return {
    ...(await issueTokens(user.id, { ...context, device: input.device ?? context.device })),
    user: { id: user.id, email: user.email },
    verificationRequired: true,
    verificationEmailSent,
  };
}

export async function login(input: LoginInput, context: SessionContext = {}) {
  const user = await prisma.user.findUnique({ where: { email: input.email } });
  if (!user) {
    await verifyPassword(input.password, DUMMY_PASSWORD_HASH).catch(() => false);
    throw new AuthError('invalid_credentials', 401, 'Invalid email or password.');
  }
  if (user.lockedUntil && user.lockedUntil > new Date()) throw new AuthError('account_temporarily_locked',429,'Too many failed attempts. Try again in a few minutes.');
  const valid = await verifyPassword(input.password, user.passwordHash);
  const result = await prisma.$transaction(async (tx) => {
    await lockSessionUser(tx,user.id);
    const current = await tx.user.findUnique({where:{id:user.id}});
    // A password reset/change that won the lock invalidates the prior
    // expensive password verification; never create a post-reset session.
    if (!current || current.passwordHash !== user.passwordHash || current.email !== input.email) {
      return {ok:false,error:new AuthError('invalid_credentials',401,'Invalid email or password.')} as const;
    }
    if (current.lockedUntil && current.lockedUntil > new Date()) return {ok:false,error:new AuthError('account_temporarily_locked',429,'Too many failed attempts. Try again in a few minutes.')} as const;
    if (!valid) {
      const attempts=current.failedLoginAttempts+1;
      await tx.user.update({where:{id:current.id},data:{failedLoginAttempts:attempts>=5?0:attempts,lockedUntil:attempts>=5?new Date(Date.now()+15*60_000):null}});
      return {ok:false,error:new AuthError('invalid_credentials',401,'Invalid email or password.')} as const;
    }
    assertAccountCanAuthenticate(current);
    const expiredSuspension=current.status==='SUSPENDED'&&current.suspendedUntil&&current.suspendedUntil<=new Date();
    await tx.user.update({where:{id:current.id},data:{status:expiredSuspension?'ACTIVE':current.status,suspendedUntil:expiredSuspension?null:current.suspendedUntil,failedLoginAttempts:0,lockedUntil:null}});
    const tokens=await issueTokensLocked(tx,current.id,{...context,device:input.device??context.device});
    return {ok:true,tokens} as const;
  });
  if(!result.ok)throw result.error;
  return result.tokens;
}

export async function refresh(refreshToken: string, context: SessionContext = {}) {
  let claims;
  try { claims=verifyRefreshToken(refreshToken); } catch { throw new AuthError('invalid_refresh_token',401,'Your session has expired.'); }
  if (claims.typ!=='refresh'||typeof claims.sub!=='string'||!claims.sub) throw new AuthError('invalid_refresh_token',401,'Your session has expired.');
  const tokenHash=hashToken(refreshToken);
  const result=await prisma.$transaction(async(tx)=>{
    await lockSessionUser(tx,claims.sub);
    const user=await tx.user.findUnique({where:{id:claims.sub}});
    if(!user)throw new AuthError('invalid_refresh_token',401,'Your session has expired.');
    assertAccountCanAuthenticate(user);
    const stored=await tx.refreshToken.findUnique({where:{tokenHash}});
    if(stored&&(stored.userId!==claims.sub||(claims.sid&&claims.sid!==stored.familyId)))throw new AuthError('invalid_refresh_token',401,'Your session has expired.');
    const familyId=stored?.familyId??claims.sid;
    const now=new Date();
    if(stored&&stored.expiresAt<=now)throw new AuthError('invalid_refresh_token',401,'Your session has expired.');
    const grace=Boolean(stored&&stored.revokedAt&&stored.replacedById&&!stored.reuseDetectedAt&&now.getTime()-stored.revokedAt.getTime()<30_000);
    if(!stored||stored.revokedAt){
      // Concurrent rotation can use the grace path only while this exact
      // family remains live under the same account lock. Explicit revoke,
      // reset, ban or logout cannot be undone by an old ancestor.
      const active=grace&&familyId?await tx.refreshToken.findFirst({where:activeFamilyWhere(claims.sub,familyId,now),select:{id:true}}):null;
      if(!stored||!active){
        if(familyId)await revokeFamilyRowsLocked(tx,claims.sub,{onlyFamily:familyId});
        return {ok:false,familyId} as const;
      }
    } else if(stored.reuseDetectedAt){
      await revokeFamilyRowsLocked(tx,claims.sub,{onlyFamily:stored.familyId});
      return {ok:false,familyId:stored.familyId} as const;
    }
    if(!stored)throw new AuthError('invalid_refresh_token',401,'Your session has expired.');
    const nextId=crypto.randomUUID(),nextRefreshToken=signRefreshToken(stored.userId,crypto.randomUUID(),stored.familyId);
    if(!grace){
      const rotated=await tx.refreshToken.updateMany({where:{id:stored.id,userId:claims.sub,revokedAt:null,reuseDetectedAt:null},data:{revokedAt:now,replacedById:nextId,lastUsedAt:now}});
      if(rotated.count!==1)throw new AuthError('refresh_rotation_race',409,'Refresh already in progress.');
    }
    await tx.refreshToken.create({data:{id:nextId,userId:stored.userId,familyId:stored.familyId,tokenHash:hashToken(nextRefreshToken),expiresAt:new Date(now.getTime()+refreshTtlMs()),
      deviceId:grace?stored.deviceId:context.device?.deviceId??stored.deviceId,
      deviceName:grace?stored.deviceName:context.device?.deviceName??stored.deviceName,
      platform:grace?stored.platform:(context.device?.platform??stored.platform) as PushPlatform,
      ipHash:hashIp(context.ip)??stored.ipHash,userAgent:context.userAgent?.slice(0,500)??stored.userAgent}});
    return {ok:true,accessToken:signAccessToken(stored.userId,stored.familyId),refreshToken:nextRefreshToken} as const;
  });
  if(!result.ok){
    if(result.familyId)disconnectSessionFamily(claims.sub,result.familyId);
    throw new AuthError('refresh_token_reused',401,'This session was revoked. Please sign in again.');
  }
  return {accessToken:result.accessToken,refreshToken:result.refreshToken};
}

export async function logout(refreshToken: string) {
  await revokeSessionAndNativePush(hashToken(refreshToken));
}

export async function logoutAll(userId: string) {
  await prisma.$transaction(async(tx)=>{
    await lockSessionUser(tx,userId);
    await revokeFamilyRowsLocked(tx,userId);
  });
  disconnectUserSessions(userId);
}

export async function listSessions(userId: string, currentFamilyId?: string) {
  const sessions=await prisma.refreshToken.findMany({
    where:{userId,revokedAt:null,reuseDetectedAt:null,expiresAt:{gt:new Date()}},
    orderBy:{lastUsedAt:'desc'},distinct:['familyId'],
  });
  return sessions.map(session=>({id:session.familyId,deviceId:session.deviceId,deviceName:session.deviceName,platform:session.platform,createdAt:session.createdAt,lastUsedAt:session.lastUsedAt,expiresAt:session.expiresAt,current:session.familyId===currentFamilyId}));
}

export async function revokeSession(userId: string, familyId: string) {
  const count=await prisma.$transaction(async(tx)=>{
    await lockSessionUser(tx,userId);
    return revokeFamilyRowsLocked(tx,userId,{onlyFamily:familyId});
  });
  if(count===0)throw new AuthError('session_not_found',404,'That session is no longer active.');
  disconnectSessionFamily(userId,familyId);
}

export async function resendVerification(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new AuthError('user_not_found', 404, 'Account not found.');
  if (user.emailVerified) return { alreadyVerified: true, verificationEmailSent: false };

  assertEmailConfigured();
  const token = await reserveEmailActionToken(user.id, 'EMAIL_VERIFICATION', 24 * 60 * 60 * 1_000);
  if (!token) return { alreadyVerified: true, verificationEmailSent: false };
  await sendVerificationEmail(user.email, token);
  return { alreadyVerified: false, verificationEmailSent: true };
}

export async function verifyEmail(token: string): Promise<{ userId: string }> {
  return consumeAuthActionToken(token, 'EMAIL_VERIFICATION', async (tx, userId) => {
    await tx.user.update({
      where: { id: userId },
      data: { emailVerified: true, emailVerifiedAt: new Date() },
    });
    return { userId };
  });
}

export async function requestPasswordReset(email: string) {
  try {
    assertEmailConfigured();
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || user.status !== 'ACTIVE') return;
    const token = await reserveEmailActionToken(user.id, 'PASSWORD_RESET', 30 * 60 * 1_000);
    if (token) await sendPasswordResetEmail(user.email, token);
  } catch {
    logger.warn({ event: 'password_reset_email_deferred' });
  }
}

export async function resetPassword(token: string, password: string) {
  const passwordHash=await hashPassword(password);
  const userId=await consumeAuthActionToken(token,'PASSWORD_RESET',async(tx,id)=>{
    // consumeAuthActionToken holds User row lock for PASSWORD_RESET.
    const user=await tx.user.findUnique({where:{id}});
    if(!user)throw new AuthError('invalid_reset_token',400,'This link is invalid or has expired.');
    assertAccountCanAuthenticate(user);
    await tx.user.update({where:{id},data:{passwordHash,failedLoginAttempts:0,lockedUntil:null}});
    await tx.authActionToken.updateMany({where:{userId:id,type:'APPLE_ACCOUNT_MERGE',usedAt:null},data:{usedAt:new Date()}});
    await revokeFamilyRowsLocked(tx,id);
    return id;
  });
  disconnectUserSessions(userId);
}

export async function changePassword(userId: string,currentPassword: string,newPassword: string,revokeOtherSessions: boolean,currentFamilyId?: string) {
  const user=await prisma.user.findUnique({where:{id:userId}});
  if(!user||!(await verifyPassword(currentPassword,user.passwordHash)))throw new AuthError('invalid_current_password',401,'Current password is incorrect.');
  const passwordHash=await hashPassword(newPassword);
  await prisma.$transaction(async(tx)=>{
    await lockSessionUser(tx,userId);
    const current=await tx.user.findUnique({where:{id:userId}});
    if(!current||current.passwordHash!==user.passwordHash)throw new AuthError('invalid_current_password',401,'Current password is incorrect.');
    assertAccountCanAuthenticate(current);
    if(!currentFamilyId||!await tx.refreshToken.findFirst({where:activeFamilyWhere(userId,currentFamilyId),select:{id:true}}))throw new AuthError('session_revoked',401,'Your session is no longer valid.');
    await tx.user.update({where:{id:userId},data:{passwordHash}});
    if(revokeOtherSessions)await revokeFamilyRowsLocked(tx,userId,{exceptFamily:currentFamilyId});
  });
  if(revokeOtherSessions)disconnectUserSessions(userId,currentFamilyId);
}

async function issueTokensLocked(tx: Prisma.TransactionClient,userId:string,context:SessionContext={}) {
  const familyId=crypto.randomUUID(),jti=crypto.randomUUID(),refreshJwt=signRefreshToken(userId,jti,familyId);
  await tx.refreshToken.create({data:{userId,familyId,tokenHash:hashToken(refreshJwt),expiresAt:new Date(Date.now()+refreshTtlMs()),deviceId:context.device?.deviceId,deviceName:context.device?.deviceName,platform:(context.device?.platform??'WEB') as PushPlatform,ipHash:hashIp(context.ip),userAgent:context.userAgent?.slice(0,500)}});
  return {accessToken:signAccessToken(userId,familyId),refreshToken:refreshJwt};
}

async function issueTokens(userId:string,context:SessionContext={}) {
  return prisma.$transaction(async(tx)=>{
    await lockSessionUser(tx,userId);
    const user=await tx.user.findUnique({where:{id:userId}});
    if(!user)throw new AuthError('invalid_credentials',401,'Account unavailable.');
    assertAccountCanAuthenticate(user);
    if(user.status==='SUSPENDED'&&user.suspendedUntil&&user.suspendedUntil<=new Date())await tx.user.update({where:{id:userId},data:{status:'ACTIVE',suspendedUntil:null,statusReason:null}});
    return issueTokensLocked(tx,userId,context);
  });
}

/**
 * Sign in (or sign up) a user via Sign in with Apple.
 *
 * Flow:
 *  1. Verify the identity token (Apple's public keys + audience check).
 *  2. Look up an existing SocialIdentity by (provider=APPLE, subject=sub).
 *     If found, this is a returning user — reuse their User.
 *  3. If not found, check whether the user is trying to LINK Apple to an
 *     existing email-based account: caller passes `linkToUserId` + a
 *     merge token (proves they just proved ownership of that account).
 *  4. Otherwise, create a brand-new User using either the verified
 *     email (first-auth only) or a synthetic relay-safe placeholder.
 *
 * The function returns the standard auth token bundle plus a flag
 * `isNewUser` so the frontend can route into onboarding.
 */
export async function appleSignIn(
  input: {
    identityToken: string;
    fullName?: string | null;
    firstName?: string | null;
    lastName?: string | null;
    email?: string | null;
    rawUser?: unknown;
    linkToUserId?: string | null;
    linkMergeToken?: string | null;
    device?: DeviceInput;
  },
  context: SessionContext = {},
) {
  const expectedAudience = env.APPLE_CLIENT_ID;
  if (!expectedAudience) {
    // The Apple auth flow is misconfigured on the server. Surface a 503
    // (not 401) so the client knows it's a deploy problem, not a bad
    // token.
    throw new AuthError(
      'apple_signin_unavailable',
      503,
      'Sign in with Apple is not configured on this server.',
    );
  }
  const claims = await verifyAppleIdentityToken({
    identityToken: input.identityToken,
    expectedAudience,
  });

  // Returning user: identity is already linked.
  const existing = await prisma.socialIdentity.findUnique({
    where: {
      provider_subject: { provider: 'APPLE', subject: claims.subject },
    },
    include: { user: true },
  });

  if (existing) {
    assertAccountCanAuthenticate(existing.user);
    await prisma.socialIdentity.update({
      where: { id: existing.id },
      data: { lastSeenAt: new Date() },
    });
    return {
      ...(await issueTokens(existing.userId, { ...context, device: input.device ?? context.device })),
      userId: existing.userId,
      isNewUser: false,
      needsOnboarding: existing.user.onboardingCompletedAt == null,
      linked: false,
    };
  }

  // Linking an Apple identity to an existing email/password account.
  if (input.linkToUserId && input.linkMergeToken) {
    try {
      await consumeAuthActionToken(
        input.linkMergeToken,
        'APPLE_ACCOUNT_MERGE',
        async (_tx, tokenUserId) => {
          // The merge token must belong to the account being linked —
          // otherwise an attacker could link their Apple ID to a victim's account.
          if (tokenUserId !== input.linkToUserId) {
            throw new AuthError('invalid_merge_token', 401, 'Merge link expired. Please re-authenticate.');
          }
        },
      );
    } catch (error) {
      if (error instanceof AuthError) throw error;
      throw new AuthError(
        'invalid_merge_token',
        401,
        'Merge link expired. Please re-authenticate.',
      );
    }
    const targetUser = await prisma.user.findUnique({ where: { id: input.linkToUserId } });
    if (!targetUser) {
      throw new AuthError('user_not_found', 404, 'Account not found.');
    }
    assertAccountCanAuthenticate(targetUser);
    await prisma.socialIdentity.create({
      data: {
        userId: targetUser.id,
        provider: 'APPLE',
        subject: claims.subject,
        email: input.email ?? claims.email,
        emailVerified: claims.emailVerified,
        displayName: input.fullName ?? ((`${input.firstName ?? ''} ${input.lastName ?? ''}`).trim() || null),
        rawProfile: (input.rawUser as object | null) ?? (claims.rawClaims as object),
      },
    });
    return {
      ...(await issueTokens(targetUser.id, { ...context, device: input.device ?? context.device })),
      userId: targetUser.id,
      isNewUser: false,
      needsOnboarding: targetUser.onboardingCompletedAt == null,
      linked: true,
    };
  }

  // New user: create an account.
  const fallbackEmail = claims.email ?? `${claims.subject}@appleid.sim-p.app`;
  // Apple's relay emails are not safe to expose to other users; for the
  // canonical User.email we use a synthetic internal placeholder so
  // SIMP never shows `@privaterelay.appleid.com` to anyone.
  const canonicalEmail = claims.isPrivateRelay
    ? `apple-${claims.subject.slice(0, 12)}@sim-p.app`
    : (claims.email ?? (fallbackEmail as string));

  const displayName =
    input.fullName?.trim() ||
    [input.firstName, input.lastName].filter(Boolean).join(' ').trim() ||
    'SIMP Member';

  const user = await prisma.user.create({
    data: {
      email: canonicalEmail.toLowerCase(),
      // No password — sign in via Apple only. We still populate the column
      // with a random bcrypt hash so account-takeover via password reset
      // is impossible without also proving Apple identity.
      passwordHash: await hashPassword(crypto.randomBytes(32).toString('hex')),
      emailVerified: claims.emailVerified || !claims.isPrivateRelay,
      onboardingState: { displayName },
      onboardingStep: 1,
      notificationPreference: { create: {} },
      discoveryPreference: { create: {} },
      socialIdentities: {
        create: {
          provider: 'APPLE',
          subject: claims.subject,
          email: input.email ?? claims.email,
          emailVerified: claims.emailVerified,
          displayName,
          rawProfile: (input.rawUser as object | null) ?? (claims.rawClaims as object),
        },
      },
    },
  });

  return {
    ...(await issueTokens(user.id, { ...context, device: input.device ?? context.device })),
    userId: user.id,
    isNewUser: true,
    needsOnboarding: true,
    linked: false,
  };
}

/**
 * Issue a short-lived merge token that lets a returning user prove
 * ownership of an existing account before linking their Apple identity
 * to it. Sent in the verification email when the user picks "Link
 * existing SIMP account" from the Apple sign-in screen.
 */
export async function issueAppleMergeToken(userId: string) {
  return createAuthActionToken(userId, 'APPLE_ACCOUNT_MERGE', 15 * 60 * 1_000);
}
