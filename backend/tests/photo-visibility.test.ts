import { describe, expect, it } from 'vitest';
import { publicPhotoWhere } from '../src/services/photo-visibility.js';

describe('publicPhotoWhere', () => {
  it('always excludes unapproved photos and private delivery types', () => {
    expect(publicPhotoWhere()).toEqual({ status: 'APPROVED', NOT: { OR: [
      { url: { contains: '/image/private/' } },
      { url: { contains: '/image/authenticated/' } },
    ] } });
  });
});
