import * as webpush from 'web-push';
import { prisma } from '@/lib/db';

let vapidConfigured = false;

function ensureVapidConfigured(): boolean {
  if (vapidConfigured) return true;
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey) return false;
  const subject = process.env.VAPID_SUBJECT || 'mailto:admin@ae-project-manager.local';
  webpush.setVapidDetails(subject, publicKey, privateKey);
  vapidConfigured = true;
  return true;
}

export async function sendWebPushToUsers(
  userIds: number[],
  payload: { title: string; body: string; url?: string }
): Promise<void> {
  if (!ensureVapidConfigured()) return;
  const cleanIds = Array.from(new Set(userIds.filter((id) => Number.isInteger(id) && id > 0)));
  if (cleanIds.length === 0) return;

  try {
    const subs = await prisma.pushSubscription.findMany({
      where: { userId: { in: cleanIds } },
    });
    if (subs.length === 0) return;

    const jsonPayload = JSON.stringify({
      title: payload.title,
      body: payload.body,
      url: payload.url || '/',
    });

    await Promise.all(
      subs.map(async (sub) => {
        try {
          await webpush.sendNotification(
            {
              endpoint: sub.endpoint,
              keys: { p256dh: sub.p256dh, auth: sub.auth },
            },
            jsonPayload
          );
        } catch (err: any) {
          if (err?.statusCode === 404 || err?.statusCode === 410) {
            await prisma.pushSubscription.delete({ where: { id: sub.id } }).catch(() => {});
          }
        }
      })
    );
  } catch (err) {
    console.error('sendWebPushToUsers error:', err);
  }
}

export async function sendWebPushByRoles(
  roles: string[],
  payload: { title: string; body: string; url?: string },
  department?: string | null
): Promise<void> {
  try {
    const users = await prisma.user.findMany({
      where: {
        isActive: true,
        role: { in: roles },
        ...(department && (department === 'KIPIA' || department === 'ELECTRIC')
          ? { OR: [{ department }, { department: 'GENERAL' }, { department: null }] }
          : {}),
      },
      select: { id: true },
    });
    await sendWebPushToUsers(
      users.map((u) => u.id),
      payload
    );
  } catch (err) {
    console.error('sendWebPushByRoles error:', err);
  }
}
