import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ExperienceDetail from '../ExperienceDetail';
import type { ExperienceDetail as Plan } from '../../api/experiences';
import { rememberPlanInvitation, pendingPlanDestination } from '../../lib/plan-invitation';

const m=vi.hoisted(()=>({user:{id:'host-a'},epoch:1,get:vi.fn(),requests:vi.fn(),socket:{on:vi.fn(),off:vi.fn()}}));
vi.mock('../../store/auth',()=>{
  const state=()=>({user:m.user});
  return {useAuth:Object.assign((selector:(s:ReturnType<typeof state>)=>unknown)=>selector(state()),{getState:state})};
});
vi.mock('../../store/memberGate',()=>({memberGateEpoch:()=>m.epoch,useMemberGate:(selector:(s:{epoch:number})=>unknown)=>selector({epoch:m.epoch})}));
vi.mock('../../api/experiences',()=>({getExperience:m.get,getExperienceRequests:m.requests,approveRequest:vi.fn(),cancelExperience:vi.fn(),cancelMyRequest:vi.fn(),declineRequest:vi.fn(),removeGuest:vi.fn(),setSeeAgain:vi.fn(),requestToJoin:vi.fn()}));
vi.mock('../../lib/realtime',()=>({getRealtimeSocket:()=>m.socket}));
vi.mock('../../capacitor',()=>({isNative:()=>false}));
vi.mock('@capacitor/share',()=>({Share:{share:vi.fn()}}));
const plan=(isHost:boolean):Plan=>({
  id:'test-plan',title:isHost?'Prior host plan':'Guest-visible plan',description:null,category:'DINNER',city:'Fixture city',
  startsAt:new Date(Date.now()+3600000).toISOString(),priceCents:null,currency:'USD',capacity:1,imageUrl:null,status:'OPEN',
  host:{id:'host-a',displayName:'Fixture host',age:33,photoUrl:null},approvedCount:0,venue:isHost?'Prior private venue':null,
  logistics:isHost?'Prior private logistics':null,isDemo:false,isActive:true,isHost,myRequest:null,plan:null
});
const view=()=> <MemoryRouter initialEntries={['/experiences/test-plan']}><Routes><Route path="/experiences/:id" element={<ExperienceDetail/>}/></Routes></MemoryRouter>;
beforeEach(()=>{vi.clearAllMocks();m.user={id:'host-a'};m.epoch=1;m.requests.mockResolvedValue({requests:[]});sessionStorage.clear();});
describe('invitation detail account scope',()=>{
  it('consumes invite only on the authenticated matching plan response',async()=>{
    rememberPlanInvitation('/experiences/test-plan','host-a');
    let resolve!:(v:Plan)=>void;m.get.mockImplementationOnce(()=>new Promise<Plan>(r=>{resolve=r;}));
    render(view());await waitFor(()=>expect(resolve).toBeTypeOf('function'));
    expect(pendingPlanDestination('host-a')).toBe('/experiences/test-plan');
    await act(async()=>resolve(plan(true)));
    expect(await screen.findByRole('button',{name:'Invite someone'})).toBeInTheDocument();
    expect(pendingPlanDestination('host-a')).toBeNull();
  });
  it('cannot render a delayed old-host response under a replacement account',async()=>{
    let old!:(v:Plan)=>void;m.get.mockImplementationOnce(()=>new Promise<Plan>(r=>{old=r;})).mockResolvedValueOnce(plan(false));
    const {rerender}=render(view());await waitFor(()=>expect(old).toBeTypeOf('function'));
    m.user={id:'guest-b'};m.epoch=2;rerender(view());
    expect(await screen.findByText('Guest-visible plan')).toBeInTheDocument();
    await act(async()=>old(plan(true)));
    expect(screen.queryByText('Prior private venue')).not.toBeInTheDocument();
    expect(screen.queryByRole('button',{name:'Invite someone'})).not.toBeInTheDocument();
    expect(m.requests).not.toHaveBeenCalled();
  });
  it('hides already-rendered prior host details immediately before a new scope reply',async()=>{
    let guest!:(v:Plan)=>void;m.get.mockResolvedValueOnce(plan(true)).mockImplementationOnce(()=>new Promise<Plan>(r=>{guest=r;}));
    const {rerender}=render(view());expect(await screen.findByText('Prior private venue')).toBeInTheDocument();
    m.user={id:'guest-b'};m.epoch=2;rerender(view());expect(screen.queryByText('Prior private venue')).not.toBeInTheDocument();
    expect(screen.queryByRole('button',{name:'Invite someone'})).not.toBeInTheDocument();
    await act(async()=>guest(plan(false)));expect(await screen.findByText('Guest-visible plan')).toBeInTheDocument();
  });
});
