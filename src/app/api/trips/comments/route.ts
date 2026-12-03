import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { validateAuth, createAuditLog } from '@/lib/auth';
import { sendTelegramMessage } from '@/lib/telegram';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const user = await validateAuth(request);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await request.json();
    const { tripId, text } = body;

    if (!tripId || !text || !String(text).trim()) {
      return NextResponse.json({ error: 'Укажите командировку и текст комментария' }, { status: 400 });
    }

    const trip = await prisma.businessTrip.findUnique({
      where: { id: Number(tripId) },
      include: {
        employee: { select: { id: true, name: true, telegramId: true } },
        project: { select: { id: true, name: true } },
        participants: {
          include: { employee: { select: { id: true, name: true, telegramId: true } } },
        },
      },
    });

    if (!trip) {
      return NextResponse.json({ error: 'Командировка не найдена' }, { status: 404 });
    }

    const isParticipant =
      trip.employeeId === user.id ||
      trip.participants.some((p) => p.employeeId === user.id);
    const isProcessRole = ['ADMIN', 'MANAGER', 'ACCOUNTANT', 'CHIEF_ACCOUNTANT', 'SUPPLY'].includes(user.role);
    if (!isParticipant && !isProcessRole) {
      return NextResponse.json({ error: 'Недостаточно прав для комментирования этой командировки' }, { status: 403 });
    }

    const cleanText = String(text).trim();
    const authorId = user.id && user.id > 0 && user.id !== 999 ? user.id : null;
    const authorName = (user as any).name || 'Сотрудник';

    const created = await prisma.businessTripComment.create({
      data: {
        tripId: trip.id,
        userId: authorId,
        authorName,
        text: cleanText,
      },
      include: {
        user: { select: { id: true, name: true, role: true, title: true } },
      },
    });

    // Notify interested participants in Telegram (excluding author)
    try {
      const recipients = new Map<string, string>();
      const addRecipient = (tgId?: string | null, uId?: number | null) => {
        if (!tgId) return;
        if (authorId && uId && uId === authorId) return;
        recipients.set(String(tgId), String(tgId));
      };

      addRecipient(trip.employee?.telegramId, trip.employee?.id);
      for (const p of trip.participants) {
        addRecipient(p.employee?.telegramId, p.employee?.id);
      }

      const stakeholders = await prisma.user.findMany({
        where: {
          isActive: true,
          telegramId: { not: null },
          OR: [
            { role: 'ADMIN' },
            { role: 'CHIEF_ACCOUNTANT' },
            ...(trip.department === 'KIPIA' || trip.department === 'ELECTRIC'
              ? [{ role: 'MANAGER', department: trip.department }]
              : []),
          ],
        },
        select: { id: true, telegramId: true },
      });
      for (const s of stakeholders) {
        addRecipient(s.telegramId, s.id);
      }

      if (recipients.size > 0) {
        const msg =
          `💬 *Новый комментарий по командировке #${trip.id}*\n\n` +
          `• *Направление:* ${trip.destination}\n` +
          (trip.project?.name ? `• *Проект:* ${trip.project.name}\n` : '') +
          `• *Автор:* ${authorName}\n` +
          `• *Комментарий:* ${cleanText}`;
        for (const tgId of recipients.values()) {
          await sendTelegramMessage(tgId, msg, { parse_mode: 'Markdown' }).catch(() => {});
        }
      }
    } catch (tgErr) {
      console.error('TG notify trip comment error:', tgErr);
    }

    await createAuditLog(
      authorId,
      'ADD_TRIP_COMMENT',
      `Комментарий к командировке #${trip.id} (${trip.destination}): ${cleanText.slice(0, 120)}`
    );

    return NextResponse.json(created);
  } catch (error) {
    console.error('POST /api/trips/comments error:', error);
    return NextResponse.json({ error: 'Не удалось добавить комментарий' }, { status: 500 });
  }
}
