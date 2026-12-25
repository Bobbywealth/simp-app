import { apiFetch } from './client';
import type { ReceivedNote } from '../types';

export function getReceivedNotes() {
  return apiFetch<{ notes: ReceivedNote[] }>('/swipes/received-notes');
}

export function undoSwipe(swipeId: string) {
  return apiFetch<{ ok: boolean; swipedId: string }>(`/swipes/${swipeId}`, {
    method: 'DELETE',
  });
}
