import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';

export const dynamic = 'force-dynamic';

import { validateAuth, createAuditLog, isChiefAccountantUser } from '@/lib/auth';
import { sendTelegramMessage } from '@/lib/telegram';
import { createOrUpdateSupplyTask, completeSupplyTask, cancelSupplyTask, createOrUpdatePaymentTask, completePaymentTask } from '@/lib/supply-tasks';
import { reconcileProjectEstimate } from '@/lib/estimateReconcile';

export async function GET(request: Request) {
  const user = await validateAuth(request);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const isManagement = ['ADMIN', 'MANAGER', 'CHIEF_ACCOUNTANT', 'ACCOUNTANT', 'SUPPLY', 'WAREHOUSE'].includes(user.role);
    
    const purchases = await prisma.purchaseRequest.findMany({
      where: isManagement ? undefined : { requesterId: user.id },
      include: {
        project: true,
        requester: true,
        supplyUser: true,
        receivedByUser: true,
        items: {
          include: { invoice: true },
          orderBy: { id: 'asc' }
        },
        invoices: {
          include: { items: true },
          orderBy: { createdAt: 'asc' }
        },
        waybills: {
          orderBy: { receivedAt: 'desc' }
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    return NextResponse.json(purchases);
  } catch (error) {
    console.error('GET /api/purchases error:', error);
    return NextResponse.json({ error: 'Failed to fetch purchases' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await validateAuth(request);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const body = await request.json();
    let {
      type,
      discipline,
      title,
      amount,
      projectId,
      fileUrl,
      requesterId,
      items,
      invoiceFileUrl,
      supplierName,
      invoiceNumber,
      directToDirector,
      isFirstTimeSupplier,
      supplierEdoAddress,
      poaEmployeeId,
      poaEmployeeName,
      poaDeliveryMethod,
      isService,
      readinessType,
      expectedDeliveryDate,
    } = body;
    
    const isManagement = ['ADMIN', 'MANAGER', 'CHIEF_ACCOUNTANT', 'ACCOUNTANT', 'SUPPLY'].includes(user.role);
    if (!isManagement) {
      requesterId = user.id;
    }

    if (!title || !projectId) {
      return NextResponse.json({ error: 'Missing required fields: title, projectId' }, { status: 400 });
    }

    const requestType = type === 'EXPENSE' ? 'EXPENSE' : 'INVOICE';
    const requestDiscipline = ['KIP', 'ELECTRO', 'GENERAL'].includes(discipline) ? discipline : 'GENERAL';
    const numAmount = amount ? Number(amount) : 0;
    
    // Начальный статус:
    // 1) Руководитель прикрепил счет сразу -> PENDING_PAYMENT_APPROVAL (напрямую Директору)
    // 2) Обычная заявка на ТМЦ -> NEW (для взятия в работу снабжением)
    // 3) Срочный подотчет -> PENDING_EXPENSE
    const isDirectInvoiceToDirector =
      requestType === 'INVOICE' &&
      ['MANAGER', 'SUPPLY'].includes(user.role) &&
      Boolean(directToDirector || invoiceFileUrl);
    const isDeptHead =
      user.role === 'MANAGER' &&
      ['KIPIA', 'ELECTRIC'].includes((user as any).department || '');
    const isDirectToSupply =
      requestType === 'INVOICE' &&
      !isDirectInvoiceToDirector &&
      (isDeptHead || user.role === 'SUPPLY');
    const initialStatus =
      requestType === 'EXPENSE'
        ? 'PENDING_EXPENSE'
        : isDirectInvoiceToDirector
          ? 'PENDING_PAYMENT_APPROVAL'
          : isDirectToSupply
            ? 'IN_SUPPLY'
            : 'NEW';

    // Привязка автора заявки к текущему верифицированному пользователю из сессии
    let finalRequesterId: number | null =
      user.id && user.id > 0 && user.id !== 999
        ? user.id
        : (requesterId && Number(requesterId) > 0 && Number(requesterId) !== 999 ? Number(requesterId) : null);
    if (isManagement && requesterId && Number(requesterId) > 0 && Number(requesterId) !== 999) {
      finalRequesterId = Number(requesterId);
    }
    if (finalRequesterId) {
      const userExists = await prisma.user.findUnique({ where: { id: finalRequesterId }, select: { id: true } });
      if (!userExists) finalRequesterId = null;
    }

    const purchase = await prisma.purchaseRequest.create({
      data: {
        type: requestType,
        discipline: requestDiscipline,
        title,
        amount: numAmount,
        projectId: Number(projectId),
        fileUrl: fileUrl || null,
        invoiceFileUrl: invoiceFileUrl || null,
        supplierName: supplierName || null,
        isFirstTimeSupplier: Boolean(isFirstTimeSupplier),
        supplierEdoAddress: isService ? null : (supplierEdoAddress ? String(supplierEdoAddress).trim() : null),
        poaEmployeeId: isService ? null : (poaEmployeeId ? Number(poaEmployeeId) : null),
        poaEmployeeName: isService ? null : (poaEmployeeName ? String(poaEmployeeName).trim() : null),
        poaDeliveryMethod: poaDeliveryMethod === 'EDO' ? 'EDO' : 'STANDARD',
        isService: Boolean(isService),
        readinessType: ['IN_STOCK', 'IN_PRODUCTION', 'ON_ORDER'].includes(readinessType) ? readinessType : 'IN_STOCK',
        expectedDeliveryDate: expectedDeliveryDate ? new Date(expectedDeliveryDate) : null,
        isDirectByManager: user.role === 'MANAGER' && isDirectInvoiceToDirector,
        supplyUserId: user.role === 'SUPPLY' && user.id > 0 && user.id !== 999 ? user.id : null,
        invoiceNumber: invoiceNumber || null,
        status: initialStatus,
        ...((isDirectToSupply || (user.role === 'SUPPLY' && isDirectInvoiceToDirector)) ? { inWorkAt: new Date() } : {}),
        requesterId: finalRequesterId,
        items: Array.isArray(items) && items.length > 0 ? {
          create: items.map((it: any) => ({
            name: String(it.name || '').trim(),
            quantity: Number(it.quantity) || 1,
            unit: String(it.unit || 'шт').trim(),
            price: Number(it.price) || 0,
            total: Number(it.total) || ((Number(it.quantity) || 1) * (Number(it.price) || 0)),
          }))
        } : undefined
      },
      include: {
        project: true,
        requester: true,
        supplyUser: true,
        items: { include: { invoice: true } },
        invoices: { include: { items: true } },
        waybills: true,
      }
    });

    // Telegram уведомление
    try {
      if (isDirectInvoiceToDirector) {
        const directors = await prisma.user.findMany({
          where: { role: 'ADMIN', telegramId: { not: null } }
        });
        const sourceRoleLabel = user.role === 'SUPPLY' ? 'Снабжения' : 'Руководителя';
        const msg = `📑 *Счет от ${sourceRoleLabel} сразу на утверждение #${purchase.id}*\n\n` +
          `*Проект:* ${purchase.project?.name || 'Не указан'}\n` +
          `*ТМЦ:* ${purchase.title}\n` +
          (numAmount > 0 ? `*Сумма:* ${numAmount.toLocaleString('ru-RU')} ₸\n` : '') +
          `*Инициатор:* ${purchase.requester?.name || (user as any).name || 'Руководитель'}\n\n` +
          `👉 Подтвердите оплату счета для передачи в бухгалтерию:`;
        const keyboard = {
          inline_keyboard: [[
            { text: '💳 Утвердить счет к оплате', callback_data: `pur_approve_inv_${purchase.id}` },
            { text: '❌ Отклонить', callback_data: `pur_reject_${purchase.id}` }
          ]]
        };
        for (const d of directors) {
          if (d.telegramId) await sendTelegramMessage(d.telegramId, msg, { parse_mode: 'Markdown', reply_markup: keyboard });
        }
      } else if (isDirectToSupply) {
        await createOrUpdateSupplyTask(purchase.id);

        const supplyUsers = await prisma.user.findMany({
          where: { role: 'SUPPLY', telegramId: { not: null } }
        });
        const deptLabel = (user as any).department === 'KIPIA' ? 'КИПиА' : 'Электрика';
        const authorName = purchase.requester?.name || (user as any).name || 'Руководитель';
        const msg = `📥 *Поступила заявка №${purchase.id} от руководителя (${deptLabel}: ${authorName}) — сразу в работу на подбор счетов*\n\n` +
          `*Проект:* ${purchase.project?.name || 'Не указан'}\n` +
          `*Потребность:* ${purchase.title}\n\n` +
          `👉 Запросите счет у поставщика и прикрепите его:`;

        const keyboard = {
          inline_keyboard: [
            [
              { text: '📎 Прикрепить счет поставщика', callback_data: `attach_invoice_${purchase.id}` }
            ]
          ]
        };

        for (const sUser of supplyUsers) {
          if (sUser.telegramId) {
            await sendTelegramMessage(sUser.telegramId, msg, { parse_mode: 'Markdown', reply_markup: keyboard });
          }
        }
      } else {
        const admins = await prisma.user.findMany({
          where: { role: { in: ['ADMIN', 'MANAGER'] }, telegramId: { not: null } }
        });
        
        const typeLabel = requestType === 'EXPENSE' ? '🧾 Срочный подотчет / чек' : '🏢 Заявка на закупку (Счет на ТОО)';
        const disciplineLabel = requestDiscipline === 'KIP' ? '🎛️ КИПиА' : requestDiscipline === 'ELECTRO' ? '⚡ Электрика' : '📦 Общее';
        let itemsListStr = '';
        if (purchase.items && purchase.items.length > 0) {
          itemsListStr = `*Позиции (${purchase.items.length}):*\n` +
            purchase.items.slice(0, 5).map((it, idx) => `• ${it.name} — ${it.quantity} ${it.unit}`).join('\n') +
            (purchase.items.length > 5 ? `\n_...и еще ${purchase.items.length - 5} поз._\n\n` : '\n\n');
        }

        const message = `🛒 *Новая заявка в снабжение*\n\n` +
          `*Тип:* ${typeLabel}\n` +
          `*Направление:* ${disciplineLabel}\n` +
          `*Наименование:* ${purchase.title}\n` +
          (numAmount > 0 ? `*Ориентировочная сумма:* ${numAmount.toLocaleString('ru-RU')} ₸\n` : '') +
          `*Проект:* ${purchase.project?.name || 'Не указан'}\n` +
          `*Инициатор:* ${purchase.requester?.name || (user as any).name || 'Сотрудник'}\n\n` +
          itemsListStr +
          `⏳ Требуется первичное согласование потребности Директором/Руководителем.`;

        const initialKeyboard = {
          inline_keyboard: [
            [
              { text: '✅ Разрешить в снабжение', callback_data: `pur_approve_need_${purchase.id}` },
              { text: '❌ Отклонить', callback_data: `pur_reject_${purchase.id}` }
            ]
          ]
        };

        for (const admin of admins) {
          if (admin.telegramId) {
            await sendTelegramMessage(admin.telegramId, message, { parse_mode: 'Markdown', reply_markup: initialKeyboard });
          }
        }
      }
    } catch (tgError) {
      console.error('Error sending TG notification for purchase:', tgError);
    }

    await createAuditLog(user.id || null, 'CREATE_PURCHASE', `Создана заявка [${requestType}]: ${purchase.title}`);

    return NextResponse.json(purchase);
  } catch (error) {
    console.error('POST /api/purchases error:', error);
    return NextResponse.json({ error: 'Failed to create purchase request' }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const user = await validateAuth(request);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const body = await request.json();
    const { 
      id, 
      status, 
      discipline,
      title, 
      amount, 
      projectId, 
      fileUrl,
      supplierName,
      invoiceNumber,
      invoiceDate,
      plannedDeliveryDate,
      supplyComment,
      invoiceFileUrl,
      paymentReceiptUrl,
      poaNumber,
      poaDate,
      poaFileUrl,
      poaIssuedTo,
      poaIsEdo,
      deliveryNoteUrl,
      isFirstTimeSupplier,
      supplierEdoAddress,
      poaEmployeeId,
      poaEmployeeName,
      poaDeliveryMethod,
      isService,
      readinessType,
      expectedDeliveryDate,
      action,
      itemId,
      waybillNumber,
      receivedItems,
      items,
      actFileUrl,
      actNumber,
      actIsEdo,
    } = body;
    
    if (!id) {
      return NextResponse.json({ error: 'id is required' }, { status: 400 });
    }

    if (action === 'ACCEPT_SERVICE_ACT') {
      const purchaseIdNum = Number(id);
      const targetPurchase = await prisma.purchaseRequest.findUnique({
        where: { id: purchaseIdNum },
        include: { project: true, requester: true },
      });
      if (!targetPurchase) {
        return NextResponse.json({ error: 'Заявка не найдена' }, { status: 404 });
      }
      const isRequester = Boolean(targetPurchase.requesterId && user.id === targetPurchase.requesterId);
      if (!isRequester && user.role !== 'ADMIN') {
        return NextResponse.json(
          { error: 'Приемку услуги по АВР может подтвердить только автор заявки или Директор' },
          { status: 403 }
        );
      }
      const hasFile = Boolean(actFileUrl && String(actFileUrl).trim());
      const isEdo = Boolean(actIsEdo);
      if (!hasFile && !isEdo) {
        return NextResponse.json(
          { error: 'Прикрепите скан/фото АВР или отметьте «АВР подписан по ЭДО»' },
          { status: 400 }
        );
      }

      const now = new Date();
      const updated = await prisma.purchaseRequest.update({
        where: { id: purchaseIdNum },
        data: {
          status: 'COMPLETED',
          actFileUrl: hasFile ? String(actFileUrl).trim() : targetPurchase.actFileUrl,
          actNumber: actNumber ? String(actNumber).trim() : null,
          actIsEdo: isEdo,
          actAcceptedAt: now,
          deliveredAt: now,
        },
        include: {
          project: true,
          requester: true,
          supplyUser: true,
          items: { include: { invoice: true } },
          invoices: { include: { items: true } },
          waybills: true,
        },
      });

      await completeSupplyTask(updated.id);

      try {
        const recipients = await prisma.user.findMany({
          where: {
            role: { in: ['ACCOUNTANT', 'CHIEF_ACCOUNTANT', 'SUPPLY', 'ADMIN'] },
            telegramId: { not: null },
          },
        });
        const actInfo = isEdo
          ? '📡 Подписан по ЭДО'
          : (updated.actFileUrl ? `📎 [Открыть АВР](${updated.actFileUrl})` : 'Скан прикреплен');
        const msg =
          `✅ *Услуга по заявке #${updated.id} принята по АВР!*\n\n` +
          `*Проект:* ${updated.project?.name || 'Без проекта'}\n` +
          `*Услуга:* ${updated.title}\n` +
          `*Заявитель:* ${updated.requester?.name || 'Сотрудник'}\n` +
          (updated.actNumber ? `*Номер/дата АВР:* ${updated.actNumber}\n` : '') +
          `*Документ:* ${actInfo}`;
        for (const r of recipients) {
          if (r.telegramId) {
            await sendTelegramMessage(r.telegramId, msg, { parse_mode: 'Markdown' });
          }
        }
      } catch (tgErr) {
        console.error('TG notify ACCEPT_SERVICE_ACT error:', tgErr);
      }

      await createAuditLog(
        user.id || null,
        'ACCEPT_SERVICE_ACT',
        `Услуга #${updated.id} принята по АВР${updated.actNumber ? ` (${updated.actNumber})` : ''}${isEdo ? ' [ЭДО]' : ''}`
      );
      return NextResponse.json(updated);
    }

    if (action === 'RECEIVE_DELIVERY') {
      const purchaseIdNum = Number(id);
      const targetPurchase = await prisma.purchaseRequest.findUnique({
        where: { id: purchaseIdNum },
        include: { items: true, project: true, requester: true },
      });
      if (!targetPurchase) {
        return NextResponse.json({ error: 'Заявка не найдена' }, { status: 404 });
      }
      const isPoaAssignee = Boolean(targetPurchase.poaEmployeeId && user.id === targetPurchase.poaEmployeeId);
      if (!['WAREHOUSE', 'SUPPLY', 'ADMIN'].includes(user.role) && !isPoaAssignee) {
        return NextResponse.json({ error: 'Недостаточно прав для приемки поставки на склад' }, { status: 403 });
      }

      if (fileUrl) {
        await prisma.purchaseWaybill.create({
          data: {
            purchaseId: purchaseIdNum,
            waybillNumber: waybillNumber ? String(waybillNumber).trim() : null,
            fileUrl: String(fileUrl),
            receivedBy: (user as any).name || (user as any).login || 'Кладовщик',
          },
        });
      }

      if (Array.isArray(receivedItems)) {
        for (const ri of receivedItems) {
          const qty = Number(ri.qtyReceived) || 0;
          if (ri.itemId && qty > 0) {
            await prisma.purchaseItem.update({
              where: { id: Number(ri.itemId) },
              data: { deliveredQty: { increment: qty } },
            });
          }
        }
      }

      const refreshedItems = await prisma.purchaseItem.findMany({
        where: { purchaseId: purchaseIdNum },
      });
      const hasRemaining =
        refreshedItems.length > 0 &&
        refreshedItems.some((it) => (Number(it.deliveredQty) || 0) < (Number(it.quantity) || 0));

      const nextStatus = hasRemaining ? 'PARTIALLY_DELIVERED' : 'DELIVERED';
      const updated = await prisma.purchaseRequest.update({
        where: { id: purchaseIdNum },
        data: {
          status: nextStatus,
          ...(fileUrl ? { deliveryNoteUrl: String(fileUrl) } : {}),
          ...(!hasRemaining
            ? {
                deliveredAt: new Date(),
                receivedByUserId: user.id && user.id > 0 && user.id !== 999 ? user.id : null,
              }
            : {}),
        },
        include: {
          project: true,
          requester: true,
          supplyUser: true,
          receivedByUser: true,
          items: { include: { invoice: true }, orderBy: { id: 'asc' } },
          invoices: { include: { items: true }, orderBy: { createdAt: 'asc' } },
          waybills: { orderBy: { receivedAt: 'desc' } },
        },
      });

      if (!hasRemaining) {
        await completeSupplyTask(updated.id);
        await reconcileProjectEstimate(updated.projectId);
        if (updated.requester?.telegramId) {
          await sendTelegramMessage(
            updated.requester.telegramId,
            `🎉 *Материалы полностью приняты на склад!*\n\n*Проект:* ${updated.project?.name || ''}\n*Заявка:* ${updated.title}`,
            { parse_mode: 'Markdown' }
          ).catch(() => {});
        }
      }

      await createAuditLog(
        user.id || null,
        'RECEIVE_PURCHASE_DELIVERY',
        `Приемка на склад по заявке #${purchaseIdNum} (${nextStatus})`
      );
      return NextResponse.json(updated);
    }

    if (action === 'MARK_ITEM_FROM_STOCK' && itemId) {
      if (!['SUPPLY', 'WAREHOUSE', 'ADMIN', 'MANAGER'].includes(user.role)) {
        return NextResponse.json({ error: 'Недостаточно прав для списания со склада' }, { status: 403 });
      }
      const updatedItem = await prisma.purchaseItem.update({
        where: { id: Number(itemId) },
        data: {
          sourceType: 'FROM_STOCK',
          invoiceId: null,
          isPaid: false,
        },
        include: { purchase: { select: { projectId: true } } },
      });
      if (updatedItem.purchase?.projectId) {
        await reconcileProjectEstimate(updatedItem.purchase.projectId);
      }
      await createAuditLog(user.id || null, 'PURCHASE_ITEM_STOCK', `Позиция #${itemId} заявки #${id} закрыта со склада`);
      return NextResponse.json(updatedItem);
    }

    const currentPurchase = await prisma.purchaseRequest.findUnique({
      where: { id: Number(id) },
      include: { project: true, requester: true, supplyUser: true }
    });

    if (!currentPurchase) {
      return NextResponse.json({ error: 'Purchase not found' }, { status: 404 });
    }

    // Security check: Personal PIN code required for invoices >= 500 000 KZT
    if (status === 'APPROVED_FOR_PAYMENT' && (currentPurchase.amount >= 500000 || (amount && Number(amount) >= 500000))) {
      const dbUser = await prisma.user.findUnique({ where: { id: user.id } });
      if (dbUser && dbUser.pinCode) {
        if (!body.pinCode || body.pinCode !== dbUser.pinCode) {
          return NextResponse.json({ error: 'Неверный персональный ПИН-код для подтверждения крупного платежа (> 500 000 ₸)' }, { status: 403 });
        }
      }
    }

    // Security check: Strict role enforcement per lifecycle stage
    if (status && status !== currentPurchase.status) {
      if ((status === 'IN_SUPPLY' || status === 'IN_PROCUREMENT') && ['NEW', 'PENDING_APPROVAL', 'PENDING'].includes(currentPurchase.status)) {
        if (!['SUPPLY', 'ADMIN'].includes(user.role)) {
          return NextResponse.json({ error: 'Только Снабженец или Директор может взять заявку в работу' }, { status: 403 });
        }
      }
      if (status === 'PENDING_PAYMENT_APPROVAL' && !['SUPPLY', 'ADMIN'].includes(user.role)) {
        return NextResponse.json({ error: 'Только Снабженец или Директор может передавать счет на утверждение' }, { status: 403 });
      }
      if (status === 'APPROVED_FOR_PAYMENT' && user.role !== 'ADMIN') {
        return NextResponse.json({ error: 'Только Директор имеет право утверждать счета к оплате' }, { status: 403 });
      }
      if (status === 'REJECTED' && currentPurchase.status === 'PENDING_PAYMENT_APPROVAL' && user.role !== 'ADMIN') {
        return NextResponse.json({ error: 'Только Директор имеет право отклонять счет на утверждении' }, { status: 403 });
      }
      if ((status === 'PAID_AND_ORDERED' || status === 'PAID' || status === 'PAID_EXPENSE') && !isChiefAccountantUser(user)) {
        return NextResponse.json({ error: 'Только Главный бухгалтер или Директор имеет право подтверждать оплату счетов' }, { status: 403 });
      }
      if (status === 'POA_ISSUED' || poaNumber !== undefined || poaFileUrl !== undefined || poaIssuedTo !== undefined || poaDate !== undefined || poaIsEdo !== undefined) {
        if (!['ACCOUNTANT', 'CHIEF_ACCOUNTANT'].includes(user.role)) {
          return NextResponse.json({ error: 'Доступно только для бухгалтерии' }, { status: 403 });
        }
        if (currentPurchase.requesterId && user.id === currentPurchase.requesterId) {
          return NextResponse.json({ error: 'Автор заявки не может самостоятельно оформлять доверенность' }, { status: 403 });
        }
      }
      if (status === 'IN_TRANSIT') {
        if (currentPurchase.isDirectByManager) {
          if (!['MANAGER', 'ADMIN', 'SUPPLY'].includes(user.role)) {
            return NextResponse.json({ error: 'Для прямой заявки Руководителя статус «В пути» подтверждает Руководитель или Директор' }, { status: 403 });
          }
        } else if (!['SUPPLY', 'ADMIN'].includes(user.role)) {
          return NextResponse.json({ error: 'Только Снабженец или Директор может переводить в статус «В пути»' }, { status: 403 });
        }
      }
      if (status === 'DELIVERED') {
        const isPoaAssignee = Boolean(currentPurchase.poaEmployeeId && user.id === currentPurchase.poaEmployeeId);
        if (!['WAREHOUSE', 'SUPPLY', 'ADMIN'].includes(user.role) && !isPoaAssignee) {
          return NextResponse.json({ error: 'Только Кладовщик, Снабженец, Директор или сотрудник из доверенности может принять ТМЦ на склад' }, { status: 403 });
        }
      }
    }

    const data: any = {};
    if (status !== undefined) data.status = status;
    if (discipline !== undefined && ['KIP', 'ELECTRO', 'GENERAL'].includes(discipline)) data.discipline = discipline;
    if (title !== undefined) data.title = title;
    if (amount !== undefined) data.amount = Number(amount);
    if (projectId !== undefined) data.projectId = projectId ? Number(projectId) : null;
    if (fileUrl !== undefined) data.fileUrl = fileUrl;

    if (supplierName !== undefined) data.supplierName = supplierName;
    if (isFirstTimeSupplier !== undefined) data.isFirstTimeSupplier = Boolean(isFirstTimeSupplier);
    if (supplierEdoAddress !== undefined) data.supplierEdoAddress = supplierEdoAddress ? String(supplierEdoAddress).trim() : null;
    if (poaEmployeeId !== undefined) data.poaEmployeeId = poaEmployeeId ? Number(poaEmployeeId) : null;
    if (poaEmployeeName !== undefined) data.poaEmployeeName = poaEmployeeName ? String(poaEmployeeName).trim() : null;
    if (poaDeliveryMethod !== undefined) data.poaDeliveryMethod = poaDeliveryMethod === 'EDO' ? 'EDO' : 'STANDARD';
    if (isService !== undefined) {
      data.isService = Boolean(isService);
      if (Boolean(isService)) {
        data.poaEmployeeId = null;
        data.poaEmployeeName = null;
        data.poaNumber = null;
        data.poaDate = null;
        data.poaFileUrl = null;
        data.poaIssuedTo = null;
        data.poaIsEdo = false;
        data.supplierEdoAddress = null;
        data.inTransitAt = null;
        data.deliveredAt = null;
        const isAlreadyPaid =
          currentPurchase.paidAt !== null ||
          ['PAID', 'PAID_AND_ORDERED', 'IN_PRODUCTION', 'ON_ORDER', 'POA_ISSUED', 'IN_TRANSIT', 'PARTIALLY_DELIVERED', 'DELIVERED'].includes(currentPurchase.status);
        if (isAlreadyPaid && currentPurchase.status !== 'COMPLETED' && currentPurchase.status !== 'AWAITING_ACT') {
          data.status = 'AWAITING_ACT';
        }
      }
    }
    if (readinessType !== undefined && ['IN_STOCK', 'IN_PRODUCTION', 'ON_ORDER'].includes(readinessType)) {
      data.readinessType = readinessType;
    }
    if (invoiceNumber !== undefined) data.invoiceNumber = invoiceNumber;
    if (invoiceDate !== undefined) data.invoiceDate = invoiceDate ? new Date(invoiceDate) : null;
    if (plannedDeliveryDate !== undefined) data.plannedDeliveryDate = plannedDeliveryDate ? new Date(plannedDeliveryDate) : null;
    if (expectedDeliveryDate !== undefined) data.expectedDeliveryDate = expectedDeliveryDate ? new Date(expectedDeliveryDate) : null;
    if (supplyComment !== undefined) data.supplyComment = supplyComment;
    if (invoiceFileUrl !== undefined) data.invoiceFileUrl = invoiceFileUrl;
    if (paymentReceiptUrl !== undefined) data.paymentReceiptUrl = paymentReceiptUrl;

    if (poaNumber !== undefined) data.poaNumber = poaNumber;
    if (poaDate !== undefined) data.poaDate = poaDate ? new Date(poaDate) : null;
    if (poaFileUrl !== undefined) data.poaFileUrl = poaFileUrl;
    if (poaIssuedTo !== undefined) data.poaIssuedTo = poaIssuedTo;
    if (poaIsEdo !== undefined) data.poaIsEdo = Boolean(poaIsEdo);
    if (deliveryNoteUrl !== undefined) data.deliveryNoteUrl = deliveryNoteUrl;

    // Автоматическая фиксация ответственных и таймстемпов при смене статусов
    if (status === 'IN_PROCUREMENT' || status === 'IN_SUPPLY') {
      data.supplyUserId = user.id || currentPurchase.supplyUserId;
      if (!currentPurchase.inWorkAt) data.inWorkAt = new Date();
    }
    if (status === 'APPROVED_FOR_PAYMENT') {
      data.approvedAt = new Date();
    }
    if (status === 'PAID_AND_ORDERED' || status === 'PAID' || status === 'PAID_EXPENSE') {
      data.paidAt = new Date();
      if (status !== 'PAID_EXPENSE') {
        if (currentPurchase.isService || data.isService) {
          data.status = 'AWAITING_ACT';
        } else {
          const effReadiness = data.readinessType || currentPurchase.readinessType || 'IN_STOCK';
          if (effReadiness === 'IN_STOCK') {
            data.status = 'IN_TRANSIT';
            data.inTransitAt = new Date();
          } else if (effReadiness === 'IN_PRODUCTION') {
            data.status = 'IN_PRODUCTION';
          } else if (effReadiness === 'ON_ORDER') {
            data.status = 'ON_ORDER';
          }
        }
      }
    }
    if (status === 'IN_TRANSIT') {
      data.inTransitAt = new Date();
    }
    if (status === 'DELIVERED') {
      data.deliveredAt = new Date();
      data.receivedByUserId = user.id && user.id > 0 && user.id !== 999 ? user.id : null;
    }

    if (Array.isArray(items)) {
      await prisma.purchaseItem.deleteMany({ where: { purchaseId: Number(id) } });
      if (items.length > 0) {
        await prisma.purchaseItem.createMany({
          data: items.map((it: any) => ({
            purchaseId: Number(id),
            name: String(it.name || '').trim(),
            quantity: Number(it.quantity) || 1,
            unit: String(it.unit || 'шт').trim(),
            price: Number(it.price) || 0,
            total: Number(it.total) || ((Number(it.quantity) || 1) * (Number(it.price) || 0)),
          }))
        });
      }
    }

    const updated = await prisma.purchaseRequest.update({
      where: { id: Number(id) },
      data,
      include: {
        project: true,
        requester: true,
        supplyUser: true,
        receivedByUser: true,
        items: { include: { invoice: true }, orderBy: { id: 'asc' } },
        invoices: { include: { items: true }, orderBy: { createdAt: 'asc' } },
        waybills: { orderBy: { receivedAt: 'desc' } },
      }
    });

    // Telegram-уведомления по цепочке жизненного цикла
    try {
      if (status && status !== currentPurchase.status) {
        // 1. Взято в работу снабжением -> Уведомляем Снабжение и создаем задачу
        if (status === 'IN_SUPPLY' || status === 'IN_PROCUREMENT' || (currentPurchase.status === 'PENDING_APPROVAL' && status === 'APPROVED')) {
          // Создаем или обновляем производственную задачу снабженцу в проекте
          await createOrUpdateSupplyTask(updated.id);

          const supplyUsers = await prisma.user.findMany({
            where: { role: { in: ['SUPPLY', 'ADMIN'] }, telegramId: { not: null } }
          });
          const msg = `📦 *Заявка #${updated.id} передана в снабжение*\n\n` +
            `*Проект:* ${updated.project?.name}\n` +
            `*Потребность:* ${updated.title}\n` +
            `*Заявитель:* ${updated.requester?.name || 'Сотрудник'}\n\n` +
            `👉 Запросите счет у поставщика и прикрепите его:`;
          
          const keyboard = {
            inline_keyboard: [
              [
                { text: '📎 Прикрепить счет поставщика', callback_data: `attach_invoice_${updated.id}` }
              ]
            ]
          };

          for (const sUser of supplyUsers) {
            if (sUser.telegramId) await sendTelegramMessage(sUser.telegramId, msg, { parse_mode: 'Markdown', reply_markup: keyboard });
          }
        }

        // 2. Снабженец нашел поставщика и выставил счет -> Уведомляем Директора на утверждение счета
        if (status === 'PENDING_PAYMENT_APPROVAL') {
          const admins = await prisma.user.findMany({
            where: { role: { in: ['ADMIN', 'MANAGER'] }, telegramId: { not: null } }
          });
          const publicBaseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://ae-project-manager-nu.vercel.app';
          const tgInvoiceLink = updated.invoiceFileUrl
            ? (updated.invoiceFileUrl.startsWith('data:') ? `${publicBaseUrl}/api/purchases/invoice-file?id=${updated.id}` : updated.invoiceFileUrl)
            : '';

          const msg = `📑 *Счет готов к согласованию*\n\n` +
            `*Проект:* ${updated.project?.name}\n` +
            `*ТМЦ:* ${updated.title}\n` +
            `*Поставщик:* ${updated.supplierName || 'Не указан'}\n` +
            `*Номер счета:* ${updated.invoiceNumber || 'б/н'}\n` +
            `*Сумма:* ${updated.amount.toLocaleString('ru-RU')} ₸\n` +
            (updated.plannedDeliveryDate ? `*Срок поставки:* ${updated.plannedDeliveryDate.toLocaleDateString('ru-RU')}\n` : '') +
            (tgInvoiceLink ? `📎 [Открыть счет](${tgInvoiceLink})\n` : '') +
            `\n👉 Подтвердите оплату счета для передачи в бухгалтерию:`;
          
          const invoiceKeyboard = {
            inline_keyboard: [
              [
                { text: '💳 Утвердить счет к оплате', callback_data: `pur_approve_inv_${updated.id}` },
                { text: '❌ Отклонить', callback_data: `pur_reject_${updated.id}` }
              ]
            ]
          };

          for (const admin of admins) {
            if (admin.telegramId) await sendTelegramMessage(admin.telegramId, msg, { parse_mode: 'Markdown', reply_markup: invoiceKeyboard });
          }
        }

        // 3. Директор утвердил счет -> Создаем задачу Главному бухгалтеру и уведомляем
        if (status === 'APPROVED_FOR_PAYMENT') {
          // Создаем персональную задачу на оплату для Главного бухгалтера
          await createOrUpdatePaymentTask(updated.id);

          const chiefAccountants = await prisma.user.findMany({
            where: {
              OR: [
                { role: 'CHIEF_ACCOUNTANT' },
                { role: 'ACCOUNTANT', title: { contains: 'главн', mode: 'insensitive' } },
                { role: 'ADMIN' }
              ],
              telegramId: { not: null }
            }
          });

          // Если отдельный Главный бухгалтер не назначен, уведомляем всех бухгалтеров
          const notifyAccountants = chiefAccountants.length > 0 
            ? chiefAccountants 
            : await prisma.user.findMany({ where: { role: { in: ['ACCOUNTANT', 'ADMIN'] }, telegramId: { not: null } } });

          const publicBaseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://ae-project-manager-nu.vercel.app';
          const tgInvoiceLink = updated.invoiceFileUrl
            ? (updated.invoiceFileUrl.startsWith('data:') ? `${publicBaseUrl}/api/purchases/invoice-file?id=${updated.id}` : updated.invoiceFileUrl)
            : '';

          const msg = `💳 *Счет согласован Директором к оплате!*\n\n` +
            `*Проект:* ${updated.project?.name}\n` +
            `*Поставщик:* ${updated.supplierName || 'Не указан'}\n` +
            `*Счет:* №${updated.invoiceNumber || 'б/н'}\n` +
            `*К оплате:* ${updated.amount.toLocaleString('ru-RU')} ₸\n` +
            (tgInvoiceLink ? `📎 [Скачать счет поставщика](${tgInvoiceLink})\n` : '') +
            `\n👉 Произведите оплату в клиент-банке и подтвердите в боте:`;
          
          const paymentKeyboard = {
            inline_keyboard: [
              [
                { text: '💳 Подтвердить: Оплачено', callback_data: `pur_pay_inv_${updated.id}` }
              ]
            ]
          };

          for (const acc of notifyAccountants) {
            if (acc.telegramId) await sendTelegramMessage(acc.telegramId, msg, { parse_mode: 'Markdown', reply_markup: paymentKeyboard });
          }
        }

        // 4. Оплачено -> Завершаем задачу на оплату, уведомляем Бухгалтерию (доверенность) и Снабженца
        if (status === 'PAID_AND_ORDERED' || status === 'PAID' || status === 'PAID_EXPENSE') {
          // Завершаем задачу на оплату счета (DONE)
          await completePaymentTask(updated.id);
          if (updated.status === 'PAID_AND_ORDERED' || updated.status === 'PAID') {
            const accountants = await prisma.user.findMany({
              where: {
                role: { in: ['ACCOUNTANT', 'CHIEF_ACCOUNTANT'] },
                telegramId: { not: null },
                ...(updated.requesterId ? { id: { not: updated.requesterId } } : {}),
              }
            });
            const poaMethodLabel = updated.poaDeliveryMethod === 'EDO'
              ? `По ЭДО${updated.supplierEdoAddress ? ` (${updated.supplierEdoAddress})` : ''}`
              : 'Общепринятый вариант';
            const accMsg = `✅ *Счет по заявке #${updated.id} оплачен!*\n\n` +
              `*Проект:* ${updated.project?.name || 'Без проекта'}\n` +
              `*ТМЦ:* ${updated.title}\n` +
              `*Поставщик:* ${updated.supplierName || 'Поставщик'}\n` +
              `*Сумма:* ${updated.amount.toLocaleString('ru-RU')} ₸\n` +
              `*Доверенность на:* ${updated.poaEmployeeName || updated.poaIssuedTo || 'Не указано'}\n` +
              `*Вид доверенности:* ${poaMethodLabel}\n\n` +
              `👉 Оформите и прикрепите доверенность формы Д-1:`;
            
            const accKeyboard = {
              inline_keyboard: [
                [
                  { text: '📜 Прикрепить доверенность', callback_data: `attach_poa_${updated.id}` }
                ]
              ]
            };

            for (const acc of accountants) {
              if (acc.telegramId) await sendTelegramMessage(acc.telegramId, accMsg, { parse_mode: 'Markdown', reply_markup: accKeyboard });
            }
          }

          if (updated.status === 'AWAITING_ACT') {
            if (updated.requester?.telegramId) {
              const svcMsg =
                `✅ *Ваша заявка на услугу №${updated.id} оплачена.*\n\n` +
                `*Проект:* ${updated.project?.name || 'Без проекта'}\n` +
                `*Услуга:* ${updated.title}\n` +
                `*Сумма:* ${updated.amount.toLocaleString('ru-RU')} ₸\n\n` +
                `После выполнения работ прикрепите АВР и нажмите «Принять услугу»:`;
              const svcKeyboard = {
                inline_keyboard: [
                  [{ text: '📄 Принять услугу (Прикрепить АВР)', callback_data: `pur_act_${updated.id}` }],
                ],
              };
              await sendTelegramMessage(updated.requester.telegramId, svcMsg, {
                parse_mode: 'Markdown',
                reply_markup: svcKeyboard,
              });
            }
          } else {
            const notifyRecipients = [updated.requester?.telegramId, updated.supplyUser?.telegramId].filter(Boolean);
            const msg = `✅ *Счет оплачен*\n\n` +
              `*Проект:* ${updated.project?.name}\n` +
              `*ТМЦ:* ${updated.title}\n` +
              `*Поставщик:* ${updated.supplierName || 'Поставщик'}\n` +
              `*Сумма:* ${updated.amount.toLocaleString('ru-RU')} ₸\n\n` +
              `⏳ Ожидается оформление доверенности формы Д-1 бухгалтерией.`;
            
            for (const tgId of notifyRecipients) {
              if (tgId) await sendTelegramMessage(tgId, msg, { parse_mode: 'Markdown' });
            }
          }
        }

        // 4.5 Доверенность выдана (POA_ISSUED) -> Уведомляем Снабженца
        if (status === 'POA_ISSUED') {
          const supplyUsers = await prisma.user.findMany({
            where: { role: { in: ['SUPPLY', 'ADMIN'] }, telegramId: { not: null } }
          });
          const poaDateStr = updated.poaDate ? new Date(updated.poaDate).toLocaleDateString('ru-RU') : '';
          const msg = `📜 *Выдана доверенность на получение ТМЦ!*\n\n` +
            `*Проект:* ${updated.project?.name}\n` +
            `*Поставщик:* ${updated.supplierName || 'Поставщик'}\n` +
            `*ТМЦ:* ${updated.title}\n` +
            `*Доверенность:* №${updated.poaNumber || 'б/н'} ${poaDateStr ? `от ${poaDateStr}` : ''}\n` +
            `*Выдана на:* ${updated.poaIssuedTo || 'Сотрудника'}\n` +
            (updated.poaFileUrl ? `📎 [Скан доверенности Д-1](${updated.poaFileUrl})\n\n` : '\n') +
            `👉 Заберите товар у поставщика и подтвердите статус доставки:`;

          const keyboard = {
            inline_keyboard: [
              [
                { text: '🚚 Товар получен / Везем на склад', callback_data: `pur_intransit_${updated.id}` }
              ]
            ]
          };

          for (const sUser of supplyUsers) {
            if (sUser.telegramId) {
              await sendTelegramMessage(sUser.telegramId, msg, { parse_mode: 'Markdown', reply_markup: keyboard });
            }
          }
        }

        // 4.6 Груз в пути (IN_TRANSIT) -> Уведомляем Склад и сотрудника из доверенности (poaEmployeeId)
        if (updated.status === 'IN_TRANSIT') {
          const warehouseUsers = await prisma.user.findMany({
            where: { role: { in: ['WAREHOUSE', 'ADMIN'] }, telegramId: { not: null } }
          });
          const poaAssignee = updated.poaEmployeeId
            ? await prisma.user.findUnique({ where: { id: updated.poaEmployeeId } })
            : null;
          const recipientMap = new Map<string, string>();
          for (const wh of warehouseUsers) {
            if (wh.telegramId) recipientMap.set(wh.telegramId, wh.telegramId);
          }
          if (poaAssignee?.telegramId) {
            recipientMap.set(poaAssignee.telegramId, poaAssignee.telegramId);
          }

          const msg = `🚚 *Груз в пути на склад!*\n\n` +
            `*Заявка:* #${updated.id}\n` +
            `*Проект:* ${updated.project?.name || 'Складской запас'}\n` +
            `*ТМЦ:* ${updated.title}\n` +
            `*Поставщик:* ${updated.supplierName || 'Поставщик'}\n` +
            (updated.expectedDeliveryDate ? `*Ожидаемая дата доставки:* ${new Date(updated.expectedDeliveryDate).toLocaleDateString('ru-RU')}\n` : '') +
            (updated.poaNumber ? `*По доверенности:* №${updated.poaNumber} (${updated.poaIssuedTo || ''})\n` : '') +
            `\n👉 Ответственному за получение: после приемки нажмите:`;

          const keyboard = {
            inline_keyboard: [
              [
                { text: '📥 Принять на склад (+ фото накладной)', callback_data: `pur_delivered_${updated.id}` }
              ],
              [
                { text: '📦 Принято частично', callback_data: `pur_partial_${updated.id}` }
              ]
            ]
          };

          for (const tgId of recipientMap.keys()) {
            await sendTelegramMessage(tgId, msg, { parse_mode: 'Markdown', reply_markup: keyboard });
          }
        }

        // 5. Доставлено / Услуга выполнена -> Уведомляем заявителя, завершаем задачу снабжения и сверяем смету
        if (updated.status === 'DELIVERED' || updated.status === 'COMPLETED') {
          await completeSupplyTask(updated.id);
          await reconcileProjectEstimate(updated.projectId);

          if (updated.requester?.telegramId) {
            const msg = updated.status === 'COMPLETED'
              ? `✅ *Услуга оплачена и выполнена!*\n\n*Проект:* ${updated.project?.name}\n*Услуга:* ${updated.title}`
              : `🎉 *Материалы поступили!*\n\n*Проект:* ${updated.project?.name}\n`;
              `*ТМЦ:* ${updated.title}\n\n` +
              `📦 Заказ доставлен и готов к выдаче в производство / на объект.`;
            await sendTelegramMessage(updated.requester.telegramId, msg, { parse_mode: 'Markdown' });
          }
        }

        // 6. Отклонено -> отменяем задачу снабжения
        if (status === 'REJECTED') {
          await cancelSupplyTask(updated.id);
        }
      }
    } catch (tgError) {
      console.error('Error in status change Telegram alerts:', tgError);
    }

    await createAuditLog(user.id || null, 'UPDATE_PURCHASE', `Обновлена заявка #${id} (Статус: ${status || currentPurchase.status})`);

    return NextResponse.json(updated);
  } catch (error) {
    console.error('PATCH /api/purchases error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const user = await validateAuth(request);
  if (!user || !['ADMIN', 'MANAGER'].includes(user.role)) {
    return NextResponse.json({ error: 'Unauthorized: Admin or Manager only' }, { status: 401 });
  }
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');
    if (!id) {
      return NextResponse.json({ error: 'id is required' }, { status: 400 });
    }

    const existing = await prisma.purchaseRequest.findUnique({
      where: { id: Number(id) },
      include: { invoices: { select: { id: true } } },
    });
    if (!existing) {
      return NextResponse.json({ error: 'Purchase not found' }, { status: 404 });
    }

    const canManagerDelete =
      ['NEW', 'PENDING_APPROVAL', 'PENDING'].includes(existing.status) &&
      (existing.invoices?.length || 0) === 0;
    if (user.role === 'MANAGER' && !canManagerDelete) {
      return NextResponse.json(
        { error: 'Руководитель может удалять только заявки в начальном статусе (до взятия в работу и прикрепления счетов)' },
        { status: 403 }
      );
    }

    await prisma.purchaseRequest.delete({
      where: { id: Number(id) },
    });

    await createAuditLog(user.id || null, 'DELETE_PURCHASE', `Удалена заявка #${id}`);

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/purchases error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
