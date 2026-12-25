import { describe,it,expect,vi,beforeEach,afterEach } from 'vitest';
import { render,screen,waitFor,fireEvent,cleanup,within } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import Experiences from '../../pages/Experiences';
import MyExperiences from '../../pages/MyExperiences';
import { PlansAlias } from '../PlansAlias';
import { BottomTabBar } from '../BottomTabBar';
import { loginDestination } from '../../lib/login-destination';
import { getMyExperiences,listExperiences } from '../../api/experiences';
import { useAuth } from '../../store/auth';
import type { Experience } from '../../api/experiences';
vi.mock('../../api/experiences', async () => {
  const actual = await vi.importActual<typeof import('../../api/experiences')>('../../api/experiences');
  return {...actual,getMyExperiences:vi.fn(),listExperiences:vi.fn()};
});
vi.mock('../../capacitor',()=>({isNative:()=>false,getDeviceContext:vi.fn(),hydrateRefreshTokenNative:vi.fn(),persistRefreshTokenNative:vi.fn()}));
vi.mock('../../lib/sentry',()=>({setSentryUser:vi.fn()}));
vi.mock('../../lib/realtime',()=>({getRealtimeSocket:()=>({on:vi.fn(),off:vi.fn()})}));
const fixture=(id:string,overrides:Partial<Experience>={}):Experience=>({
  id,title:id,description:null,category:'DINNER',city:'Test city',startsAt:new Date(Date.now()+86400000).toISOString(),priceCents:null,currency:'USD',capacity:4,imageUrl:null,status:'OPEN',host:{id:'host-fixture',displayName:'Synthetic host',photoUrl:null},approvedCount:1,venue:null,logistics:null,...overrides,
});
beforeEach(()=>{
  vi.clearAllMocks();
  useAuth.setState({user:{id:'fixture-account'} as NonNullable<ReturnType<typeof useAuth.getState>['user']>});
  vi.mocked(listExperiences).mockResolvedValue({experiences:[],nextCursor:null,hasMore:false});
  vi.mocked(getMyExperiences).mockImplementation(async (role)=>({requestStatusesIncluded:true,experiences:role==='hosted'?[fixture('Upcoming hosted',{pendingRequestCount:2})]:[fixture('Pending dinner',{myRequestStatus:'PENDING'}),fixture('Approved dinner',{myRequestStatus:'APPROVED'})]}));
});
afterEach(cleanup);

describe('plans first UI',()=>{
  it('defaults to Plans while preserving valid deep links and account gates',()=>{
    expect(loginDestination(null,true,true)).toBe('/experiences');
    expect(loginDestination('/experiences/abc/chat',true,true)).toBe('/experiences/abc/chat');
    expect(loginDestination('/discover?q=coffee',true,true)).toBe('/discover?q=coffee');
    expect(loginDestination('/experiences/abc',true,false)).toBe('/verify-email-pending');
    expect(loginDestination('/member-safety',true,true)).toBe('/member-safety');
  });
  it('redirects old Discover URLs while retaining valid category/city parameters and hash', async()=>{
    function Canonical() { const loc=useLocation();return <><p>{loc.pathname+loc.search+loc.hash}</p><Experiences/></>; }
    render(<MemoryRouter initialEntries={['/discover?category=DINNER&city=Test%20City#plans']}><Routes><Route path="/discover" element={<PlansAlias/>}/><Route path="/experiences" element={<Canonical/>}/></Routes></MemoryRouter>);
    await waitFor(()=>expect(screen.getByText('/experiences?category=DINNER&city=Test%20City#plans')).toBeInTheDocument());
    expect(listExperiences).toHaveBeenCalledWith(expect.objectContaining({category:'DINNER',city:'Test City'}));
  });
  it('redirects legacy Explore to plans and never exposes like/pass controls',async()=>{
    render(<MemoryRouter initialEntries={['/explore']}><Routes><Route path="/explore" element={<PlansAlias/>}/><Route path="/experiences" element={<Experiences/>}/></Routes></MemoryRouter>);
    await waitFor(()=>expect(screen.getByRole('heading',{name:'Make a plan. Meet your people.'})).toBeInTheDocument());
    expect(screen.queryByRole('button',{name:/^(Like|Pass|Super Like)$/i})).toBeNull();
  });
  it('shows real action cards and truthful empty plan feed',async()=>{
    render(<MemoryRouter><Experiences/></MemoryRouter>);
    expect(screen.getByRole('link',{name:'+ Host a plan'})).toHaveAttribute('href','/experiences/new');
    await waitFor(()=>expect(screen.getByText('2 pending requests')).toBeInTheDocument());
    expect(screen.getByText('Awaiting host approval')).toBeInTheDocument();
    expect(screen.getByText('Spot approved')).toBeInTheDocument();
    expect(screen.getByText('No upcoming plans listed yet')).toBeInTheDocument();
    expect(screen.getByRole('link',{name:'Live'})).toHaveAttribute('href','/live');
    expect(screen.getByRole('link',{name:'Matches'})).toHaveAttribute('href','/matches');
  });
  it('does not falsely assert no requests when old or failed APIs cannot confirm',async()=>{
    vi.mocked(getMyExperiences).mockResolvedValue({experiences:[]});
    render(<MemoryRouter><Experiences/></MemoryRouter>);
    await waitFor(()=>expect(screen.getByText(/Some plan updates could not be confirmed/)).toBeInTheDocument());
    expect(screen.queryByText(/No active plans or follow-up/)).toBeNull();
  });
  it('keeps pending plans on My Plans and labels approved independently',async()=>{
    render(<MemoryRouter initialEntries={['/experiences/mine']}><MyExperiences/></MemoryRouter>);
    await waitFor(()=>expect(screen.getByText('Awaiting host approval')).toBeInTheDocument());
    expect(screen.getByText('Spot approved')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'Hosting'}));
    await waitFor(()=>expect(screen.getByText('2 pending requests')).toBeInTheDocument());
  });
  it('prioritizes Plans and My Plans without member swipe discovery with distinct selected tab',()=>{
    render(<MemoryRouter initialEntries={['/experiences/mine']}><BottomTabBar/></MemoryRouter>);
    const nav=screen.getByRole('navigation',{name:'Primary'});
    const links=within(nav).getAllByRole('link');
    expect(links.map(x=>x.textContent?.trim())).toEqual(['Plans','My Plans','Chats','Matches','Profile']);
    expect(screen.getByRole('link',{name:'Plans'})).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('link',{name:'My Plans'})).toHaveAttribute('aria-current','page');
    expect(screen.queryByRole('link',{name:'People'})).toBeNull();
    expect(screen.getByRole('link',{name:'Matches'})).toHaveAttribute('href','/matches');
  });
});
