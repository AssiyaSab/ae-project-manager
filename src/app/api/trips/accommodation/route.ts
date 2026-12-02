import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { validateAuth, createAuditLog, isChiefAccountantUser } from '@/lib/auth';
import { sendTelegramMessage } from '@/lib/telegram';
import { parseMoney, formatMoney } from '@/lib/formatters';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const user = await validateAuth(request);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await request.json();
    const { tripId, amount, days, comment, receiptFileUrl } = body;

    if (!tripId || !amount || Number(amount) <= 0) {
      return NextResponse.json({ error: 'Укажите командировку и положительную сумму за жилье' }, { status: 400 });
    }

    const trip = await prisma.businessTrip.findUnique({
      where: { id: Number(tripId) },
      include: { participants: true, project: true },
    });
    if (!trip) {
      return NextResponse.json({ error: 'Командировка не найдена' }, { status: 404 });
    }

    const isParticipant =
      trip.employeeId === user.id ||
      trip.participants.some((p) => p.employeeId === user.id);
    if (!isParticipant && !['ADMIN', 'MANAGER', 'ACCOUNTANT', 'CHIEF_ACCOUNTANT'].includes(user.role)) {
      return NextResponse.json({ error: 'Недостаточно прав для подачи заявки на проживание по этой командировке' }, { status: 403 });
    }

    const req = await prisma.tripAccommodationRequest.create({
      data: {
        tripId: trip.id,
        employeeId: user.id && user.id > 0 && user.id !== 999 ? user.id : trip.employeeId,
        amount: parseMoney(amount),
        days: days ? Number(days) : null,
        comment: comment ? String(comment).trim() : null,
        receiptFileUrl: receiptFileUrl ? String(receiptFileUrl).trim() : null,
        status: 'PENDING_DIRECTOR',
      },
      include: { employee: { select: { id: true, name: true } } },
    });

    try {
      const directors = await prisma.user.findMany({
        where: { role: 'ADMIN', telegramId: { not: null } },
      });
      const msg =
        `🏠 *Заявка на проживание (по факту) #${req.id}*\n\n` +
        `• *Командировка:* #${trip.id} (${trip.destination})\n` +
        `• *Сотрудник:* ${req.employee?.name || (user as any).name || 'Сотрудник'}\n` +
        `• *Сумма:* ${req.amount.toLocaleString('ru-RU')} ₸\n` +
        (req.days ? `• *Суток:* ${req.days}\n` : '') +
        (req.comment ? `• *Комментарий:* ${req.comment}\n` : '') +
        (req.receiptFileUrl ? `📎 [Открыть чек / квитанцию](${req.receiptFileUrl})\n` : '') +
        `\n👉 Утвердить проживание?`;
      const kb = {
        inline_keyboard: [[
          { text: '✅ Одобрить проживание', callback_data: `trip_accom_approve_${req.id}` },
          { text: '❌ Отклонить', callback_data: `trip_accom_reject_${req.id}` },
        ]],
      };
      for (const d of directors) {
        if (d.telegramId) {
          await sendTelegramMessage(d.telegramId, msg, { parse_mode: 'Markdown', reply_markup: kb });
        }
      }
    } catch (tgErr) {
      console.error('TG notify accommodation POST error:', tgErr);
    }

    await createAuditLog(user.id || null, 'CREATE_TRIP_ACCOMMODATION', `Заявка на проживание #${req.id} к командировке #${trip.id} (${req.amount} ₸)`);
    return NextResponse.json(req);
  } catch (error) {
    console.error('POST /api/trips/accommodation error:', error);
    return NextResponse.json({ error: 'Failed to create accommodation request' }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const user = await validateAuth(request);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await request.json();
    const { id, action } = body;
    if (!id || !action) {
      return NextResponse.json({ error: 'id and action are required' }, { status: 400 });
    }

    const req = await prisma.tripAccommodationRequest.findUnique({
      where: { id: Number(id) },
      include: { trip: { include: { project: true } }, employee: true },
    });
    if (!req) {
      return NextResponse.json({ error: 'Заявка на проживание не найдена' }, { status: 404 });
    }

    if (action === 'APPROVE') {
      if (user.role !== 'ADMIN') {
        return NextResponse.json({ error: 'Только Директор может одобрить проживание' }, { status: 403 });
      }
      const updated = await prisma.tripAccommodationRequest.update({
        where: { id: req.id },
        data: { status: 'APPROVED_BY_DIRECTOR', directorApprovedAt: new Date() },
        include: { employee: { select: { id: true, name: true } } },
      });

      try {
        const chiefAccs = await prisma.user.findMany({
          where: {
            OR: [
              { role: 'CHIEF_ACCOUNTANT' },
              { role: 'ACCOUNTANT', title: { contains: 'главн', mode: 'insensitive' } },
            ],
            telegramId: { not: null },
          },
        });
        const msg =
          `🏠✅ *Проживание #${req.id} одобрено Директором!*\n\n` +
          `• *Командировка:* #${req.tripId} (${req.trip.destination})\n` +
          `• *Сотрудник:* ${req.employee?.name}\n` +
          `• *Сумма к оплате:* ${req.amount.toLocaleString('ru-RU')} ₸\n` +
          (req.comment ? `• *Комментарий:* ${req.comment}\n` : '') +
          (req.receiptFileUrl ? `📎 [Открыть чек](${req.receiptFileUrl})\n` : '') +
          `\n👉 Перечислите сумму на счет сотрудника:`;
        const kb = {
          inline_keyboard: [[
            { text: '💳 Оплачено на счет сотрудника', callback_data: `trip_accom_pay_${req.id}` },
          ]],
        };
        for (const ca of chiefAccs) {
          if (ca.telegramId) {
            await sendTelegramMessage(ca.telegramId, msg, { parse_mode: 'Markdown', reply_markup: kb });
          }
        }
      } catch (tgErr) {
        console.error('TG notify accommodation APPROVE error:', tgErr);
      }

      await createAuditLog(user.id || null, 'APPROVE_TRIP_ACCOMMODATION', `Одобрено проживание #${req.id} к командировке #${req.tripId}`);
      return NextResponse.json(updated);
    }

    if (action === 'PAY') {
      if (!isChiefAccountantUser(user)) {
        return NextResponse.json({ error: 'Только Главный бухгалтер или Директор может подтвердить оплату проживания' }, { status: 403 });
      }
      if (req.status === 'PAID') {
        return NextResponse.json(req);
      }
      const updated = await prisma.tripAccommodationRequest.update({
        where: { id: req.id },
        data: { status: 'PAID', paidAt: new Date() },
        include: { employee: { select: { id: true, name: true } } },
      });

      const nextAccCost = (Number(req.trip.accommodationCost) || 0) + (Number(req.amount) || 0);
      const nextTotal = (Number(req.trip.totalBudget) || Number(req.trip.budget) || 0) + (Number(req.amount) || 0);
      await prisma.businessTrip.update({
        where: { id: req.tripId },
        data: {
          accommodationCost: nextAccCost,
          totalBudget: nextTotal,
          budget: nextTotal,
          requireAccommodation: true,
          ...(req.receiptFileUrl ? { submittedAccommodation: true } : {}),
        },
      });

      if (req.employee?.telegramId) {
        await sendTelegramMessage(
          req.employee.telegramId,
          `💳 *Проживание по командировке #${req.tripId} (${req.trip.destination}) оплачено на ваш счет!*\n\n` +
          `• *Сумма:* ${req.amount.toLocaleString('ru-RU')} ₸\n` +
          (req.receiptFileUrl ? `• Чек автоматически прикреплен к вашему авансовому отчету.` : ''),
          { parse_mode: 'Markdown' }
        ).catch(() => {});
      }

      await createAuditLog(user.id || null, 'PAY_TRIP_ACCOMMODATION', `Оплачено проживание #${req.id} (${req.amount} ₸) по командировке #${req.tripId}`);
      return NextResponse.json(updated);
    }

    if (action === 'REJECT') {
      if (!['ADMIN', 'CHIEF_ACCOUNTANT'].includes(user.role)) {
        return NextResponse.json({ error: 'Недостаточно прав' }, { status: 403 });
      }
      const updated = await prisma.tripAccommodationRequest.update({
        where: { id: req.id },
        data: { status: 'REJECTED' },
        include: { employee: { select: { id: true, name: true } } },
      });
      if (req.employee?.telegramId) {
        await sendTelegramMessage(
          req.employee.telegramId,
          `❌ Заявка на проживание #${req.id} (${req.amount.toLocaleString('ru-RU')} ₸) по командировке #${req.tripId} отклонена.`,
          { parse_mode: 'Markdown' }
        ).catch(() => {});
      }
      await createAuditLog(user.id || null, 'REJECT_TRIP_ACCOMMODATION', `Отклонено проживание #${req.id}`);
      return NextResponse.json(updated);
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (error) {
    console.error('PATCH /api/trips/accommodation error:', error);
    return NextResponse.json({ error: 'Failed to update accommodation request' }, { status: 500 });
  }
}
