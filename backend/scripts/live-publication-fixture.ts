/** Synthetic HTTP + PostgreSQL fixture, no media provider calls. */
import assert from 'node:assert/strict';
import request from 'supertest';

const dsn = new URL(process.env.DATABASE_URL ?? 'invalid:');
if (process.env.NODE_ENV !== 'test' || !['127.0.0.1','localhost','::1','[::1]'].includes(dsn.hostname) || dsn.pathname !== '/simp_live_publication_test') {
  throw new Error('Refusing to run outside isolated simp_live_publication_test');
}
if (process.env.LIVEKIT_URL !== 'https://example.invalid' || process.env.LIVEKIT_RECORDING_ENABLED === 'true' || process.env.SENTRY_DSN || process.env.ANALYTICS_ENDPOINT || process.env.PUSH_PROVIDER && process.env.PUSH_PROVIDER !== 'disabled' || process.env.EMAIL_PROVIDER && process.env.EMAIL_PROVIDER !== 'disabled') throw new Error('Fixture providers must be disabled or synthetic.');

async function main() {
  const { prisma } = await import('../src/config/db.js');
  const { createApp } = await import('../src/app.js');
  const { signAccessToken } = await import('../src/utils/jwt.js');
  const api = request(createApp());
  try {
    // The preceding migration fixture may have exactly one historic row.
    const previous = await prisma.liveStream.findMany();
    assert(previous.length <= 1 && previous.every((row) => row.title === 'historical-fixture' && row.status === 'LIVE' && row.publishedAt === null));
    const [tos,privacy] = await Promise.all(['tos','privacy'].map(type=>prisma.tosVersion.create({data:{type,version:'fixture-live',summary:'Synthetic',content:'Synthetic',effectiveAt:new Date(Date.now()-1000)}})));
    const interests=await Promise.all(['fixture-a','fixture-b','fixture-c'].map(slug=>prisma.interest.create({data:{slug,label:slug}})));
    async function member(id:string) {
      const user=await prisma.user.create({data:{id,email:id+'@fixture.invalid',passwordHash:'!synthetic-only',emailVerified:true,ageConfirmedAt:new Date(),
        profile:{create:{displayName:id,bio:'A fully synthetic example member biography',birthDate:new Date('1990-01-01'),gender:'WOMAN',lookingFor:'MEN',city:'Fixture city',profileCompletedAt:new Date()}},
        photos:{create:{url:'https://example.invalid/fixture.jpg',position:0,status:'APPROVED'}},prompts:{create:{question:'Example?',answer:'Synthetic answer'}},
        tosAcceptances:{create:[{tosVersionId:tos!.id,type:'tos',version:tos!.version},{tosVersionId:privacy!.id,type:'privacy',version:privacy!.version}]}}});
      await prisma.userInterest.createMany({data:interests.map(i=>({userId:id,interestId:i.id}))});
      const familyId='family-'+id;
      await prisma.refreshToken.create({data:{userId:id,familyId,tokenHash:'hash-'+id,expiresAt:new Date(Date.now()+60000)}});
      return {id:user.id, Authorization:'Bearer '+signAccessToken(id,familyId)};
    }
    const host=await member('live-fixture-host'), guest=await member('live-fixture-guest');
    const post=async(path:string,owner:typeof host,body?:unknown)=>api.post(path).set({Authorization:owner.Authorization}).send(body??{});
    const get=async(path:string,owner:typeof host)=>api.get(path).set({Authorization:owner.Authorization});
    const created=await post('/live/streams',host,{title:'Synthetic preview'});
    assert.equal(created.status,201,JSON.stringify(created.body));
    const id=created.body.streamId;
    assert.equal((await prisma.liveStream.findUniqueOrThrow({where:{id}})).status,'PENDING');
    const listing=await get('/live/streams',guest);
    assert.equal(listing.status,200); assert(!listing.body.streams.some((row:any)=>row.id===id));
    assert.equal((await get('/live/streams/'+id,guest)).status,404);
    assert.equal((await get('/live/streams/'+id,host)).status,200);
    assert.equal((await post('/live/token',guest,{streamId:id,isBroadcaster:false})).status,404);
    assert.equal((await post('/live/token',host,{streamId:id,isBroadcaster:false})).status,404);
    const token=await post('/live/token',host,{streamId:id,isBroadcaster:true});
    assert.equal(token.status,200); assert.equal(token.body.isBroadcaster,true); assert.equal(token.body.requiresPublicationConfirmation,true);
    assert.equal((await post('/live/streams/'+id+'/publish',guest)).status,404);
    // No host publish request or room deletion: those contact the provider.
    // The provider authority and CAS promotion are independently mocked.
    assert.equal((await post('/live/streams',host,{title:'Duplicate reservation'})).status,409);
    assert.equal(await prisma.liveStream.count({where:{broadcasterId:host.id,status:'PENDING'}}),1);
    await prisma.liveStream.update({where:{id},data:{startedAt:new Date(Date.now()-11*60*1000)}});
    assert.equal((await get('/live/streams/'+id,host)).status,404);
    assert.equal((await post('/live/token',host,{streamId:id,isBroadcaster:true})).status,404);
    console.log('Synthetic HTTP pending creation, hidden list/details/token, scoped host token, foreign publish denial and duplicate prevention passed');
  } finally { await prisma.$disconnect(); }
}
main().catch(error=>{ console.error(error); process.exitCode=1; });
