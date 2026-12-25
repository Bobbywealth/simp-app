import { AppError } from '../utils/errors.js';

// Source-controlled, first-party editorial artwork. Do not replace with a host-only allowlist:
// arbitrary paths, redirects and query parameters would reopen remote tracking and unmoderated UGC.
const trustedExperienceCovers = new Set(['https://mysimp.com/landing/rooftop-dinner.png']);
export const isTrustedExperienceCover = (url: unknown): url is string =>
  typeof url === 'string' && trustedExperienceCovers.has(url);
export const publicExperience = <T extends { imageUrl?: string | null }>(experience: T) => ({
  ...experience, imageUrl: isTrustedExperienceCover(experience.imageUrl) ? experience.imageUrl : null,
});
export function assertTextMessage(input: { messageType?: string; imageUrl?: string }) {
  if ((input.messageType && input.messageType !== 'TEXT') || input.imageUrl !== undefined) {
    throw new AppError('message_images_unavailable', 400, 'Image messages are unavailable until moderated uploads are supported.');
  }
}
export const publicMessage = <T extends { messageType?: string; body?: string; imageUrl?: string | null; deletedAt?: Date | null }>(msg: T) => ({
  ...msg,
  imageUrl: null,
  body: msg.deletedAt ? '[Deleted]' : msg.messageType === 'IMAGE' ? '[Image unavailable]' : msg.body,
});
