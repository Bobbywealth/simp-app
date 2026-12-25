/** Synthetic integration fixture. Only an explicitly isolated loopback database may be used. */
import assert from 'node:assert/strict';
import request from 'supertest';

const dsn = new URL(process.env.DATABASE_URL ?? 'invalid:');
if (process.env.NODE_ENV !== 'test' || !['127.0.0.1','localhost','::1','[::1]'].includes(dsn.hostname) || dsn.pathname !== '/simp_eligibility_test') {
  throw new Error('Refusing to run outside isolated simp_eligibility_test');
}
if (process.env.EMAIL_PROVIDER && process.env.EMAIL_PROVIDER !== 'disabled' || process.env.PUSH_PROVIDER && process.env.PUSH_PROVIDER !== 'disabled' || process.env.LIVEKIT_RECORDING_ENABLED === 'true' || process.env.SENTRY_DSN || process.env.ANALYTICS_ENDPOINT || process.env.LIVEKIT_URL !== 'https://example.invalid') {
  throw new Error('Fixture providers must be disabled');
}
async function main() {
  const { prisma } = await import('../src/config/db.js');
  const { createApp } = await import('../src/app.js');
  const { signAccessToken } = await import('../src/utils/jwt.js');
  const { isAdultBirthDate } = await import('../src/services/member-eligibility.service.js');
  const app = createApp(), api = request(app);
  const auth = (id: string) => ({ Authorization: 'Bearer ' + signAccessToken(id,'fixture-family-'+id) });
  let checks = 0;
  const eq = (actual: unknown, expected: unknown) => { assert.equal(actual, expected); checks++; };
  const ok = (value: unknown) => { assert.ok(value); checks++; };
  const status = async (call: PromiseLike<{ status: number; body: any }>, expected: number, code?: string) => {
    const res = await call;
    assert.equal(res.status, expected, JSON.stringify({ expected, actual:res.status, error:res.body?.error, message:res.body?.message }));
    checks++;
    if (code) eq(res.body.error, code);
    return res.body;
  };
  try {
    // Refuse a populated DB, even a correctly named local DB.
    eq(await prisma.user.count(), 0);
    const doc=(type:string,version:string,offset:number)=>prisma.tosVersion.create({data:{type,version,summary:'Synthetic fixture document',content:'Synthetic fixture only',effectiveAt:new Date(Date.now()+offset)}});
    const [tos,privacy,old,future]=await Promise.all([doc('tos','current',-10000),doc('privacy','current',-10000),doc('tos','old',-20000),doc('tos','future',3600000)]);
    const interests=await Promise.all(['a','b','c'].map(slug=>prisma.interest.create({data:{slug,label:slug}})));
    async function member(id:string, options:{ email?:string; verified?:boolean; age?:boolean; dob?:Date; incomplete?:boolean; noProfile?:boolean; stale?:boolean; photoStatus?:'APPROVED'|'PENDING'|'REJECTED';photoUrl?:string; gender?:'MAN'|'WOMAN' }={}) {
      const user=await prisma.user.create({data:{id,email:options.email??id+'@fixture.invalid',passwordHash:'!synthetic-only',emailVerified:options.verified!==false,ageConfirmedAt:options.age===false?null:new Date(),
        ...(options.noProfile?{}:{profile:{create:{displayName:id,bio:options.incomplete?'short':'A fully synthetic example member biography',birthDate:options.dob??new Date('1990-01-01'),gender:options.gender??'WOMAN',lookingFor:options.gender==='MAN'?'WOMEN':'MEN',city:'Fixture city',profileCompletedAt:new Date()}},
          photos:{create:{url:options.photoUrl??'https://example.invalid/fixture.jpg',position:0,status:options.photoStatus??'APPROVED'}},prompts:{create:{question:'Example?',answer:'Synthetic answer'}}}),
        refreshTokens:{create:{familyId:'fixture-family-'+id,tokenHash:'fixture-token-'+id,expiresAt:new Date(Date.now()+3600000)}},
        tosAcceptances:{create:[{tosVersionId:options.stale?old.id:tos.id,type:'tos',version:options.stale?old.version:tos.version},{tosVersionId:privacy.id,type:'privacy',version:privacy.version}]}
      }});
      if(!options.noProfile)await prisma.userInterest.createMany({data:interests.map(i=>({userId:id,interestId:i.id}))});
      return user.id;
    }
    const a=await member('eligible-a',{gender:'MAN'}),b=await member('eligible-b'),unverified=await member('unverified',{verified:false}),noAge=await member('no-age',{age:false}),minor=await member('minor',{dob:new Date('2015-01-01')}),stale=await member('old-terms',{stale:true}),incomplete=await member('incomplete',{incomplete:true}),noProfile=await member('no-profile',{noProfile:true});
    const pending=await member('pending-photo',{photoStatus:'PENDING'}),rejected=await member('rejected-photo',{photoStatus:'REJECTED'}),privatePhoto=await member('private-photo',{photoUrl:'https://example.invalid/image/private/fixture.jpg'});
    const demo=await member('demo-member',{email:'testing-fixture@simp-seed.demo',gender:'MAN'}),demoHost=await member('demo-host',{email:'testing-host@simp-seed.demo'});
    const futureStart=new Date(Date.now()+86400000);
    const plan=await prisma.experience.create({data:{hostId:b,title:'Synthetic plan',category:'DINNER',city:'Fixture city',startsAt:futureStart,capacity:4,isActive:true,status:'OPEN'}});
    const badPlan=await prisma.experience.create({data:{hostId:minor,title:'Unavailable synthetic plan',category:'DINNER',city:'Fixture city',startsAt:futureStart,isActive:true,status:'OPEN'}});
    const demoPlan=await prisma.experience.create({data:{hostId:demoHost,title:'Synthetic demo plan',category:'DINNER',city:'Fixture city',startsAt:futureStart,isActive:true,status:'OPEN'}});
    const match=await prisma.match.create({data:{userAId:a,userBId:b,conversation:{create:{}}},include:{conversation:true}});
    const rejectedMatch=await prisma.match.create({data:{userAId:a,userBId:minor,conversation:{create:{}}},include:{conversation:true}});
    await prisma.match.create({data:{userAId:a,userBId:demoHost,conversation:{create:{}}}});
    const live=await prisma.liveStream.create({data:{broadcasterId:b,title:'Synthetic live'}});
    const badLive=await prisma.liveStream.create({data:{broadcasterId:minor,title:'Unavailable synthetic live'}});
    const demoLive=await prisma.liveStream.create({data:{broadcasterId:demoHost,title:'Synthetic demo live'}});
    const errors=[[unverified,403,'email_verification_required'],[noAge,451,'legal_compliance_required'],[minor,403,'adult_profile_required'],[stale,451,'legal_compliance_required'],[incomplete,409,'profile_incomplete'],[noProfile,409,'profile_required'],[pending,409,'photo_review_pending'],[rejected,409,'profile_incomplete'],[privatePhoto,409,'profile_incomplete']] as const;
    const createBody={title:'Synthetic plan creation',category:'DINNER',city:'Fixture city',startsAt:futureStart.toISOString(),capacity:4};
    for(const [id,http,code] of errors){
      for(const url of ['/matches','/conversations','/experiences','/live/streams']) await status(api.get(url).set(auth(id)),http,code);
      for(const url of ['/discovery','/explore','/discovery/explore']) await status(api.get(url).set(auth(id)),410,'profile_discovery_retired');
      await status(api.post('/swipes').set(auth(id)).send({swipedId:b,action:'PASS'}),410,'swipe_discovery_retired');
      await status(api.post('/experiences').set(auth(id)).send(createBody),http,code);
      await status(api.post('/experiences/'+plan.id+'/requests').set(auth(id)).send({}),http,code);
      await status(api.post('/live/token').set(auth(id)).send({streamId:live.id}),http,code);
      const state=await status(api.get('/users/me/member-eligibility').set(auth(id)),200);eq(state.eligible,false);eq(state.reason,code);
    }
    await status(api.post('/users/me/onboarding/complete').set(auth(pending)),200);
    eq((await status(api.get('/users/me/member-eligibility').set(auth(pending)),200)).reason,'photo_review_pending');
    eq(await prisma.swipe.count(),0);eq(await prisma.experienceRequest.count(),0);
    for (const id of [a,demo]) {
      for (const url of ['/discovery','/explore','/discovery/explore']) await status(api.get(url).set(auth(id)),410,'profile_discovery_retired');
      await status(api.post('/swipes').set(auth(id)).send({swipedId:b,action:'PASS'}),410,'swipe_discovery_retired');
    }
    const demos=await status(api.get('/experiences').set(auth(demo)),200);ok(demos.experiences.some((p:any)=>p.id===demoPlan.id));ok(demos.experiences.every((p:any)=>p.id===demoPlan.id));
    const plans=await status(api.get('/experiences').set(auth(a)),200);ok(plans.experiences.some((p:any)=>p.id===plan.id));ok(plans.experiences.every((p:any)=>p.id===plan.id));
    await status(api.get('/experiences/'+badPlan.id).set(auth(a)),404);
    await status(api.post('/experiences/'+demoPlan.id+'/requests').set(auth(a)).send({}),404);
    await status(api.post('/swipes').set(auth(a)).send({swipedId:minor,action:'PASS'}),410,'swipe_discovery_retired');
    await status(api.post('/swipes').set(auth(a)).send({swipedId:demoHost,action:'PASS'}),410,'swipe_discovery_retired');
    const matches=await status(api.get('/matches').set(auth(a)),200);ok(matches.matches.some((m:any)=>m.matchId===match.id));ok(matches.matches.every((m:any)=>m.matchId===match.id));
    await status(api.get('/matches/'+rejectedMatch.id).set(auth(a)),404);
    await status(api.get('/conversations/'+rejectedMatch.conversation!.id).set(auth(a)),409,'recipient_unavailable');
    await status(api.post('/conversations/'+match.conversation!.id+'/messages').set(auth(a)).send({body:'Synthetic hello',clientId:'fixture-message-01'}),201);
    const validRequest=await status(api.post('/experiences/'+plan.id+'/requests').set(auth(a)).send({note:'Synthetic request'}),201);
    const requestId=validRequest.request?.id??validRequest.id;
    ok(requestId);
    await status(api.post('/experiences/'+plan.id+'/requests/'+requestId+'/approve').set(auth(b)),200);
    await status(api.post('/experiences/'+plan.id+'/chat').set(auth(a)).send({body:'Synthetic plan chat'}),201);
    const chat=await status(api.get('/experiences/'+plan.id+'/chat').set(auth(b)),200);ok(chat.messages.some((m:any)=>m.body==='Synthetic plan chat'));
    const streams=await status(api.get('/live/streams').set(auth(a)),200);ok(streams.streams.some((s:any)=>s.id===live.id));ok(streams.streams.every((s:any)=>s.id===live.id));
    await status(api.post('/live/token').set(auth(a)).send({streamId:badLive.id}),404);
    await status(api.post('/live/token').set(auth(a)).send({streamId:demoLive.id}),404);
    const liveToken=await status(api.post('/live/token').set(auth(a)).send({streamId:live.id}),200);ok(typeof liveToken.token==='string'&&!liveToken.isBroadcaster);
    await status(api.post('/legal/accept').set(auth(stale)).send({type:'tos',version:old.version}),409,'version_mismatch');
    await status(api.post('/legal/accept').set(auth(stale)).send({type:'tos',version:future.version}),409,'version_mismatch');
    await status(api.post('/legal/accept').set(auth(stale)).send({type:'tos',version:tos.version}),200);
    eq((await status(api.get('/users/me/member-eligibility').set(auth(stale)),200)).eligible,true);
    await status(api.post('/legal/confirm-age').set(auth(minor)).send({confirm:true}),403,'adult_profile_required');
    const safety=await status(api.get('/users/me/safety-contacts').set(auth(minor)),200);ok(safety.contacts.some((c:any)=>c.userId===a&&!('photos' in c)));
    await status(api.post('/matches/'+rejectedMatch.id+'/unmatch').set(auth(minor)),200);
    const mine=await status(api.get('/experiences/mine?role=hosted').set(auth(minor)),200);eq(mine.safetyOnly,true);ok(mine.experiences.some((p:any)=>p.id===badPlan.id&&!('host' in p)));
    await status(api.post('/experiences/'+badPlan.id+'/cancel').set(auth(minor)),200);
    const now=new Date('2026-12-25T00:00:00Z');eq(isAdultBirthDate(new Date('2008-12-25'),now),true);eq(isAdultBirthDate(new Date('2008-12-26'),now),false);eq(isAdultBirthDate(new Date('1800-01-01'),now),false);
    console.log(JSON.stringify({fixture:'member-eligibility',checks,passed:true}));
  } finally { await prisma.$disconnect(); }
}
main().catch((error)=>{console.error(error);process.exitCode=1});
