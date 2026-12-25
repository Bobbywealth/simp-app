/** Real PostgreSQL HTTP race fixture. Refuses non-empty/non-loopback or live providers. */
import assert from 'node:assert/strict';
import request from 'supertest';
const dsn=new URL(process.env.DATABASE_URL??'invalid:');
if(process.env.NODE_ENV!=='test'||!['127.0.0.1','localhost','::1','[::1]'].includes(dsn.hostname)||dsn.pathname!=='/simp_plan_race_test') throw new Error('Refusing non-isolated DB');
if(process.env.EMAIL_PROVIDER!=='disabled'||process.env.PUSH_PROVIDER!=='disabled'||process.env.SENTRY_DSN||process.env.LIVEKIT_URL!=='https://example.invalid'||process.env.LIVEKIT_RECORDING_ENABLED==='true')throw new Error('Fixture providers must be disabled');
async function main(){
 const {prisma}=await import('../src/config/db.js'),{createApp}=await import('../src/app.js'),{signAccessToken}=await import('../src/utils/jwt.js');
 const api=request(createApp());let checks=0;
 const eq=(a:unknown,b:unknown)=>{assert.equal(a,b);checks++};const ok=(a:unknown)=>{assert.ok(a);checks++};
 const auth=(id:string)=>({Authorization:'Bearer '+signAccessToken(id,'fixture-family-'+id)});
 const post=(id:string,url:string,body?:unknown)=>api.post(url).set(auth(id)).send(body??{});
 const seen=(id:string,other:string,plan:string,again=true)=>post(id,`/experiences/${plan}/see-again`,{userId:other,again});
 const approve=(host:string,plan:string,req:string)=>post(host,`/experiences/${plan}/requests/${req}/approve`);
 const pair=(a:string,b:string)=>{const [userAId,userBId]=[a,b].sort() as [string,string];return {userAId_userBId:{userAId,userBId}}};
 try{
  eq(await prisma.user.count(),0);
  const [tos,privacy]=await Promise.all(['tos','privacy'].map(type=>prisma.tosVersion.create({data:{type,version:'1',summary:'Synthetic fixture',content:'Synthetic only',effectiveAt:new Date(Date.now()-60000)}})));
  const interests=await Promise.all(['a','b','c'].map(slug=>prisma.interest.create({data:{slug,label:slug}})));
  async function member(id:string){await prisma.user.create({data:{id,email:id+'@fixture.invalid',passwordHash:'!synthetic-only',emailVerified:true,ageConfirmedAt:new Date(),refreshTokens:{create:{familyId:'fixture-family-'+id,tokenHash:'fixture-token-'+id,expiresAt:new Date(Date.now()+3600000)}},profile:{create:{displayName:id,bio:'A fully synthetic test profile biography',birthDate:new Date('1990-01-01'),gender:'MAN',lookingFor:'EVERYONE',city:'Test city',profileCompletedAt:new Date()}},photos:{create:{url:'https://example.invalid/photo.jpg',position:0,status:'APPROVED'}},prompts:{create:{question:'Example?',answer:'Synthetic answer'}},tosAcceptances:{create:[{tosVersionId:tos!.id,type:'tos',version:'1'},{tosVersionId:privacy!.id,type:'privacy',version:'1'}]}}});await prisma.userInterest.createMany({data:interests.map(i=>({userId:id,interestId:i.id}))});return id}
  const plan=(hostId:string,past=true,capacity=3)=>prisma.experience.create({data:{hostId,title:'Synthetic plan',category:'DINNER',city:'Test city',startsAt:new Date(Date.now()+(past?-4*3600_000:86400000)),capacity,isActive:true,status:'OPEN'}});
  const guest=(experienceId:string,requesterId:string,status:'PENDING'|'APPROVED'='APPROVED')=>prisma.experienceRequest.create({data:{experienceId,requesterId,status}});
  const count=(entityId:string)=>prisma.notification.count({where:{entityId,type:'MATCH'}});
  const [a,b]=await Promise.all([member('a'),member('b')]),p=await plan(a);await guest(p.id,b);
  const first=await seen(a,b,p.id);eq(first.status,200);eq(first.body.matched,false);eq(await prisma.match.count(),0);eq(await prisma.notification.count(),0);
  const concurrent=await Promise.all([seen(a,b,p.id),seen(b,a,p.id),seen(b,a,p.id),seen(a,b,p.id)]);ok(concurrent.every(r=>r.status===200));
  const m=await prisma.match.findUnique({where:pair(a,b),include:{conversation:true}});ok(m?.isActive&&m.kind==='MUTUAL'&&m.conversation);eq(await prisma.match.count(),1);eq(await count(m!.id),2);eq(await prisma.conversation.count(),1);
  ok((await Promise.all([seen(a,b,p.id),seen(b,a,p.id)])).every(r=>r.status===200&&r.body.matchId===m!.id));eq(await count(m!.id),2);
  eq((await post(a,`/matches/${m!.id}/unmatch`)).status,200);eq((await seen(a,b,p.id)).body.matched,false);eq((await prisma.match.findUnique({where:pair(a,b)}))?.isActive,false);eq(await count(m!.id),2);
  const [c,d]=await Promise.all([member('c'),member('d')]),p1=await plan(c),p2=await plan(d);await guest(p1.id,d);await guest(p2.id,c);
  await Promise.all([seen(c,d,p1.id),seen(d,c,p2.id)]);const cross=await Promise.all([seen(d,c,p1.id),seen(c,d,p2.id)]);ok(cross.every(r=>r.status===200));const cm=await prisma.match.findUnique({where:pair(c,d),include:{conversation:true}});ok(cm?.conversation);eq(await count(cm!.id),2);
  const [e,f]=await Promise.all([member('e'),member('f')]),pb=await plan(e);await guest(pb.id,f);eq((await seen(f,e,pb.id)).status,200);
  const cb=await Promise.all([seen(e,f,pb.id),post(f,'/blocks',{blockedId:e})]);ok([200,403].includes(cb[0]!.status));eq(cb[1]!.status,200);eq(await prisma.block.count({where:{blockerId:f,blockedId:e}}),1);ok(!(await prisma.match.findUnique({where:pair(e,f)}))?.isActive);eq((await seen(e,f,pb.id)).status,403);
  const [h,g,g2,g3]=await Promise.all([member('host'),member('guest'),member('guest2'),member('guest3')]),future=await plan(h,false,2),r1=await guest(future.id,g,'PENDING');
  const dupe=await Promise.all([approve(h,future.id,r1.id),approve(h,future.id,r1.id)]);ok(dupe.every(r=>r.status===200));eq(await prisma.notification.count({where:{userId:g,entityId:future.id,title:"You're in!"}}),1);eq(await prisma.experienceRequest.count({where:{experienceId:future.id,status:'APPROVED'}}),1);
  const r2=await guest(future.id,g2,'PENDING'),r3=await guest(future.id,g3,'PENDING');const cap=await Promise.all([approve(h,future.id,r2.id),approve(h,future.id,r3.id)]);eq(cap.filter(r=>r.status===200).length,1);eq(cap.filter(r=>r.status===409).length,1);eq(await prisma.experienceRequest.count({where:{experienceId:future.id,status:'APPROVED'}}),2);eq((await prisma.experience.findUnique({where:{id:future.id}}))?.status,'FULL');
  const prior=await prisma.match.findUnique({where:pair(h,g)});ok(prior);eq((await post(g,`/matches/${prior!.id}/unmatch`)).status,200);const newPlan=await plan(h,false),newReq=await guest(newPlan.id,g,'PENDING');eq((await approve(h,newPlan.id,newReq.id)).status,200);eq((await prisma.match.findUnique({where:pair(h,g)}))?.isActive,false);
  const [h2,g4,g5]=await Promise.all([member('host2'),member('guest4'),member('guest5')]),p4=await plan(h2,false),r4=await guest(p4.id,g4,'PENDING');const ab=await Promise.all([approve(h2,p4.id,r4.id),post(g4,'/blocks',{blockedId:h2})]);ok([200,403].includes(ab[0]!.status));eq(ab[1]!.status,200);ok(!(await prisma.match.findUnique({where:pair(h2,g4)}))?.isActive);
  const p5=await plan(h2,false),twice=await Promise.all([post(g5,`/experiences/${p5.id}/requests`),post(g5,`/experiences/${p5.id}/requests`)]);eq(twice.filter(r=>r.status===201).length,1);eq(twice.filter(r=>r.status===409).length,1);eq(await prisma.experienceRequest.count({where:{experienceId:p5.id,requesterId:g5}}),1);
  const [h3,g6,g7,g8]=await Promise.all([member('host3'),member('guest6'),member('guest7'),member('guest8')]),p6=await plan(h3,false),r6=await guest(p6.id,g6,'PENDING');
  const decline=await Promise.all([approve(h3,p6.id,r6.id),post(h3,`/experiences/${p6.id}/requests/${r6.id}/decline`)]);eq(decline.filter(r=>r.status===200).length,1);eq(decline.filter(r=>r.status===400).length,1);ok(['APPROVED','DECLINED'].includes((await prisma.experienceRequest.findUnique({where:{id:r6.id}}))!.status));
  const p7=await plan(h3,false),r7=await guest(p7.id,g7,'PENDING');const withdraw=await Promise.all([approve(h3,p7.id,r7.id),api.delete(`/experiences/${p7.id}/requests/mine`).set(auth(g7))]);eq(withdraw[1]!.status,200);ok([200,400].includes(withdraw[0]!.status));eq((await prisma.experienceRequest.findUnique({where:{id:r7.id}}))?.status,'CANCELLED');
  const past=await plan(h3,true),r8=await guest(past.id,g8,'PENDING');eq((await approve(h3,past.id,r8.id)).status,400);
  const [aa,bb]=await Promise.all([member('interest-a'),member('interest-b')]),p8=await plan(aa);await guest(p8.id,bb);eq((await seen(aa,bb,p8.id)).body.matched,false);eq((await seen(aa,bb,p8.id,false)).body.again,false);eq((await seen(bb,aa,p8.id)).body.matched,false);eq(await prisma.match.findUnique({where:pair(aa,bb)}),null);
  const [la,lb]=await Promise.all([member('legacy-a'),member('legacy-b')]),p9=await plan(la);await guest(p9.id,lb);const legacy=await prisma.match.create({data:{userAId:la,userBId:lb,kind:'MUTUAL',conversation:{create:{}}}});const swipe=await prisma.swipe.create({data:{swiperId:la,swipedId:lb,action:'LIKE'}});eq((await seen(la,lb,p9.id)).body.matched,false);eq((await seen(lb,la,p9.id)).body.matchId,legacy.id);eq((await prisma.match.findUnique({where:pair(la,lb)}))?.experienceId,p9.id);eq(await count(legacy.id),0);eq((await api.delete(`/swipes/${swipe.id}`).set(auth(la))).status,200);eq((await prisma.match.findUnique({where:pair(la,lb)}))?.isActive,true);
  // Publish identity is durable and scoped to the real authenticated host.
  const body={title:'Synthetic 1:1 coffee',description:'Synthetic invitation',category:'OTHER',city:'Test city',startsAt:new Date(Date.now()+86400000).toISOString(),capacity:1,venue:'Synthetic private venue',logistics:'Synthetic private instructions',requestId:'publish-fixture-1'};
  const capabilities=await api.get('/experiences/publish-capabilities').set(auth(h));eq(capabilities.status,200);eq(capabilities.body.minGuestCapacity,1);eq(capabilities.body.requestId,true);
  eq((await api.get('/experiences/publish-capabilities')).status,401);
  const pub=await Promise.all([post(h,'/experiences',body),post(h,'/experiences',body),post(h,'/experiences',body)]);
  eq(pub.filter(r=>r.status===201).length,1);eq(pub.filter(r=>r.status===200).length,2);
  const published=pub[0]!.body.id;ok(pub.every(r=>r.body.id===published&&r.body.hostId===h&&r.body.capacity===1));ok(pub.filter(r=>r.status===200).every(r=>r.headers['x-idempotent-replay']==='true'));
  eq(await prisma.experiencePublishReceipt.count({where:{hostId:h,requestId:body.requestId}}),1);eq(await prisma.experience.count({where:{hostId:h,title:body.title}}),1);
  eq(pub[0]!.body.requestId,undefined);eq(pub[0]!.body.payloadHash,undefined);
  eq((await post(h,'/experiences',{...body,title:'Different title'})).body.error,'plan_publish_conflict');
  eq((await post(h,'/experiences',{...body,logistics:'Different instructions'})).status,409);
  const other=await post(h2,'/experiences',body);eq(other.status,201);ok(other.body.id!==published);eq(other.body.hostId,h2);
  const browse=await api.get('/experiences').set(auth(g));const publicPlan=browse.body.experiences.find((p:{id:string})=>p.id===published);ok(publicPlan);eq(publicPlan.venue,null);eq(publicPlan.logistics,null);eq(publicPlan.requestId,undefined);
  // One seat is a guest seat; simultaneous approvals cannot seat two.
  const one1=await guest(published,g2,'PENDING'),one2=await guest(published,g3,'PENDING');
  const oneCap=await Promise.all([approve(h,published,one1.id),approve(h,published,one2.id)]);eq(oneCap.filter(r=>r.status===200).length,1);eq(oneCap.filter(r=>r.status===409).length,1);eq((await prisma.experience.findUnique({where:{id:published}}))?.status,'FULL');
  const patch=await api.patch('/experiences/'+published).set(auth(h)).send({capacity:2,title:'Edited synthetic plan'});eq(patch.status,200);eq(patch.body.status,'OPEN');
  const smaller=await api.patch('/experiences/'+published).set(auth(h)).send({capacity:1});eq(smaller.status,200);eq(smaller.body.status,'FULL');
  const replay=await post(h,'/experiences',body);eq(replay.status,200);eq(replay.body.title,'Edited synthetic plan');eq(replay.body.id,published);
  await post(h,'/experiences/'+published+'/cancel');const cancelled=await post(h,'/experiences',body);eq(cancelled.status,200);eq(cancelled.body.status,'CANCELLED');
  await prisma.experience.delete({where:{id:published}});const removed=await post(h,'/experiences',body);eq(removed.status,409);eq(removed.body.error,'plan_publish_unavailable');
  const {requestId:_,...legacyBody}=body;const oldClient=await post(h,'/experiences',{...legacyBody,capacity:4});eq(oldClient.status,201);eq(oldClient.body.capacity,4);
  eq((await post(h,'/experiences',{...body,requestId:'invalid key'})).status,400);
  eq((await post(h,'/experiences',{...body,requestId:'publish-fixture-2',capacity:0})).status,400);
  await prisma.refreshToken.updateMany({where:{userId:h,familyId:'fixture-family-'+h},data:{revokedAt:new Date()}});
  eq((await post(h,'/experiences',body)).status,401);
  // The current session revocation gate still applies to every plan mutation.
  await prisma.refreshToken.updateMany({where:{userId:a,familyId:'fixture-family-'+a},data:{revokedAt:new Date()}});
  eq((await seen(a,b,p.id)).status,401);
  console.log(`PASS ${checks} real isolated PostgreSQL relationship race assertions`);
 }finally{await prisma.$disconnect();}
}
main().catch(e=>{console.error(e);process.exitCode=1});
