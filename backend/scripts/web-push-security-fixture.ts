/** Synthetic PostgreSQL integration; no DNS or push provider calls. */
import assert from 'node:assert/strict';
const dsn = new URL(process.env.DATABASE_URL ?? 'invalid:');
if (process.env.NODE_ENV !== 'test' || !['127.0.0.1','localhost','::1','[::1]'].includes(dsn.hostname) || dsn.pathname !== '/simp_web_push_test') {
  throw new Error('Refusing to run outside isolated simp_web_push_test');
}
async function main() {
  const { prisma } = await import('../src/config/db.js');
  const { registerWebPush, revokeWebPush, webPushActive } = await import('../src/services/web-push-registration.service.js');
  const { revokeSessionAndNativePush, registerNativePushToken } = await import('../src/services/native-push-registration.service.js');
  const { lockSessionUser, revokeFamilyRowsLocked } = await import('../src/services/session-revocation.service.js');
  try {
    const old = await prisma.pushToken.findMany();
    assert(old.length <= 1 && old.every((token) => token.endpoint === 'https://fcm.googleapis.com/fcm/send/old' && token.sessionFamilyId === null && token.active));
    const a=await prisma.user.create({data:{email:'web-a@example.invalid',passwordHash:'fixture'}});
    const b=await prisma.user.create({data:{email:'web-b@example.invalid',passwordHash:'fixture'}});
    const expiresAt=new Date(Date.now()+60000);
    await prisma.refreshToken.createMany({data:[
      {userId:a.id,familyId:'fa',tokenHash:'hash-a',platform:'WEB',expiresAt},
      {userId:a.id,familyId:'fa2',tokenHash:'hash-a2',platform:'WEB',expiresAt},
      {userId:b.id,familyId:'fb',tokenHash:'hash-b',platform:'WEB',expiresAt},
    ]});
    const input={endpoint:'https://fcm.googleapis.com/fcm/send/synthetic-a',keys:{auth:'fixture',p256dh:'fixture'},expectedUserId:a.id};
    const second={...input,endpoint:'https://updates.push.services.mozilla.com/wpush/v2/synthetic-a2'};
    const first=await registerWebPush(a.id,'fa',input);
    const other=await registerWebPush(a.id,'fa2',second);
    assert.equal(await webPushActive(a.id,'fa',input),true);
    await assert.rejects(registerWebPush(b.id,'fb',{...input,expectedUserId:b.id}),(error:any)=>error.code==='push_token_account_conflict');
    assert.equal((await prisma.pushToken.findUniqueOrThrow({where:{id:first.id}})).userId,a.id);
    assert.equal(await webPushActive(b.id,'fb',{...input,expectedUserId:b.id}),false);
    await assert.rejects(registerWebPush(a.id,'fa',{...input,endpoint:'https://127.0.0.1/private'}),(error:any)=>error.code==='push_endpoint_unsupported');
    await assert.rejects(registerNativePushToken(a.id,'fa',{token:'webpush:'+input.endpoint,platform:'IOS'}),(error:any)=>error.code==='invalid_push_token');
    assert.equal(await revokeWebPush(b.id,'fb',{...input,expectedUserId:b.id}),false);
    assert.equal(await revokeWebPush(a.id,'fa',input),true);
    assert.equal(await webPushActive(a.id,'fa',input),false);
    assert.equal(await webPushActive(a.id,'fa2',second),true);
    await registerWebPush(a.id,'fa',input);
    await Promise.allSettled([revokeSessionAndNativePush('hash-a'),registerWebPush(a.id,'fa',input)]);
    assert.equal((await prisma.pushToken.findUniqueOrThrow({where:{id:first.id}})).active,false);
    assert.equal((await prisma.pushToken.findUniqueOrThrow({where:{id:other.id}})).active,true);
    await assert.rejects(registerWebPush(a.id,'fa',input),(error:any)=>error.code==='push_session_unavailable');
    await prisma.$transaction(async tx=>{await lockSessionUser(tx,a.id);await revokeFamilyRowsLocked(tx,a.id);});
    assert.equal((await prisma.pushToken.findUniqueOrThrow({where:{id:other.id}})).active,false);
    console.log('Synthetic PostgreSQL web subscription ownership, endpoint policy, single-family logout race and logout-all passed');
  } finally {await prisma.$disconnect();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
