import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../src/utils/errors.js';

const fixtureUrl = process.env.SIMP_PLAN_CHAT_FIXTURE_URL ?? '';
// Opt in only with this exact isolated loopback fixture database. Never use
// developer, staging or production records for this integration test.
const isolated = process.env.SIMP_PLAN_CHAT_LOCAL_TEST === '1' &&
  /^postgresql:\/\/simp_test@127\.0\.0\.1:55432\/simp_chat_fixture$/.test(fixtureUrl);
const mocks=vi.hoisted(()=>({events:[] as {room:string; event:string; payload:unknown}[]}));
vi.mock('../src/middleware/auth.js',()=>({requireAuth:(req:any,_res:any,next:any)=>{req.userId='chat-fixture-guest';next();}}));
vi.mock('../src/middleware/member-eligibility.js',()=>({requireMemberEligibility:(_req:any,_res:any,next:any)=>next()}));
vi.mock('../src/services/member-eligibility.service.js',()=>({
  assertMemberEligibility:vi.fn(async()=>({ email:'guest@fixture.invalid',now:new Date(),tos:null,privacy:null })),
  counterpartEligible:vi.fn(async()=>true),
  eligibleMemberIds:vi.fn(async(ids:string[])=>new Set(ids)),
}));
vi.mock('../src/sockets/realtime.js',()=>({getRealtimeServer:()=>({to:(room:string)=>({emit:(event:string,payload:unknown)=>mocks.events.push({room,event,payload})})})}));

describe.skipIf(!isolated)('real local PostgreSQL plan-chat membership races',()=>{
  it('serializes reads and sends behind a committed membership revoke and plan cancellation',async()=>{
    // Vitest's normal config deliberately installs a fake default DATABASE_URL.
    // Only the exact independently checked loopback URL may override it.
    process.env.DATABASE_URL=fixtureUrl;
    const { PrismaClient }=await import('@prisma/client');
    const { prisma }=await import('../src/config/db.js');
    const { planChatRouter }=await import('../src/routes/plan-chat.routes.js');
    const locker=new PrismaClient();
    const app=express();app.use(express.json());app.use(planChatRouter);
    app.use((err:any,_req:any,res:any,_next:any)=>res.status(err instanceof AppError?err.status:500).json({error:err.code??'unknown_error'}));
    const id='chat-fixture-plan', host='chat-fixture-host', guest='chat-fixture-guest';
    const delay=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
    try{
      await prisma.user.createMany({data:[
        {id:host,email:'host@fixture.invalid',passwordHash:'not-a-real-password'},
        {id:guest,email:'guest@fixture.invalid',passwordHash:'not-a-real-password'},
      ]});
      await prisma.experience.create({data:{id,hostId:host,title:'Isolated plan',category:'DINNER',city:'Fixture',isActive:true,status:'OPEN',startsAt:new Date(Date.now()+3600000)}});
      await prisma.experienceRequest.create({data:{experienceId:id,requesterId:guest,status:'APPROVED'}});
      expect((await request(app).post('/experiences/'+id+'/chat').send({body:'First synthetic message'})).status).toBe(201);
      expect((await request(app).get('/experiences/'+id+'/chat')).body.messages).toHaveLength(1);
      expect(mocks.events).toEqual([{room:'user:'+host,event:'plan:changed',payload:{experienceId:id}}]);
      for(const cancellation of [false,true]){
        let acquired!:()=>void,release!:()=>void;
        const ready=new Promise<void>(r=>{acquired=r}); const hold=new Promise<void>(r=>{release=r});
        const mutation=locker.$transaction(async tx=>{
          await tx.$queryRaw`SELECT id FROM "Experience" WHERE id = ${id} FOR UPDATE`;
          if(cancellation) await tx.experience.update({where:{id},data:{status:'CANCELLED'}});
          else await tx.experienceRequest.update({where:{experienceId_requesterId:{experienceId:id,requesterId:guest}},data:{status:'CANCELLED'}});
          acquired();await hold;
        },{timeout:10000});
        await ready;
        let readDone=false,sendDone=false;
        const read=request(app).get('/experiences/'+id+'/chat').then(r=>{readDone=true;return r});
        const send=request(app).post('/experiences/'+id+'/chat').send({body:'Must never be stored'}).then(r=>{sendDone=true;return r});
        try {
          await delay(200);expect(readDone).toBe(false);expect(sendDone).toBe(false);
        } finally {release();await mutation;}
        const [a,b]=await Promise.all([read,send]);expect(a.status).toBe(cancellation?404:403);expect(b.status).toBe(cancellation?404:403);
        expect(a.body.messages).toBeUndefined();expect(await prisma.planMessage.count({where:{experienceId:id}})).toBe(1);
        expect(mocks.events).toHaveLength(1);
        if(!cancellation) await prisma.experienceRequest.update({where:{experienceId_requesterId:{experienceId:id,requesterId:guest}},data:{status:'APPROVED'}});
      }
    } finally {
      await prisma.planMessage.deleteMany({where:{experienceId:id}});
      await prisma.experience.deleteMany({where:{id}});
      await prisma.user.deleteMany({where:{id:{in:[host,guest]}}});
      await locker.$disconnect();await prisma.$disconnect();
    }
  },20000);
});
