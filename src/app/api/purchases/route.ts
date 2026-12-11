import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';

export const dynamic = 'force-dynamic';

function isAsiyaAccount(u: any): boolean {
  const login = String(u?.login || '').toLowerCase().trim();
  const name = String(u?.name || '').toLowerCase().trim();
  return login === 'as.bykayeva' || u?.id === 17 || name.includes('асия');
}

import { validateAuth, createAuditLog, isChiefAccountantUser, canAccessConfidentialWorks } from '@/lib/auth';
import { sendTelegramMessage, notifyTelegramUsersParallel, archivePdfToTelegram } from '@/lib/telegram';
import { createOrUpdateSupplyTask, completeSupplyTask, cancelSupplyTask, createOrUpdatePaymentTask, completePaymentTask, createOrUpdateWarehouseTask, completeWarehouseTask, closeLinkedPurchaseDeptTasks, deleteLinkedPurchaseTasks } from '@/lib/supply-tasks';
import { reconcileProjectEstimate } from '@/lib/estimateReconcile';
import { canApproveTripDepartment, resolveManagerDepartment, isAccountingRole, isWarehouseRole } from '@/lib/tripRules';
import { parseMoney, formatMoney, formatDirectorSignature, parseReceiptFileUrls, serializeReceiptFileUrls } from '@/lib/formatters';
import { generateAndSaveStampedInvoice, generateAndSaveBakedReceiptPdf } from '@/lib/stampedInvoice';
import { sendWebPushByRoles, sendWebPushToUsers } from '@/lib/webPush';
import { isForbiddenOfficeFile, FORBIDDEN_OFFICE_INVOICE_ERROR } from '@/lib/officeToPdf';
import { deleteBlobIfUnused, deleteBlobsIfUnused } from '@/lib/blobCleanup';

export async function GET(request: Request) {
  const user = await validateAuth(request);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const { searchParams } = new URL(request.url);
    const page = Math.max(1, Number(searchParams.get('page')) || 1);
    const limit = Math.min(500, Math.max(1, Number(searchParams.get('limit')) || 15));
    const projectIdParam = searchParams.get('projectId');
    const employeeIdParam = searchParams.get('employeeId');
    const approvedByIdParam = searchParams.get('approvedById');
    const statusParam = searchParams.get('status');
    const searchParam = searchParams.get('search')?.trim();
    const includeArchive = searchParams.get('includeArchive') === '1';

    const canSeeAll = isAccountingRole(user) || isWarehouseRole(user) || user.role === 'ADMIN';
    const resolvedDept = resolveManagerDepartment(user);
    let accessWhere: any = undefined;
    if (!canSeeAll) {
      if (user.role === 'MANAGER') {
        if (resolvedDept === 'KIPIA') {
          accessWhere = {
            OR: [
              { department: 'KIPIA' },
              { discipline: 'KIP' },
              { project: { managerId: user.id } },
              { requesterId: user.id },
              { poaEmployeeId: user.id },
            ],
          };
        } else if (resolvedDept === 'ELECTRIC') {
          accessWhere = {
            OR: [
              { department: 'ELECTRIC' },
              { discipline: 'ELECTRO' },
              { project: { managerId: user.id } },
              { requesterId: user.id },
              { poaEmployeeId: user.id },
            ],
          };
        }
      } else {
        accessWhere = {
          OR: [
            { requesterId: user.id },
            { poaEmployeeId: user.id },
          ],
        };
      }
    }

    const baseFilters: any[] = [];
    if (!canAccessConfidentialWorks(user)) {
      baseFilters.push({ isConfidential: false });
    }
    if (projectIdParam && projectIdParam !== 'ALL' && !isNaN(Number(projectIdParam))) {
      baseFilters.push({ projectId: Number(projectIdParam) });
    }
    const canFilterByEmployee = isAccountingRole(user) || isWarehouseRole(user) || ['ADMIN', 'MANAGER'].includes(user.role);
    if (canFilterByEmployee && employeeIdParam && employeeIdParam !== 'ALL' && !isNaN(Number(employeeIdParam))) {
      const empIdNum = Number(employeeIdParam);
      baseFilters.push({
        OR: [{ requesterId: empIdNum }, { poaEmployeeId: empIdNum }],
      });
    }
    if (['ADMIN', 'CHIEF_ACCOUNTANT'].includes(user.role) && approvedByIdParam && approvedByIdParam !== 'ALL') {
      if (approvedByIdParam === 'ME' && user.id > 0 && user.id !== 999) {
        baseFilters.push({ approvedById: user.id });
      } else if (!isNaN(Number(approvedByIdParam))) {
        baseFilters.push({ approvedById: Number(approvedByIdParam) });
      }
    }
    if (searchParam) {
      baseFilters.push({
        OR: [
          { title: { contains: searchParam, mode: 'insensitive' } },
          { supplierName: { contains: searchParam, mode: 'insensitive' } },
          { invoiceNumber: { contains: searchParam, mode: 'insensitive' } },
          { project: { name: { contains: searchParam, mode: 'insensitive' } } },
          { requester: { name: { contains: searchParam, mode: 'insensitive' } } },
        ],
      });
    }

    const buildWhere = (filters: any[]) =>
      accessWhere && filters.length > 0
        ? { AND: [accessWhere, ...filters] }
        : accessWhere
          ? accessWhere
          : filters.length > 0
            ? { AND: filters }
            : undefined;

    const countFilters = [...baseFilters];
    if (!includeArchive && !searchParam) {
      const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      countFilters.push({
        OR: [
          { status: { notIn: ['COMPLETED', 'DELIVERED', 'REJECTED'] } },
          { updatedAt: { gte: thirtyDaysAgo } },
        ],
      });
    }
    const countWhere = buildWhere(countFilters);

    const extraFilters: any[] = [...baseFilters];
    if (statusParam && statusParam !== 'ALL') {
      if (statusParam === 'SUPPLY_ALL') {
        extraFilters.push({
          status: {
            in: [
              'NEW',
              'IN_SUPPLY',
              'IN_PROCUREMENT',
              'PAID',
              'PAID_AND_ORDERED',
              'PARTIALLY_DELIVERED',
            ],
          },
        });
      } else if (statusParam === 'PENDING_GIP' || statusParam === 'GIP_INVOICE') {
        const gipStatuses = user.role === 'ADMIN'
          ? ['PENDING_DEPARTMENT_HEAD', 'PENDING_APPROVAL', 'PENDING', 'PENDING_EXPENSE', 'PENDING_PAYMENT_APPROVAL']
          : ['PENDING_APPROVAL', 'PENDING', 'PENDING_EXPENSE', 'PENDING_PAYMENT_APPROVAL'];
        extraFilters.push({ status: { in: gipStatuses } });
      } else if (statusParam === 'SUPPLY') {
        extraFilters.push({ status: { in: ['IN_SUPPLY', 'IN_PROCUREMENT', 'APPROVED'] } });
      } else if (statusParam === 'IN_SUPPLY') {
        extraFilters.push({ status: { in: ['NEW', 'PENDING_APPROVAL', 'PENDING', 'IN_SUPPLY', 'IN_PROCUREMENT'] } });
      } else if (statusParam === 'ACCOUNTANT') {
        extraFilters.push({ status: { in: ['APPROVED_FOR_PAYMENT', 'APPROVED_EXPENSE'] } });
      } else if (statusParam === 'POA_ISSUED') {
        extraFilters.push({ status: { in: ['PAID_AND_ORDERED', 'PAID', 'POA_ISSUED'] } });
      } else if (statusParam === 'IN_TRANSIT') {
        extraFilters.push({ status: { in: ['IN_TRANSIT', 'POA_ISSUED', 'PAID_AND_ORDERED', 'PAID', 'IN_PRODUCTION', 'ON_ORDER'] } });
      } else if (statusParam === 'DELIVERED') {
        extraFilters.push({ status: { in: ['DELIVERED', 'RECEIVED_PENDING_DOCS', 'COMPLETED'] } });
      } else if (statusParam === 'CONFIDENTIAL') {
        if (!canAccessConfidentialWorks(user)) {
          extraFilters.push({ id: -1 });
        } else {
          extraFilters.push({ isConfidential: true });
        }
      } else {
        extraFilters.push({ status: statusParam });
      }
    }

    if (!includeArchive && (!statusParam || statusParam === 'ALL') && !searchParam) {
      const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      extraFilters.push({
        OR: [
          { status: { notIn: ['COMPLETED', 'DELIVERED', 'REJECTED'] } },
          { updatedAt: { gte: thirtyDaysAgo } },
        ],
      });
    }

    const whereClause = buildWhere(extraFilters);

    const [totalCount, groupedStatuses] = await Promise.all([
      prisma.purchaseRequest.count({ where: whereClause }),
      prisma.purchaseRequest.groupBy({
        by: ['status'],
        where: countWhere,
        _count: { _all: true },
      }),
    ]);
    const statusCounts: Record<string, number> = {};
    for (const row of groupedStatuses) {
      statusCounts[row.status] = row._count._all;
    }
    const totalPages = Math.max(1, Math.ceil(totalCount / limit));
    const safePage = Math.min(page, totalPages);

    const purchases = await prisma.purchaseRequest.findMany({
      where: whereClause,
      select: {
        id: true,
        type: true,
        discipline: true,
        title: true,
        amount: true,
        status: true,
        projectId: true,
        requesterId: true,
        supplyUserId: true,
        receivedByUserId: true,
        fileUrl: true,
        invoiceFileUrl: true,
        stampedFileUrl: true,
        supplierName: true,
        invoiceNumber: true,
        invoiceDate: true,
        invoiceComment: true,
        supplyComment: true,
        isFirstTimeSupplier: true,
        supplierEdoAddress: true,
        edoEmail: true,
        poaEmployeeId: true,
        poaEmployeeName: true,
        poaNumber: true,
        poaDate: true,
        poaFileUrl: true,
        poaIssuedTo: true,
        poaDeliveryMethod: true,
        poaIsEdo: true,
        isService: true,
        isConfidential: true,
        isReimbursement: true,
        isDirectByManager: true,
        readinessType: true,
        department: true,
        deptHeadApprovedAt: true,
        deptHeadName: true,
        receiptFileUrl: true,
        paymentReceiptUrl: true,
        actFileUrl: true,
        actNumber: true,
        actIsEdo: true,
        actAcceptedAt: true,
        deliveryNoteUrl: true,
        closingDocType: true,
        closingConfirmedByName: true,
        closingConfirmedAt: true,
        approvedById: true,
        approvedByName: true,
        approvedAt: true,
        inWorkAt: true,
        paidAt: true,
        inTransitAt: true,
        deliveredAt: true,
        plannedDeliveryDate: true,
        expectedDeliveryDate: true,
        createdAt: true,
        updatedAt: true,
        project: { select: { id: true, name: true, status: true } },
        requester: { select: { id: true, name: true, role: true, title: true } },
        supplyUser: { select: { id: true, name: true, role: true } },
        receivedByUser: { select: { id: true, name: true, role: true } },
        items: {
          select: {
            id: true,
            name: true,
            quantity: true,
            unit: true,
            price: true,
            sourceType: true,
            invoiceId: true,
            isPaid: true,
            deliveredQty: true,
            estimateItemId: true,
          },
          orderBy: { id: 'asc' },
        },
        invoices: {
          select: {
            id: true,
            purchaseId: true,
            supplierName: true,
            invoiceNumber: true,
            amount: true,
            fileUrl: true,
            stampedFileUrl: true,
            status: true,
            readinessType: true,
            comment: true,
            paidAt: true,
            createdAt: true,
          },
          orderBy: { createdAt: 'asc' },
        },
        waybills: {
          select: {
            id: true,
            waybillNumber: true,
            fileUrl: true,
            receivedBy: true,
            receivedAt: true,
          },
          orderBy: { receivedAt: 'desc' },
        },
        comments: {
          select: {
            id: true,
            purchaseId: true,
            userId: true,
            authorName: true,
            authorRole: true,
            text: true,
            createdAt: true,
            updatedAt: true,
            user: { select: { id: true, name: true, role: true, title: true } },
          },
          orderBy: { createdAt: 'asc' },
        },
      },
      orderBy: { createdAt: 'desc' },
      skip: (safePage - 1) * limit,
      take: limit,
    });

    // Никогда не отдаём тяжёлые data:base64 строки в списковом GET-ответе
    const stripBase64 = (u?: string | null) => (u && u.startsWith('data:') ? null : u);
    const safePurchases = purchases.map((p) => ({
      ...p,
      fileUrl: stripBase64(p.fileUrl),
      invoiceFileUrl: p.invoiceFileUrl?.startsWith('data:') ? `/api/purchases/invoice-file?id=${p.id}` : p.invoiceFileUrl,
      poaFileUrl: stripBase64(p.poaFileUrl),
      receiptFileUrl: stripBase64(p.receiptFileUrl),
      paymentReceiptUrl: stripBase64(p.paymentReceiptUrl),
      actFileUrl: stripBase64(p.actFileUrl),
      deliveryNoteUrl: stripBase64(p.deliveryNoteUrl),
      invoices: (p.invoices || []).map((inv) => ({
        ...inv,
        fileUrl: stripBase64(inv.fileUrl),
      })),
      waybills: (p.waybills || []).map((w) => ({
        ...w,
        fileUrl: stripBase64(w.fileUrl) || '',
      })),
    }));

    return NextResponse.json({
      items: safePurchases,
      totalCount,
      page: safePage,
      limit,
      totalPages,
      statusCounts,
    });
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
      supplierBin,
      invoiceNumber,
      invoiceDate,
      invoiceComment,
      directToDirector,
      isFirstTimeSupplier,
      supplierEdoAddress,
      edoEmail,
      poaEmployeeId,
      poaEmployeeName,
      poaDeliveryMethod,
      isService,
      readinessType,
      expectedDeliveryDate,
      department,
      isReimbursement,
      receiptFileUrl,
      receiptFileUrls,
      isConfidential,
    } = body;
    
    const isManagement = isAccountingRole(user) || isWarehouseRole(user) || ['ADMIN', 'MANAGER'].includes(user.role);
    if (!isManagement) {
      requesterId = user.id;
    }

    if (!title || !projectId) {
      return NextResponse.json({ error: 'Missing required fields: title, projectId' }, { status: 400 });
    }
    if (isForbiddenOfficeFile(invoiceFileUrl)) {
      return NextResponse.json({ error: FORBIDDEN_OFFICE_INVOICE_ERROR }, { status: 400 });
    }

    const requestType =
      type === 'EXPENSE'
        ? 'EXPENSE'
        : type === 'NO_RECEIPT_TRANSFER' || type === 'CARD_NO_DOCS'
          ? 'NO_RECEIPT_TRANSFER'
          : 'INVOICE';
    const requestDiscipline = ['KIP', 'ELECTRO', 'GENERAL'].includes(discipline) ? discipline : 'GENERAL';
    const purDept = ['KIPIA', 'ELECTRIC', 'GENERAL'].includes(department) ? department : 'GENERAL';
    const isReimb = Boolean(isReimbursement);
    const isNoReceiptTransfer = requestType === 'NO_RECEIPT_TRANSFER';
    const numAmount = amount ? Number(amount) : 0;
    const normalizedReceiptUrls: string[] = Array.isArray(receiptFileUrls)
      ? receiptFileUrls.map((u: any) => String(u || '').trim()).filter(Boolean)
      : receiptFileUrl && String(receiptFileUrl).trim()
        ? [String(receiptFileUrl).trim()]
        : [];
    const serializedReceiptUrl =
      normalizedReceiptUrls.length === 0
        ? null
        : normalizedReceiptUrls.length === 1
          ? normalizedReceiptUrls[0]
          : JSON.stringify(normalizedReceiptUrls);

    if (isReimb && (normalizedReceiptUrls.length === 0 || numAmount <= 0)) {
      return NextResponse.json(
        { error: 'Для возмещения необходимо прикрепить хотя бы один проверенный файл чека и указать сумму' },
        { status: 400 }
      );
    }
    if (isNoReceiptTransfer && numAmount <= 0) {
      return NextResponse.json(
        { error: 'Укажите сумму к переводу на счёт' },
        { status: 400 }
      );
    }

    const confidentialWorks = Boolean(isConfidential);
    if (confidentialWorks && !canAccessConfidentialWorks(user)) {
      return NextResponse.json(
        { error: 'Недостаточно прав для создания конфиденциальной заявки «Работы»' },
        { status: 403 }
      );
    }

    const isAsiya = isAsiyaAccount(user);
    const isDirectorDirectApproved = confidentialWorks
      ? user.role === 'ADMIN' && !isAsiya
      : !isReimb &&
        user.role === 'ADMIN' &&
        !isAsiya &&
        ((requestType === 'INVOICE' && Boolean(directToDirector || invoiceFileUrl)) || isNoReceiptTransfer);
    const isDirectInvoiceToDirector =
      !confidentialWorks &&
      !isReimb &&
      requestType === 'INVOICE' &&
      (['MANAGER', 'SUPPLY'].includes(user.role) || (user.role === 'ADMIN' && isAsiya)) &&
      Boolean(directToDirector || invoiceFileUrl);
    const isDeptHead =
      user.role === 'MANAGER' &&
      ['KIPIA', 'ELECTRIC'].includes((user as any).department || '');
    const isEngineerOrAssembler = ['ENGINEER', 'ASSEMBLER'].includes(user.role);
    const needsDeptHeadApproval =
      isReimb &&
      (purDept === 'KIPIA' || purDept === 'ELECTRIC') &&
      user.role !== 'ADMIN' &&
      !canApproveTripDepartment(user as any, purDept);
    const isDirectToSupply =
      !isReimb &&
      !isNoReceiptTransfer &&
      !needsDeptHeadApproval &&
      requestType === 'INVOICE' &&
      !isDirectInvoiceToDirector &&
      !isDirectorDirectApproved &&
      (isDeptHead || user.role === 'SUPPLY' || user.role === 'ADMIN');
    const initialStatus = confidentialWorks
      ? (isDirectorDirectApproved ? 'APPROVED_FOR_PAYMENT' : 'PENDING_PAYMENT_APPROVAL')
      : isReimb
        ? (needsDeptHeadApproval ? 'PENDING_DEPARTMENT_HEAD' : 'PENDING_PAYMENT_APPROVAL')
        : isNoReceiptTransfer
          ? (isDirectorDirectApproved ? 'APPROVED_FOR_PAYMENT' : 'PENDING_PAYMENT_APPROVAL')
          : requestType === 'EXPENSE'
            ? 'PENDING_EXPENSE'
            : isDirectorDirectApproved
              ? 'APPROVED_FOR_PAYMENT'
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

    // Идемпотентность: защита от дубля за последние 30 секунд
    const duplicatePurchase = await prisma.purchaseRequest.findFirst({
      where: {
        createdAt: { gte: new Date(Date.now() - 30000) },
        requesterId: finalRequesterId,
        projectId: Number(projectId),
        title,
        amount: numAmount,
      },
      include: {
        project: true,
        requester: true,
        supplyUser: true,
        items: true,
        invoices: { include: { items: true } },
        waybills: true,
      },
    });
    if (duplicatePurchase) {
      return NextResponse.json(duplicatePurchase, { status: 200 });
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
        supplierName: supplierName
          ? (supplierBin && /^\d{12}$/.test(String(supplierBin)) && !String(supplierName).includes(String(supplierBin))
              ? `${String(supplierName).trim()} (БИН ${supplierBin})`
              : String(supplierName).trim())
          : null,
        isFirstTimeSupplier: Boolean(isFirstTimeSupplier),
        supplierEdoAddress: isService ? null : (supplierEdoAddress ? String(supplierEdoAddress).trim() : null),
        edoEmail: isService ? null : (edoEmail ? String(edoEmail).trim() : null),
        poaEmployeeId: isService ? null : (poaEmployeeId ? Number(poaEmployeeId) : null),
        poaEmployeeName: isService ? null : (poaEmployeeName ? String(poaEmployeeName).trim() : null),
        poaNumber: null,
        poaDate: null,
        poaDeliveryMethod: (isService || confidentialWorks) ? 'STANDARD' : (poaDeliveryMethod === 'EDO' ? 'EDO' : 'STANDARD'),
        poaIsEdo: false,
        isService: confidentialWorks ? true : (isReimb ? false : Boolean(isService)),
        isConfidential: confidentialWorks,
        readinessType: ['IN_STOCK', 'IN_PRODUCTION', 'ON_ORDER'].includes(readinessType) ? readinessType : 'IN_STOCK',
        department: purDept,
        isReimbursement: confidentialWorks ? false : isReimb,
        receiptFileUrl: (isReimb || requestType === 'EXPENSE') ? serializedReceiptUrl : null,
        expectedDeliveryDate: expectedDeliveryDate ? new Date(expectedDeliveryDate) : null,
        isDirectByManager: user.role === 'MANAGER' && isDirectInvoiceToDirector,
        supplyUserId: user.role === 'SUPPLY' && user.id > 0 && user.id !== 999 ? user.id : null,
        invoiceNumber: invoiceNumber || null,
        invoiceDate: invoiceDate ? new Date(invoiceDate) : null,
        invoiceComment: invoiceComment ? String(invoiceComment).trim() : null,
        status: initialStatus,
        ...(isDirectorDirectApproved
          ? {
              inWorkAt: new Date(),
              approvedAt: new Date(),
              approvedById: user.id > 0 && user.id !== 999 ? user.id : null,
              approvedByName: formatDirectorSignature((user as any).name, (user as any).title),
            }
          : (isDirectToSupply || (user.role === 'SUPPLY' && isDirectInvoiceToDirector))
            ? { inWorkAt: new Date() }
            : {}),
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
      if (initialStatus === 'PENDING_DEPARTMENT_HEAD') {
        const deptLabel = purDept === 'KIPIA' ? 'КИПиА' : 'Электрика';
        const deptHeads = await prisma.user.findMany({
          where: {
            role: 'MANAGER',
            OR: [
              { department: purDept },
              ...(purDept === 'KIPIA'
                ? [{ name: { contains: 'Канабеков', mode: 'insensitive' as const } }]
                : [{ name: { contains: 'Ан Александр', mode: 'insensitive' as const } }]),
            ],
          },
        });
        try {
          if (purchase.projectId && deptHeads.length > 0) {
            await prisma.task.create({
              data: {
                projectId: purchase.projectId,
                name: `${isReimb ? '💳 Согласовать возмещение' : '🛒 Согласовать заявку'} #${purchase.id} (${deptLabel}): ${purchase.title}`,
                description: `Инициатор: ${purchase.requester?.name || 'Сотрудник'}\nПроект: ${purchase.project?.name || 'Без проекта'}${numAmount > 0 ? `\nСумма: ${numAmount.toLocaleString('ru-RU')} ₸` : ''}`,
                status: 'IN_PROGRESS',
                department: purDept,
                assignees: { connect: deptHeads.map((u) => ({ id: u.id })) },
              },
            });
          }
        } catch (tErr) {
          console.error('Dept head purchase task error:', tErr);
        }
        const msg =
          `${isReimb ? '💳 *Возмещение по чеку (командировка)' : '🛒 *Новая заявка на закупку'} #${purchase.id} (${deptLabel})*\n\n` +
          `*Проект:* ${purchase.project?.name || 'Не указан'}\n` +
          `*Позиция:* ${purchase.title}\n` +
          (numAmount > 0 ? `*Сумма:* ${numAmount.toLocaleString('ru-RU')} ₸\n` : '') +
          `*Инициатор:* ${purchase.requester?.name || (user as any).name || 'Сотрудник'}\n` +
          (isReimb && purchase.receiptFileUrl ? `📎 [Чек о покупке](${purchase.receiptFileUrl})\n\n` : '\n') +
          `👉 Согласовать заявку как руководитель направления?`;
        const kb = {
          inline_keyboard: [[
            { text: `✅ Согласовать (${deptLabel})`, callback_data: `pur_dept_approve_${purchase.id}` },
            { text: '❌ Отклонить', callback_data: `pur_dept_reject_${purchase.id}` },
          ]],
        };
        for (const dh of deptHeads) {
          if (dh.telegramId) {
            await sendTelegramMessage(dh.telegramId, msg, { parse_mode: 'Markdown', reply_markup: kb });
          }
        }
      } else if (isReimb && initialStatus === 'PENDING_PAYMENT_APPROVAL') {
        const directors = await prisma.user.findMany({
          where: { role: 'ADMIN', telegramId: { not: null } }
        });
        const msg =
          `💳 *Заявка на возмещение по чеку #${purchase.id}*\n\n` +
          `*Проект:* ${purchase.project?.name || 'Не указан'}\n` +
          `*Куплено:* ${purchase.title}\n` +
          `*Сумма к возмещению:* ${numAmount.toLocaleString('ru-RU')} ₸\n` +
          `*Сотрудник:* ${purchase.requester?.name || (user as any).name || 'Сотрудник'}\n` +
          (purchase.receiptFileUrl ? `📎 [Открыть фото/PDF чека](${purchase.receiptFileUrl})\n\n` : '\n') +
          `👉 Утвердить возмещение сотруднику?`;
        const keyboard = {
          inline_keyboard: [[
            { text: '💳 Утвердить возмещение', callback_data: `pur_approve_inv_${purchase.id}` },
            { text: '❌ Отклонить', callback_data: `pur_reject_${purchase.id}` },
          ]],
        };
        for (const d of directors) {
          if (d.telegramId) await sendTelegramMessage(d.telegramId, msg, { parse_mode: 'Markdown', reply_markup: keyboard });
        }
      } else if (!isReimb && initialStatus === 'PENDING_PAYMENT_APPROVAL') {
        const directors = await prisma.user.findMany({
          where: {
            role: 'ADMIN',
            id: { not: 17 },
            login: { not: 'as.bykayeva' },
            telegramId: { not: null },
          },
          select: { telegramId: true },
        });
        const publicBaseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://ae-project-manager-nu.vercel.app';
        const tgInvoiceLink = purchase.invoiceFileUrl
          ? (purchase.invoiceFileUrl.startsWith('data:')
              ? `${publicBaseUrl}/api/purchases/invoice-file?id=${purchase.id}`
              : purchase.invoiceFileUrl)
          : '';
        const dirMsg = confidentialWorks
          ? `🔒 *Конфиденциальная оплата (Работы) #${purchase.id}*\n` +
            `🏗 *Проект:* ${purchase.project?.name || 'Не указан'}\n` +
            `📝 *Наименование работ:* ${purchase.title}\n` +
            `🏢 *Исполнитель:* ${purchase.supplierName || 'Не указан'}\n` +
            `💰 *Сумма:* ${purchase.amount.toLocaleString('ru-RU')} ₸\n` +
            `👤 *Инициатор:* ${purchase.requester?.name || (user as any).name || 'Сотрудник'}`
          : isNoReceiptTransfer
          ? `💸 *Перевод на счёт (без чеков) по Заявке #${purchase.id}*\n` +
            `🏗 *Проект:* ${purchase.project?.name || 'Не указан'}\n` +
            `📝 *Назначение:* ${purchase.title}\n` +
            `💰 *Сумма к переводу:* ${purchase.amount.toLocaleString('ru-RU')} ₸\n` +
            `👤 *Инициатор:* ${purchase.requester?.name || (user as any).name || 'Сотрудник'}`
          : `📄 *Новый счёт на утверждение по Заявке #${purchase.id}*\n` +
            `🏗 *Проект:* ${purchase.project?.name || 'Не указан'}\n` +
            `🏢 *Поставщик:* ${purchase.supplierName || 'Не указан'}\n` +
            `💰 *Сумма:* ${purchase.amount.toLocaleString('ru-RU')} ₸\n` +
            `👤 *Инициатор:* ${purchase.requester?.name || (user as any).name || 'Сотрудник'}`;
        const dirKeyboard = {
          inline_keyboard: [
            [
              { text: isNoReceiptTransfer ? '✅ Утвердить перевод' : '✅ Утвердить счет', callback_data: `pur_approve_inv_${purchase.id}` },
              { text: '❌ Отклонить', callback_data: `pur_reject_${purchase.id}` },
            ],
            [
              { text: '🔗 Открыть в приложении', url: `${publicBaseUrl}/?tab=purchases&purchaseId=${purchase.id}` },
              ...(tgInvoiceLink && /^https?:\/\//i.test(tgInvoiceLink)
                ? [{ text: '📄 Скан счёта', url: tgInvoiceLink }]
                : []),
            ],
          ],
        };
        await notifyTelegramUsersParallel(
          directors.map((d) => d.telegramId),
          dirMsg,
          { parse_mode: 'Markdown', reply_markup: dirKeyboard }
        );
      } else if (isDirectorDirectApproved) {
        // Директор создал заявку сразу со счетом -> APPROVED_FOR_PAYMENT (Главбуху на оплату + Бухгалтеру на Д-1 при ТМЦ)
        await createOrUpdatePaymentTask(purchase.id);

        const chiefAccountants = await prisma.user.findMany({
          where: {
            OR: [
              { role: 'CHIEF_ACCOUNTANT' },
              { role: 'ACCOUNTANT', title: { contains: 'главн', mode: 'insensitive' } },
            ],
            telegramId: { not: null },
          },
        });
        const notifyChiefs =
          chiefAccountants.length > 0 || confidentialWorks
            ? chiefAccountants
            : await prisma.user.findMany({ where: { role: 'ACCOUNTANT', telegramId: { not: null } } });

        const publicBaseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://ae-project-manager-nu.vercel.app';
        const tgInvoiceLink = purchase.invoiceFileUrl
          ? (purchase.invoiceFileUrl.startsWith('data:')
              ? `${publicBaseUrl}/api/purchases/invoice-file?id=${purchase.id}`
              : purchase.invoiceFileUrl)
          : '';

        const chiefMsg =
          `✅ *Счет создан и утвержден Директором к оплате! (#${purchase.id})*\n\n` +
          `*Проект:* ${purchase.project?.name || 'Не указан'}\n` +
          `*Назначение:* ${purchase.title}\n` +
          `*Тип:* ${purchase.isService ? '🛠️ Услуга (закрытие по АВР)' : '📦 ТМЦ'}\n` +
          `*Поставщик:* ${purchase.supplierName || 'Не указан'}\n` +
          `*Счет:* №${purchase.invoiceNumber || 'б/н'}\n` +
          `*К оплате:* ${purchase.amount.toLocaleString('ru-RU')} ₸\n` +
          (purchase.invoiceComment ? `💬 *Комментарий к счету:* ${purchase.invoiceComment}\n` : '') +
          (tgInvoiceLink ? `📎 [Открыть счет поставщика](${tgInvoiceLink})\n` : '') +
          `\n👉 Произведите оплату в клиент-банке и подтвердите в боте:`;

        const paymentKeyboard = {
          inline_keyboard: [[{ text: '💳 Подтвердить: Оплачено', callback_data: `pur_pay_inv_${purchase.id}` }]],
        };

        for (const acc of notifyChiefs) {
          if (acc.telegramId) {
            await sendTelegramMessage(acc.telegramId, chiefMsg, { parse_mode: 'Markdown', reply_markup: paymentKeyboard });
          }
        }

        if (!purchase.isService && (purchase.poaEmployeeId || purchase.poaEmployeeName)) {
          const accountants = await prisma.user.findMany({
            where: { role: 'ACCOUNTANT', telegramId: { not: null } },
          });
          const poaMethodLabel =
            purchase.poaDeliveryMethod === 'EDO'
              ? `По ЭДО${purchase.supplierEdoAddress ? ` (${purchase.supplierEdoAddress})` : ''}`
              : 'Общепринятый вариант (бумажная Д-1)';
          const accMsg =
            `🟣 *Оформление доверенности Д-1 (Утверждено Директором) — Заявка #${purchase.id}*\n\n` +
            `*Проект:* ${purchase.project?.name || 'Не указан'}\n` +
            `*Поставщик:* ${purchase.supplierName || 'Не указан'}\n` +
            `*Получатель по Д-1:* ${purchase.poaEmployeeName || 'Сотрудник'}\n` +
            `*Формат:* ${poaMethodLabel}\n` +
            (tgInvoiceLink ? `📎 [Открыть счет поставщика](${tgInvoiceLink})\n` : '') +
            `\nПосле оплаты счёта Главбухом необходимо выписать доверенность Д-1.`;
          for (const acc of accountants) {
            if (acc.telegramId) {
              await sendTelegramMessage(acc.telegramId, accMsg, { parse_mode: 'Markdown' });
            }
          }
        }
      } else if (isDirectInvoiceToDirector) {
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
      } else if (isDirectToSupply || (!isReimb && initialStatus === 'NEW')) {
        if (isDirectToSupply) {
          await createOrUpdateSupplyTask(purchase.id);
        }

        const supplyUsers = await prisma.user.findMany({
          where: { role: 'SUPPLY', telegramId: { not: null } }
        });
        const deptLabel = (user as any).department === 'KIPIA' ? 'КИПиА' : 'Электрика';
        const authorName = purchase.requester?.name || (user as any).name || 'Сотрудник';
        const msg =
          (initialStatus === 'NEW'
            ? `🆕 *Новая заявка на закупку №${purchase.id}*\n\n`
            : `📥 *Поступила заявка №${purchase.id} от руководителя (${deptLabel}: ${authorName}) — сразу в работу на подбор счетов*\n\n`) +
          `*Проект:* ${purchase.project?.name || 'Не указан'}\n` +
          `*Потребность:* ${purchase.title}\n` +
          (numAmount > 0 ? `*Ориент. сумма:* ${numAmount.toLocaleString('ru-RU')} ₸\n` : '') +
          `*Инициатор:* ${authorName}\n\n` +
          (initialStatus === 'NEW'
            ? `👉 Возьмите заявку в работу снабжения:`
            : `👉 Запросите счет у поставщика и прикрепите его:`);

        const keyboard = {
          inline_keyboard: [
            [
              ...(initialStatus === 'NEW' ? [{ text: '⚙️ Взять в работу', callback_data: `pur_take_${purchase.id}` }] : []),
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
        
        const typeLabel =
          requestType === 'NO_RECEIPT_TRANSFER'
            ? '💸 На счёт (без чеков)'
            : requestType === 'EXPENSE'
              ? '🧾 Срочный подотчет / чек'
              : '🏢 Заявка на закупку (Счет на ТОО)';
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
      invoiceComment,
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
      edoEmail,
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
    if (!canAccessConfidentialWorks(user)) {
      const confCheck = await prisma.purchaseRequest.findUnique({
        where: { id: Number(id) },
        select: { isConfidential: true },
      });
      if (confCheck?.isConfidential) {
        return NextResponse.json({ error: 'Доступ запрещён' }, { status: 403 });
      }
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
      const isRequester = Boolean(targetPurchase.requesterId && user.id === targetPurchase.requesterId);
      if (!isWarehouseRole(user) && !['ADMIN', 'MANAGER'].includes(user.role) && !isPoaAssignee && !isRequester) {
        return NextResponse.json({ error: 'Недостаточно прав для приемки поставки на склад' }, { status: 403 });
      }

      if (fileUrl && String(fileUrl).trim()) {
        await prisma.purchaseWaybill.create({
          data: {
            purchaseId: purchaseIdNum,
            waybillNumber: waybillNumber ? String(waybillNumber).trim() : null,
            fileUrl: String(fileUrl).trim(),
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

      const nowAlmaty = new Date(Date.now() + 5 * 60 * 60 * 1000);
      const dd = String(nowAlmaty.getUTCDate()).padStart(2, '0');
      const mm = String(nowAlmaty.getUTCMonth() + 1).padStart(2, '0');
      const hh = String(nowAlmaty.getUTCHours()).padStart(2, '0');
      const min = String(nowAlmaty.getUTCMinutes()).padStart(2, '0');
      const actorName = (user as any).name || user.role;
      const deliveryComment = typeof body.comment === 'string' ? body.comment.trim() : '';

      const nextStatus = hasRemaining ? 'PARTIALLY_DELIVERED' : 'RECEIVED_PENDING_DOCS';
      const receiveNote = !hasRemaining
        ? `📦 Товар принят по факту (${actorName} — ${dd}.${mm} ${hh}:${min}). Ожидается подтверждение накладной бухгалтерией${deliveryComment ? ` (${deliveryComment})` : ''}`
        : deliveryComment
          ? `📦 Частичная приёмка (${actorName} — ${dd}.${mm} ${hh}:${min}): ${deliveryComment}`
          : '';
      const nextInvoiceComment = receiveNote
        ? [targetPurchase.invoiceComment, receiveNote].filter(Boolean).join('\n')
        : targetPurchase.invoiceComment;

      const updated = await prisma.purchaseRequest.update({
        where: { id: purchaseIdNum },
        data: {
          status: nextStatus,
          ...(nextInvoiceComment !== undefined ? { invoiceComment: nextInvoiceComment } : {}),
          ...(fileUrl && String(fileUrl).trim() ? { deliveryNoteUrl: String(fileUrl).trim() } : {}),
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
        await completeWarehouseTask(updated.id);
        await reconcileProjectEstimate(updated.projectId);
        if (updated.requester?.telegramId) {
          await sendTelegramMessage(
            updated.requester.telegramId,
            `📦 *Товар по заявке #${updated.id} принят по факту!*\n\n*Проект:* ${updated.project?.name || ''}\n*Заявка:* ${updated.title}\n⏳ Ожидается подтверждение накладной бухгалтерией.`,
            { parse_mode: 'Markdown' }
          ).catch(() => {});
        }
        try {
          const accUsers = await prisma.user.findMany({
            where: { role: { in: ['ACCOUNTANT', 'CHIEF_ACCOUNTANT'] }, telegramId: { not: null } },
            select: { telegramId: true },
          });
          const publicBaseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://ae-project-manager-nu.vercel.app';
          const accMsg =
            `📦 *Товар по Заявке #${updated.id} (${updated.project?.name || 'Без проекта'}, поставщик ${updated.supplierName || 'Не указан'}) принят по факту (${actorName}).*\n` +
            `Требуется подтвердить наличие накладной (ЭДО или бумажный оригинал от складовщика).`;
          await notifyTelegramUsersParallel(
            accUsers.map((a) => a.telegramId),
            accMsg,
            {
              parse_mode: 'Markdown',
              reply_markup: {
                inline_keyboard: [[{ text: '🔗 Открыть в приложении', url: `${publicBaseUrl}/?tab=purchases&purchaseId=${updated.id}` }]],
              },
            }
          );
          await sendWebPushByRoles(['ACCOUNTANT', 'CHIEF_ACCOUNTANT'], {
            title: `📑 Заявка #${updated.id} ожидает накладную`,
            body: `${updated.title} — товар принят (${actorName}), отметьте ЭДО или бумажную накладную`,
            url: '/?tab=purchases',
          });
        } catch (accErr) {
          console.error('Notify accountants on RECEIVED_PENDING_DOCS error:', accErr);
        }
      }

      await createAuditLog(
        user.id || null,
        'RECEIVE_PURCHASE_DELIVERY',
        `Приемка ТМЦ по заявке #${purchaseIdNum} (${nextStatus})`
      );
      return NextResponse.json(updated);
    }

    if (action === 'CONFIRM_CLOSING_DOCS') {
      if (!isAccountingRole(user) && user.role !== 'ADMIN') {
        return NextResponse.json({ error: 'Доступно только для бухгалтерии или директора' }, { status: 403 });
      }
      const purchaseIdNum = Number(id);
      const targetPurchase = await prisma.purchaseRequest.findUnique({
        where: { id: purchaseIdNum },
      });
      if (!targetPurchase) {
        return NextResponse.json({ error: 'Заявка не найдена' }, { status: 404 });
      }
      if (!['RECEIVED_PENDING_DOCS', 'DELIVERED'].includes(targetPurchase.status)) {
        return NextResponse.json({ error: 'Подтверждение накладной доступно после фактической приёмки товара' }, { status: 400 });
      }

      const closingDocType = body.closingDocType === 'PAPER_FROM_WAREHOUSE' ? 'PAPER_FROM_WAREHOUSE' : 'EDO';
      const closingDocFileUrl = typeof body.closingDocFileUrl === 'string' && body.closingDocFileUrl.trim()
        ? body.closingDocFileUrl.trim()
        : null;

      if (closingDocFileUrl) {
        await prisma.purchaseWaybill.create({
          data: {
            purchaseId: purchaseIdNum,
            waybillNumber: closingDocType === 'EDO' ? 'ЭДО' : 'Бумажная накладная',
            fileUrl: closingDocFileUrl,
            receivedBy: (user as any).name || user.role,
          },
        });
      }

      const nowAlmaty = new Date(Date.now() + 5 * 60 * 60 * 1000);
      const dd = String(nowAlmaty.getUTCDate()).padStart(2, '0');
      const mm = String(nowAlmaty.getUTCMonth() + 1).padStart(2, '0');
      const hh = String(nowAlmaty.getUTCHours()).padStart(2, '0');
      const min = String(nowAlmaty.getUTCMinutes()).padStart(2, '0');
      const actorName = (user as any).name || user.role;
      const docLabel = closingDocType === 'EDO' ? 'по ЭДО' : 'бумажный оригинал от складовщика';
      const closeNote = `📑 Бухгалтерия подтвердила наличие накладной: ${docLabel} (${actorName} — ${dd}.${mm} ${hh}:${min})`;
      const nextInvoiceComment = [targetPurchase.invoiceComment, closeNote].filter(Boolean).join('\n');

      const updated = await prisma.purchaseRequest.update({
        where: { id: purchaseIdNum },
        data: {
          status: 'COMPLETED',
          closingDocType,
          closingConfirmedByName: actorName,
          closingConfirmedAt: new Date(),
          invoiceComment: nextInvoiceComment,
          ...(closingDocFileUrl ? { deliveryNoteUrl: closingDocFileUrl } : {}),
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

      await createAuditLog(
        user.id || null,
        'CONFIRM_CLOSING_DOCS',
        `Закрыта накладная по заявке #${purchaseIdNum}: ${docLabel} (${actorName})`
      );

      try {
        const supplyUsers = await prisma.user.findMany({
          where: { role: 'SUPPLY', telegramId: { not: null } },
          select: { telegramId: true },
        });
        const publicBaseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://ae-project-manager-nu.vercel.app';
        const closeMsg = `📑 *Заявка #${updated.id} (${updated.project?.name || 'Без проекта'}) полностью закрыта бухгалтерией:* накладная подтверждена (${docLabel}).`;
        await notifyTelegramUsersParallel(
          [updated.requester?.telegramId, ...supplyUsers.map((s) => s.telegramId)],
          closeMsg,
          {
            parse_mode: 'Markdown',
            reply_markup: {
              inline_keyboard: [[{ text: '🔗 Открыть в приложении', url: `${publicBaseUrl}/?tab=purchases&purchaseId=${updated.id}` }]],
            },
          }
        );
      } catch (closeTgErr) {
        console.error('TG notify CONFIRM_CLOSING_DOCS error:', closeTgErr);
      }
      return NextResponse.json(updated);
    }

    if (action === 'MARK_ITEM_FROM_STOCK' && itemId) {
      if (!isWarehouseRole(user) && !['ADMIN', 'MANAGER'].includes(user.role)) {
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

    if (action === 'ATTACH_RECEIPTS') {
      const isAuthorUser = Boolean(currentPurchase.requesterId && currentPurchase.requesterId === user.id);
      if (!isAuthorUser && !isAccountingRole(user) && user.role !== 'ADMIN') {
        return NextResponse.json({ error: 'Прикрепить чек может только автор заявки, бухгалтерия или директор' }, { status: 403 });
      }
      const incomingUrls: string[] = Array.isArray(body.receiptFileUrls)
        ? body.receiptFileUrls.map((u: any) => String(u || '').trim()).filter(Boolean)
        : body.receiptFileUrl && String(body.receiptFileUrl).trim()
          ? [String(body.receiptFileUrl).trim()]
          : [];
      if (incomingUrls.length === 0) {
        return NextResponse.json({ error: 'Не переданы файлы чеков' }, { status: 400 });
      }
      const existingUrls = parseReceiptFileUrls(currentPurchase.receiptFileUrl);
      const mergedUrls = Array.from(new Set([...existingUrls, ...incomingUrls]));
      const serialized = serializeReceiptFileUrls(mergedUrls);

      const updated = await prisma.purchaseRequest.update({
        where: { id: currentPurchase.id },
        data: { receiptFileUrl: serialized },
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
      await createAuditLog(
        user.id || null,
        'ATTACH_PURCHASE_RECEIPT',
        `Прикреплен чек к заявке #${currentPurchase.id} (всего чеков: ${mergedUrls.length})`
      );
      return NextResponse.json(updated);
    }

    if (action === 'REPLACE_MAIN_INVOICE') {
      if (!isWarehouseRole(user) && user.role !== 'ADMIN') {
        return NextResponse.json({ error: 'Только Снабженец, Склад или Директор может заменить счет' }, { status: 403 });
      }
      const paidStatuses = ['PAID', 'PAID_AND_ORDERED', 'IN_TRANSIT', 'PARTIALLY_DELIVERED', 'DELIVERED', 'AWAITING_ACT', 'COMPLETED'];
      if (paidStatuses.includes(currentPurchase.status) || currentPurchase.paidAt !== null) {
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

      const nextAmount = amount !== undefined && amount !== '' ? parseMoney(amount) : currentPurchase.amount;
      if (isForbiddenOfficeFile(body.invoiceFileUrl)) {
        return NextResponse.json({ error: FORBIDDEN_OFFICE_INVOICE_ERROR }, { status: 400 });
      }
      const nextFileUrl = body.invoiceFileUrl ? String(body.invoiceFileUrl).trim() : currentPurchase.invoiceFileUrl;
      const nextSupplier = supplierName !== undefined ? (String(supplierName).trim() || null) : currentPurchase.supplierName;
      const nextNumber = invoiceNumber !== undefined ? (String(invoiceNumber).trim() || null) : currentPurchase.invoiceNumber;
      const baseComment = body.invoiceComment !== undefined ? String(body.invoiceComment).trim() : (currentPurchase.invoiceComment || '');
      const nextComment = [baseComment, auditNote].filter(Boolean).join('\n');

      const wasApproved = currentPurchase.status === 'APPROVED_FOR_PAYMENT';
      const updated = await prisma.purchaseRequest.update({
        where: { id: currentPurchase.id },
        data: {
          invoiceFileUrl: nextFileUrl,
          stampedFileUrl: null,
          amount: nextAmount,
          supplierName: nextSupplier,
          invoiceNumber: nextNumber,
          invoiceComment: nextComment,
          ...(wasApproved
            ? {
                status: 'PENDING_PAYMENT_APPROVAL',
                approvedById: null,
                approvedByName: null,
                approvedAt: null,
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

      if (wasApproved) {
        try {
          const admins = await prisma.user.findMany({ where: { role: 'ADMIN', telegramId: { not: null } } });
          const msg =
            `🔄 *В заявке №${updated.id} снабженец заменил счёт — требуется повторное утверждение*\n\n` +
            `• *Проект:* ${updated.project?.name || 'Не указан'}\n` +
            `• *Позиция:* ${updated.title}\n` +
            `• *Поставщик:* ${updated.supplierName || 'Не указан'}\n` +
            `• *Сумма:* ${formatMoney(updated.amount)}\n` +
            `• *Кто заменил:* ${actorName}`;
          const kb = {
            inline_keyboard: [[
              { text: '✅ Утвердить счет к оплате', callback_data: `pur_approve_inv_${updated.id}` },
              { text: '❌ Отклонить', callback_data: `pur_reject_${updated.id}` },
            ]],
          };
          for (const a of admins) {
            if (a.telegramId) await sendTelegramMessage(a.telegramId, msg, { parse_mode: 'Markdown', reply_markup: kb }).catch(() => {});
          }
          await sendWebPushByRoles(['ADMIN'], {
            title: `🔄 Заменён счёт в заявке №${updated.id}`,
            body: `${updated.title} (${formatMoney(updated.amount)}) — требуется повторное утверждение`,
            url: '/?tab=purchases',
          });
        } catch (tgErr) {
          console.error('TG notify REPLACE_MAIN_INVOICE error:', tgErr);
        }
      }

      await createAuditLog(user.id || null, 'REPLACE_PURCHASE_INVOICE', `Заменен основной счет по заявке #${updated.id} (${actorName})`);
      await Promise.allSettled([
        deleteBlobIfUnused(currentPurchase.invoiceFileUrl, nextFileUrl),
        deleteBlobIfUnused(currentPurchase.stampedFileUrl, null),
      ]);
      return NextResponse.json(updated);
    }

    if (action === 'DELETE_MAIN_INVOICE') {
      if (!isWarehouseRole(user) && user.role !== 'ADMIN') {
        return NextResponse.json({ error: 'Только Снабженец, Склад или Директор может удалить счет' }, { status: 403 });
      }
      const paidStatuses = ['PAID', 'PAID_AND_ORDERED', 'IN_TRANSIT', 'PARTIALLY_DELIVERED', 'DELIVERED', 'AWAITING_ACT', 'COMPLETED'];
      if (paidStatuses.includes(currentPurchase.status) || currentPurchase.paidAt !== null) {
        return NextResponse.json({ error: 'Нельзя удалить уже оплаченный счёт' }, { status: 400 });
      }
      const subInvCount = await prisma.purchaseInvoice.count({ where: { purchaseId: currentPurchase.id } });
      const updated = await prisma.purchaseRequest.update({
        where: { id: currentPurchase.id },
        data: {
          invoiceFileUrl: null,
          stampedFileUrl: null,
          invoiceNumber: null,
          approvedById: null,
          approvedByName: null,
          approvedAt: null,
          ...(subInvCount === 0 ? { status: 'IN_SUPPLY' } : {}),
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
      await createAuditLog(user.id || null, 'DELETE_PURCHASE_INVOICE', `Удален основной счет по заявке #${updated.id}`);
      await deleteBlobsIfUnused([currentPurchase.invoiceFileUrl, currentPurchase.stampedFileUrl]);
      return NextResponse.json(updated);
    }

    if (action === 'CONVERT_TO_CASH') {
      const isAuthor = Boolean(currentPurchase.requesterId && currentPurchase.requesterId === user.id);
      if (!isAuthor && !isWarehouseRole(user) && user.role !== 'ADMIN') {
        return NextResponse.json({ error: 'Перевести заявку на наличные может автор, снабженец, склад или директор' }, { status: 403 });
      }
      if (!['NEW', 'IN_SUPPLY', 'IN_PROCUREMENT'].includes(currentPurchase.status) || currentPurchase.paidAt !== null) {
        return NextResponse.json({ error: 'Перевод на наличные доступен только для неоплаченных заявок в статусе Новая или В снабжении' }, { status: 400 });
      }
      if (currentPurchase.type === 'EXPENSE' || currentPurchase.isReimbursement) {
        return NextResponse.json({ error: 'Заявка уже находится в режиме наличных / подотчёта' }, { status: 400 });
      }

      const cashMode = body.cashMode === 'REIMBURSEMENT' ? 'REIMBURSEMENT' : 'SUPPLY_CASH';
      const nextReceiptUrl = typeof body.receiptFileUrl === 'string' && body.receiptFileUrl.trim()
        ? body.receiptFileUrl.trim()
        : null;
      const nextAmount = body.amount !== undefined && body.amount !== '' ? parseMoney(body.amount) : currentPurchase.amount;

      if (cashMode === 'REIMBURSEMENT' && (!nextReceiptUrl || nextAmount <= 0)) {
        return NextResponse.json({ error: 'Для возмещения за свой счёт прикрепите чек и укажите сумму' }, { status: 400 });
      }

      const nowAlmaty = new Date(Date.now() + 5 * 60 * 60 * 1000);
      const dd = String(nowAlmaty.getUTCDate()).padStart(2, '0');
      const mm = String(nowAlmaty.getUTCMonth() + 1).padStart(2, '0');
      const hh = String(nowAlmaty.getUTCHours()).padStart(2, '0');
      const min = String(nowAlmaty.getUTCMinutes()).padStart(2, '0');
      const actorName = (user as any).name || user.role;
      const historyLine = `🔄 Режим изменён с безнала на «Наличные / Подотчёт» (${actorName} — ${dd}.${mm} ${hh}:${min})`;
      const nextComment = [currentPurchase.invoiceComment, historyLine].filter(Boolean).join('\n');

      const nextStatus =
        cashMode === 'REIMBURSEMENT'
          ? 'PENDING_PAYMENT_APPROVAL'
          : nextReceiptUrl
            ? 'IN_TRANSIT'
            : 'IN_SUPPLY';

      let nextRequesterId = currentPurchase.requesterId;
      if (cashMode === 'REIMBURSEMENT' && body.reimburseUserId) {
        const candId = Number(body.reimburseUserId);
        if (candId > 0 && candId !== 999) nextRequesterId = candId;
      }

      const updated = await prisma.purchaseRequest.update({
        where: { id: currentPurchase.id },
        data: {
          type: 'EXPENSE',
          isReimbursement: cashMode === 'REIMBURSEMENT',
          isService: false,
          amount: nextAmount,
          receiptFileUrl: nextReceiptUrl || currentPurchase.receiptFileUrl,
          invoiceFileUrl: null,
          invoiceNumber: null,
          stampedFileUrl: null,
          poaEmployeeId: null,
          poaEmployeeName: null,
          poaNumber: null,
          poaDate: null,
          poaFileUrl: null,
          poaIssuedTo: null,
          poaIsEdo: false,
          poaDeliveryMethod: 'STANDARD',
          supplierEdoAddress: null,
          edoEmail: null,
          requesterId: nextRequesterId,
          status: nextStatus,
          ...(nextStatus === 'IN_TRANSIT' ? { inTransitAt: new Date() } : {}),
          invoiceComment: nextComment,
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

      await deleteBlobsIfUnused([currentPurchase.invoiceFileUrl, currentPurchase.stampedFileUrl]);

      if (updated.receiptFileUrl) {
        const baked = await generateAndSaveBakedReceiptPdf(updated.id, actorName).catch(() => null);
        if (baked?.url) {
          (updated as any).stampedFileUrl = baked.url;
        }
      }

      if (nextStatus === 'IN_TRANSIT') {
        await createOrUpdateWarehouseTask(updated.id).catch(() => {});
        await completeSupplyTask(updated.id).catch(() => {});
        try {
          const publicBaseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://ae-project-manager-nu.vercel.app';
          const openKb = {
            inline_keyboard: [[{ text: '🔗 Открыть в приложении', url: `${publicBaseUrl}/?tab=purchases&purchaseId=${updated.id}` }]],
          };
          if (updated.requester?.telegramId) {
            await sendTelegramMessage(
              updated.requester.telegramId,
              `🧾 *Заявка #${updated.id} (${updated.project?.name || 'Без проекта'}) куплена за наличные по чеку (${formatMoney(updated.amount)}) и передаётся на склад/объект.*`,
              { parse_mode: 'Markdown', reply_markup: openKb }
            ).catch(() => {});
          }
          const accUsers = await prisma.user.findMany({
            where: { role: { in: ['ACCOUNTANT', 'CHIEF_ACCOUNTANT'] }, telegramId: { not: null } },
            select: { telegramId: true },
          });
          await notifyTelegramUsersParallel(
            accUsers.map((a) => a.telegramId),
            `🧾 *Заявка #${updated.id} (${updated.project?.name || 'Без проекта'}) закрыта чеком из подотчётных наличных на сумму ${formatMoney(updated.amount)} (${actorName}).*\nОплата с расчётного счёта не требуется (чек добавлен для авансового отчёта).`,
            { parse_mode: 'Markdown', reply_markup: openKb }
          );
        } catch (cashTgErr) {
          console.error('TG notify SUPPLY_CASH error:', cashTgErr);
        }
      } else if (nextStatus === 'PENDING_PAYMENT_APPROVAL') {
        try {
          const publicBaseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://ae-project-manager-nu.vercel.app';
          const openKb = {
            inline_keyboard: [[{ text: '🔗 Открыть в приложении', url: `${publicBaseUrl}/?tab=purchases&purchaseId=${updated.id}` }]],
          };
          const [admins, supplyUsers] = await Promise.all([
            prisma.user.findMany({
              where: { role: 'ADMIN', id: { not: 17 }, login: { not: 'as.bykayeva' }, telegramId: { not: null } },
              select: { telegramId: true },
            }),
            prisma.user.findMany({
              where: { role: 'SUPPLY', telegramId: { not: null } },
              select: { telegramId: true },
            }),
          ]);
          const msg =
            `💳 *Заявка #${updated.id} переведена на возмещение (за свой счёт)*\n\n` +
            `*Проект:* ${updated.project?.name || 'Без проекта'}\n` +
            `*Позиция:* ${updated.title}\n` +
            `*Сумма:* ${formatMoney(updated.amount)}\n` +
            `*Получатель:* ${updated.requester?.name || actorName}`;
          await notifyTelegramUsersParallel(
            admins.map((a) => a.telegramId),
            msg,
            { parse_mode: 'Markdown', reply_markup: openKb }
          );
          if (isAuthor) {
            await notifyTelegramUsersParallel(
              supplyUsers.map((s) => s.telegramId),
              `🔄 Заявка #${updated.id} (${updated.project?.name || 'Без проекта'}) переведена заявителем на наличный расчёт по чеку — подбор безналичного счёта больше не требуется.`,
              { parse_mode: 'Markdown', reply_markup: openKb }
            );
          }
        } catch (tgErr) {
          console.error('TG notify CONVERT_TO_CASH error:', tgErr);
        }
      } else if (isAuthor) {
        try {
          const publicBaseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://ae-project-manager-nu.vercel.app';
          const supplyUsers = await prisma.user.findMany({
            where: { role: 'SUPPLY', telegramId: { not: null } },
            select: { telegramId: true },
          });
          await notifyTelegramUsersParallel(
            supplyUsers.map((s) => s.telegramId),
            `🔄 Заявка #${updated.id} (${updated.project?.name || 'Без проекта'}) переведена заявителем на наличный расчёт по чеку — подбор безналичного счёта больше не требуется.`,
            {
              parse_mode: 'Markdown',
              reply_markup: {
                inline_keyboard: [[{ text: '🔗 Открыть в приложении', url: `${publicBaseUrl}/?tab=purchases&purchaseId=${updated.id}` }]],
              },
            }
          );
        } catch (tgErr) {
          console.error('TG notify CONVERT_TO_CASH supply error:', tgErr);
        }
      }

      await createAuditLog(
        user.id || null,
        'CONVERT_TO_CASH',
        `Заявка #${updated.id} переведена с безнала на наличные (${cashMode === 'REIMBURSEMENT' ? 'за свой счёт' : 'подотчёт снабжения'}, статус: ${nextStatus})`
      );
      return NextResponse.json(updated);
    }

    if (user.role === 'MANAGER' && !status && ['COMPLETED', 'REJECTED'].includes(currentPurchase.status)) {
      return NextResponse.json(
        { error: 'Нельзя редактировать уже закрытую или отклонённую заявку' },
        { status: 403 }
      );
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

    const getPurchaseStageRank = (st: string): number => {
      switch (st) {
        case 'PENDING_DEPARTMENT_HEAD': return 0;
        case 'NEW':
        case 'PENDING_APPROVAL':
        case 'PENDING': return 1;
        case 'IN_SUPPLY':
        case 'IN_PROCUREMENT': return 2;
        case 'PENDING_PAYMENT_APPROVAL': return 3;
        case 'APPROVED_FOR_PAYMENT':
        case 'APPROVED': return 4;
        case 'PAID':
        case 'PAID_AND_ORDERED':
        case 'IN_PRODUCTION':
        case 'ON_ORDER':
        case 'POA_ISSUED':
        case 'AWAITING_ACT': return 5;
        case 'IN_TRANSIT':
        case 'PARTIALLY_DELIVERED': return 6;
        case 'DELIVERED':
        case 'RECEIVED_PENDING_DOCS':
        case 'COMPLETED': return 7;
        default: return -1;
      }
    };

    const currentRank = getPurchaseStageRank(currentPurchase.status);
    const targetRank = status ? getPurchaseStageRank(status) : -1;

    // Security check: Strict role enforcement per lifecycle stage
    const isAdminManualOverride = user.role === 'ADMIN' && Boolean(body.manualStatusOverride);
    if (status && status !== currentPurchase.status && !isAdminManualOverride) {
      if (targetRank >= 0 && currentRank >= 0 && targetRank < currentRank) {
        return NextResponse.json(
          { error: 'Заявка уже перешла на следующий этап. Обновите страницу.' },
          { status: 409 }
        );
      }
      const isDeptTransition =
        currentPurchase.status === 'PENDING_DEPARTMENT_HEAD' &&
        ['IN_SUPPLY', 'PENDING_PAYMENT_APPROVAL', 'APPROVED_FOR_PAYMENT', 'REJECTED'].includes(status);
      if (isDeptTransition) {
        if (!canApproveTripDepartment(user as any, currentPurchase.department)) {
          return NextResponse.json({ error: 'Согласовать заявку может только руководитель соответствующего направления или Директор' }, { status: 403 });
        }
      } else {
        if ((status === 'IN_SUPPLY' || status === 'IN_PROCUREMENT') && ['NEW', 'PENDING_APPROVAL', 'PENDING'].includes(currentPurchase.status)) {
          if (!['SUPPLY', 'ADMIN'].includes(user.role)) {
            return NextResponse.json({ error: 'Только Снабженец или Директор может взять заявку в работу' }, { status: 403 });
          }
        }
        if (status === 'PENDING_PAYMENT_APPROVAL' && !['SUPPLY', 'ADMIN'].includes(user.role)) {
          return NextResponse.json({ error: 'Только Снабженец или Директор может передавать счет на утверждение' }, { status: 403 });
        }
      }
      if (status === 'APPROVED_FOR_PAYMENT' && (user.role !== 'ADMIN' || isAsiyaAccount(user))) {
        return NextResponse.json({ error: 'Только Директор (Быкаев Канат или Быкаев Жанат) имеет право утверждать счета к оплате' }, { status: 403 });
      }
      if (status === 'REJECTED' && currentPurchase.status === 'PENDING_PAYMENT_APPROVAL' && user.role !== 'ADMIN') {
        return NextResponse.json({ error: 'Только Директор имеет право отклонять счет на утверждении' }, { status: 403 });
      }
      if ((status === 'PAID_AND_ORDERED' || status === 'PAID' || status === 'PAID_EXPENSE') && !isChiefAccountantUser(user)) {
        return NextResponse.json({ error: 'Только Главный бухгалтер или Директор имеет право подтверждать оплату счетов' }, { status: 403 });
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

    const hasPoaPayload =
      status === 'POA_ISSUED' ||
      poaNumber !== undefined ||
      poaFileUrl !== undefined ||
      poaIssuedTo !== undefined ||
      poaDate !== undefined ||
      poaIsEdo !== undefined;

    if (hasPoaPayload) {
      if (!['ACCOUNTANT', 'CHIEF_ACCOUNTANT', 'ADMIN'].includes(user.role)) {
        return NextResponse.json({ error: 'Доступно только для бухгалтерии или директора' }, { status: 403 });
      }
      if (user.role !== 'ADMIN' && currentPurchase.requesterId && user.id === currentPurchase.requesterId) {
        return NextResponse.json({ error: 'Автор заявки не может самостоятельно оформлять доверенность' }, { status: 403 });
      }
      if (currentPurchase.isService && isService !== false) {
        return NextResponse.json({ error: 'Доверенность Д-1 не оформляется на услуги' }, { status: 400 });
      }
    }

    const isAuthor = Boolean(currentPurchase.requesterId && currentPurchase.requesterId === user.id);
    const isPurchasePaidOrClosed =
      currentPurchase.paidAt !== null ||
      ['PAID', 'PAID_AND_ORDERED', 'POA_ISSUED', 'IN_TRANSIT', 'PARTIALLY_DELIVERED', 'RECEIVED_PENDING_DOCS', 'DELIVERED', 'AWAITING_ACT', 'COMPLETED', 'PAID_EXPENSE'].includes(currentPurchase.status);
    if (
      isPurchasePaidOrClosed &&
      !['ADMIN', 'CHIEF_ACCOUNTANT'].includes(user.role) &&
      !isChiefAccountantUser(user) &&
      isAuthor &&
      status === undefined &&
      !hasPoaPayload &&
      (title !== undefined || amount !== undefined || projectId !== undefined || fileUrl !== undefined)
    ) {
      return NextResponse.json(
        { error: 'Редактирование оплаченной заявки доступно только Директору, Админу или Главному бухгалтеру' },
        { status: 403 }
      );
    }

    const data: any = {};
    if (status !== undefined) data.status = status;
    if (discipline !== undefined && ['KIP', 'ELECTRO', 'GENERAL'].includes(discipline)) data.discipline = discipline;
    if (title !== undefined) data.title = title;
    if (amount !== undefined) data.amount = parseMoney(amount);
    if (projectId !== undefined) data.projectId = projectId ? Number(projectId) : null;
    if (fileUrl !== undefined) data.fileUrl = fileUrl;

    if (supplierName !== undefined) data.supplierName = supplierName;
    if (isFirstTimeSupplier !== undefined) data.isFirstTimeSupplier = Boolean(isFirstTimeSupplier);
    if (supplierEdoAddress !== undefined) data.supplierEdoAddress = supplierEdoAddress ? String(supplierEdoAddress).trim() : null;
    if (edoEmail !== undefined) {
      if (['ENGINEER', 'ASSEMBLER'].includes(user.role) && currentPurchase.requesterId !== user.id && currentPurchase.poaEmployeeId !== user.id) {
        return NextResponse.json({ error: 'Вы можете редактировать почту ЭДО только в своих заявках' }, { status: 403 });
      }
      data.edoEmail = edoEmail ? String(edoEmail).trim() : null;
    }
    if (poaEmployeeId !== undefined) data.poaEmployeeId = poaEmployeeId ? Number(poaEmployeeId) : null;
    if (poaEmployeeName !== undefined) data.poaEmployeeName = poaEmployeeName ? String(poaEmployeeName).trim() : null;
    if (poaDeliveryMethod !== undefined) {
      data.poaDeliveryMethod = poaDeliveryMethod === 'EDO' ? 'EDO' : 'STANDARD';
      if (poaIsEdo === undefined) {
        data.poaIsEdo = poaDeliveryMethod === 'EDO';
      }
    }
    const effectiveIsService = isService !== undefined ? Boolean(isService) : Boolean(currentPurchase.isService);
    if (isService !== undefined) {
      data.isService = Boolean(isService);
    }
    if (effectiveIsService) {
      data.poaEmployeeId = null;
      data.poaEmployeeName = null;
      data.poaNumber = null;
      data.poaDate = null;
      data.poaFileUrl = null;
      data.poaIssuedTo = null;
      data.poaIsEdo = false;
      data.poaDeliveryMethod = 'STANDARD';
      data.supplierEdoAddress = null;
      data.edoEmail = null;
      if (Boolean(isService)) {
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
    if (invoiceComment !== undefined && (['MANAGER', 'SUPPLY', 'ADMIN', 'ACCOUNTANT', 'CHIEF_ACCOUNTANT'].includes(user.role) || currentPurchase.requesterId === user.id)) {
      data.invoiceComment = invoiceComment ? String(invoiceComment).trim() : null;
    }
    if (invoiceFileUrl !== undefined) {
      if (isForbiddenOfficeFile(invoiceFileUrl)) {
        return NextResponse.json({ error: FORBIDDEN_OFFICE_INVOICE_ERROR }, { status: 400 });
      }
      data.invoiceFileUrl = invoiceFileUrl;
    }
    if (paymentReceiptUrl !== undefined) data.paymentReceiptUrl = paymentReceiptUrl;

    if (poaNumber !== undefined) data.poaNumber = poaNumber;
    if (poaDate !== undefined) data.poaDate = poaDate ? new Date(poaDate) : null;
    if (poaFileUrl !== undefined) data.poaFileUrl = poaFileUrl;
    if (poaIssuedTo !== undefined) data.poaIssuedTo = poaIssuedTo;
    if (poaIsEdo !== undefined) data.poaIsEdo = Boolean(poaIsEdo);
    if (deliveryNoteUrl !== undefined) data.deliveryNoteUrl = deliveryNoteUrl;

    const poaFileAttached =
      !effectiveIsService &&
      poaFileUrl !== undefined &&
      Boolean(poaFileUrl) &&
      poaFileUrl !== currentPurchase.poaFileUrl;

    if (poaFileAttached) {
      const nowAlmaty = new Date(Date.now() + 5 * 60 * 60 * 1000);
      const dd = String(nowAlmaty.getUTCDate()).padStart(2, '0');
      const mm = String(nowAlmaty.getUTCMonth() + 1).padStart(2, '0');
      const hh = String(nowAlmaty.getUTCHours()).padStart(2, '0');
      const min = String(nowAlmaty.getUTCMinutes()).padStart(2, '0');
      const actorName = (user as any).name || user.role;
      const poaNote = `📜 Бухгалтерия прикрепила доверенность Д-1 (${actorName} — ${dd}.${mm} ${hh}:${min})`;
      const baseComment = data.invoiceComment !== undefined ? data.invoiceComment : currentPurchase.invoiceComment;
      data.invoiceComment = baseComment ? `${baseComment}\n${poaNote}` : poaNote;
    }

    const isAdminRollback = isAdminManualOverride && status !== undefined && status !== currentPurchase.status && targetRank >= 0 && currentRank >= 0 && targetRank < currentRank;

    if (isAdminRollback) {
      if (targetRank < 7) {
        data.deliveredAt = null;
        data.receivedByUserId = null;
        data.deliveryNoteUrl = null;
        data.actAcceptedAt = null;
        data.actFileUrl = null;
        data.actNumber = null;
        data.actIsEdo = false;
        await prisma.purchaseItem.updateMany({
          where: { purchaseId: Number(id) },
          data: { deliveredQty: 0 },
        });
      }
      if (targetRank < 6) {
        data.inTransitAt = null;
      }
      if (targetRank < 5) {
        data.paidAt = null;
        data.paymentReceiptUrl = null;
      }
      if (targetRank < 4) {
        data.approvedAt = null;
        data.approvedById = null;
        data.approvedByName = null;
      }
      if (targetRank < 2) {
        data.inWorkAt = null;
      }
      if (targetRank === 0) {
        data.deptHeadApprovedAt = null;
        data.deptHeadName = null;
      }
      if (currentRank === 7 && currentPurchase.taskId) {
        await prisma.task.update({
          where: { id: currentPurchase.taskId },
          data: { status: 'IN_PROGRESS' },
        }).catch(() => {});
      }
    }

    // Автоматическая фиксация ответственных и таймстемпов при смене статусов
    if (!isAdminRollback && currentPurchase.status === 'PENDING_DEPARTMENT_HEAD' && status && status !== 'REJECTED') {
      data.deptHeadApprovedAt = new Date();
      data.deptHeadName = (user as any).name || 'Руководитель направления';
      if (currentPurchase.isReimbursement && !isAdminManualOverride && !(status === 'APPROVED_FOR_PAYMENT' && user.role === 'ADMIN' && !isAsiyaAccount(user))) {
        data.status = 'PENDING_PAYMENT_APPROVAL';
      }
    }
    if (!isAdminRollback && (status === 'IN_PROCUREMENT' || status === 'IN_SUPPLY')) {
      data.supplyUserId = currentPurchase.status === 'PENDING_DEPARTMENT_HEAD' ? null : (user.id || currentPurchase.supplyUserId);
      if (!currentPurchase.inWorkAt) data.inWorkAt = new Date();
    }
    if (!isAdminRollback && status === 'APPROVED_FOR_PAYMENT') {
      data.approvedAt = currentPurchase.approvedAt || new Date();
      if (user.role === 'ADMIN') {
        data.approvedById = user.id > 0 && user.id !== 999 ? user.id : currentPurchase.approvedById;
        data.approvedByName = formatDirectorSignature((user as any).name, (user as any).title);
      }
    }
    if (!isAdminRollback && (status === 'PAID_AND_ORDERED' || status === 'PAID' || status === 'PAID_EXPENSE')) {
      data.paidAt = currentPurchase.paidAt || new Date();
      if (status !== 'PAID_EXPENSE' && !isAdminManualOverride) {
        if (currentPurchase.isConfidential) {
          data.status = 'COMPLETED';
          data.deliveredAt = new Date();
          data.closingDocType = 'CONFIDENTIAL_WORKS';
        } else if (currentPurchase.isReimbursement) {
          data.status = 'COMPLETED';
          data.deliveredAt = new Date();
        } else if (currentPurchase.type === 'NO_RECEIPT_TRANSFER') {
          data.status = 'COMPLETED';
          data.deliveredAt = new Date();
          data.closingDocType = 'NO_RECEIPT_TRANSFER';
        } else if (currentPurchase.isService || data.isService) {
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
    if (!isAdminRollback && status === 'AWAITING_ACT') {
      data.paidAt = currentPurchase.paidAt || new Date();
    }
    if (!isAdminRollback && status === 'IN_TRANSIT') {
      data.inTransitAt = currentPurchase.inTransitAt || new Date();
    }
    if (!isAdminRollback && (status === 'DELIVERED' || status === 'COMPLETED')) {
      data.deliveredAt = currentPurchase.deliveredAt || new Date();
      if (status === 'DELIVERED') {
        data.receivedByUserId = currentPurchase.receivedByUserId || (user.id && user.id > 0 && user.id !== 999 ? user.id : null);
      } else if (currentPurchase.isService || data.isService) {
        data.actAcceptedAt = currentPurchase.actAcceptedAt || new Date();
      }
    }

    if (Array.isArray(items)) {
      const existingItems = await prisma.purchaseItem.findMany({ where: { purchaseId: Number(id) } });
      const existingIds = new Set(existingItems.map((it) => it.id));
      const incomingIds = new Set(items.filter((it: any) => it.id && existingIds.has(Number(it.id))).map((it: any) => Number(it.id)));
      const toDelete = existingItems.filter((it) => !incomingIds.has(it.id)).map((it) => it.id);
      if (toDelete.length > 0) {
        await prisma.purchaseItem.deleteMany({ where: { id: { in: toDelete } } });
      }
      for (const it of items) {
        const qty = Number(it.quantity) || 1;
        const price = Number(it.price) || 0;
        const total = Number(it.total) || qty * price;
        const itemPayload = {
          name: String(it.name || '').trim(),
          quantity: qty,
          unit: String(it.unit || 'шт').trim(),
          price,
          total,
        };
        if (it.id && existingIds.has(Number(it.id))) {
          await prisma.purchaseItem.update({
            where: { id: Number(it.id) },
            data: itemPayload,
          });
        } else if (itemPayload.name) {
          await prisma.purchaseItem.create({
            data: { purchaseId: Number(id), ...itemPayload },
          });
        }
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

    if (
      status &&
      status !== currentPurchase.status &&
      (currentPurchase.status === 'PENDING_DEPARTMENT_HEAD' || ['COMPLETED', 'DELIVERED', 'REJECTED'].includes(updated.status))
    ) {
      await prisma.task.updateMany({
        where: { description: { contains: `[PUR_DEPT_${updated.id}]` } },
        data: { status: 'DONE' },
      }).catch(() => {});
    }

    const poaChanged =
      (poaEmployeeId !== undefined && (poaEmployeeId ? Number(poaEmployeeId) : null) !== currentPurchase.poaEmployeeId) ||
      (poaEmployeeName !== undefined && (poaEmployeeName ? String(poaEmployeeName).trim() : null) !== currentPurchase.poaEmployeeName) ||
      (poaDeliveryMethod !== undefined && (poaDeliveryMethod === 'EDO' ? 'EDO' : 'STANDARD') !== currentPurchase.poaDeliveryMethod) ||
      (poaIsEdo !== undefined && Boolean(poaIsEdo) !== currentPurchase.poaIsEdo);

    const isPaidStage =
      currentPurchase.paidAt !== null ||
      ['PAID', 'PAID_AND_ORDERED', 'IN_PRODUCTION', 'ON_ORDER', 'POA_ISSUED', 'IN_TRANSIT', 'PARTIALLY_DELIVERED'].includes(updated.status);

    if (poaChanged && isPaidStage && !updated.isService) {
      try {
        const accountants = await prisma.user.findMany({
          where: { role: { in: ['ACCOUNTANT', 'CHIEF_ACCOUNTANT'] }, telegramId: { not: null } },
        });
        const poaFmt = (updated.poaIsEdo || updated.poaDeliveryMethod === 'EDO')
          ? `По ЭДО${(updated.edoEmail || updated.supplierEdoAddress) ? ` (${updated.edoEmail || updated.supplierEdoAddress})` : ''}`
          : 'Общепринятый вариант (бумажный)';
        const poaUpdMsg =
          `📑 *Уточнены данные по доверенности Д-1 (Заявка #${updated.id})*\n\n` +
          `*Проект:* ${updated.project?.name || 'Не указан'}\n` +
          `*ТМЦ:* ${updated.title}\n` +
          `*Получатель Д-1:* ${updated.poaEmployeeName || updated.poaIssuedTo || 'Не указан'}\n` +
          `*Формат Д-1:* ${poaFmt}\n` +
          `*Обновил:* ${(user as any).name || user.role}`;
        for (const acc of accountants) {
          if (acc.telegramId && acc.id !== user.id) {
            await sendTelegramMessage(acc.telegramId, poaUpdMsg, { parse_mode: 'Markdown' }).catch(() => {});
          }
        }
      } catch (e) {
        console.error('TG notify POA update error:', e);
      }
    }

    if (isAdminRollback && currentRank === 7) {
      await reconcileProjectEstimate(updated.projectId).catch(() => {});
    }

    const poaDocChanged =
      !updated.isService &&
      ((poaFileUrl !== undefined && poaFileUrl !== currentPurchase.poaFileUrl) ||
        (poaNumber !== undefined && poaNumber !== currentPurchase.poaNumber) ||
        poaDate !== undefined ||
        (poaIssuedTo !== undefined && poaIssuedTo !== currentPurchase.poaIssuedTo));

    const shouldRefreshStamp =
      Boolean(updated.invoiceFileUrl) &&
      ((status !== undefined && status !== currentPurchase.status) ||
        poaChanged ||
        poaDocChanged ||
        supplierEdoAddress !== undefined ||
        invoiceFileUrl !== undefined ||
        isAdminRollback);
    if (shouldRefreshStamp) {
      const stampRes = await generateAndSaveStampedInvoice(updated.id, 'main').catch(() => null);
      if (stampRes && stampRes.url !== undefined) {
        (updated as any).stampedFileUrl = stampRes.url;
      } else if (isAdminRollback) {
        (updated as any).stampedFileUrl = null;
      }
      if (poaDocChanged && updated.invoices && updated.invoices.length > 0) {
        for (const subInv of updated.invoices) {
          if (subInv.fileUrl && ['APPROVED_FOR_PAYMENT', 'PAID'].includes(subInv.status)) {
            await generateAndSaveStampedInvoice(subInv.id, 'subinvoice').catch(() => null);
          }
        }
      }
    }

    // Telegram-уведомления по цепочке жизненного цикла
    try {
      if (status && status !== currentPurchase.status && status !== 'PENDING_DEPARTMENT_HEAD') {
        await closeLinkedPurchaseDeptTasks(updated.id);
      }
      if (status && ['COMPLETED', 'REJECTED'].includes(status)) {
        await completeSupplyTask(updated.id);
        await completeWarehouseTask(updated.id);
      }

      if (status && status !== currentPurchase.status && !isAdminRollback) {
        // 1. Взято в работу снабжением -> Уведомляем Снабжение и создаем задачу
        if (status === 'IN_SUPPLY' || status === 'IN_PROCUREMENT' || (currentPurchase.status === 'PENDING_APPROVAL' && status === 'APPROVED')) {
          // Создаем или обновляем производственную задачу снабженцу в проекте
          await createOrUpdateSupplyTask(updated.id);

          const supplyUsers = await prisma.user.findMany({
            where: { role: 'SUPPLY', telegramId: { not: null } }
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
          await sendWebPushByRoles(['SUPPLY'], {
            title: `📦 Заявка #${updated.id} в снабжении`,
            body: `${updated.title} (${updated.project?.name || 'Без проекта'})`,
            url: '/?tab=purchases',
          });
        }

        // 2. Снабженец нашел поставщика и выставил счет (или согласовано возмещение) -> Уведомляем Директора
        if (updated.status === 'PENDING_PAYMENT_APPROVAL') {
          const admins = await prisma.user.findMany({
            where: { role: 'ADMIN', telegramId: { not: null } }
          });
          const publicBaseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://ae-project-manager-nu.vercel.app';
          const docUrl = updated.isReimbursement ? updated.receiptFileUrl : updated.invoiceFileUrl;
          const tgInvoiceLink = docUrl
            ? (docUrl.startsWith('data:') ? `${publicBaseUrl}/api/purchases/invoice-file?id=${updated.id}` : docUrl)
            : '';

          const msg = updated.isReimbursement
            ? `💳 *Заявка на возмещение по чеку #${updated.id}*\n\n` +
              `*Проект:* ${updated.project?.name || 'Не указан'}\n` +
              `*Куплено:* ${updated.title}\n` +
              `*Сумма к возмещению:* ${updated.amount.toLocaleString('ru-RU')} ₸\n` +
              `*Сотрудник:* ${updated.requester?.name || 'Сотрудник'}\n` +
              (tgInvoiceLink ? `📎 [Открыть чек](${tgInvoiceLink})\n` : '') +
              `\n👉 Утвердить возмещение сотруднику?`
            : `📑 *Счет готов к согласованию*\n\n` +
              `*Проект:* ${updated.project?.name}\n` +
              `*ТМЦ:* ${updated.title}\n` +
              `*Поставщик:* ${updated.supplierName || 'Не указан'}\n` +
              `*Номер счета:* ${updated.invoiceNumber || 'б/н'}\n` +
              `*Сумма:* ${updated.amount.toLocaleString('ru-RU')} ₸\n` +
              (updated.plannedDeliveryDate ? `*Срок поставки:* ${updated.plannedDeliveryDate.toLocaleDateString('ru-RU')}\n` : '') +
              (updated.invoiceComment ? `💬 *Комментарий к счету:* ${updated.invoiceComment}\n` : '') +
              (tgInvoiceLink ? `📎 [Открыть счет](${tgInvoiceLink})\n` : '') +
              `\n👉 Подтвердите оплату счета для передачи в бухгалтерию:`;
          
          const invoiceKeyboard = {
            inline_keyboard: [
              [
                { text: updated.isReimbursement ? '💳 Утвердить возмещение' : '💳 Утвердить счет к оплате', callback_data: `pur_approve_inv_${updated.id}` },
                { text: '❌ Отклонить', callback_data: `pur_reject_${updated.id}` }
              ]
            ]
          };

          for (const admin of admins) {
            if (admin.telegramId) await sendTelegramMessage(admin.telegramId, msg, { parse_mode: 'Markdown', reply_markup: invoiceKeyboard });
          }
          await sendWebPushByRoles(['ADMIN'], {
            title: `📑 Счет на согласование #${updated.id}`,
            body: `${updated.title} — ${updated.amount.toLocaleString('ru-RU')} ₸`,
            url: '/?tab=purchases',
          });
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
              ],
              telegramId: { not: null }
            }
          });

          // Если отдельный Главный бухгалтер не назначен, уведомляем бухгалтеров (без ADMIN и не для конфиденциальных)
          const notifyAccountants = chiefAccountants.length > 0 || updated.isConfidential
            ? chiefAccountants 
            : await prisma.user.findMany({ where: { role: 'ACCOUNTANT', telegramId: { not: null } } });

          const publicBaseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://ae-project-manager-nu.vercel.app';
          const tgInvoiceLink = updated.invoiceFileUrl
            ? (updated.invoiceFileUrl.startsWith('data:') ? `${publicBaseUrl}/api/purchases/invoice-file?id=${updated.id}` : updated.invoiceFileUrl)
            : '';

          const msg = `💳 *Счет согласован Директором к оплате!*\n\n` +
            `*Проект:* ${updated.project?.name}\n` +
            `*Поставщик:* ${updated.supplierName || 'Не указан'}\n` +
            `*Счет:* №${updated.invoiceNumber || 'б/н'}\n` +
            `*К оплате:* ${updated.amount.toLocaleString('ru-RU')} ₸\n` +
            (updated.invoiceComment ? `💬 *Комментарий к счету:* ${updated.invoiceComment}\n` : '') +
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
          if (!updated.isConfidential && (updated.status === 'PAID_AND_ORDERED' || updated.status === 'PAID')) {
            const accountants = await prisma.user.findMany({
              where: {
                role: { in: ['ACCOUNTANT', 'CHIEF_ACCOUNTANT'] },
                telegramId: { not: null },
                ...(updated.requesterId ? { id: { not: updated.requesterId } } : {}),
              }
            });
            const poaMethodLabel = updated.poaDeliveryMethod === 'EDO'
              ? `По ЭДО${(updated.edoEmail || updated.supplierEdoAddress) ? ` (${updated.edoEmail || updated.supplierEdoAddress})` : ''}`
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

          if (updated.isConfidential && updated.status === 'COMPLETED') {
            if (updated.requester?.telegramId && canAccessConfidentialWorks(updated.requester)) {
              await sendTelegramMessage(
                updated.requester.telegramId,
                `🔒 *Оплата по категории «Работы» №${updated.id} проведена!*\n\n` +
                `*Проект:* ${updated.project?.name || 'Без проекта'}\n` +
                `*Работы:* ${updated.title}\n` +
                `*Сумма:* ${updated.amount.toLocaleString('ru-RU')} ₸`,
                { parse_mode: 'Markdown' }
              );
            }
          } else if (updated.isReimbursement && updated.status === 'COMPLETED') {
            if (updated.requester?.telegramId) {
              await sendTelegramMessage(
                updated.requester.telegramId,
                `✅ *Возмещение по заявке №${updated.id} перечислено на ваш счет!*\n\n` +
                `*Проект:* ${updated.project?.name || 'Без проекта'}\n` +
                `*Позиция:* ${updated.title}\n` +
                `*Сумма:* ${updated.amount.toLocaleString('ru-RU')} ₸`,
                { parse_mode: 'Markdown' }
              );
            }
          } else if (updated.status === 'AWAITING_ACT') {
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
            where: { role: 'SUPPLY', telegramId: { not: null } }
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

        // 4.6 Груз в пути (IN_TRANSIT) -> Создаем задачу Кладовщику, уведомляем Склад и сотрудника из доверенности (poaEmployeeId)
        if (updated.status === 'IN_TRANSIT') {
          if (!updated.isService) {
            await createOrUpdateWarehouseTask(updated.id);
          }
          const warehouseUsers = await prisma.user.findMany({
            where: { role: 'WAREHOUSE', telegramId: { not: null } }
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

          const itemsCount = updated.items?.length || 0;
          const deliveryDateStr = updated.expectedDeliveryDate
            ? new Date(updated.expectedDeliveryDate).toLocaleDateString('ru-RU')
            : updated.plannedDeliveryDate
              ? new Date(updated.plannedDeliveryDate).toLocaleDateString('ru-RU')
              : 'уточняется';
          const msg = `🚚 *Груз в пути по заявке №${updated.id} (Проект: ${updated.project?.name || 'Складской запас'})*\n\n` +
            `• *ТМЦ:* ${updated.title}\n` +
            `• *Позиций:* ${itemsCount}\n` +
            `• *Поставщик:* ${updated.supplierName || 'Поставщик'}\n` +
            `• *Ожидаемая дата:* ${deliveryDateStr}\n` +
            (updated.poaNumber ? `• *По доверенности:* №${updated.poaNumber} (${updated.poaIssuedTo || ''})\n` : '') +
            `\n👉 Кладовщику: сверьте счет и примите товар на склад:`;

          const keyboard = {
            inline_keyboard: [
              [
                ...(updated.invoiceFileUrl ? [{ text: '📄 Счет', callback_data: `pur_view_inv_${updated.id}` }] : []),
                { text: '📥 Принять на склад', callback_data: `pur_delivered_${updated.id}` }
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

        // 5. Доставлено / Услуга выполнена -> Уведомляем заявителя, завершаем задачи снабжения/склада и сверяем смету
        if (updated.status === 'DELIVERED' || updated.status === 'COMPLETED') {
          await completeSupplyTask(updated.id);
          await completeWarehouseTask(updated.id);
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

    if (poaFileAttached && updated.poaFileUrl) {
      try {
        const warehouseUsers = await prisma.user.findMany({
          where: { role: 'WAREHOUSE', telegramId: { not: null } },
          select: { id: true, telegramId: true },
        });
        const poaAssignee = updated.poaEmployeeId
          ? await prisma.user.findUnique({
              where: { id: updated.poaEmployeeId },
              select: { id: true, telegramId: true },
            })
          : null;

        const tgRecipients = new Set<string>();
        for (const wh of warehouseUsers) {
          if (wh.telegramId) tgRecipients.add(wh.telegramId);
        }
        if (poaAssignee?.telegramId) {
          tgRecipients.add(poaAssignee.telegramId);
        }

        const inTransitTag = updated.status === 'IN_TRANSIT' ? ' (в пути)' : '';
        const poaDateStr = updated.poaDate ? new Date(updated.poaDate).toLocaleDateString('ru-RU') : '';
        const poaAttachMsg =
          `📜 *По заявке №${updated.id}${inTransitTag} бухгалтерия прикрепила доверенность Д-1*\n\n` +
          `*Проект:* ${updated.project?.name || 'Без проекта'}\n` +
          `*ТМЦ:* ${updated.title}\n` +
          `*Поставщик:* ${updated.supplierName || 'Поставщик'}\n` +
          (updated.poaNumber ? `*Номер Д-1:* №${updated.poaNumber}${poaDateStr ? ` от ${poaDateStr}` : ''}\n` : '') +
          (updated.poaIssuedTo || updated.poaEmployeeName ? `*Выдана на:* ${updated.poaIssuedTo || updated.poaEmployeeName}\n` : '') +
          `\n📎 [Скачать доверенность Д-1](${updated.poaFileUrl})`;

        for (const tgId of tgRecipients) {
          await sendTelegramMessage(tgId, poaAttachMsg, { parse_mode: 'Markdown' }).catch(() => {});
        }
        if (process.env.TELEGRAM_ARCHIVE_CHAT_ID && /^https?:\/\//i.test(updated.poaFileUrl)) {
          try {
            const poaRes = await fetch(updated.poaFileUrl, { signal: AbortSignal.timeout(12000) });
            if (poaRes.ok && (poaRes.headers.get('content-type') || '').includes('pdf')) {
              const poaBuf = Buffer.from(await poaRes.arrayBuffer());
              await archivePdfToTelegram(poaBuf, 'Доверенность Д-1', updated.id, updated.project?.name, `poa_${updated.id}.pdf`);
            }
          } catch {
            // ignore archive fetch errors
          }
        }

        const pushBody = `По заявке №${updated.id}${inTransitTag} бухгалтерия прикрепила доверенность Д-1`;
        if (updated.poaEmployeeId) {
          await sendWebPushToUsers([updated.poaEmployeeId], {
            title: '📜 Доверенность Д-1 прикреплена',
            body: pushBody,
            url: '/?tab=purchases',
          });
        }
        await sendWebPushByRoles(['WAREHOUSE'], {
          title: '📜 Доверенность Д-1 прикреплена',
          body: pushBody,
          url: '/?tab=purchases',
        });
      } catch (poaNotifErr) {
        console.error('Error sending POA D-1 attach notifications:', poaNotifErr);
      }
    }

    await createAuditLog(
      user.id || null,
      poaFileAttached ? 'ATTACH_POA_D1' : 'UPDATE_PURCHASE',
      poaFileAttached
        ? `Прикреплена доверенность Д-1 к заявке #${id} (Статус: ${updated.status}, файл: ${updated.poaFileUrl})`
        : `Обновлена заявка #${id} (Статус: ${status || currentPurchase.status})`
    );

    await Promise.allSettled([
      fileUrl !== undefined ? deleteBlobIfUnused(currentPurchase.fileUrl, updated.fileUrl) : Promise.resolve(false),
      invoiceFileUrl !== undefined ? deleteBlobIfUnused(currentPurchase.invoiceFileUrl, updated.invoiceFileUrl) : Promise.resolve(false),
      poaFileUrl !== undefined ? deleteBlobIfUnused(currentPurchase.poaFileUrl, updated.poaFileUrl) : Promise.resolve(false),
      actFileUrl !== undefined ? deleteBlobIfUnused(currentPurchase.actFileUrl, updated.actFileUrl) : Promise.resolve(false),
      paymentReceiptUrl !== undefined ? deleteBlobIfUnused(currentPurchase.paymentReceiptUrl, updated.paymentReceiptUrl) : Promise.resolve(false),
      deliveryNoteUrl !== undefined ? deleteBlobIfUnused(currentPurchase.deliveryNoteUrl, updated.deliveryNoteUrl) : Promise.resolve(false),
    ]);

    return NextResponse.json(updated);
  } catch (error) {
    console.error('PATCH /api/purchases error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const user = await validateAuth(request);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');
    if (!id) {
      return NextResponse.json({ error: 'id is required' }, { status: 400 });
    }
    if (!canAccessConfidentialWorks(user)) {
      const confCheck = await prisma.purchaseRequest.findUnique({
        where: { id: Number(id) },
        select: { isConfidential: true },
      });
      if (confCheck?.isConfidential) {
        return NextResponse.json({ error: 'Доступ запрещён' }, { status: 403 });
      }
    }

    const existing = await prisma.purchaseRequest.findUnique({
      where: { id: Number(id) },
      include: {
        invoices: { select: { id: true, status: true, paidAt: true, fileUrl: true, stampedFileUrl: true } },
        waybills: { select: { fileUrl: true } },
      },
    });
    if (!existing) {
      return NextResponse.json({ error: 'Purchase not found' }, { status: 404 });
    }
    if (existing.isConfidential && !canAccessConfidentialWorks(user)) {
      return NextResponse.json({ error: 'Доступ запрещён' }, { status: 403 });
    }

    const isAuthor = Boolean(existing.requesterId && existing.requesterId === user.id);
    const hasPaidInvoice = (existing.invoices || []).some((inv) => inv.status === 'PAID' || inv.paidAt !== null);
    const isPaidOrClosed = [
      'PAID',
      'PAID_AND_ORDERED',
      'POA_ISSUED',
      'IN_TRANSIT',
      'PARTIALLY_DELIVERED',
      'RECEIVED_PENDING_DOCS',
      'DELIVERED',
      'AWAITING_ACT',
      'COMPLETED',
      'PAID_EXPENSE',
    ].includes(existing.status);
    const canAuthorDelete =
      isAuthor &&
      !isPaidOrClosed &&
      !hasPaidInvoice &&
      existing.paidAt === null;

    if (user.role !== 'ADMIN' && !isChiefAccountantUser(user) && !canAuthorDelete) {
      return NextResponse.json(
        { error: 'Удалить заявку может только Директор, Главбух или её автор до оплаты' },
        { status: 403 }
      );
    }

    await cancelSupplyTask(existing.id);
    await deleteLinkedPurchaseTasks(existing);

    const urlsToCleanup: Array<string | null | undefined> = [
      existing.fileUrl,
      existing.invoiceFileUrl,
      existing.stampedFileUrl,
      existing.paymentReceiptUrl,
      existing.poaFileUrl,
      existing.receiptFileUrl,
      existing.actFileUrl,
      existing.deliveryNoteUrl,
      ...(existing.invoices || []).flatMap((inv) => [inv.fileUrl, inv.stampedFileUrl]),
      ...(existing.waybills || []).map((w) => w.fileUrl),
    ];

    await prisma.purchaseRequest.delete({
      where: { id: Number(id) },
    });

    await deleteBlobsIfUnused(urlsToCleanup);

    await createAuditLog(user.id || null, 'DELETE_PURCHASE', `Удалена заявка #${id} (${(user as any).name || user.role})`);

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/purchases error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
