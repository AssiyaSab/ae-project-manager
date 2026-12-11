import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { validateAuth, createAuditLog, isChiefAccountantUser, canAccessConfidentialWorks } from '@/lib/auth';
import { sendTelegramMessage } from '@/lib/telegram';
import { createOrUpdatePaymentTask, completePaymentTask } from '@/lib/supply-tasks';
import { generateAndSaveStampedInvoice } from '@/lib/stampedInvoice';
import { sendWebPushByRoles } from '@/lib/webPush';
import { reconcileProjectEstimate } from '@/lib/estimateReconcile';
import { parseMoney, formatMoney } from '@/lib/formatters';
import { isForbiddenOfficeFile, FORBIDDEN_OFFICE_INVOICE_ERROR } from '@/lib/officeToPdf';
import { deleteBlobIfUnused, deleteBlobsIfUnused } from '@/lib/blobCleanup';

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
    if (isForbiddenOfficeFile(fileUrl)) {
      return NextResponse.json({ error: FORBIDDEN_OFFICE_INVOICE_ERROR }, { status: 400 });
    }

    const purchase = await prisma.purchaseRequest.findUnique({
      where: { id: Number(purchaseId) },
      include: { project: true },
    });
    if (!purchase) {
      return NextResponse.json({ error: 'Заявка не найдена' }, { status: 404 });
    }
    if (purchase.isConfidential && !canAccessConfidentialWorks(user)) {
      return NextResponse.json({ error: 'Доступ запрещён' }, { status: 403 });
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
    if (invoice.purchase?.isConfidential && !canAccessConfidentialWorks(user)) {
      return NextResponse.json({ error: 'Доступ запрещён' }, { status: 403 });
    }

    if (action === 'APPROVE') {
      const login = String((user as any).login || '').toLowerCase().trim();
      const name = String((user as any).name || '').toLowerCase().trim();
      const isAsiya = login === 'as.bykayeva' || user.id === 17 || name.includes('асия');
      if (user.role !== 'ADMIN' || isAsiya) {
        return NextResponse.json({ error: 'Только Директор (Быкаев Канат или Быкаев Жанат) может утверждать счет к оплате' }, { status: 403 });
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

    if (action === 'REPLACE') {
      if (!['SUPPLY', 'ADMIN'].includes(user.role)) {
        return NextResponse.json({ error: 'Только Снабженец или Директор может заменить счет' }, { status: 403 });
      }
      const paidStatuses = ['PAID', 'PAID_AND_ORDERED', 'IN_TRANSIT', 'PARTIALLY_DELIVERED', 'DELIVERED', 'AWAITING_ACT', 'COMPLETED'];
      if (invoice.status === 'PAID' || paidStatuses.includes(invoice.purchase.status)) {
        return NextResponse.json({ error: 'Нельзя заменить уже оплаченный счёт' }, { status: 400 });
      }

      const now = new Date();
      const dd = String(now.getDate()).padStart(2, '0');
      const mm = String(now.getMonth() + 1).padStart(2, '0');
      const yyyy = now.getFullYear();
      const hh = String(now.getHours()).padStart(2, '0');
      const min = String(now.getMinutes()).padStart(2, '0');
      const actorName = (user as any).name || user.role;
      const auditNote = `🔄 Счёт заменён (${actorName} — ${dd}.${mm}.${yyyy} ${hh}:${min})`;

      const nextAmount = body.amount !== undefined && body.amount !== '' ? parseMoney(body.amount) : invoice.amount;
      if (isForbiddenOfficeFile(body.fileUrl)) {
        return NextResponse.json({ error: FORBIDDEN_OFFICE_INVOICE_ERROR }, { status: 400 });
      }
      const nextFileUrl = body.fileUrl ? String(body.fileUrl).trim() : invoice.fileUrl;
      const nextSupplier = body.supplierName !== undefined ? (String(body.supplierName).trim() || null) : invoice.supplierName;
      const nextNumber = body.invoiceNumber !== undefined ? (String(body.invoiceNumber).trim() || null) : invoice.invoiceNumber;
      const baseComment = body.comment !== undefined ? String(body.comment).trim() : (invoice.comment || '');
      const nextComment = [baseComment, auditNote].filter(Boolean).join('\n');

      const wasApproved = invoice.status === 'APPROVED_FOR_PAYMENT' || invoice.purchase.status === 'APPROVED_FOR_PAYMENT';

      const updated = await prisma.purchaseInvoice.update({
        where: { id: invoice.id },
        data: {
          fileUrl: nextFileUrl,
          amount: nextAmount,
          supplierName: nextSupplier,
          invoiceNumber: nextNumber,
          comment: nextComment,
          stampedFileUrl: null,
          status: 'PENDING_APPROVAL',
        },
        include: { items: true },
      });

      if (wasApproved) {
        await prisma.purchaseRequest.update({
          where: { id: invoice.purchaseId },
          data: {
            status: 'PENDING_PAYMENT_APPROVAL',
            approvedById: null,
            approvedByName: null,
            approvedAt: null,
            stampedFileUrl: null,
            invoiceComment: [invoice.purchase.invoiceComment, auditNote].filter(Boolean).join('\n'),
          },
        });

        try {
          const admins = await prisma.user.findMany({ where: { role: 'ADMIN', telegramId: { not: null } } });
          const msg =
            `🔄 *В заявке №${invoice.purchaseId} снабженец заменил счёт — требуется повторное утверждение*\n\n` +
            `• *Позиция:* ${invoice.purchase.title}\n` +
            `• *Поставщик:* ${nextSupplier || 'Не указан'}\n` +
            `• *Сумма:* ${formatMoney(nextAmount)}\n` +
            `• *Кто заменил:* ${actorName}`;
          const kb = {
            inline_keyboard: [[
              { text: '✅ Утвердить счет к оплате', callback_data: `pur_approve_inv_${invoice.purchaseId}` },
              { text: '❌ Отклонить', callback_data: `pur_reject_${invoice.purchaseId}` },
            ]],
          };
          for (const a of admins) {
            if (a.telegramId) await sendTelegramMessage(a.telegramId, msg, { parse_mode: 'Markdown', reply_markup: kb }).catch(() => {});
          }
          await sendWebPushByRoles(['ADMIN'], {
            title: `🔄 Заменён счёт в заявке №${invoice.purchaseId}`,
            body: `${invoice.purchase.title} (${formatMoney(nextAmount)}) — требуется повторное утверждение`,
            url: '/?tab=purchases',
          });
        } catch (tgErr) {
          console.error('TG notify REPLACE invoice error:', tgErr);
        }
      }

      await createAuditLog(user.id || null, 'REPLACE_PURCHASE_INVOICE', `Заменен счет #${invoice.id} по заявке #${invoice.purchaseId} (${actorName})`);
      await Promise.allSettled([
        deleteBlobIfUnused(invoice.fileUrl, nextFileUrl),
        deleteBlobIfUnused(invoice.stampedFileUrl, null),
      ]);
      return NextResponse.json(updated);
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (error) {
    console.error('PATCH /api/purchases/invoices error:', error);
    return NextResponse.json({ error: 'Failed to update purchase invoice' }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const user = await validateAuth(request);
  if (!user || !['SUPPLY', 'ADMIN'].includes(user.role)) {
    return NextResponse.json({ error: 'Только Снабженец или Директор может удалить счет' }, { status: 403 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const invoiceId = Number(searchParams.get('invoiceId'));
    if (!invoiceId) {
      return NextResponse.json({ error: 'invoiceId is required' }, { status: 400 });
    }

    const invoice = await prisma.purchaseInvoice.findUnique({
      where: { id: invoiceId },
      include: { purchase: true },
    });
    if (!invoice) {
      return NextResponse.json({ error: 'Счет не найден' }, { status: 404 });
    }
    if (invoice.purchase?.isConfidential && !canAccessConfidentialWorks(user)) {
      return NextResponse.json({ error: 'Доступ запрещён' }, { status: 403 });
    }

    const paidStatuses = ['PAID', 'PAID_AND_ORDERED', 'IN_TRANSIT', 'PARTIALLY_DELIVERED', 'DELIVERED', 'AWAITING_ACT', 'COMPLETED'];
    if (invoice.status === 'PAID' || paidStatuses.includes(invoice.purchase.status)) {
      return NextResponse.json({ error: 'Нельзя удалить уже оплаченный счёт' }, { status: 400 });
    }

    await prisma.purchaseItem.updateMany({
      where: { invoiceId: invoice.id },
      data: { sourceType: 'PENDING', invoiceId: null, isPaid: false },
    });
    await prisma.purchaseInvoice.delete({ where: { id: invoice.id } });
    await deleteBlobsIfUnused([invoice.fileUrl, invoice.stampedFileUrl]);

    const remainingCount = await prisma.purchaseInvoice.count({ where: { purchaseId: invoice.purchaseId } });
    if (remainingCount === 0 && !invoice.purchase.invoiceFileUrl) {
      await prisma.purchaseRequest.update({
        where: { id: invoice.purchaseId },
        data: {
          status: 'IN_SUPPLY',
          approvedById: null,
          approvedByName: null,
          approvedAt: null,
          stampedFileUrl: null,
        },
      });
    }

    await createAuditLog(user.id || null, 'DELETE_PURCHASE_INVOICE', `Удален счет #${invoice.id} по заявке #${invoice.purchaseId}`);
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('DELETE /api/purchases/invoices error:', error);
    return NextResponse.json({ error: 'Failed to delete purchase invoice' }, { status: 500 });
  }
}
