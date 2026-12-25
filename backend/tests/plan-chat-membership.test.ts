import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../src/utils/errors.js';
const state=vi.hoisted(()=>({
  userId:'guest', steps:[] as string[], approved:true, cancelled:false, revokeDuringLock:false,
  events:[] as {room:string; event:string; payload:unknown}[],
  tx:{
    $queryRaw:vi.fn(), experience:{findUnique:vi.fn()}, experienceRequest:{findFirst:vi.fn(),findMany:vi.fn()},
    block:{findFirst:vi.fn(),findMany:vi.fn()}, planMessage:{findMany:vi.fn(),create:vi.fn()},
    user:{findMany:vi.fn()},
  },
  transaction:vi.fn(), gate:vi.fn(),
}));
vi.mock('../src/config/db.js',()=>({prisma:{$transaction:state.transaction}}));
vi.mock('../src/middleware/auth.js',()=>({requireAuth:(req:any,_res:any,next:any)=>{req.userId=state.userId;req.sessionFamilyId='test-session';next();}}));
vi.mock('../src/middleware/member-eligibility.js',()=>({requireMemberEligibility:(_req:any,_res:any,next:any)=>next()}));
vi.mock('../src/services/member-eligibility.service.js',()=>({
  assertMemberEligibility:state.gate,
  counterpartEligible:vi.fn(async()=>true),
  eligibleMemberIds:vi.fn(async(ids:string[])=>new Set(ids)),
}));
vi.mock('../src/sockets/realtime.js',()=>({getRealtimeServer:()=>({to:(room:string)=>({emit:(event:string,payload:unknown)=>state.events.push({room,event,payload})})})}));
const {planChatRouter}=await import('../src/routes/plan-chat.routes.js');
const app=express(); app.use(express.json()); app.use(planChatRouter);
app.use((err:any,_req:any,res:any,_next:any)=>res.status(err instanceof AppError?err.status:500).json({error:err.code??'unknown_error'}));

beforeEach(()=>{
  vi.clearAllMocks();state.userId='guest';state.approved=true;state.cancelled=false;state.revokeDuringLock=false;state.steps=[];state.events=[];
  state.transaction.mockImplementation(async cb=>{state.steps.push('begin');const result=await cb(state.tx);state.steps.push('commit');return result});
  state.tx.$queryRaw.mockImplementation(async(strings:TemplateStringsArray)=>{state.steps.push(strings.join('?').includes('FOR SHARE')?'shared-lock':'update-lock');if(state.revokeDuringLock)state.approved=false;return[{id:'plan'}]});
  state.gate.mockImplementation(async()=>{state.steps.push('gate');return{ email:'fixture@example.invalid',now:new Date(),tos:null,privacy:null}});
  state.tx.experience.findUnique.mockImplementation(async()=>({id:'plan',hostId:'host',title:'Synthetic',isActive:true,status:state.cancelled?'CANCELLED':'OPEN'}));
  state.tx.experienceRequest.findFirst.mockImplementation(async()=>{state.steps.push('membership');return state.approved?{id:'approval'}:null});
  state.tx.experienceRequest.findMany.mockResolvedValue([{requesterId:'guest'},{requesterId:'other'}]);
  state.tx.block.findFirst.mockResolvedValue(null);state.tx.block.findMany.mockResolvedValue([]);
  state.tx.planMessage.create.mockImplementation(async({data}:any)=>{state.steps.push('write');return{id:'msg',...data,createdAt:new Date()}});
  state.tx.planMessage.findMany.mockImplementation(async()=>{state.steps.push('read');return[{id:'msg',senderId:'host',body:'Private test body',createdAt:new Date()}]});
  state.tx.user.findMany.mockResolvedValue([{id:'guest',profile:{displayName:'Guest'},photos:[]},{id:'host',profile:{displayName:'Host'},photos:[]}]);
});

describe('plan chat membership is checked with the plan row lock',()=>{
  it('locks before checking membership and emits only private-data-free invalidation after commit',async()=>{
    const r=await request(app).post('/experiences/plan/chat').send({body:'Private test body'});
    expect(r.status).toBe(201); expect(r.body.message.body).toBe('Private test body');
    expect(state.steps).toEqual(['begin','update-lock','gate','membership','write','commit']);
    expect(state.gate).toHaveBeenCalledWith('guest',state.tx,undefined,'test-session');
    expect(state.events).toEqual([{room:'user:host',event:'plan:changed',payload:{experienceId:'plan'}},{room:'user:other',event:'plan:changed',payload:{experienceId:'plan'}}]);
  });
  it('does not send or emit if approval is lost while acquiring the lock',async()=>{
    state.revokeDuringLock=true;const r=await request(app).post('/experiences/plan/chat').send({body:'Private test body'});
    expect(r.status).toBe(403);expect(state.steps).toEqual(['begin','update-lock','gate','membership']);expect(state.tx.planMessage.create).not.toHaveBeenCalled();expect(state.events).toEqual([]);
  });
  it('does not disclose history if membership was removed while acquiring the read lock',async()=>{
    state.revokeDuringLock=true;const r=await request(app).get('/experiences/plan/chat');
    expect(r.status).toBe(403);expect(r.body.messages).toBeUndefined();expect(state.steps).toEqual(['begin','shared-lock','gate','membership']);expect(state.tx.planMessage.findMany).not.toHaveBeenCalled();
  });
  it('reads approved chat under a shared lock',async()=>{
    const r=await request(app).get('/experiences/plan/chat');expect(r.status).toBe(200);expect(r.body.messages[0].body).toBe('Private test body');
    expect(state.steps).toEqual(['begin','shared-lock','gate','membership','read','commit']);
  });
  it('denies cancelled plans and revoked sessions before touching messages',async()=>{
    state.cancelled=true;expect((await request(app).post('/experiences/plan/chat').send({body:'test'})).status).toBe(404);
    state.cancelled=false;state.gate.mockRejectedValueOnce(new AppError('session_revoked',401,'Session revoked'));
    expect((await request(app).get('/experiences/plan/chat')).status).toBe(401);
    expect(state.tx.planMessage.create).not.toHaveBeenCalled();expect(state.tx.planMessage.findMany).not.toHaveBeenCalled();expect(state.events).toEqual([]);
  });
});
