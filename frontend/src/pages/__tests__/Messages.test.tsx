import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Messages from '../Messages';
import { getConversations } from '../../api/messages';
import { bindMemberGate } from '../../store/memberGate';
import type { ConversationSummary } from '../../types';

const mocks=vi.hoisted(()=>({userId:'viewer',handlers:new Map<string, Set<(value:unknown)=>void>>() }));
vi.mock('../../api/messages',()=>({getConversations:vi.fn()}));
vi.mock('../../components/ShareButton',()=>({ShareButton:()=>null}));
vi.mock('../../lib/realtime',()=>({getRealtimeSocket:()=>({
  on:(event:string,fn:(value:unknown)=>void)=>{const set=mocks.handlers.get(event)??new Set();set.add(fn);mocks.handlers.set(event,set)},
  off:(event:string,fn:(value:unknown)=>void)=>mocks.handlers.get(event)?.delete(fn)
})}));
vi.mock('../../store/auth',()=>{
  const state=()=>({user:{id:mocks.userId}});
  return {useAuth:Object.assign((select:(s:ReturnType<typeof state>)=>unknown)=>select(state()),{getState:state})};
});
const emit=(name:string,value:unknown)=>act(()=>{for(const fn of [...(mocks.handlers.get(name)??[])])fn(value)});
const row=(id:string,body:string):ConversationSummary=>({
  id,matchId:'match-'+id,updatedAt:'2030-01-01T11:00:00Z',
  otherUser:{userId:'peer-'+id,displayName:'Person '+id,photoUrl:null,thumbnailUrl:null,isVerified:false},
  latestMessage:{id:'msg-'+id,conversationId:id,clientId:null,senderId:'peer-'+id,body,messageType:'TEXT',createdAt:'2030-01-01T11:00:00Z',updatedAt:'2030-01-01T11:00:00Z',deliveredAt:null,readAt:null,deletedAt:null},unreadCount:1,
});
const page=(conversations:ConversationSummary[],nextCursor:string|null=null)=>({conversations,nextCursor,hasMore:!!nextCursor});
const old=row('a','Old private text');const other=row('b','Another preview');
const view=()=> <MemoryRouter><Messages/></MemoryRouter>;
beforeEach(()=>{
  vi.resetAllMocks();mocks.userId='viewer';mocks.handlers.clear();bindMemberGate('initial-session');
  vi.mocked(getConversations).mockResolvedValue(page([old]));
});
async function open(){const result=render(view());await screen.findByText(old.latestMessage!.body);return result}
describe('inbox authorized snapshots',()=>{
  it('never displays raw socket content or counts',async()=>{
    await open();
    vi.mocked(getConversations).mockResolvedValueOnce(page([row('a','Authorized preview')]));
    emit('inbox:update',{conversationId:'a',message:{body:'Raw socket content'}});
    expect(await screen.findByText('Authorized preview')).toBeInTheDocument();
    expect(screen.queryByText('Raw socket content')).not.toBeInTheDocument();
  });
  it('immediately removes a blocked peer and discards an older pending read',async()=>{
    vi.mocked(getConversations).mockResolvedValueOnce(page([old,other]));
    await open(); let resolve!:(v:ReturnType<typeof page>)=>void;
    vi.mocked(getConversations).mockImplementationOnce(()=>new Promise(r=>{resolve=r})).mockResolvedValue(page([other]));
    emit('inbox:update',{conversationId:'a'});emit('safety:block',{byUserId:'peer-a'});
    expect(screen.queryByText('Old private text')).not.toBeInTheDocument();
    expect(screen.getByText('Another preview')).toBeInTheDocument();
    await act(async()=>resolve(page([row('a','Late private preview'),other])));
    expect(screen.queryByText('Late private preview')).not.toBeInTheDocument();
    expect(screen.getByText('Another preview')).toBeInTheDocument();
  });
  it('refreshes every loaded page after a silent unmatch without losing pagination',async()=>{
    vi.mocked(getConversations).mockResolvedValueOnce(page([old],'next')).mockResolvedValueOnce(page([other],'more'));
    await open();fireEvent.click(screen.getByText('Load more conversations'));await screen.findByText('Another preview');
    vi.mocked(getConversations).mockResolvedValueOnce(page([row('c','New preview')],'refreshed')).mockResolvedValueOnce(page([row('d','Older allowed preview')],'last'));
    fireEvent(window,new Event('focus'));
    await screen.findByText('Older allowed preview');
    expect(screen.queryByText('Old private text')).not.toBeInTheDocument();
    expect(screen.queryByText('Another preview')).not.toBeInTheDocument();
    expect(screen.getByText('Load more conversations')).toBeInTheDocument();
    expect(vi.mocked(getConversations).mock.calls.at(-1)).toEqual(['refreshed']);
  });
  it('clears cached rows on failure and supports retry',async()=>{
    await open();vi.mocked(getConversations).mockRejectedValueOnce(new Error('Forbidden'));
    fireEvent(window,new Event('focus'));await screen.findByText('Unable to verify your conversations. Try again.');
    expect(screen.queryByText('Old private text')).not.toBeInTheDocument();
    vi.mocked(getConversations).mockResolvedValueOnce(page([other]));
    fireEvent.click(screen.getByText('Try again'));await screen.findByText('Another preview');
  });
  it('discards pending reads when switching accounts',async()=>{
    const result=await open();let resolve!:(v:ReturnType<typeof page>)=>void;
    vi.mocked(getConversations).mockImplementationOnce(()=>new Promise(r=>{resolve=r})).mockResolvedValue(page([other]));
    emit('inbox:update',{});mocks.userId='other-account';result.rerender(view());
    await screen.findByText('Another preview');
    await act(async()=>resolve(page([row('a','Late old account preview')])));
    expect(screen.queryByText('Late old account preview')).not.toBeInTheDocument();
    expect(screen.queryByText('Old private text')).not.toBeInTheDocument();
  });
  it('discards cached previews on a new session for the same account',async()=>{
    await open();vi.mocked(getConversations).mockResolvedValue(page([]));
    act(()=>bindMemberGate('new-session'));await screen.findByText('Make a plan. Keep in touch.');
    expect(screen.queryByText('Old private text')).not.toBeInTheDocument();
    expect(screen.getByText('Browse plans')).toBeInTheDocument();
  });
  it('honors load more while a background refresh is in flight',async()=>{
    vi.mocked(getConversations).mockResolvedValueOnce(page([old],'initial-cursor'));
    await open();let resolve!:(v:ReturnType<typeof page>)=>void;
    vi.mocked(getConversations).mockImplementationOnce(()=>new Promise(r=>{resolve=r})).mockResolvedValueOnce(page([other]));
    fireEvent(window,new Event('focus'));fireEvent.click(screen.getByText('Load more conversations'));
    await act(async()=>resolve(page([old],'fresh-cursor')));
    await screen.findByText('Another preview');
    expect(vi.mocked(getConversations).mock.calls.at(-1)).toEqual(['fresh-cursor']);
  });
  it('coalesces refresh signals received while a request is pending',async()=>{
    await open();let resolve!:(v:ReturnType<typeof page>)=>void;
    vi.mocked(getConversations).mockImplementationOnce(()=>new Promise(r=>{resolve=r})).mockResolvedValue(page([other]));
    emit('inbox:update',{});emit('inbox:update',{});emit('inbox:update',{});
    expect(getConversations).toHaveBeenCalledTimes(2);
    await act(async()=>resolve(page([old])));
    await waitFor(()=>expect(getConversations).toHaveBeenCalledTimes(3));
    await screen.findByText('Another preview');
  });
});
