import express from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

const f=vi.hoisted(()=>({findFirst:vi.fn()}));
vi.mock('../src/config/db.js',()=>({prisma:{tosVersion:{findFirst:f.findFirst}}}));
import { publicRouter } from '../src/routes/public.routes.js';
import { currentDocQuery } from '../src/services/member-eligibility.service.js';
const app=express();app.use(publicRouter);
const current={id:'b',type:'privacy',version:'current',effectiveAt:new Date(Date.now()-86400000),content:'# Current approved policy',summary:'Current'};
const future={...current,id:'z',version:'future',effectiveAt:new Date(Date.now()+86400000),content:'# Future policy'};
const tied={...current,id:'a',version:'older-tie',content:'# Older tied policy'};
let docs=[current,future,tied];
beforeEach(()=>{
 docs=[current,future,tied];vi.clearAllMocks();
 f.findFirst.mockImplementation(async(q:any)=>{
   const eligible=docs.filter(d=>d.type===q.where.type&&(!q.where.effectiveAt?.lte||d.effectiveAt<=q.where.effectiveAt.lte));
   return eligible.sort((a,b)=>b.effectiveAt.getTime()-a.effectiveAt.getTime()||(b.id.localeCompare(a.id)))[0]??null;
 });
});
describe('public legal pages use the same effective document as acceptance',()=>{
 it.each(['/privacy','/legal/privacy.html'])('serves only the currently effective privacy document at %s',async path=>{
   const res=await request(app).get(path);expect(res.status).toBe(200);
   expect(res.text).toContain('Current approved policy');expect(res.text).not.toContain('Future policy');expect(res.text).not.toContain('Older tied policy');
   expect(res.headers['cache-control']).toBe('no-store');
   const actual=f.findFirst.mock.calls[0][0];expect(actual).toEqual(currentDocQuery('privacy',actual.where.effectiveAt.lte));
 });
 it.each(['/terms','/legal/tos.html'])('serves only currently effective terms at %s',async path=>{
   docs=[{...current,type:'tos',content:'# Terms approved now'},{...future,type:'tos',content:'# Future terms'}];
   const res=await request(app).get(path);expect(res.status).toBe(200);expect(res.text).toContain('Terms approved now');expect(res.text).not.toContain('Future terms');expect(res.headers['cache-control']).toBe('no-store');
   const actual=f.findFirst.mock.calls[0][0];expect(actual).toEqual(currentDocQuery('tos',actual.where.effectiveAt.lte));
 });
 it('never publishes a future document when nothing is effective',async()=>{
   docs=[future];const res=await request(app).get('/privacy');expect(res.status).toBe(404);expect(res.text).not.toContain('Future policy');expect(res.headers['cache-control']).toBe('no-store');
 });
});
