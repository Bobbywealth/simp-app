import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import Live from '../Live';

const f=vi.hoisted(()=>({start:vi.fn()}));
vi.mock('../../api/live',()=>({startStream:f.start,listLiveStreams:vi.fn().mockResolvedValue({streams:[]}),endStream:vi.fn(),reportStream:vi.fn()}));
vi.mock('../../api/livekit',()=>({fetchLivekitConfig:vi.fn().mockResolvedValue({url:'https://example.invalid'})}));
vi.mock('../../store/auth',()=>({useAuth:()=>({user:{id:'synthetic-host'}})}));

beforeEach(()=>{f.start.mockReset()});
function open(){
  render(<MemoryRouter initialEntries={['/live']}><Routes><Route path="/live" element={<Live/>}/><Route path="/live/:id" element={<p>Resumed camera preview</p>}/></Routes></MemoryRouter>);
  fireEvent.click(screen.getByRole('button',{name:/Start streaming/}));
  fireEvent.change(screen.getByPlaceholderText('What are you up to?'),{target:{value:'Synthetic preview'}});
  fireEvent.click(screen.getByRole('button',{name:/Go Live/}));
}
it('resumes hidden pending preview when no current public stream is listed',async()=>{
  f.start.mockRejectedValueOnce({code:'stream_already_live',message:'You already have a live stream or preview.',details:{streamId:'pending-fixture'}});
  open();
  fireEvent.click(await screen.findByRole('button',{name:'Resume your stream or preview'}));
  expect(await screen.findByText('Resumed camera preview')).toBeInTheDocument();
  expect(f.start).toHaveBeenCalledExactlyOnceWith('Synthetic preview',false);
});
it('retries unresolved previous-media cleanup without offering resume of ended stream',async()=>{
  f.start.mockRejectedValueOnce({code:'stream_cleanup_pending',message:'Previous stream media cleanup is pending. Please retry.'}).mockResolvedValueOnce({streamId:'replacement'});
  open();
  expect(screen.queryByRole('button',{name:'Resume your stream or preview'})).toBeNull();
  fireEvent.click(await screen.findByRole('button',{name:'Retry cleanup & start'}));
  expect(await screen.findByText('Resumed camera preview')).toBeInTheDocument();
  expect(f.start).toHaveBeenNthCalledWith(2,'Synthetic preview',true);
});
