import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { act,cleanup,fireEvent,render,screen,within } from '@testing-library/react';
import { MemoryRouter,Route,Routes,useLocation } from 'react-router-dom';
import CreateExperience from '../CreateExperience';
import Experiences from '../Experiences';
import { createExperience,getPublishCapabilities,getMyExperiences,listExperiences } from '../../api/experiences';
import { useAuth } from '../../store/auth';
function toLocalInput(d:Date) { const pad=(n:number)=>String(n).padStart(2,'0');return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; }
vi.mock('../../api/experiences',async()=>{
 const actual=await vi.importActual<typeof import('../../api/experiences')>('../../api/experiences');
 return {...actual,createExperience:vi.fn(),getPublishCapabilities:vi.fn(),getMyExperiences:vi.fn(),listExperiences:vi.fn()};
});
vi.mock('../../capacitor',()=>({isNative:()=>false,getDeviceContext:vi.fn(),hydrateRefreshTokenNative:vi.fn(),persistRefreshTokenNative:vi.fn()}));
vi.mock('../../lib/sentry',()=>({setSentryUser:vi.fn()}));
vi.mock('../../lib/realtime',()=>({getRealtimeSocket:()=>({on:vi.fn(),off:vi.fn()})}));
function Location(){ const loc=useLocation();return <p>{loc.pathname+loc.search}</p>; }
function route(path='/experiences/new') {
 return render(<MemoryRouter initialEntries={[path]}><Routes><Route path="/experiences" element={<Experiences/>}/><Route path="/experiences/new" element={<CreateExperience/>}/><Route path="/experiences/:id" element={<Location/>}/></Routes></MemoryRouter>);
}
function fillTime(){fireEvent.change(screen.getByLabelText('Date & time'),{target:{value:toLocalInput(new Date(Date.now()+86400000))}});}
function completeBasics(){
 fireEvent.change(screen.getByLabelText('Title'),{target:{value:'Coffee with a view'}});
 fireEvent.click(screen.getByRole('button',{name:'Other'}));
 fireEvent.change(screen.getByLabelText('City'),{target:{value:'Test city'}});
 fillTime();
}
beforeEach(()=>{
 vi.clearAllMocks();
 useAuth.setState({user:{id:'fixture-account'} as NonNullable<ReturnType<typeof useAuth.getState>['user']>});
 vi.mocked(getPublishCapabilities).mockResolvedValue({minGuestCapacity:1,maxGuestCapacity:50,requestId:true});
 vi.mocked(createExperience).mockResolvedValue({id:'plan-fixture'} as Awaited<ReturnType<typeof createExperience>>);
 vi.mocked(getMyExperiences).mockResolvedValue({requestStatusesIncluded:true,experiences:[]});
 vi.mocked(listExperiences).mockResolvedValue({experiences:[],nextCursor:null,hasMore:false});
});
afterEach(cleanup);
describe('hosting a real plan',()=>{
 it('shows clearly labeled ideas instead of fake members or scheduled events',async()=>{
  route('/experiences?city=Test%20city');
  await screen.findByText('No matching plans');
  expect(screen.getByText(/Ideas only, not listed events/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:/Coffee and conversation/}));
  await screen.findByText('You + one guest');
  expect(screen.getByLabelText('Title')).toHaveValue('Coffee and conversation');
  expect(screen.getByLabelText('City')).toHaveValue('Test city');
  expect(screen.getByLabelText('Date & time')).toHaveValue('');
  expect(createExperience).not.toHaveBeenCalled();
 });
 it('uses a saved profile city without GPS and lets the member broaden to all cities',async()=>{
  useAuth.setState({user:{id:'fixture-account',profile:{city:'Test home city'}} as NonNullable<ReturnType<typeof useAuth.getState>['user']>});
  route('/experiences');
  await screen.findByText('Showing plans in Test home city');
  expect(listExperiences).toHaveBeenCalledWith(expect.objectContaining({city:'Test home city'}));
  fireEvent.click(screen.getByRole('button',{name:'Show all cities'}));
  await screen.findByText('Showing plans in all cities');
  expect(listExperiences).toHaveBeenLastCalledWith(expect.objectContaining({city:undefined}));
 });
 it('preserves custom title and category when selecting a starter',async()=>{
  route('/experiences/new?starter=coffee');
  await screen.findByText('You + one guest');
  fireEvent.change(screen.getByLabelText('Title'),{target:{value:'Custom title'}});
  fireEvent.click(screen.getByRole('button',{name:'Travel'}));
  fireEvent.click(screen.getByRole('button',{name:/Museum or art gallery/}));
  expect(screen.getByLabelText('Title')).toHaveValue('Custom title');
  fireEvent.change(screen.getByLabelText('City'),{target:{value:'Test city'}});fillTime();
  fireEvent.click(screen.getByRole('button',{name:'Review plan'}));
  expect(screen.getByText('Travel · Test city')).toBeInTheDocument();
  expect(createExperience).not.toHaveBeenCalled();
 });
 it('only publishes after reviewing and explicit confirmation; one guest capability is honored',async()=>{
  route();await screen.findByText('You + one guest');
  completeBasics();
  fireEvent.change(screen.getByLabelText('Meeting spot (optional)'),{target:{value:'Private venue fixture'}});
  fireEvent.change(screen.getByLabelText('Logistics (optional)'),{target:{value:'Private note fixture'}});
  fireEvent.click(screen.getByRole('button',{name:'Review plan'}));
  const review=screen.getByRole('region',{name:'Review plan'});
  expect(within(review).getByText('Only approved guests')).toBeInTheDocument();
  expect(within(review).getByText('Private venue fixture')).toBeInTheDocument();
  expect(createExperience).not.toHaveBeenCalled();
  fireEvent.click(within(review).getByRole('button',{name:'Publish plan'}));
  await screen.findByText('/experiences/plan-fixture');
  expect(createExperience).toHaveBeenCalledTimes(1);
  expect(createExperience).toHaveBeenCalledWith(expect.objectContaining({capacity:1,requestId:expect.any(String),venue:'Private venue fixture'}));
 });
 it('fails safely on legacy server and does not claim retry safety',async()=>{
  vi.mocked(getPublishCapabilities).mockRejectedValue({status:404});
  vi.mocked(createExperience).mockRejectedValue({code:'network_error'});
  route();completeBasics();
  expect(screen.getByRole('button',{name:'Decrease capacity'})).toBeDisabled();
  fireEvent.click(screen.getByRole('button',{name:'Review plan'}));
  fireEvent.click(screen.getByRole('button',{name:'Publish plan'}));
  await screen.findByText(/could not confirm whether this plan/);
  expect(screen.getByRole('link',{name:'Check My Plans'})).toHaveAttribute('href','/experiences/mine?tab=hosted');
  expect(screen.queryByRole('button',{name:'Retry this exact plan'})).toBeNull();
  expect(createExperience).toHaveBeenCalledWith(expect.objectContaining({capacity:2}));
  expect(vi.mocked(createExperience).mock.calls[0]?.[0].requestId).toBeUndefined();
 });
 it('retains the identical idempotency key and payload after uncertain publish',async()=>{
  vi.mocked(createExperience).mockRejectedValueOnce({code:'request_timeout'}).mockResolvedValueOnce({id:'plan-fixture'} as Awaited<ReturnType<typeof createExperience>>);
  route();await screen.findByText('You + one guest');completeBasics();
  fireEvent.click(screen.getByRole('button',{name:'Review plan'}));
  fireEvent.click(screen.getByRole('button',{name:'Publish plan'}));
  const retry=await screen.findByRole('button',{name:'Retry this exact plan'});
  expect(screen.queryByRole('button',{name:'Edit details'})).toBeNull();
  fireEvent.click(retry);
  await screen.findByText('/experiences/plan-fixture');
  expect(createExperience).toHaveBeenCalledTimes(2);
  expect(vi.mocked(createExperience).mock.calls[0]?.[0]).toEqual(vi.mocked(createExperience).mock.calls[1]?.[0]);
 });
 it('does not publish incomplete or past plan details',async()=>{
  route('/experiences/new?starter=coffee');
  await screen.findByText('You + one guest');
  fireEvent.click(screen.getByRole('button',{name:'Review plan'}));
  expect(screen.getByText('Where is this happening?')).toBeInTheDocument();
  expect(createExperience).not.toHaveBeenCalled();
 });
 it('does not send duplicate requests on a double click and does not carry a draft into another account',async()=>{
  let resolve!: (value:Awaited<ReturnType<typeof createExperience>>)=>void;
  vi.mocked(createExperience).mockReturnValueOnce(new Promise(r=>{resolve=r;}));
  route();await screen.findByText('You + one guest');completeBasics();
  fireEvent.click(screen.getByRole('button',{name:'Review plan'}));
  const publish=screen.getByRole('button',{name:'Publish plan'});
  fireEvent.click(publish);fireEvent.click(publish);
  expect(createExperience).toHaveBeenCalledTimes(1);
  await act(async()=>{useAuth.setState({user:{id:'different-fixture-account'} as NonNullable<ReturnType<typeof useAuth.getState>['user']>});});
  expect(screen.getByLabelText('Title')).toHaveValue('');
  await act(async()=>{resolve({id:'old-account-fixture'} as Awaited<ReturnType<typeof createExperience>>);});
  expect(screen.queryByText('/experiences/old-account-fixture')).toBeNull();
 });
});
