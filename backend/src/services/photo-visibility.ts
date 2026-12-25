import type { Prisma } from '@prisma/client';

/** Only screened, public photos may be shown to other members. Owners and
 * moderators use unfiltered queries to review their own/the queued photos. */
export function publicPhotoWhere(): Prisma.PhotoWhereInput {
  return { status: 'APPROVED', NOT: { OR: [
    { url: { contains: '/image/private/' } },
    { url: { contains: '/image/authenticated/' } },
  ] } };
}
