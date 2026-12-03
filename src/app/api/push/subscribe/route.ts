import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { validateAuth } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json({
    publicKey: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || null,
  });
}

export async function POST(request: Request) {
  const user = await validateAuth(request);
  if (!user || !user.id || user.id <= 0 || user.id === 999) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await request.json();
    const endpoint = body?.endpoint ? String(body.endpoint).trim() : '';
    const p256dh = body?.keys?.p256dh ? String(body.keys.p256dh).trim() : '';
    const auth = body?.keys?.auth ? String(body.keys.auth).trim() : '';

    if (!endpoint || !p256dh || !auth) {
      return NextResponse.json({ error: 'Invalid push subscription payload' }, { status: 400 });
    }

    const saved = await prisma.pushSubscription.upsert({
      where: { endpoint },
      update: { userId: user.id, p256dh, auth },
      create: { userId: user.id, endpoint, p256dh, auth },
    });

    return NextResponse.json({ ok: true, id: saved.id });
  } catch (err) {
    console.error('POST /api/push/subscribe error:', err);
    return NextResponse.json({ error: 'Failed to save push subscription' }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const user = await validateAuth(request);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await request.json().catch(() => ({}));
    const endpoint = body?.endpoint ? String(body.endpoint).trim() : '';
    if (endpoint) {
      await prisma.pushSubscription.deleteMany({
        where: { endpoint, userId: user.id },
      });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('DELETE /api/push/subscribe error:', err);
    return NextResponse.json({ error: 'Failed to delete subscription' }, { status: 500 });
  }
}
