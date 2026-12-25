import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import PlanChat from '../PlanChat';
import * as experiences from '../../api/experiences';

vi.mock('../../api/experiences', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../api/experiences')>()), getExperience: vi.fn(), getPlanChat: vi.fn(), reportPlanMessage: vi.fn(), sendPlanChat: vi.fn() }));
vi.mock('../../lib/realtime', () => ({ getRealtimeSocket: () => ({ on: vi.fn(), off: vi.fn() }) }));
const message = { id:'msg-1', senderId:'guest-a', senderName:'Guest A', senderPhotoUrl:null, body:'Test message', createdAt:'2030-01-05T23:30:00.000Z', mine:false };
function openChat() { render(<MemoryRouter initialEntries={['/experiences/plan-1/chat']}><Routes><Route path="/experiences/:id/chat" element={<PlanChat/>}/></Routes></MemoryRouter>); }
beforeEach(() => {
  vi.clearAllMocks();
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
