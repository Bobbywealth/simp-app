import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ExperienceDetail } from '../../api/experiences';
import { PlanInvitation } from '../PlanInvitation';
import { ProtectedRoute } from '../ProtectedRoute';
import { bindPlanInvitation, canonicalPlanPathFromUrl, clearPlanInvitation, consumePlanInvitation, invitedPlanPath, pendingPlanDestination, PLAN_INVITATION_TEXT, rememberPlanInvitation } from '../../lib/plan-invitation';
const mocks = vi.hoisted(() => ({ native: false, nativeShare: vi.fn(), state: {user: null as null | {id:string;emailVerified:boolean;onboardingCompletedAt:string|null}, ready:true, loggingOut:false}, gate:null as null | {reason:string} }));
vi.mock('../../capacitor', () => ({ isNative: () => mocks.native }));
vi.mock('@capacitor/share', () => ({ Share: { share: mocks.nativeShare } }));
vi.mock('../../store/auth', () => ({ useAuth: () => mocks.state }));
vi.mock('../../store/memberGate', () => ({ useMemberGate: (fn:(s:unknown)=>unknown) => fn({gate:mocks.gate}) }));
vi.mock('../MemberGateScreen', () => ({ MemberGateScreen: () => <div>Requirements</div> }));
const plan = (patch: Partial<ExperienceDetail> = {}): ExperienceDetail => ({
  id:'plan_test-1', title:'Private title', description:'Private description', city:'Private city', category:'DINNER',
  startsAt:new Date(Date.now()+3600_000).toISOString(), priceCents:null,currency:'USD',capacity:1,imageUrl:null,
  status:'OPEN',host:{id:'host',displayName:'Private person',age:35,photoUrl:null},approvedCount:0,isHost:true,isDemo:false,isActive:true,
  venue:'Private venue',logistics:'Private arrival',myRequest:null,plan:null,...patch
});
const webShare = vi.fn(), copy = vi.fn();
beforeEach(() => {
  sessionStorage.clear(); vi.clearAllMocks(); mocks.native=false; mocks.state={user:null,ready:true,loggingOut:false}; mocks.gate=null;
  Object.defineProperty(navigator,'share',{configurable:true,value:webShare});
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:copy}});
  webShare.mockResolvedValue(undefined); copy.mockResolvedValue(undefined); mocks.nativeShare.mockResolvedValue({});
});
afterEach(()=>{vi.useRealTimers(); clearPlanInvitation();});
describe('host invitation',()=>{
  it('shares generic information only after explicit tap, not on render, without claiming delivered',async()=>{
    render(<PlanInvitation plan={plan()}/>); expect(webShare).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Invite someone'}));
    await waitFor(()=>expect(webShare).toHaveBeenCalledExactlyOnceWith({title:'SIMP invitation',text:PLAN_INVITATION_TEXT,url:'https://mysimp.com/experiences/plan_test-1'}));
    expect(await screen.findByRole('status')).toHaveTextContent('cannot confirm whether an invitation was sent');
    expect(JSON.stringify(webShare.mock.calls)).not.toMatch(/Private/);
  });
  it('supports native share, not automatic sending',async()=>{
    mocks.native=true; render(<PlanInvitation plan={plan()}/>);
    fireEvent.click(screen.getByRole('button',{name:'Invite someone'}));
    await waitFor(()=>expect(mocks.nativeShare).toHaveBeenCalledOnce());
    expect(webShare).not.toHaveBeenCalled();
  });
  it('copies canonical link if share is unsupported and provides manual copy when clipboard fails',async()=>{
    Object.defineProperty(navigator,'share',{configurable:true,value:undefined});
    render(<PlanInvitation plan={plan()}/>);
    fireEvent.click(screen.getByRole('button',{name:'Invite someone'}));
    expect(await screen.findByRole('status')).toHaveTextContent('Invitation link copied');
    expect(copy).toHaveBeenCalledExactlyOnceWith('https://mysimp.com/experiences/plan_test-1');
    copy.mockRejectedValueOnce(new Error('unavailable'));
    fireEvent.click(screen.getByRole('button',{name:'Copy invitation link'}));
    expect(await screen.findByRole('textbox',{name:'Invitation link'})).toHaveValue('https://mysimp.com/experiences/plan_test-1');
  });
  it.each([{isHost:false},{isDemo:true},{isDemo:undefined},{isActive:false},{isActive:undefined},{status:'FULL' as const},{status:'DRAFT' as const},{startsAt:'bad'},{startsAt:'2000-01-01T00:00:00Z'},{approvedCount:1},{id:'../bad'}])('hides sharing for unavailable/private plan %o',(patch)=>{
    render(<PlanInvitation plan={plan(patch)}/>); expect(screen.queryByRole('button',{name:'Invite someone'})).not.toBeInTheDocument();
  });
  it('removes the share action after the plan starts',()=>{
    vi.useFakeTimers(); render(<PlanInvitation plan={plan({startsAt:new Date(Date.now()+1000).toISOString()})}/>);
    expect(screen.getByRole('button',{name:'Invite someone'})).toBeInTheDocument();
    act(()=>vi.advanceTimersByTime(1001));
    expect(screen.queryByRole('button',{name:'Invite someone'})).not.toBeInTheDocument();
  });
});
describe('safe invitation continuation',()=>{
  it.each(['https://evil.invalid/experiences/id','//evil.invalid','/experiences/mine','/experiences/new','/experiences/x/chat','/experiences/a%2Fb','/experiences/a?token=bad','/experiences/..','/experiences/a\\b'])('rejects unsafe/non-plan path %s',path=>expect(invitedPlanPath(path)).toBeNull());
  it('accepts only canonical native plan URL without query, fragment or credentials',()=>{
    expect(canonicalPlanPathFromUrl('https://mysimp.com/experiences/plan_test-1')).toBe('/experiences/plan_test-1');
    for (const url of ['https://evil.invalid/experiences/plan_test-1','https://mysimp.com.evil.invalid/experiences/id','https://a:secret@mysimp.com/experiences/id','http://mysimp.com/experiences/id','https://mysimp.com/experiences/id?token=secret','https://mysimp.com/experiences/id#x']) expect(canonicalPlanPathFromUrl(url)).toBeNull();
  });
  it('binds the anonymous invite to the first signed-in account, survives setup and consumes once',()=>{
    rememberPlanInvitation('/experiences/plan_test-1',null);
    expect(pendingPlanDestination('a')).toBeNull(); bindPlanInvitation('a');
    expect(pendingPlanDestination('a')).toBe('/experiences/plan_test-1');
    expect(pendingPlanDestination('b')).toBeNull();
    consumePlanInvitation('/experiences/other','a'); expect(pendingPlanDestination('a')).not.toBeNull();
    consumePlanInvitation('/experiences/plan_test-1','a');expect(pendingPlanDestination('a')).toBeNull();
  });
  it('clears on account replacement or expiry and never extends existing intent',()=>{
    rememberPlanInvitation('/experiences/plan_test-1','a'); bindPlanInvitation('b'); expect(pendingPlanDestination('b')).toBeNull();
    vi.useFakeTimers(); rememberPlanInvitation('/experiences/plan_test-1','a'); vi.advanceTimersByTime(30*60_000);
    rememberPlanInvitation('/experiences/plan_test-1','a'); vi.advanceTimersByTime(31*60_000); expect(pendingPlanDestination('a')).toBeNull();
  });
  it('captures a signed-out deep-linked plan before routing to login',async()=>{
    render(<MemoryRouter initialEntries={['/experiences/plan_test-1']}><Routes><Route path="/experiences/:id" element={<ProtectedRoute requireOnboarding><div>Plan</div></ProtectedRoute>}/><Route path="/login" element={<div>Login</div>}/></Routes></MemoryRouter>);
    expect(await screen.findByText('Login')).toBeInTheDocument();
    bindPlanInvitation('new-account');expect(pendingPlanDestination('new-account')).toBe('/experiences/plan_test-1');
  });
  it('does not recapture a previous account invite as anonymous after logout',async()=>{
    mocks.state.user={id:'a',emailVerified:true,onboardingCompletedAt:'now'};mocks.gate={reason:'profile_incomplete'};
    const view=()=> <MemoryRouter initialEntries={['/experiences/plan_test-1']}><Routes><Route path="/experiences/:id" element={<ProtectedRoute requireOnboarding><div>Plan</div></ProtectedRoute>}/><Route path="/login" element={<div>Login</div>}/></Routes></MemoryRouter>;
    const {rerender}=render(view());expect(pendingPlanDestination('a')).not.toBeNull();
    mocks.state.user=null;clearPlanInvitation();rerender(view());
    expect(await screen.findByText('Login')).toBeInTheDocument();bindPlanInvitation('b');expect(pendingPlanDestination('b')).toBeNull();
  });
  it('keeps a pending plan through legal/profile review until actual detail confirms access',()=>{
    mocks.state.user={id:'a',emailVerified:true,onboardingCompletedAt:'now'};mocks.gate={reason:'profile_incomplete'};
    const view=()=> <MemoryRouter initialEntries={['/experiences/plan_test-1']}><ProtectedRoute requireOnboarding><div>Plan detail</div></ProtectedRoute></MemoryRouter>;
    const {rerender}=render(view());expect(screen.getByText('Requirements')).toBeInTheDocument();expect(pendingPlanDestination('a')).toBe('/experiences/plan_test-1');
    mocks.gate=null;rerender(view());expect(screen.getByText('Plan detail')).toBeInTheDocument();expect(pendingPlanDestination('a')).not.toBeNull();
    consumePlanInvitation('/experiences/plan_test-1','a');expect(pendingPlanDestination('a')).toBeNull();
  });
});
