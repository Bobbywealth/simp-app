/** Manual Socket.IO regression after member-eligibility-fixture.ts.
 * Requires frontend dependencies installed (socket.io-client). No live provider. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const dsn = new URL(process.env.DATABASE_URL ?? 'invalid:');
if (process.env.NODE_ENV !== 'test' || !['127.0.0.1','localhost','::1','[::1]'].includes(dsn.hostname) || dsn.pathname !== '/simp_eligibility_test' ||
  process.env.LIVEKIT_URL !== 'https://example.invalid' || process.env.SENTRY_DSN || process.env.ANALYTICS_ENDPOINT || process.env.LIVEKIT_RECORDING_ENABLED === 'true') throw new Error('Refusing non-fixture environment');
const frontendRequire = createRequire(resolve(process.cwd(),'../frontend/package.json'));
const { io: connect } = frontendRequire('socket.io-client') as typeof import('../../frontend/node_modules/socket.io-client');
const wait = (ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
const event = (socket:any,name:string)=>new Promise<any>((res,rej)=>{
  const timer=setTimeout(()=>rej(new Error('Timed out waiting for '+name)),5000);
  socket.once(name,(value:any)=>{clearTimeout(timer);res(value)});
});
async function main(){
  const {prisma}=await import('../src/config/db.js');
  const {createApp}=await import('../src/app.js');
  const {signAccessToken}=await import('../src/utils/jwt.js');
  const {attachLiveSocket}=await import('../src/sockets/live.js');
  const users=await prisma.user.findMany({select:{id:true,email:true,passwordHash:true}});
  assert.ok(users.length>0&&users.every(u=>u.passwordHash==='!synthetic-only'));
  const live=await prisma.liveStream.findFirstOrThrow({where:{broadcasterId:'eligible-b',status:'LIVE'}});
  const demoLive=await prisma.liveStream.findFirstOrThrow({where:{broadcasterId:'demo-host',status:'LIVE'}});
  const server=createServer(createApp());const io=attachLiveSocket(server);
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  const address=server.address();assert.ok(address&&typeof address!=='string');
  const url='http://127.0.0.1:'+address.port;
  const clients:any[]=[];let checks=0;
  const client=(id:string)=>{const s=connect(url,{auth:{token:signAccessToken(id)},transports:['websocket'],reconnection:false,autoConnect:false});clients.push(s);return s};
  try{
    for(const [id,code] of [['unverified','email_verification_required'],['no-age','legal_compliance_required'],['pending-photo','photo_review_pending'],['minor','adult_profile_required']]){
      const s=client(id);const rejected=event(s,'connect_error');s.connect();const err=await rejected;assert.equal(err.message,code);checks++;
    }
    const s=client('eligible-a');const connected=event(s,'connect');s.connect();await connected;checks++;
    // Existing server installs handlers after its initial presence read.
    // Wait for that DB read to settle before exercising explicit join.
    await wait(150);
    const denied=event(s,'live:error');s.emit('live:join',{streamId:demoLive.id});assert.equal((await denied).error,'stream_not_live');checks++;
    const count=event(s,'live:viewer-count');s.emit('live:join',{streamId:live.id});assert.equal((await count).viewerCount,1);checks++;
    s.emit('live:leave',{streamId:live.id});for(let i=0;i<30;i++){if((await prisma.liveStream.findUniqueOrThrow({where:{id:live.id}})).viewerCount===0)break;await wait(50)}
    assert.equal((await prisma.liveStream.findUniqueOrThrow({where:{id:live.id}})).viewerCount,0);checks++;
    s.emit('live:leave',{streamId:live.id});await wait(100);assert.equal((await prisma.liveStream.findUniqueOrThrow({where:{id:live.id}})).viewerCount,0);checks++;
    const conversation=await prisma.conversation.findFirstOrThrow({where:{match:{userAId:'eligible-a',userBId:'eligible-b'}}});
    const before=await prisma.message.count();
    await prisma.user.update({where:{id:'eligible-a'},data:{emailVerified:false}});
    const disconnected=event(s,'disconnect');s.emit('message:send',{conversationId:conversation.id,body:'Must not save',clientId:'fixture-revoked-01'});await disconnected;
    assert.equal(await prisma.message.count(),before);checks++;
    console.log(JSON.stringify({fixture:'member-eligibility-socket',checks,passed:true}));
  } finally {
    for(const c of clients)c.disconnect();
    await new Promise<void>(r=>io.close(()=>r()));
    await wait(200);await prisma.$disconnect();
  }
}
main().catch(e=>{console.error(e);process.exitCode=1});
