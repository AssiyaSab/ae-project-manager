import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { validateAuth, createAuditLog, isChiefAccountantUser } from '@/lib/auth';
import { sendTelegramMessage } from '@/lib/telegram';
import { parseMoney, formatDirectorSignature } from '@/lib/formatters';
import { generateAndSaveTranchePdf } from '@/lib/bakedTripPdfs';
import { deleteBlobIfUnused } from '@/lib/blobCleanup';
import { canFinancialApprove } from '@/lib/tripRules';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const user = await validateAuth(request);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { searchParams } = new URL(request.url);
  const pdfId = Number(searchParams.get('pdfId'));
  if (!pdfId) return NextResponse.json({ error: 'pdfId is required' }, { status: 400 });
  const tr = await prisma.tripWeeklyTranche.findUnique({ where: { id: pdfId }, select: { pdfUrl: true } });
  if (!tr) return NextResponse.json({ error: 'Tranche not found' }, { status: 404 });
  if (tr.pdfUrl) return NextResponse.json({ pdfUrl: tr.pdfUrl });
  const url = await generateAndSaveTranchePdf(pdfId);
  return NextResponse.json({ pdfUrl: url });
}

export async function POST(request: Request) {
  const user = await validateAuth(request);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await request.json();
    const {
      tripId,
      weekLabel,
      daysCount,
      dailyAllowance,
      accommodationCost,
      otherExpenses,
      comment,
    } = body;

    if (!tripId) {
      return NextResponse.json({ error: 'Укажите командировку' }, { status: 400 });
    }

    const trip = await prisma.businessTrip.findUnique({
      where: { id: Number(tripId) },
      include: { participants: true, project: true, employee: true },
    });
    if (!trip) {
      return NextResponse.json({ error: 'Командировка не найдена' }, { status: 404 });
    }

    if (!['APPROVED_BY_DIRECTOR', 'DOCS_READY', 'APPROVED_FOR_PAYMENT', 'APPROVED', 'PAID'].includes(trip.status)) {
      return NextResponse.json(
        { error: 'Запрос недельного транша доступен только после одобрения основной командировки Директором' },
        { status: 400 }
      );
    }

    const isParticipant =
      trip.employeeId === user.id ||
      trip.participants.some((p) => p.employeeId === user.id);
    if (!isParticipant && !['ADMIN', 'MANAGER', 'ACCOUNTANT', 'CHIEF_ACCOUNTANT'].includes(user.role)) {
      return NextResponse.json({ error: 'Недостаточно прав для запроса недельного транша' }, { status: 403 });
    }

    const numDays = Math.max(1, Number(daysCount) || 7);
    const numDaily = Math.max(0, parseMoney(dailyAllowance));
    const numAccom = Math.max(0, parseMoney(accommodationCost));
    const numOther = Math.max(0, parseMoney(otherExpenses));
    const totalAmount = Math.round((numDaily + numAccom + numOther) * 100) / 100;

    if (totalAmount <= 0) {
      return NextResponse.json({ error: 'Общая сумма транша должна быть больше 0 ₸' }, { status: 400 });
    }

    const tranche = await prisma.tripWeeklyTranche.create({
      data: {
        tripId: trip.id,
        requesterId: user.id && user.id > 0 && user.id !== 999 ? user.id : trip.employeeId,
        weekLabel: String(weekLabel || `Неделя (${numDays} дн.)`).trim(),
        daysCount: numDays,
        dailyAllowance: numDaily,
        accommodationCost: numAccom,
        otherExpenses: numOther,
        totalAmount,
        comment: comment ? String(comment).trim() : null,
        status: 'PENDING_DIRECTOR',
      },
      include: { requester: { select: { id: true, name: true } } },
    });

    try {
      const directors = await prisma.user.findMany({
        where: { role: 'ADMIN', telegramId: { not: null }, isActive: true },
      });
      const msg =
        `💵 *Запрос недельного транша #${tranche.id} по командировке #${trip.id}*\n\n` +
        `• *Проект:* ${trip.project?.name || 'Не указан'}\n` +
        `• *Маршрут:* ${trip.destination}\n` +
        `• *Период:* ${tranche.weekLabel} (${tranche.daysCount} дн.)\n` +
        `• *Инициатор:* ${tranche.requester?.name || (user as any).name || 'Руководитель'}\n` +
        `• *Суточные:* ${numDaily.toLocaleString('ru-RU')} ₸\n` +
        (numAccom > 0 ? `• *Проживание:* ${numAccom.toLocaleString('ru-RU')} ₸\n` : '') +
        (numOther > 0 ? `• *Прочие расходы:* ${numOther.toLocaleString('ru-RU')} ₸\n` : '') +
        `• *Итого к выдаче:* *${totalAmount.toLocaleString('ru-RU')} ₸*\n` +
        (tranche.comment ? `• *Комментарий:* ${tranche.comment}\n` : '') +
        `\n👉 Утвердить выдачу недельного транша?`;
      const kb = {
        inline_keyboard: [[
          { text: '✅ Одобрить транш', callback_data: `trip_tranche_approve_${tranche.id}` },
          { text: '❌ Отклонить', callback_data: `trip_tranche_reject_${tranche.id}` },
        ]],
      };
      for (const d of directors) {
        if (d.telegramId) {
          await sendTelegramMessage(d.telegramId, msg, { parse_mode: 'Markdown', reply_markup: kb });
        }
      }
    } catch (tgErr) {
      console.error('TG notify tranche POST error:', tgErr);
    }

    await createAuditLog(user.id || null, 'CREATE_TRIP_TRANCHE', `Запрошен недельный транш #${tranche.id} к командировке #${trip.id} (${totalAmount} ₸)`);
    const bakedUrl = await generateAndSaveTranchePdf(tranche.id).catch(() => null);
    return NextResponse.json({ ...tranche, ...(bakedUrl ? { pdfUrl: bakedUrl } : {}) });
  } catch (error) {
    console.error('POST /api/trips/tranche error:', error);
    return NextResponse.json({ error: 'Failed to create weekly tranche' }, { status: 500 });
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

    const tranche = await prisma.tripWeeklyTranche.findUnique({
      where: { id: Number(id) },
      include: { trip: { include: { project: true, employee: true } }, requester: true },
    });
    if (!tranche) {
      return NextResponse.json({ error: 'Недельный транш не найден' }, { status: 404 });
    }

    if (action === 'APPROVE') {
      if (!canFinancialApprove(user)) {
        return NextResponse.json(
          { error: 'Право финансового утверждения недельных траншей имеют только Директор Быкаев Канат и Технический директор Быкаев Жанат' },
          { status: 403 }
        );
      }
      const dirSig = formatDirectorSignature((user as any).name, (user as any).title);
      const updated = await prisma.tripWeeklyTranche.update({
        where: { id: tranche.id },
        data: {
          status: 'APPROVED_BY_DIRECTOR',
          directorApprovedAt: new Date(),
          approvedById: user.id > 0 && user.id !== 999 ? user.id : null,
          approvedByName: dirSig,
        },
        include: { requester: { select: { id: true, name: true } } },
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
          `💵✅ *Недельный транш #${tranche.id} одобрен (${dirSig})!*\n\n` +
          `• *Командировка:* #${tranche.tripId} (${tranche.trip.destination})\n` +
          `• *Период:* ${tranche.weekLabel} (${tranche.daysCount} дн.)\n` +
          `• *Сумма к выплате:* *${tranche.totalAmount.toLocaleString('ru-RU')} ₸*\n` +
          (tranche.comment ? `• *Комментарий:* ${tranche.comment}\n` : '') +
          `\n👉 Подтвердите перечисление средств:`;
        const kb = {
          inline_keyboard: [[{ text: '💳 Выплатить транш', callback_data: `trip_tranche_pay_${tranche.id}` }]],
        };
        for (const ca of chiefAccs) {
          if (ca.telegramId) {
            await sendTelegramMessage(ca.telegramId, msg, { parse_mode: 'Markdown', reply_markup: kb });
          }
        }
      } catch (tgErr) {
        console.error('TG notify tranche APPROVE error:', tgErr);
      }

      await createAuditLog(user.id || null, 'APPROVE_TRIP_TRANCHE', `Утверждён недельный транш #${tranche.id} (${dirSig})`);
      const bakedUrl = await generateAndSaveTranchePdf(tranche.id).catch(() => null);
      return NextResponse.json({ ...updated, ...(bakedUrl ? { pdfUrl: bakedUrl } : {}) });
    }

    if (action === 'PAY') {
      if (!isChiefAccountantUser(user)) {
        return NextResponse.json({ error: 'Только Главный бухгалтер или Директор может подтвердить выплату транша' }, { status: 403 });
      }
      if (tranche.status === 'PAID') {
        return NextResponse.json(tranche);
      }

      const updated = await prisma.tripWeeklyTranche.update({
        where: { id: tranche.id },
        data: { status: 'PAID', paidAt: new Date() },
        include: { requester: { select: { id: true, name: true } } },
      });

      const nextDaily = (Number(tranche.trip.dailyAllowanceTotal) || 0) + (Number(tranche.dailyAllowance) || 0);
      const nextAccom = (Number(tranche.trip.accommodationCost) || 0) + (Number(tranche.accommodationCost) || 0);
      const nextTrans = (Number(tranche.trip.transportCost) || 0) + (Number(tranche.otherExpenses) || 0);
      const nextTotal = (Number(tranche.trip.totalBudget) || Number(tranche.trip.budget) || 0) + (Number(tranche.totalAmount) || 0);
      await prisma.businessTrip.update({
        where: { id: tranche.tripId },
        data: {
          dailyAllowanceTotal: nextDaily,
          accommodationCost: nextAccom,
          transportCost: nextTrans,
          totalBudget: nextTotal,
          budget: nextTotal,
          ...(tranche.accommodationCost > 0 ? { requireAccommodation: true } : {}),
        },
      });

      if (tranche.requester?.telegramId) {
        await sendTelegramMessage(
          tranche.requester.telegramId,
          `💳 *Недельный транш #${tranche.id} (${tranche.totalAmount.toLocaleString('ru-RU')} ₸) по командировке #${tranche.tripId} (${tranche.trip.destination}) выплачен!*\n• Период: ${tranche.weekLabel}`,
          { parse_mode: 'Markdown' }
        ).catch(() => {});
      }

      await createAuditLog(user.id || null, 'PAY_TRIP_TRANCHE', `Выплачен недельный транш #${tranche.id} (${tranche.totalAmount} ₸) по командировке #${tranche.tripId}`);
      const bakedUrl = await generateAndSaveTranchePdf(tranche.id).catch(() => null);
      return NextResponse.json({ ...updated, ...(bakedUrl ? { pdfUrl: bakedUrl } : {}) });
    }

    if (action === 'REJECT') {
      if (!['ADMIN', 'CHIEF_ACCOUNTANT'].includes(user.role)) {
        return NextResponse.json({ error: 'Недостаточно прав' }, { status: 403 });
      }
      const updated = await prisma.tripWeeklyTranche.update({
        where: { id: tranche.id },
        data: { status: 'REJECTED' },
        include: { requester: { select: { id: true, name: true } } },
      });
      if (tranche.requester?.telegramId) {
        await sendTelegramMessage(
          tranche.requester.telegramId,
          `❌ Недельный транш #${tranche.id} (${tranche.totalAmount.toLocaleString('ru-RU')} ₸) по командировке #${tranche.tripId} отклонён.`,
          { parse_mode: 'Markdown' }
        ).catch(() => {});
      }
      await createAuditLog(user.id || null, 'REJECT_TRIP_TRANCHE', `Отклонён недельный транш #${tranche.id}`);
      return NextResponse.json(updated);
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (error) {
    console.error('PATCH /api/trips/tranche error:', error);
    return NextResponse.json({ error: 'Failed to update weekly tranche' }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const user = await validateAuth(request);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const id = Number(searchParams.get('id'));
    if (!id || isNaN(id)) {
      return NextResponse.json({ error: 'id is required' }, { status: 400 });
    }

    const existing = await prisma.tripWeeklyTranche.findUnique({
      where: { id },
      include: { trip: { select: { id: true, employeeId: true } } },
    });
    if (!existing) {
      return NextResponse.json({ error: 'Недельный транш не найден' }, { status: 404 });
    }

    const isAuthor =
      Boolean(existing.requesterId && existing.requesterId === user.id) ||
      Boolean(existing.trip?.employeeId && existing.trip.employeeId === user.id);
    const canDelete =
      ['ADMIN', 'DIRECTOR'].includes(user.role) || (isAuthor && existing.status !== 'PAID');

    if (!canDelete) {
      return NextResponse.json(
        { error: 'Удалить недельный транш может только Администратор/Директор или автор до оплаты' },
        { status: 403 }
      );
    }

    await prisma.tripWeeklyTranche.delete({ where: { id: existing.id } });
    await deleteBlobIfUnused(existing.pdfUrl, null);
    await createAuditLog(
      user.id || null,
      'DELETE_TRIP_TRANCHE',
      `Удалён недельный транш #${existing.id} (${existing.weekLabel}) по командировке #${existing.tripId}`
    );

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/trips/tranche error:', error);
    return NextResponse.json({ error: 'Failed to delete weekly tranche' }, { status: 500 });
  }
}
