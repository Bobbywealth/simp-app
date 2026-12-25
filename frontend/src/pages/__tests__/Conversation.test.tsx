import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, Link } from 'react-router-dom';
import Conversation from '../Conversation';
import * as api from '../../api/messages';
import { ApiError } from '../../api/client';
import type { ConversationDetail, Message } from '../../types';

vi.mock('../../api/messages', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../api/messages')>()), getConversation: vi.fn(), getMessages: vi.fn(), markConversationRead: vi.fn(), sendMessage: vi.fn() }));
vi.mock('../../api/analytics', () => ({track: vi.fn()}));
const mocks=vi.hoisted(() => ({userId:'viewer-a', handlers:new Map<string,Set<(value:unknown)=>void>>() }));
vi.mock('../../lib/realtime', () => ({ getRealtimeSocket: () => ({
  emit:vi.fn(),
  on:(event:string, handler:(value:unknown)=>void)=>{const set=mocks.handlers.get(event)??new Set();set.add(handler);mocks.handlers.set(event,set)},
  off:(event:string, handler:(value:unknown)=>void)=>mocks.handlers.get(event)?.delete(handler),
}) }));
vi.mock('../../store/auth', () => {
  const state=()=>({user:{id:mocks.userId}});
  return {useAuth:Object.assign((select:(s:ReturnType<typeof state>)=>unknown)=>select(state()),{getState:state})};
});
const emit=(event:string,value:unknown)=>act(()=>{for (const cb of [...(mocks.handlers.get(event)??[])]) cb(value)});
const msg:Message={id:'m-1',conversationId:'c-1',senderId:'peer',clientId:null,body:'Original private text',messageType:'TEXT',createdAt:'2030-01-05T23:30:00Z',updatedAt:'2030-01-05T23:30:00Z',deliveredAt:null,readAt:null,deletedAt:null};
const detail={id:'c-1',matchId:'match-1',otherUser:{userId:'peer',displayName:'Peer'}} as ConversationDetail;
const history=(messages:Message[]=[msg])=>({messages,nextCursor:null,hasMore:false});
const denied=()=>Object.assign(new ApiError('not found'),{status:404});
const view=()=> <MemoryRouter initialEntries={['/conversations/c-1']}><Link to="/conversations/c-2">Next</Link><Routes><Route path="/conversations/:id" element={<Conversation/>}/></Routes></MemoryRouter>;
beforeEach(()=>{
  vi.clearAllMocks(); mocks.userId='viewer-a'; mocks.handlers.clear();
  Element.prototype.scrollTo=vi.fn();
  vi.mocked(api.getConversation).mockResolvedValue(detail);
  vi.mocked(api.getMessages).mockResolvedValue(history());
  vi.mocked(api.markConversationRead).mockResolvedValue({ok:true,readAt:'2030-01-05T23:30:00Z'});
});
async function openChat(){
  const result=render(view()); await screen.findByText(msg.body);
  await waitFor(()=>expect(api.getMessages).toHaveBeenCalledTimes(2));
  await act(async()=>{});
  return result;
}
describe('direct conversation scope',()=>{
  it('uses realtime as an invalidation and never displays unverified socket text',async()=>{
    await openChat();
    vi.mocked(api.getMessages).mockResolvedValueOnce(history([{...msg,id:'fresh',body:'Authorized fresh text'}]));
    emit('message:new',{...msg,id:'socket',body:'Unauthorized socket text'});
    expect(await screen.findByText('Authorized fresh text')).toBeInTheDocument();
    expect(screen.queryByText('Unauthorized socket text')).not.toBeInTheDocument();
  });
  it('closes only matching block and fences pending read',async()=>{
    await openChat();
    fireEvent.change(screen.getByLabelText('Message'),{target:{value:'private draft'}});
    emit('safety:block',{byUserId:'different'});
    expect(screen.getByLabelText('Message')).toHaveValue('private draft');
    let resolve!:(v:ReturnType<typeof history>)=>void;
    vi.mocked(api.getMessages).mockImplementationOnce(()=>new Promise(r=>{resolve=r}));
    emit('message:new',{conversationId:'c-1'});
    await waitFor(()=>expect(resolve).toBeDefined());
    emit('safety:block',{byUserId:'peer'});
    expect(await screen.findByRole('alert')).toHaveTextContent('no longer available');
    expect(screen.queryByText(msg.body)).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Message')).not.toBeInTheDocument();
    await act(async()=>resolve(history([{...msg,body:'Late private text'}])));
    expect(screen.queryByText('Late private text')).not.toBeInTheDocument();
  });
  it('closes when authenticated read denies access after silent unmatch',async()=>{
    await openChat();
    vi.mocked(api.getMessages).mockRejectedValueOnce(denied());
    fireEvent(window,new Event('focus'));
    expect(await screen.findByRole('alert')).toHaveTextContent('no longer available');
    expect(screen.queryByText(msg.body)).not.toBeInTheDocument();
  });
  it('discards prior conversation after route change',async()=>{
    await openChat();
    fireEvent.change(screen.getByLabelText('Message'),{target:{value:'private draft'}});
    vi.mocked(api.getConversation).mockResolvedValue({...detail,id:'c-2'});
    vi.mocked(api.getMessages).mockResolvedValue(history([{...msg,conversationId:'c-2',body:'Second chat'}]));
    fireEvent.click(screen.getByRole('link',{name:'Next'}));
    expect(await screen.findByText('Second chat')).toBeInTheDocument();
    expect(screen.queryByText(msg.body)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Message')).toHaveValue('');
  });
  it('discards stale private content on an account switch',async()=>{
    const {rerender}=await openChat();
    let resolve!:(v:ReturnType<typeof history>)=>void;
    vi.mocked(api.getMessages).mockImplementationOnce(()=>new Promise(r=>{resolve=r}));
    emit('message:new',{conversationId:'c-1'});
    await waitFor(()=>expect(resolve).toBeDefined());
    mocks.userId='viewer-b';
    vi.mocked(api.getConversation).mockRejectedValueOnce(denied());
    rerender(view());
    expect(await screen.findByRole('alert')).toHaveTextContent('no longer available');
    await act(async()=>resolve(history([{...msg,body:'Old account reply'}])));
    expect(screen.queryByText('Old account reply')).not.toBeInTheDocument();
    expect(screen.queryByText(msg.body)).not.toBeInTheDocument();
  });
  it('fences pending send when relationship is blocked',async()=>{
    await openChat();
    let resolve!:(v:Message)=>void;
    vi.mocked(api.sendMessage).mockImplementationOnce(()=>new Promise(r=>{resolve=r}));
    fireEvent.change(screen.getByLabelText('Message'),{target:{value:'pending text'}});
    fireEvent.click(screen.getByRole('button',{name:'Send message'}));
    await waitFor(()=>expect(resolve).toBeDefined());
    emit('safety:block',{userId:'peer'});
    await act(async()=>resolve({...msg,body:'Late send'}));
    expect(screen.queryByText('Late send')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('no longer available');
  });
  it('reuses exact client id for an ambiguous identical send retry',async()=>{
    await openChat();
    vi.mocked(api.sendMessage).mockRejectedValueOnce(new Error('network'));
    vi.mocked(api.sendMessage).mockResolvedValueOnce({...msg,id:'sent',body:'retry text',senderId:'viewer-a'});
    fireEvent.change(screen.getByLabelText('Message'),{target:{value:'retry text'}});
    fireEvent.click(screen.getByRole('button',{name:'Send message'}));
    await waitFor(()=>expect(screen.getByLabelText('Message')).toHaveValue('retry text'));
    fireEvent.click(screen.getByRole('button',{name:'Send message'}));
    await waitFor(()=>expect(api.sendMessage).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.sendMessage).mock.calls[1]).toEqual(vi.mocked(api.sendMessage).mock.calls[0]);
  });
});
