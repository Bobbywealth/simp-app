import express from 'express';
import request from 'supertest';
import { describe,it,expect,vi,beforeEach } from 'vitest';
import { AppError } from '../src/utils/errors.js';
const { db,auth } = vi.hoisted(()=>({
  db:{ $transaction:vi.fn(),user: {findMany:vi.fn(),findUnique:vi.fn()},swipe:{findMany:vi.fn(),create:vi.fn()}, notification:{create:vi.fn()},match:{create:vi.fn()},dailyUsage:{upsert:vi.fn()} },
  auth:{userId:'member-a'},
}));
vi.mock('../src/config/db.js',()=>({prisma:db}));
vi.mock('../src/middleware/auth.js',()=>({requireAuth:(req:any,_res:any,next:any)=>{req.userId=auth.userId;next();}}));
const {swipesRouter}=await import('../src/routes/swipes.routes.js');
const {discoveryRouter}=await import('../src/routes/discovery.routes.js');
const app=express();
app.use(express.json(),swipesRouter,discoveryRouter);
app.use((err:any,_req:any,res:any,_next:any)=>res.status(err instanceof AppError ? err.status : 500).json({error:err.code}));
beforeEach(()=>vi.clearAllMocks());
describe('retired swipe discovery',()=>{
  for(const action of ['LIKE','PASS','SUPERLIKE']) it(`never creates ${action} or a notification`,async()=>{
    const r=await request(app).post('/swipes').send({swipedId:'member-b',action});
    expect(r.status).toBe(410);
    expect(r.body.error).toBe('swipe_discovery_retired');
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(db.swipe.create).not.toHaveBeenCalled();
    expect(db.match.create).not.toHaveBeenCalled();
    expect(db.notification.create).not.toHaveBeenCalled();
    expect(db.dailyUsage.upsert).not.toHaveBeenCalled();
  });
  for(const path of ['/discovery','/explore','/discovery/explore']) it(`does not return a candidate deck: ${path}`,async()=>{
    const r=await request(app).get(path);
    expect(r.status).toBe(410);
    expect(r.body.error).toBe('profile_discovery_retired');
    expect(db.user.findMany).not.toHaveBeenCalled();
    expect(db.user.findUnique).not.toHaveBeenCalled();
  });
  it('allows historical undo without deactivating a plan-derived match',async()=>{
    const tx={$executeRaw:vi.fn().mockResolvedValue(0),swipe:{findFirst:vi.fn().mockResolvedValue({id:'legacy',swipedId:'member-b'}),delete:vi.fn()},match:{updateMany:vi.fn()},dailyUsage:{upsert:vi.fn()}};
    db.$transaction.mockImplementation(async (fn)=>fn(tx));
    const r=await request(app).delete('/swipes/legacy');
    expect(r.status).toBe(200);
    expect(tx.match.updateMany).toHaveBeenCalledWith(expect.objectContaining({where:{userAId:'member-a',userBId:'member-b',isActive:true,kind:'MUTUAL',experienceId:null}}));
    expect(tx.swipe.delete).toHaveBeenCalledWith({where:{id:'legacy'}});
  });
});
