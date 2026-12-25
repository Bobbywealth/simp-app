import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, Link } from 'react-router-dom';
import PlanChat from '../PlanChat';
import * as experiences from '../../api/experiences';
import { ApiError } from '../../api/client';

vi.mock('../../api/experiences', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../api/experiences')>()), getExperience: vi.fn(), getPlanChat: vi.fn(), reportPlanMessage: vi.fn(), sendPlanChat: vi.fn() }));
const mocks=vi.hoisted(() => ({userId:'viewer-a', handlers:new Map<string,Set<(value:unknown)=>void>>() }));
vi.mock('../../lib/realtime', () => ({ getRealtimeSocket: () => ({
  on:(event:string, handler:(value:unknown)=>void)=>{const set=mocks.handlers.get(event)??new Set();set.add(handler);mocks.handlers.set(event,set)},
  off:(event:string, handler:(value:unknown)=>void)=>mocks.handlers.get(event)?.delete(handler),
}) }));
vi.mock('../../store/auth', () => {
  const state=()=>({user:{id:mocks.userId}});
  return {useAuth:Object.assign((select:(s:ReturnType<typeof state>)=>unknown)=>select(state()),{getState:state})};
});
function emit(event:string, value:unknown) { act(()=>{for(const cb of [...(mocks.handlers.get(event)??[])]) cb(value)}) }
const denied=()=>Object.assign(new ApiError('No longer on plan'),{status:403});
const message = { id:'msg-1', senderId:'guest-a', senderName:'Guest A', senderPhotoUrl:null, body:'Test message', createdAt:'2030-01-05T23:30:00.000Z', mine:false };
function openChat() { render(<MemoryRouter initialEntries={['/experiences/plan-1/chat']}><Routes><Route path="/experiences/:id/chat" element={<PlanChat/>}/></Routes></MemoryRouter>); }
beforeEach(() => {
  vi.clearAllMocks(); mocks.userId='viewer-a'; mocks.handlers.clear();
  vi.mocked(experiences.getExperience).mockResolvedValue({ title:'Synthetic plan' } as experiences.ExperienceDetail);
  vi.mocked(experiences.getPlanChat).mockResolvedValue({ messages:[message,{...message,id:'own',mine:true}],nextCursor:null,hasMore:false });
  vi.mocked(experiences.reportPlanMessage).mockResolvedValue({reportId:'case-1'});
});
describe('plan message reporting', () => {
  it('submits the exact visible message and waits for explicit confirmation', async () => {
    openChat();
    const button = await screen.findByRole('button',{name:'Report message'});
    expect(screen.getAllByRole('button',{name:'Report message'})).toHaveLength(1);
    fireEvent.click(button);
    expect(experiences.reportPlanMessage).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Reason'),{target:{value:'SCAM'}});
    fireEvent.change(screen.getByLabelText('Additional details (optional)'),{target:{value:'Test concern'}});
    fireEvent.click(screen.getByRole('button',{name:'Submit report'}));
    expect(await screen.findByRole('status')).toHaveTextContent('Report submitted for review.');
    expect(experiences.reportPlanMessage).toHaveBeenCalledWith('plan-1','msg-1','SCAM','Test concern');
  });
  it('canceling does not submit a report', async () => {
    openChat(); fireEvent.click(await screen.findByRole('button',{name:'Report message'}));
    fireEvent.click(screen.getByRole('button',{name:'Cancel'}));
    expect(experiences.reportPlanMessage).not.toHaveBeenCalled();
  });
});

describe('plan chat authorization lifecycle', () => {
  it('rechecks the authenticated server instead of trusting realtime message bodies',async()=>{
    openChat(); await screen.findByRole('button',{name:'Report message'});
    const fresh={...message,id:'new',body:'Authorized new message'};
    vi.mocked(experiences.getPlanChat).mockResolvedValueOnce({messages:[fresh],nextCursor:null,hasMore:false});
    emit('plan:message',{experienceId:'plan-1',message:{...message,id:'injected',body:'Unverified socket body'}});
    expect(await screen.findByText('Authorized new message')).toBeInTheDocument();
    expect(screen.queryByText('Unverified socket body')).not.toBeInTheDocument();
  });
  it('clears cached messages, draft and pending read immediately on removal', async()=>{
    openChat();await screen.findByRole('button',{name:'Report message'});
    fireEvent.change(screen.getByLabelText('Message the group'),{target:{value:'Private draft'}});
    let resolve!: (value:Awaited<ReturnType<typeof experiences.getPlanChat>>)=>void;
    vi.mocked(experiences.getPlanChat).mockImplementationOnce(()=>new Promise(r=>{resolve=r}));
    emit('plan:changed',{experienceId:'plan-1'});
    await waitFor(()=>expect(resolve).toBeDefined());
    emit('experience:removed',{experienceId:'plan-1'});
    expect(await screen.findByRole('alert')).toHaveTextContent('no longer open');
    expect(screen.queryByText('Test message')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Message the group')).not.toBeInTheDocument();
    await act(async()=>resolve({messages:[{...message,body:'Delayed private reply'}],nextCursor:null,hasMore:false}));
    expect(screen.queryByText('Delayed private reply')).not.toBeInTheDocument();
  });
  it('removes contents when a subsequent server refresh refuses access',async()=>{
    openChat(); await screen.findByRole('button',{name:'Report message'});
    vi.mocked(experiences.getPlanChat).mockRejectedValueOnce(denied());
    emit('plan:changed',{experienceId:'plan-1'});
    expect(await screen.findByRole('alert')).toHaveTextContent('no longer open');
    expect(screen.queryByText('Test message')).not.toBeInTheDocument();
    expect(screen.queryByRole('button',{name:'Send'})).not.toBeInTheDocument();
  });
  it('does not interpret a notification for another plan as access revocation',async()=>{
    openChat(); await screen.findByRole('button',{name:'Report message'});
    emit('experience:cancelled',{experienceId:'different'});
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button',{name:'Send'})).toBeInTheDocument();
  });
  it('can recover a temporary initial connection failure without claiming access was denied',async()=>{
    vi.mocked(experiences.getPlanChat).mockRejectedValueOnce(new Error('network'));
    openChat(); expect(await screen.findByRole('alert')).toHaveTextContent('Check your connection');
    fireEvent.click(screen.getByRole('button',{name:'Try again'}));
    expect(await screen.findByRole('button',{name:'Report message'})).toBeInTheDocument();
  });
  it('does not carry private messages or drafts to another plan route',async()=>{
    render(<MemoryRouter initialEntries={['/experiences/plan-1/chat']}><Link to="/experiences/plan-2/chat">Next plan</Link><Routes><Route path="/experiences/:id/chat" element={<PlanChat/>}/></Routes></MemoryRouter>);
    await screen.findByRole('button',{name:'Report message'});
    fireEvent.change(screen.getByLabelText('Message the group'),{target:{value:'Prior draft'}});
    vi.mocked(experiences.getPlanChat).mockResolvedValueOnce({messages:[{...message,id:'plan2',body:'Second plan body'}],nextCursor:null,hasMore:false});
    fireEvent.click(screen.getByRole('link',{name:'Next plan'}));
    expect(await screen.findByText('Second plan body')).toBeInTheDocument();
    expect(screen.queryByText('Test message')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Message the group')).toHaveValue('');
  });
  it('discards old account results when the authenticated account changes',async()=>{
    const view=()=> <MemoryRouter initialEntries={['/experiences/plan-1/chat']}><Routes><Route path="/experiences/:id/chat" element={<PlanChat/>}/></Routes></MemoryRouter>;
    const {rerender}=render(view()); await screen.findByRole('button',{name:'Report message'});
    let resolve!: (value:Awaited<ReturnType<typeof experiences.getPlanChat>>)=>void;
    vi.mocked(experiences.getPlanChat).mockImplementationOnce(()=>new Promise(r=>{resolve=r}));
    emit('plan:changed',{experienceId:'plan-1'}); await waitFor(()=>expect(resolve).toBeDefined());
    mocks.userId='viewer-b';
    vi.mocked(experiences.getPlanChat).mockRejectedValueOnce(denied());
    rerender(view());
    expect(await screen.findByRole('alert')).toHaveTextContent('no longer open');
    await act(async()=>resolve({messages:[{...message,body:'Old account private reply'}],nextCursor:null,hasMore:false}));
    expect(screen.queryByText('Old account private reply')).not.toBeInTheDocument();
    expect(screen.queryByText('Test message')).not.toBeInTheDocument();
  });
  it('does not resurrect an in-flight send after the plan is cancelled',async()=>{
    openChat(); await screen.findByRole('button',{name:'Report message'});
    let resolve!: (value:Awaited<ReturnType<typeof experiences.sendPlanChat>>)=>void;
    vi.mocked(experiences.sendPlanChat).mockImplementationOnce(()=>new Promise(r=>{resolve=r}));
    fireEvent.change(screen.getByLabelText('Message the group'),{target:{value:'Pending text'}});
    fireEvent.click(screen.getByRole('button',{name:'Send'}));
    await waitFor(()=>expect(resolve).toBeDefined());
    emit('experience:cancelled',{experienceId:'plan-1'});
    await act(async()=>resolve({message:{...message,mine:true,body:'Late send'}}));
    expect(screen.queryByText('Late send')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('no longer open');
  });
});
