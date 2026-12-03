import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { validateAuth, createAuditLog, isChiefAccountantUser } from '@/lib/auth';
import { sendTelegramMessage } from '@/lib/telegram';
import { createOrUpdatePaymentTask, completePaymentTask } from '@/lib/supply-tasks';
import { generateAndSaveStampedInvoice } from '@/lib/stampedInvoice';
import { reconcileProjectEstimate } from '@/lib/estimateReconcile';
import { parseMoney, formatMoney } from '@/lib/formatters';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const user = await validateAuth(request);
  if (!user || !['SUPPLY', 'ADMIN', 'MANAGER'].includes(user.role)) {
    return NextResponse.json({ error: 'Недостаточно прав для добавления счета' }, { status: 403 });
  }

  try {
    const body = await request.json();
    const {
      purchaseId,
      supplierName,
      invoiceNumber,
      amount,
      fileUrl,
      itemIds,
      isFirstTimeSupplier,
      supplierEdoAddress,
      poaEmployeeId,
      poaEmployeeName,
      poaDeliveryMethod,
      plannedDeliveryDate,
      readinessType,
      comment,
    } = body;

    if (!purchaseId || !amount || Number(amount) <= 0) {
      return NextResponse.json({ error: 'Укажите заявку и положительную сумму счета' }, { status: 400 });
    }

    const purchase = await prisma.purchaseRequest.findUnique({
      where: { id: Number(purchaseId) },
      include: { project: true },
    });
    if (!purchase) {
      return NextResponse.json({ error: 'Заявка не найдена' }, { status: 404 });
    }

    const validReadiness = ['IN_STOCK', 'IN_PRODUCTION', 'ON_ORDER'].includes(readinessType) ? readinessType : 'IN_STOCK';
    const invoice = await prisma.purchaseInvoice.create({
      data: {
        purchaseId: Number(purchaseId),
        supplierName: supplierName || null,
        invoiceNumber: invoiceNumber || null,
        amount: parseMoney(amount),
        fileUrl: fileUrl || null,
        status: 'PENDING_APPROVAL',
        readinessType: validReadiness,
        comment: comment ? String(comment).trim() : null,
      },
    });

    const parentPoaUpdate: any = {};
    if (readinessType !== undefined) parentPoaUpdate.readinessType = validReadiness;
    if (isFirstTimeSupplier !== undefined) parentPoaUpdate.isFirstTimeSupplier = Boolean(isFirstTimeSupplier);
    if (supplierEdoAddress !== undefined) parentPoaUpdate.supplierEdoAddress = supplierEdoAddress ? String(supplierEdoAddress).trim() : null;
    if (poaEmployeeId !== undefined) parentPoaUpdate.poaEmployeeId = poaEmployeeId ? Number(poaEmployeeId) : null;
    if (poaEmployeeName !== undefined) parentPoaUpdate.poaEmployeeName = poaEmployeeName ? String(poaEmployeeName).trim() : null;
    if (poaDeliveryMethod !== undefined) parentPoaUpdate.poaDeliveryMethod = poaDeliveryMethod === 'EDO' ? 'EDO' : 'STANDARD';
    if (plannedDeliveryDate !== undefined) {
      parentPoaUpdate.plannedDeliveryDate = plannedDeliveryDate ? new Date(plannedDeliveryDate) : null;
      parentPoaUpdate.expectedDeliveryDate = plannedDeliveryDate ? new Date(plannedDeliveryDate) : null;
    }
    if (Object.keys(parentPoaUpdate).length > 0) {
      await prisma.purchaseRequest.update({
        where: { id: Number(purchaseId) },
        data: parentPoaUpdate,
      });
    }

    if (Array.isArray(itemIds) && itemIds.length > 0) {
      await prisma.purchaseItem.updateMany({
        where: {
          id: { in: itemIds.map((id: any) => Number(id)) },
          purchaseId: Number(purchaseId),
        },
        data: {
          sourceType: 'INVOICE',
          invoiceId: invoice.id,
          isPaid: false,
        },
      });
    }

    // Уведомляем Директора в Telegram о новом счете по заявке
    try {
      const admins = await prisma.user.findMany({
        where: { role: 'ADMIN', telegramId: { not: null } },
      });
      const msg =
        `📑 *Добавлен счет по заявке #${purchase.id}*\n\n` +
        `*Проект:* ${purchase.project?.name || 'Не указан'}\n` +
        `*Поставщик:* ${supplierName || 'Не указан'}\n` +
        `*Счет №:* ${invoiceNumber || 'б/н'}\n` +
        `*Сумма:* ${Number(amount).toLocaleString('ru-RU')} ₸\n` +
        `*Позиций в счете:* ${Array.isArray(itemIds) ? itemIds.length : 0}` +
        (comment ? `\n💬 *Комментарий:* ${String(comment).trim()}` : '');
      for (const admin of admins) {
        if (admin.telegramId) {
          await sendTelegramMessage(admin.telegramId, msg, { parse_mode: 'Markdown' });
        }
      }
    } catch (tgErr) {
      console.error('TG notify PurchaseInvoice POST error:', tgErr);
    }

    await createAuditLog(
      user.id || null,
      'CREATE_PURCHASE_INVOICE',
      `Добавлен счет #${invoice.id} (${Number(amount).toLocaleString('ru-RU')} ₸) к заявке #${purchaseId}`
    );

    const createdWithItems = await prisma.purchaseInvoice.findUnique({
      where: { id: invoice.id },
      include: { items: true },
    });
    return NextResponse.json(createdWithItems);
  } catch (error) {
    console.error('POST /api/purchases/invoices error:', error);
    return NextResponse.json({ error: 'Failed to create purchase invoice' }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const user = await validateAuth(request);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await request.json();
    const { invoiceId, action, pinCode } = body;

    if (!invoiceId || !action) {
      return NextResponse.json({ error: 'invoiceId and action are required' }, { status: 400 });
    }

    const invoice = await prisma.purchaseInvoice.findUnique({
      where: { id: Number(invoiceId) },
      include: {
        purchase: { include: { project: true, supplyUser: true } },
        items: true,
      },
    });
    if (!invoice) {
      return NextResponse.json({ error: 'Счет не найден' }, { status: 404 });
    }

    if (action === 'APPROVE') {
      if (user.role !== 'ADMIN') {
        return NextResponse.json({ error: 'Только Директор может утверждать счет к оплате' }, { status: 403 });
      }
      if (invoice.amount >= 500000) {
        const dbUser = await prisma.user.findUnique({ where: { id: user.id } });
        if (dbUser && dbUser.pinCode && pinCode !== dbUser.pinCode) {
          return NextResponse.json(
            { error: 'Неверный персональный ПИН-код для суммы >= 500 000 ₸' },
            { status: 403 }
          );
        }
      }

      const updated = await prisma.purchaseInvoice.update({
        where: { id: invoice.id },
        data: { status: 'APPROVED_FOR_PAYMENT' },
        include: { items: true },
      });
      await generateAndSaveStampedInvoice(updated.id, 'subinvoice').catch(() => null);

      await createOrUpdatePaymentTask(invoice.purchaseId);

      try {
        const chiefAccountants = await prisma.user.findMany({
          where: {
            OR: [
              { role: 'CHIEF_ACCOUNTANT' },
              { role: 'ACCOUNTANT', title: { contains: 'главн', mode: 'insensitive' } },
            ],
            telegramId: { not: null },
          },
        });
        const msg =
          `💳 *Счет #${invoice.id} по заявке #${invoice.purchaseId} утвержден к оплате*\n\n` +
          `*Поставщик:* ${invoice.supplierName || 'Не указан'}\n` +
          `*Сумма:* ${invoice.amount.toLocaleString('ru-RU')} ₸` +
          (invoice.comment ? `\n💬 *Комментарий:* ${invoice.comment}` : '');
        for (const ca of chiefAccountants) {
          if (ca.telegramId) {
            await sendTelegramMessage(ca.telegramId, msg, { parse_mode: 'Markdown' });
          }
        }
      } catch (tgErr) {
        console.error('TG notify PurchaseInvoice APPROVE error:', tgErr);
      }

      await createAuditLog(user.id || null, 'APPROVE_PURCHASE_INVOICE', `Утвержден счет #${invoice.id} по заявке #${invoice.purchaseId}`);
      return NextResponse.json(updated);
    }

    if (action === 'PAY') {
      if (!isChiefAccountantUser(user)) {
        return NextResponse.json(
          { error: 'Только Главный бухгалтер или Директор может подтверждать оплату счета' },
          { status: 403 }
        );
      }

      const updated = await prisma.purchaseInvoice.update({
        where: { id: invoice.id },
        data: { status: 'PAID', paidAt: new Date() },
        include: { items: true },
      });
      await generateAndSaveStampedInvoice(updated.id, 'subinvoice').catch(() => null);

      await prisma.purchaseItem.updateMany({
        where: { invoiceId: invoice.id },
        data: { isPaid: true },
      });

      const pendingInvoicesCount = await prisma.purchaseInvoice.count({
        where: {
          purchaseId: invoice.purchaseId,
          status: { in: ['APPROVED_FOR_PAYMENT', 'PENDING_PAYMENT_APPROVAL'] },
        },
      });
      if (pendingInvoicesCount === 0) {
        await completePaymentTask(invoice.purchaseId);
      }

      await reconcileProjectEstimate(invoice.purchase.projectId);

      await createAuditLog(user.id || null, 'PAY_PURCHASE_INVOICE', `Оплачен счет #${invoice.id} по заявке #${invoice.purchaseId}`);
      return NextResponse.json(updated);
    }

    if (action === 'UPDATE_COMMENT') {
      if (!['MANAGER', 'SUPPLY', 'ADMIN', 'ACCOUNTANT', 'CHIEF_ACCOUNTANT'].includes(user.role)) {
        return NextResponse.json({ error: 'Недостаточно прав для редактирования комментария к счету' }, { status: 403 });
      }
      const nextComment = body.comment ? String(body.comment).trim() : null;
      const updated = await prisma.purchaseInvoice.update({
        where: { id: invoice.id },
        data: { comment: nextComment },
        include: { items: true },
      });
      await createAuditLog(user.id || null, 'UPDATE_INVOICE_COMMENT', `Обновлен комментарий к счету #${invoice.id} по заявке #${invoice.purchaseId}`);
      return NextResponse.json(updated);
    }

    if (action === 'REJECT') {
      if (user.role !== 'ADMIN') {
        return NextResponse.json({ error: 'Только Директор может отклонять счет' }, { status: 403 });
      }
      const updated = await prisma.purchaseInvoice.update({
        where: { id: invoice.id },
        data: { status: 'REJECTED' },
        include: { items: true },
      });
      await prisma.purchaseItem.updateMany({
        where: { invoiceId: invoice.id },
        data: { sourceType: 'PENDING', invoiceId: null, isPaid: false },
      });
      await createAuditLog(user.id || null, 'REJECT_PURCHASE_INVOICE', `Отклонен счет #${invoice.id} по заявке #${invoice.purchaseId}`);
      return NextResponse.json(updated);
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (error) {
    console.error('PATCH /api/purchases/invoices error:', error);
    return NextResponse.json({ error: 'Failed to update purchase invoice' }, { status: 500 });
  }
}
