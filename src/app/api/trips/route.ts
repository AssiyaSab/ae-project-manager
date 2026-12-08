import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { formatDate, parseMoney, formatMoney, formatDirectorSignature } from '@/lib/formatters';

export const dynamic = 'force-dynamic';

import { validateAuth, validateApprover, createAuditLog, isChiefAccountantUser } from '@/lib/auth';
import { calculateTripBudget, canApproveTripDepartment, getWeeklyInitialPeriod, canFinancialApprove, isAccountingRole, resolveManagerDepartment } from '@/lib/tripRules';
import { getTripRatesFromDb } from '@/lib/tripRulesServer';
import { generateAndSaveTripRequestPdf } from '@/lib/bakedTripPdfs';
import { deleteBlobsIfUnused } from '@/lib/blobCleanup';

export async function GET(request: Request) {
  const user = await validateAuth(request);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const { searchParams } = new URL(request.url);
    const page = Math.max(1, Number(searchParams.get('page')) || 1);
    const limit = Math.min(500, Math.max(1, Number(searchParams.get('limit')) || 25));
    const projectIdParam = searchParams.get('projectId');
    const employeeIdParam = searchParams.get('employeeId');
    const approvedByIdParam = searchParams.get('approvedById');
    const statusParam = searchParams.get('status');
    const searchParam = searchParams.get('search')?.trim();
    const includeArchive = searchParams.get('includeArchive') === '1';

    const canSeeAll = isAccountingRole(user);
    const resolvedDept = resolveManagerDepartment(user);
    let accessWhere: any = undefined;
    if (!canSeeAll) {
      if (user.role === 'MANAGER') {
        if (resolvedDept === 'KIPIA' || resolvedDept === 'ELECTRIC') {
          accessWhere = {
            OR: [
              { department: resolvedDept },
              { project: { managerId: user.id } },
              { employeeId: user.id },
              { participants: { some: { employeeId: user.id } } },
            ],
          };
        }
      } else {
        accessWhere = {
          OR: [
            { employeeId: user.id },
            { participants: { some: { employeeId: user.id } } },
          ],
        };
      }
    }

    const baseFilters: any[] = [];
    if (projectIdParam && projectIdParam !== 'ALL' && !isNaN(Number(projectIdParam))) {
      baseFilters.push({ projectId: Number(projectIdParam) });
    }
    const canFilterByEmployee = ['ADMIN', 'CHIEF_ACCOUNTANT', 'ACCOUNTANT', 'MANAGER'].includes(user.role);
    if (canFilterByEmployee && employeeIdParam && employeeIdParam !== 'ALL' && !isNaN(Number(employeeIdParam))) {
      const empIdNum = Number(employeeIdParam);
      baseFilters.push({
        OR: [
          { employeeId: empIdNum },
          { participants: { some: { employeeId: empIdNum } } },
        ],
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
      const cleanId = searchParam.replace(/^#/, '').trim();
      const idNum = /^\d+$/.test(cleanId) ? Number(cleanId) : null;
      baseFilters.push({
        OR: [
          ...(idNum ? [{ id: idNum }] : []),
          { destination: { contains: searchParam, mode: 'insensitive' } },
          { purpose: { contains: searchParam, mode: 'insensitive' } },
          { employee: { name: { contains: searchParam, mode: 'insensitive' } } },
          { participants: { some: { employee: { name: { contains: searchParam, mode: 'insensitive' } } } } },
          { project: { name: { contains: searchParam, mode: 'insensitive' } } },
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

    const waitingDirectorWhere = {
      OR: [
        { status: { in: ['PENDING_DEPARTMENT_HEAD', 'PENDING_APPROVAL', 'PENDING_BUDGET', 'PENDING'] } },
        { weeklyTranches: { some: { status: { in: ['PENDING_DIRECTOR', 'PENDING'] } } } },
        { accommodationRequests: { some: { status: { in: ['PENDING_DIRECTOR', 'PENDING'] } } } },
      ],
    };

    const extraFilters: any[] = [...baseFilters];
    if (statusParam && statusParam !== 'ALL') {
      if (statusParam === 'PENDING_DIRECTOR') {
        extraFilters.push(waitingDirectorWhere);
      } else if (statusParam === 'ACCOUNTING') {
        extraFilters.push({ status: 'APPROVED_BY_DIRECTOR' });
      } else if (statusParam === 'TO_PAY') {
        extraFilters.push({ status: { in: ['DOCS_READY', 'APPROVED_FOR_PAYMENT', 'APPROVED'] } });
      } else if (statusParam === 'PAID') {
        extraFilters.push({ status: 'PAID' });
      } else if (statusParam === 'ARCHIVE') {
        extraFilters.push({ status: { in: ['DOCS_SUBMITTED', 'COMPLETED', 'REJECTED'] } });
      } else {
        extraFilters.push({ status: statusParam });
      }
    } else if (!includeArchive && !searchParam) {
      extraFilters.push({
        status: { notIn: ['COMPLETED', 'REJECTED', 'DOCS_SUBMITTED'] },
      });
    }

    const whereClause = buildWhere(extraFilters);

    const activeBaseWhere = buildWhere([
      ...baseFilters,
      { status: { notIn: ['COMPLETED', 'REJECTED', 'DOCS_SUBMITTED'] } },
    ]);

    const [
      totalCount,
      allActiveCount,
      pendingDirectorCount,
      accountingCount,
      toPayCount,
      paidCount,
      archiveCount,
    ] = await Promise.all([
      prisma.businessTrip.count({ where: whereClause }),
      prisma.businessTrip.count({ where: activeBaseWhere }),
      prisma.businessTrip.count({
        where: buildWhere([
          ...baseFilters,
          { status: { notIn: ['COMPLETED', 'REJECTED', 'DOCS_SUBMITTED'] } },
          waitingDirectorWhere,
        ]),
      }),
      prisma.businessTrip.count({ where: buildWhere([...baseFilters, { status: 'APPROVED_BY_DIRECTOR' }]) }),
      prisma.businessTrip.count({ where: buildWhere([...baseFilters, { status: { in: ['DOCS_READY', 'APPROVED_FOR_PAYMENT', 'APPROVED'] } }]) }),
      prisma.businessTrip.count({ where: buildWhere([...baseFilters, { status: 'PAID' }]) }),
      prisma.businessTrip.count({ where: buildWhere([...baseFilters, { status: { in: ['DOCS_SUBMITTED', 'COMPLETED', 'REJECTED'] } }]) }),
    ]);

    const statusCounts = {
      ALL: allActiveCount,
      PENDING_DIRECTOR: pendingDirectorCount,
      ACCOUNTING: accountingCount,
      TO_PAY: toPayCount,
      PAID: paidCount,
      ARCHIVE: archiveCount,
    };

    const totalPages = Math.max(1, Math.ceil(totalCount / limit));
    const safePage = Math.min(page, totalPages);

    const canSeeFinance = ['ADMIN', 'CHIEF_ACCOUNTANT', 'ACCOUNTANT'].includes(user.role);

    const trips = await prisma.businessTrip.findMany({
      where: whereClause,
      include: {
        employee: { select: { id: true, name: true, role: true, title: true } },
        project: { select: { id: true, name: true } },
        participants: {
          include: { employee: { select: { id: true, name: true, role: true, title: true } } },
          orderBy: { id: 'asc' },
        },
        accommodationRequests: {
          include: { employee: { select: { id: true, name: true } } },
          orderBy: { createdAt: 'desc' },
        },
        weeklyTranches: {
          include: { requester: { select: { id: true, name: true } } },
          orderBy: { createdAt: 'desc' },
        },
        comments: {
          include: { user: { select: { id: true, name: true, role: true, title: true } } },
          orderBy: { createdAt: 'asc' },
        },
      },
      orderBy: { createdAt: 'desc' },
      skip: (safePage - 1) * limit,
      take: limit,
    });
    const stripBase64 = (u?: string | null) => (u && u.startsWith('data:') ? null : u);
    const sanitized = trips.map((t) => {
      const cleaned = {
        ...t,
        advanceReportFileUrl: stripBase64(t.advanceReportFileUrl),
        requestPdfUrl: stripBase64(t.requestPdfUrl),
        ticketFileUrls: Array.isArray(t.ticketFileUrls)
          ? t.ticketFileUrls.filter((u) => typeof u === 'string' && !u.startsWith('data:'))
          : [],
      };
      if (canSeeFinance) return cleaned;
      return {
        ...cleaned,
        dailyAllowanceRate: 0,
        dailyAllowanceTotal: 0,
        transportCost: 0,
        ticketAmount: 0,
        transitAmount: 0,
        accommodationCost: 0,
        totalBudget: 0,
        budget: 0,
      };
    });
    return NextResponse.json({
      items: sanitized,
      totalCount,
      page: safePage,
      limit,
      totalPages,
      statusCounts,
    });
  } catch (error) {
    console.error('GET /api/trips error:', error);
    return NextResponse.json({ error: 'Failed to fetch trips' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const user = await validateAuth(request);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (!['ADMIN', 'MANAGER', 'ACCOUNTANT', 'CHIEF_ACCOUNTANT', 'ENGINEER'].includes(user.role)) {
    return NextResponse.json(
      { error: 'Подача заявки доступна только через Telegram-бот' },
      { status: 403 }
    );
  }
  try {
    const body = await request.json();
    const {
      destination,
      purpose,
      startDate,
      endDate,
      dailyAllowanceTotal,
      transportCost,
      accommodationCost,
      projectId,
      department,
      employeeIds,
      transportType,
      ticketAmount,
      ticketFileUrls,
      transitAmount,
      allowanceMode,
      comment,
      participantsBreakdown,
    } = body;
    let { employeeId } = body;

    const isManagement = ['ADMIN', 'MANAGER', 'CHIEF_ACCOUNTANT', 'ACCOUNTANT'].includes(user.role);
    let targetEmployeeIds: number[] = [];
    if (!isManagement) {
      targetEmployeeIds = [user.id];
    } else if (Array.isArray(employeeIds) && employeeIds.length > 0) {
      targetEmployeeIds = Array.from(new Set(employeeIds.map((x: any) => Number(x)).filter((n: number) => n > 0)));
    } else if (employeeId) {
      targetEmployeeIds = [Number(employeeId)];
    } else if (user.id && user.id > 0 && user.id !== 999) {
      targetEmployeeIds = [user.id];
    }

    if (targetEmployeeIds.length === 0 || !destination || !purpose || !startDate || !endDate) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
    }
    employeeId = targetEmployeeIds[0];

    const targetEmployees = await prisma.user.findMany({
      where: { id: { in: targetEmployeeIds } },
      select: { id: true, name: true },
    });
    const primaryEmployee = targetEmployees.find((e) => e.id === Number(employeeId)) || targetEmployees[0];

    const effTransportType = ['TRAIN', 'PLANE', 'TAXI', 'BUS'].includes(transportType) ? transportType : 'TRAIN';
    const isTicketTransport = effTransportType === 'TRAIN' || effTransportType === 'PLANE';
    const effTicketAmount = isTicketTransport ? Math.max(0, Number(ticketAmount) || 0) : 0;
    const effTransitAmount = !isTicketTransport ? Math.max(0, Number(transitAmount) || 0) : 0;
    const effTicketFiles = isTicketTransport && Array.isArray(ticketFileUrls)
      ? ticketFileUrls.map((u: any) => String(u).trim()).filter(Boolean)
      : [];
    const effTransportCost = Number(transportCost) > 0
      ? Number(transportCost)
      : (isTicketTransport ? effTicketAmount : effTransitAmount);

    const effAllowanceMode = allowanceMode === 'WEEKLY' ? 'WEEKLY' : 'FULL';
    const rates = await getTripRatesFromDb();
    const breakdownMap = new Map<number, any>();
    if (Array.isArray(participantsBreakdown)) {
      for (const row of participantsBreakdown) {
        const eid = Number(row?.employeeId);
        if (eid > 0) breakdownMap.set(eid, row);
      }
    }

    const pCount = Math.max(1, targetEmployeeIds.length);
    const evenTrans = Math.round((effTransportCost / pCount) * 100) / 100;
    const evenAccom = Math.round(((Number(accommodationCost) || 0) / pCount) * 100) / 100;

    let groupDailyTotal = 0;
    let groupTransportTotal = 0;
    let groupAccomTotal = 0;

    const participantCreateRows = targetEmployeeIds.map((empId, idx) => {
      const empObj = targetEmployees.find((e) => e.id === empId);
      const empCalc = calculateTripBudget({
        startDate,
        endDate,
        employeeName: empObj?.name,
        rates,
        transportCost: 0,
        accommodationCost: 0,
      });
      const paidDays = effAllowanceMode === 'WEEKLY' ? getWeeklyInitialPeriod(startDate, endDate).initialDays : empCalc.daysCount;
      const defaultDaily = empCalc.dailyAllowanceRate * paidDays;
      const bd = breakdownMap.get(empId);
      const pDaily = bd && bd.dailyAllowanceTotal !== undefined ? Math.max(0, Number(bd.dailyAllowanceTotal) || 0) : defaultDaily;
      const pTrans =
        bd && bd.transportCost !== undefined
          ? Math.max(0, Number(bd.transportCost) || 0)
          : (idx === pCount - 1 ? Math.max(0, Math.round((effTransportCost - evenTrans * (pCount - 1)) * 100) / 100) : evenTrans);
      const pAccom =
        bd && bd.accommodationCost !== undefined
          ? Math.max(0, Number(bd.accommodationCost) || 0)
          : (idx === pCount - 1 ? Math.max(0, Math.round(((Number(accommodationCost) || 0) - evenAccom * (pCount - 1)) * 100) / 100) : evenAccom);
      const pTotal = Math.round((pDaily + pTrans + pAccom) * 100) / 100;

      groupDailyTotal += pDaily;
      groupTransportTotal += pTrans;
      groupAccomTotal += pAccom;

      return {
        employeeId: empId,
        dailyAllowanceTotal: pDaily,
        transportCost: pTrans,
        accommodationCost: pAccom,
        totalBudget: pTotal,
      };
    });

    const calc = calculateTripBudget({
      startDate,
      endDate,
      employeeName: primaryEmployee?.name,
      rates,
      transportCost: groupTransportTotal,
      accommodationCost: groupAccomTotal,
    });
    const finalTotalBudget = Math.round((groupDailyTotal + groupTransportTotal + groupAccomTotal) * 100) / 100;
    const finalTicketAmount = isTicketTransport ? groupTransportTotal : effTicketAmount;
    const finalTransitAmount = !isTicketTransport ? groupTransportTotal : effTransitAmount;

    const userDept = (user as any).department;
    const dept = ['KIPIA', 'ELECTRIC', 'GENERAL'].includes(department)
      ? department
      : (user.role === 'MANAGER' && (userDept === 'KIPIA' || userDept === 'ELECTRIC') ? userDept : 'GENERAL');
    const isDeptHeadDirect =
      user.role === 'MANAGER' &&
      (dept === 'KIPIA' || dept === 'ELECTRIC') &&
      canApproveTripDepartment(user as any, dept);
    const needsDeptHead = (dept === 'KIPIA' || dept === 'ELECTRIC') && !canFinancialApprove(user) && !isDeptHeadDirect;
    const initialStatus = isDeptHeadDirect
      ? 'APPROVED_BY_DIRECTOR'
      : needsDeptHead
        ? 'PENDING_DEPARTMENT_HEAD'
        : 'PENDING_APPROVAL';
    const now = new Date();
    const groupId = targetEmployeeIds.length > 1 ? `GRP-${Date.now()}` : null;

    // Идемпотентность: защита от дубля за последние 30 секунд
    const duplicateTrip = await prisma.businessTrip.findFirst({
      where: {
        createdAt: { gte: new Date(Date.now() - 30000) },
        employeeId: Number(employeeId),
        projectId: projectId ? Number(projectId) : null,
        destination,
        startDate: new Date(startDate),
      },
      include: {
        employee: { select: { id: true, name: true, role: true, title: true } },
        project: { select: { id: true, name: true } },
        participants: {
          include: { employee: { select: { id: true, name: true, role: true, title: true } } },
        },
        weeklyTranches: true,
      },
    });
    if (duplicateTrip) {
      return NextResponse.json(duplicateTrip, { status: 200 });
    }

    const trip = await prisma.businessTrip.create({
      data: {
        employeeId: Number(employeeId),
        destination,
        purpose,
        startDate: new Date(startDate),
        endDate: new Date(endDate),
        tripType: calc.tripType,
        allowanceMode: effAllowanceMode,
        daysCount: calc.daysCount,
        dailyAllowanceRate: calc.dailyAllowanceRate,
        dailyAllowanceTotal: groupDailyTotal,
        transportCost: calc.transportCost,
        accommodationCost: calc.accommodationCost,
        totalBudget: finalTotalBudget,
        budget: finalTotalBudget,
        projectId: projectId ? Number(projectId) : null,
        department: dept,
        status: initialStatus,
        groupId,
        transportType: effTransportType,
        ticketAmount: finalTicketAmount,
        ticketFileUrls: effTicketFiles,
        transitAmount: finalTransitAmount,
        requireTickets: isTicketTransport,
        participants: {
          create: participantCreateRows,
        },
        ...(comment && String(comment).trim()
          ? {
              comments: {
                create: [
                  {
                    userId: user.id && user.id > 0 && user.id !== 999 ? user.id : null,
                    authorName: (user as any).name || 'Сотрудник',
                    text: String(comment).trim(),
                  },
                ],
              },
            }
          : {}),
        ...(isDeptHeadDirect
          ? {
              deptHeadApprovedAt: now,
              deptHeadName: (user as any).name || 'Руководитель направления',
              approvedAt: now,
            }
          : {}),
      },
      include: {
        employee: true,
        project: true,
        participants: { include: { employee: { select: { id: true, name: true, role: true, title: true } } } },
        accommodationRequests: { include: { employee: { select: { id: true, name: true } } } },
        weeklyTranches: { include: { requester: { select: { id: true, name: true } } } },
        comments: {
          include: { user: { select: { id: true, name: true, role: true, title: true } } },
          orderBy: { createdAt: 'asc' },
        },
      }
    });

    try {
      const { sendTelegramMessage } = await import('@/lib/telegram');
      const deptLabel = dept === 'KIPIA' ? 'КИПиА' : dept === 'ELECTRIC' ? 'Электрика' : 'Общие';

      if (initialStatus === 'PENDING_DEPARTMENT_HEAD') {
        const deptHeads = await prisma.user.findMany({
          where: { role: 'MANAGER', department: dept }
        });

        // Создаем задачу в браузере для руководителя направления
        try {
          let targetProjectId = trip.projectId;
          if (!targetProjectId) {
            const firstProj = await prisma.project.findFirst({ select: { id: true } });
            targetProjectId = firstProj?.id || null;
          }
          if (targetProjectId && deptHeads.length > 0) {
            await prisma.task.create({
              data: {
                projectId: targetProjectId,
                name: `✈️ Согласовать командировку #${trip.id} (${deptLabel}): ${trip.employee?.name || 'Сотрудник'}`,
                description: `Направление: ${deptLabel}\nМаршрут: ${trip.destination}\nДаты: с ${formatDate(trip.startDate)} по ${formatDate(trip.endDate)}\nЦель: ${trip.purpose}`,
                status: 'IN_PROGRESS',
                assignees: { connect: deptHeads.map((u) => ({ id: u.id })) },
              },
            });
          }
        } catch (taskErr) {
          console.error('Error creating dept head trip task:', taskErr);
        }

        const deptMsg = `✈️ *Новая заявка на командировку #${trip.id} (${deptLabel})*\n\n` +
          `*Сотрудник:* ${trip.employee?.name || 'Система'}\n` +
          `*Направление:* ${deptLabel}\n` +
          `*Пункт назначения:* ${trip.destination}\n` +
          `*Цель:* ${trip.purpose}\n` +
          `*Даты:* с ${formatDate(trip.startDate)} по ${formatDate(trip.endDate)} (${calc.daysCount} дн.)\n\n` +
          `👉 Согласовать командировку как руководитель направления?`;

        const deptKeyboard = {
          inline_keyboard: [[
            { text: `✅ Согласовать (${deptLabel})`, callback_data: `trip_dept_approve_${trip.id}` },
            { text: '❌ Отклонить', callback_data: `trip_dept_reject_${trip.id}` }
          ]]
        };

        for (const dh of deptHeads) {
          if (dh.telegramId) {
            await sendTelegramMessage(dh.telegramId, deptMsg, { parse_mode: 'Markdown', reply_markup: deptKeyboard });
          }
        }
      } else if (initialStatus === 'APPROVED_BY_DIRECTOR') {
        const accs = await prisma.user.findMany({
          where: { role: { in: ['ACCOUNTANT', 'CHIEF_ACCOUNTANT'] }, telegramId: { not: null } }
        });
        const accMsg = `✅ *Командировка #${trip.id} согласована руководителем направления (${deptLabel}) и передана в бухгалтерию*\n\n` +
          `*Сотрудник:* ${trip.employee?.name}\n` +
          `*Маршрут:* ${trip.destination}\n` +
          `*Даты:* с ${formatDate(trip.startDate)} по ${formatDate(trip.endDate)}\n` +
          `*Бюджет:* ${(trip.totalBudget || trip.budget).toLocaleString('ru-RU')} ₸\n\n` +
          `👉 Бухгалтерии: откройте раздел «Командировки» и нажмите *«⚙️ Принять в работу»* для присвоения номера приказа и удостоверения.`;
        for (const a of accs) {
          if (a.telegramId) {
            await sendTelegramMessage(a.telegramId, accMsg, { parse_mode: 'Markdown' });
          }
        }
      } else {
        const approvers = await prisma.user.findMany({
          where: { role: 'ADMIN', telegramId: { not: null } }
        });

        const message = `✈️ *Новая заявка на командировку #${trip.id}*\n\n` +
          `*Сотрудник:* ${trip.employee?.name || 'Система'}\n` +
          `*Направление:* ${deptLabel}\n` +
          `*Пункт назначения:* ${trip.destination}\n` +
          `*Цель:* ${trip.purpose}\n` +
          `*Даты:* с ${formatDate(trip.startDate)} по ${formatDate(trip.endDate)} (${calc.daysCount} дн.)\n` +
          `*Суточные:* ${calc.dailyAllowanceTotal.toLocaleString('ru-RU')} ₸ (${calc.daysCount} дн. × ${calc.dailyAllowanceRate.toLocaleString('ru-RU')} ₸)\n` +
          (calc.transportCost > 0 ? `*Проезд / билеты:* ${calc.transportCost.toLocaleString('ru-RU')} ₸\n` : '') +
          (calc.accommodationCost > 0 ? `*Проживание:* ${calc.accommodationCost.toLocaleString('ru-RU')} ₸\n` : '') +
          `*Итого к выдаче:* *${calc.totalBudget.toLocaleString('ru-RU')} ₸*\n\n` +
          `👉 Согласовать командировку?`;

        const keyboard = {
          inline_keyboard: [[
            { text: 'Одобрить ✅', callback_data: `trip_approve_${trip.id}` },
            { text: 'Отклонить ❌', callback_data: `trip_reject_${trip.id}` }
          ]]
        };

        for (const r of approvers) {
          if (r.telegramId) {
            await sendTelegramMessage(r.telegramId, message, { parse_mode: 'Markdown', reply_markup: keyboard });
          }
        }
      }
    } catch (tgError) {
      console.error('Error sending TG notification for trip:', tgError);
    }

    await createAuditLog(user?.id || null, 'CREATE_TRIP', `Создана командировка: ${trip.destination}`);
    const canSeeFinance = ['ADMIN', 'CHIEF_ACCOUNTANT', 'ACCOUNTANT'].includes(user.role);
    return NextResponse.json(
      canSeeFinance
        ? trip
        : {
            ...trip,
            dailyAllowanceRate: 0,
            dailyAllowanceTotal: 0,
            transportCost: 0,
            accommodationCost: 0,
            totalBudget: 0,
            budget: 0,
          }
    );
  } catch (error) {
    console.error('POST /api/trips error:', error);
    return NextResponse.json({ error: 'Failed to create trip request' }, { status: 500 });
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
      employeeId,
      destination,
      purpose,
      startDate,
      endDate,
      dailyAllowanceTotal,
      transportCost,
      accommodationCost,
      totalBudget,
      budget,
      projectId,
      orderNumber,
      certificateNumber,
      requireCertificate,
      requireTickets,
      requireAccommodation,
      submittedCertificate,
      submittedTickets,
      submittedAccommodation,
      advanceReportFileUrl,
      transportType,
      ticketAmount,
      ticketFileUrls,
      transitAmount,
      allowanceMode,
      employeeIds,
      participantId,
      participantsBreakdown,
    } = body;
    
    if (!id) {
      return NextResponse.json({ error: 'id is required' }, { status: 400 });
    }

    const existing = await prisma.businessTrip.findUnique({ where: { id: Number(id) } });
    if (!existing) {
      return NextResponse.json({ error: 'Trip not found' }, { status: 404 });
    }

    const getTripStageRank = (st: string): number => {
      switch (st) {
        case 'PENDING_DEPARTMENT_HEAD': return 0;
        case 'PENDING_APPROVAL':
        case 'PENDING':
        case 'PENDING_BUDGET': return 1;
        case 'APPROVED_BY_DIRECTOR':
        case 'APPROVED': return 2;
        case 'DOCS_READY':
        case 'APPROVED_FOR_PAYMENT': return 3;
        case 'PAID': return 4;
        case 'DOCS_SUBMITTED': return 5;
        default: return -1;
      }
    };
    const isAdminManualOverride = user.role === 'ADMIN' && Boolean(body.manualStatusOverride);
    const currentTripRank = getTripStageRank(existing.status);
    const targetTripRank = status ? getTripStageRank(status) : -1;
    const isAdminTripRollback = isAdminManualOverride && status !== undefined && status !== existing.status && targetTripRank >= 0 && currentTripRank >= 0 && targetTripRank < currentTripRank;

    const data: any = {};
    if (status !== undefined) data.status = status;
    if (isAdminTripRollback) {
      if (targetTripRank < 5) {
        data.submittedCertificate = false;
        data.submittedTickets = false;
        data.submittedAccommodation = false;
        data.advanceReportFileUrl = null;
      }
      if (targetTripRank < 2) {
        data.directorApprovedAt = null;
        data.directorName = null;
        data.approvedAt = null;
      }
      if (targetTripRank === 0) {
        data.deptHeadApprovedAt = null;
        data.deptHeadName = null;
      }
    }
    if (!isAdminTripRollback && (status === 'PENDING_APPROVAL' || status === 'APPROVED_BY_DIRECTOR') && existing.status === 'PENDING_DEPARTMENT_HEAD') {
      data.deptHeadApprovedAt = new Date();
      data.deptHeadName = (user as any).name || 'Руководитель направления';
      if (status === 'APPROVED_BY_DIRECTOR' && !existing.approvedAt) {
        data.approvedAt = new Date();
      }
    }
    if (!isAdminTripRollback && status === 'APPROVED_BY_DIRECTOR' && canFinancialApprove(user)) {
      if (!existing.approvedAt) data.approvedAt = new Date();
      data.directorApprovedAt = new Date();
      const dirSig = formatDirectorSignature((user as any).name, (user as any).title);
      data.directorName = dirSig;
      data.approvedById = user.id > 0 && user.id !== 999 ? user.id : null;
      data.approvedByName = dirSig;
    }
    if (body.department !== undefined && ['KIPIA', 'ELECTRIC', 'GENERAL'].includes(body.department)) {
      data.department = body.department;
    }
    if (orderNumber !== undefined && !participantId) data.orderNumber = orderNumber ? String(orderNumber).trim() : null;
    if (certificateNumber !== undefined && !participantId) data.certificateNumber = certificateNumber ? String(certificateNumber).trim() : null;
    if (employeeId !== undefined) data.employeeId = Number(employeeId);
    if (destination !== undefined) data.destination = destination;
    if (purpose !== undefined) data.purpose = purpose;
    if (startDate !== undefined) data.startDate = new Date(startDate);
    if (endDate !== undefined) data.endDate = new Date(endDate);
    if (projectId !== undefined) data.projectId = projectId ? Number(projectId) : null;
    if (allowanceMode !== undefined) data.allowanceMode = allowanceMode === 'WEEKLY' ? 'WEEKLY' : 'FULL';

    const existingWithParticipants = await prisma.businessTrip.findUnique({
      where: { id: Number(id) },
      include: { participants: true },
    });
    const nextEmployeeIds: number[] =
      Array.isArray(employeeIds) && employeeIds.length > 0
        ? Array.from(new Set(employeeIds.map((x: any) => Number(x)).filter((n: number) => n > 0)))
        : (existingWithParticipants?.participants?.length
            ? existingWithParticipants.participants.map((p) => p.employeeId)
            : [employeeId !== undefined ? Number(employeeId) : existing.employeeId]);

    if (Array.isArray(employeeIds) && nextEmployeeIds.length > 0) {
      data.employeeId = nextEmployeeIds[0];
      data.groupId = nextEmployeeIds.length > 1 ? (existing.groupId || `GRP-${Date.now()}`) : null;
      const currentEmpIds = (existingWithParticipants?.participants || []).map((p) => p.employeeId);
      const removedIds = currentEmpIds.filter((eid) => !nextEmployeeIds.includes(eid));
      const addedIds = nextEmployeeIds.filter((eid) => !currentEmpIds.includes(eid));
      if (removedIds.length > 0) {
        await prisma.tripParticipant.deleteMany({
          where: { tripId: existing.id, employeeId: { in: removedIds } },
        });
      }
      if (addedIds.length > 0) {
        await prisma.tripParticipant.createMany({
          data: addedIds.map((empId) => ({ tripId: existing.id, employeeId: empId })),
        });
      }
    }

    if (
      employeeId !== undefined ||
      Array.isArray(employeeIds) ||
      allowanceMode !== undefined ||
      startDate !== undefined ||
      endDate !== undefined ||
      transportCost !== undefined ||
      accommodationCost !== undefined
    ) {
      const targetEmployees = await prisma.user.findMany({
        where: { id: { in: nextEmployeeIds } },
        select: { id: true, name: true },
      });
      const primaryEmployee = targetEmployees.find((e) => e.id === nextEmployeeIds[0]) || targetEmployees[0];
      const rates = await getTripRatesFromDb();
      const effMode = (data.allowanceMode ?? existing.allowanceMode) === 'WEEKLY' ? 'WEEKLY' : 'FULL';
      let groupDailyTotal = 0;
      for (const empId of nextEmployeeIds) {
        const empObj = targetEmployees.find((e) => e.id === empId);
        const empCalc = calculateTripBudget({
          startDate: startDate ?? existing.startDate,
          endDate: endDate ?? existing.endDate,
          employeeName: empObj?.name,
          rates,
          transportCost: 0,
          accommodationCost: 0,
        });
        const paidDays = effMode === 'WEEKLY' ? getWeeklyInitialPeriod(startDate ?? existing.startDate, endDate ?? existing.endDate).initialDays : empCalc.daysCount;
        groupDailyTotal += empCalc.dailyAllowanceRate * paidDays;
      }
      const calc = calculateTripBudget({
        startDate: startDate ?? existing.startDate,
        endDate: endDate ?? existing.endDate,
        employeeName: primaryEmployee?.name,
        rates,
        transportCost: transportCost !== undefined ? transportCost : existing.transportCost,
        accommodationCost: accommodationCost !== undefined ? accommodationCost : existing.accommodationCost,
      });
      data.tripType = calc.tripType;
      data.daysCount = calc.daysCount;
      data.dailyAllowanceRate = calc.dailyAllowanceRate;
      data.dailyAllowanceTotal = groupDailyTotal;
      data.transportCost = calc.transportCost;
      data.accommodationCost = calc.accommodationCost;
      data.totalBudget = groupDailyTotal + calc.transportCost + calc.accommodationCost;
      data.budget = data.totalBudget;
    }

    const isAccountingOrAdmin = isAccountingRole(user);
    const isMatchingDeptHead = canApproveTripDepartment(user as any, existing.department);

    if ((status === 'PENDING_APPROVAL' || status === 'APPROVED_BY_DIRECTOR') && existing.status === 'PENDING_DEPARTMENT_HEAD') {
      if (user.role !== 'ADMIN' && !isMatchingDeptHead) {
        return NextResponse.json({ error: 'Согласовать командировку может только руководитель соответствующего направления или Директор' }, { status: 403 });
      }
    }
    if (status === 'REJECTED' && existing.status === 'PENDING_DEPARTMENT_HEAD') {
      if (user.role !== 'ADMIN' && !isMatchingDeptHead) {
        return NextResponse.json({ error: 'Отклонить заявку на этом этапе может только руководитель направления или Директор' }, { status: 403 });
      }
    }
    if (status === 'APPROVED_BY_DIRECTOR' && existing.status !== 'PENDING_DEPARTMENT_HEAD' && !canFinancialApprove(user)) {
      return NextResponse.json(
        { error: 'Право финансового утверждения командировок имеют только Директор Быкаев Канат и Технический директор Быкаев Жанат' },
        { status: 403 }
      );
    }
    const isManagerForTrip =
      user.role === 'MANAGER' &&
      (canApproveTripDepartment(user as any, existing.department) || existing.employeeId === user.id);
    if (
      isManagerForTrip &&
      ['PAID', 'DOCS_SUBMITTED'].includes(existing.status) &&
      (destination !== undefined ||
        purpose !== undefined ||
        startDate !== undefined ||
        endDate !== undefined ||
        Array.isArray(employeeIds) ||
        employeeId !== undefined ||
        ticketAmount !== undefined ||
        ticketFileUrls !== undefined ||
        transitAmount !== undefined ||
        transportType !== undefined)
    ) {
      return NextResponse.json(
        { error: 'Редактирование командировки руководителем доступно только до её оплаты' },
        { status: 403 }
      );
    }

    if (status === 'DOCS_READY' && !isAccountingOrAdmin) {
      return NextResponse.json({ error: 'Только бухгалтерия может принять командировку в работу и сформировать документы' }, { status: 403 });
    }
    if (
      (orderNumber !== undefined ||
        certificateNumber !== undefined ||
        dailyAllowanceTotal !== undefined ||
        totalBudget !== undefined ||
        budget !== undefined) &&
      !isAccountingOrAdmin
    ) {
      return NextResponse.json({ error: 'Только Директор и Бухгалтерия могут редактировать документы и суммы командировки' }, { status: 403 });
    }

    // Бухгалтерия (ACCOUNTANT / CHIEF_ACCOUNTANT) и ADMIN могут скорректировать суточные и итоговую сумму
    const explicitBudget = totalBudget !== undefined ? Number(totalBudget) : (budget !== undefined ? Number(budget) : undefined);
    if (participantId && isAccountingOrAdmin) {
      const nextDaily = dailyAllowanceTotal !== undefined && !isNaN(Number(dailyAllowanceTotal)) ? Math.max(0, Number(dailyAllowanceTotal)) : 0;
      const nextTrans = transportCost !== undefined && !isNaN(Number(transportCost)) ? Math.max(0, Number(transportCost)) : 0;
      const nextAccom = accommodationCost !== undefined && !isNaN(Number(accommodationCost)) ? Math.max(0, Number(accommodationCost)) : 0;
      const partTotal = explicitBudget !== undefined && !isNaN(explicitBudget) ? explicitBudget : (nextDaily + nextTrans + nextAccom);

      await prisma.tripParticipant.update({
        where: { id: Number(participantId) },
        data: {
          status: 'DOCS_READY',
          orderNumber: orderNumber ? String(orderNumber).trim() : null,
          certificateNumber: certificateNumber ? String(certificateNumber).trim() : null,
          dailyAllowanceTotal: nextDaily,
          transportCost: nextTrans,
          accommodationCost: nextAccom,
          totalBudget: partTotal,
          requireCertificate: requireCertificate !== undefined ? Boolean(requireCertificate) : true,
          requireTickets: Boolean(requireTickets),
          requireAccommodation: Boolean(requireAccommodation),
          processedAt: new Date(),
        },
      });

      const allParts = await prisma.tripParticipant.findMany({
        where: { tripId: Number(id) },
      });
      if (allParts.length <= 1) {
        data.orderNumber = orderNumber ? String(orderNumber).trim() : null;
        data.certificateNumber = certificateNumber ? String(certificateNumber).trim() : null;
        data.dailyAllowanceTotal = nextDaily;
        data.transportCost = nextTrans;
        data.accommodationCost = nextAccom;
        data.totalBudget = partTotal;
        data.budget = partTotal;
      } else {
        if (!existing.orderNumber && orderNumber) data.orderNumber = String(orderNumber).trim();
        if (!existing.certificateNumber && certificateNumber) data.certificateNumber = String(certificateNumber).trim();
        const readyParts = allParts.filter((pt) => pt.status === 'DOCS_READY');
        if (readyParts.length === allParts.length) {
          data.dailyAllowanceTotal = readyParts.reduce((s, pt) => s + (pt.dailyAllowanceTotal || 0), 0);
          data.transportCost = readyParts.reduce((s, pt) => s + (pt.transportCost || 0), 0);
          data.accommodationCost = readyParts.reduce((s, pt) => s + (pt.accommodationCost || 0), 0);
          data.totalBudget = readyParts.reduce((s, pt) => s + (pt.totalBudget || 0), 0);
          data.budget = data.totalBudget;
        }
      }
      if (['PAID', 'DOCS_SUBMITTED'].includes(existing.status)) {
        data.status = existing.status;
      } else {
        data.status = 'DOCS_READY';
      }
      if (requireTickets) data.requireTickets = true;
      if (requireAccommodation) data.requireAccommodation = true;
    } else {
      if (dailyAllowanceTotal !== undefined && !isNaN(Number(dailyAllowanceTotal)) && isAccountingOrAdmin) {
        const nextDaily = Math.max(0, Number(dailyAllowanceTotal));
        const nextTrans = transportCost !== undefined ? Number(transportCost) || 0 : (data.transportCost ?? existing.transportCost ?? 0);
        const nextAccom = accommodationCost !== undefined ? Number(accommodationCost) || 0 : (data.accommodationCost ?? existing.accommodationCost ?? 0);
        data.dailyAllowanceTotal = nextDaily;
        data.totalBudget = nextDaily + nextTrans + nextAccom;
        data.budget = data.totalBudget;
      }

      if (explicitBudget !== undefined && !isNaN(explicitBudget) && isAccountingOrAdmin) {
        data.totalBudget = explicitBudget;
        data.budget = explicitBudget;
      }

      if (Array.isArray(participantsBreakdown) && participantsBreakdown.length > 0 && (isAccountingOrAdmin || !['PAID', 'DOCS_SUBMITTED'].includes(existing.status))) {
        let sumDaily = 0;
        let sumTrans = 0;
        let sumAccom = 0;
        for (const row of participantsBreakdown) {
          const empId = Number(row?.employeeId);
          if (!empId) continue;
          const pDaily = Math.max(0, Number(row.dailyAllowanceTotal) || 0);
          const pTrans = Math.max(0, Number(row.transportCost) || 0);
          const pAccom = Math.max(0, Number(row.accommodationCost) || 0);
          const pTotal = Math.round((pDaily + pTrans + pAccom) * 100) / 100;
          sumDaily += pDaily;
          sumTrans += pTrans;
          sumAccom += pAccom;
          await prisma.tripParticipant.upsert({
            where: { tripId_employeeId: { tripId: existing.id, employeeId: empId } },
            update: {
              dailyAllowanceTotal: pDaily,
              transportCost: pTrans,
              accommodationCost: pAccom,
              totalBudget: pTotal,
            },
            create: {
              tripId: existing.id,
              employeeId: empId,
              dailyAllowanceTotal: pDaily,
              transportCost: pTrans,
              accommodationCost: pAccom,
              totalBudget: pTotal,
            },
          });
        }
        data.dailyAllowanceTotal = Math.round(sumDaily * 100) / 100;
        data.transportCost = Math.round(sumTrans * 100) / 100;
        data.accommodationCost = Math.round(sumAccom * 100) / 100;
        data.totalBudget = Math.round((sumDaily + sumTrans + sumAccom) * 100) / 100;
        data.budget = data.totalBudget;
        if (['TRAIN', 'PLANE'].includes(data.transportType || existing.transportType)) {
          data.ticketAmount = data.transportCost;
        }
      }
    }

    if (status === 'PAID' && !isChiefAccountantUser(user)) {
      return NextResponse.json({ error: 'Только Главный бухгалтер или Директор может подтверждать оплату командировочных' }, { status: 403 });
    }
    if (status === 'DOCS_SUBMITTED' && !isAccountingOrAdmin) {
      return NextResponse.json({ error: 'Только бухгалтерия может закрывать авансовый отчет' }, { status: 403 });
    }

    if (isAccountingOrAdmin && !participantId) {
      if (requireCertificate !== undefined) data.requireCertificate = Boolean(requireCertificate);
      if (requireTickets !== undefined) data.requireTickets = Boolean(requireTickets);
      if (requireAccommodation !== undefined) data.requireAccommodation = Boolean(requireAccommodation);
      if (submittedCertificate !== undefined) data.submittedCertificate = Boolean(submittedCertificate);
      if (submittedTickets !== undefined) data.submittedTickets = Boolean(submittedTickets);
      if (submittedAccommodation !== undefined) data.submittedAccommodation = Boolean(submittedAccommodation);
      if (advanceReportFileUrl !== undefined) data.advanceReportFileUrl = advanceReportFileUrl ? String(advanceReportFileUrl).trim() : null;
      if (transportType !== undefined && ['TRAIN', 'PLANE', 'TAXI', 'BUS'].includes(transportType)) {
        data.transportType = transportType;
        if (transportType === 'TRAIN' || transportType === 'PLANE') {
          data.requireTickets = true;
        }
      }
      if (ticketAmount !== undefined && !Array.isArray(participantsBreakdown)) data.ticketAmount = Math.max(0, Number(ticketAmount) || 0);
      if (transitAmount !== undefined && !Array.isArray(participantsBreakdown)) data.transitAmount = Math.max(0, Number(transitAmount) || 0);
      if (Array.isArray(ticketFileUrls)) {
        data.ticketFileUrls = ticketFileUrls.map((u: any) => String(u).trim()).filter(Boolean);
      }
    }

    if (status === 'DOCS_SUBMITTED' && !isAdminManualOverride) {
      const awaitingAccom = await prisma.tripAccommodationRequest.findFirst({
        where: { tripId: existing.id, status: 'AWAITING_RECEIPT' },
        select: { id: true },
      });
      if (awaitingAccom) {
        return NextResponse.json(
          { error: 'Нельзя закрыть авансовый отчёт: по выданному авансу за проживание сотрудник ещё не загрузил чек или АВР.' },
          { status: 400 }
        );
      }

      const reqCert = data.requireCertificate ?? existing.requireCertificate;
      const reqTickets = data.requireTickets ?? existing.requireTickets;
      const reqAccom = data.requireAccommodation ?? existing.requireAccommodation;
      const subCert = data.submittedCertificate ?? existing.submittedCertificate;
      const subTickets = data.submittedTickets ?? existing.submittedTickets;
      const subAccom = data.submittedAccommodation ?? existing.submittedAccommodation;

      if ((reqCert && !subCert) || (reqTickets && !subTickets) || (reqAccom && !subAccom)) {
        return NextResponse.json(
          { error: 'Необходимо отметить сдачу всех обязательных закрывающих документов' },
          { status: 400 }
        );
      }
    }

    const trip = await prisma.businessTrip.update({
      where: { id: Number(id) },
      data,
      include: {
        employee: true,
        project: true,
        participants: {
          include: { employee: { select: { id: true, name: true, role: true, title: true } } },
          orderBy: { id: 'asc' },
        },
      },
    });

    const isAmountEdited =
      Array.isArray(participantsBreakdown) ||
      dailyAllowanceTotal !== undefined ||
      transportCost !== undefined ||
      accommodationCost !== undefined ||
      ticketAmount !== undefined ||
      totalBudget !== undefined ||
      budget !== undefined;
    if (isAccountingOrAdmin && isAmountEdited && !participantId) {
      const nowLog = new Date();
      const dd = String(nowLog.getDate()).padStart(2, '0');
      const mm = String(nowLog.getMonth() + 1).padStart(2, '0');
      const hh = String(nowLog.getHours()).padStart(2, '0');
      const min = String(nowLog.getMinutes()).padStart(2, '0');
      const authorId = user.id && user.id > 0 && user.id !== 999 ? user.id : null;
      const authorName = (user as any).name || 'Бухгалтерия';
      await prisma.businessTripComment.create({
        data: {
          tripId: trip.id,
          userId: authorId,
          authorName,
          text: `✏️ Суммы скорректированы бухгалтерией (${authorName} — ${dd}.${mm} ${hh}:${min})`,
        },
      }).catch(() => {});
    }

    const bakedReqUrl = await generateAndSaveTripRequestPdf(trip.id).catch(() => null);
    if (bakedReqUrl) {
      (trip as any).requestPdfUrl = bakedReqUrl;
    }

    if (
      status &&
      status !== existing.status &&
      (existing.status === 'PENDING_DEPARTMENT_HEAD' || ['APPROVED_BY_DIRECTOR', 'DOCS_SUBMITTED', 'REJECTED'].includes(status))
    ) {
      await prisma.task.updateMany({
        where: { description: { contains: `[TRIP_DEPT_${trip.id}]` } },
        data: { status: 'DONE' },
      }).catch(() => {});
    }

    // Обработка переходов статусов командировки: задачи и Telegram-уведомления
    try {
      const { sendTelegramMessage } = await import('@/lib/telegram');

      if (status && status !== existing.status && !isAdminTripRollback) {
        if (status === 'PENDING_APPROVAL') {
          const directors = await prisma.user.findMany({
            where: { role: 'ADMIN', telegramId: { not: null } }
          });
          const msg = `✈️ *Командировка #${trip.id} передана на согласование*\n\n` +
            `*Сотрудник:* ${trip.employee?.name}\n` +
            `*Маршрут:* ${trip.destination}\n` +
            `*Даты:* с ${formatDate(trip.startDate)} по ${formatDate(trip.endDate)}\n` +
            `*Итого к выдаче:* *${(trip.totalBudget || trip.budget).toLocaleString('ru-RU')} ₸*`;
          const keyboard = {
            inline_keyboard: [[
              { text: 'Одобрить ✅', callback_data: `trip_approve_${trip.id}` },
              { text: 'Отклонить ❌', callback_data: `trip_reject_${trip.id}` }
            ]]
          };
          for (const d of directors) {
            if (d.telegramId) await sendTelegramMessage(d.telegramId, msg, { parse_mode: 'Markdown', reply_markup: keyboard });
          }
        }

        if (status === 'APPROVED_BY_DIRECTOR') {
          const accs = await prisma.user.findMany({
            where: { role: { in: ['ACCOUNTANT', 'CHIEF_ACCOUNTANT'] }, telegramId: { not: null } }
          });
          const msg = `✅ *Директор одобрил командировку #${trip.id}*\n\n` +
            `*Сотрудник:* ${trip.employee?.name}\n` +
            `*Маршрут:* ${trip.destination}\n` +
            `*Даты:* с ${formatDate(trip.startDate)} по ${formatDate(trip.endDate)}\n` +
            `*Бюджет:* ${(trip.totalBudget || trip.budget).toLocaleString('ru-RU')} ₸\n\n` +
            `👉 Бухгалтерии: откройте раздел «Командировки» и нажмите *«⚙️ Принять в работу»* для присвоения номера приказа и удостоверения.`;
          for (const a of accs) {
            if (a.telegramId) await sendTelegramMessage(a.telegramId, msg, { parse_mode: 'Markdown' });
          }
        }

        if (status === 'DOCS_READY' || status === 'APPROVED_FOR_PAYMENT' || status === 'APPROVED') {
          // Создаем задачу Главному бухгалтеру «Оплатить командировочные»
          const chiefAccs = await prisma.user.findMany({
            where: {
              OR: [
                { role: 'CHIEF_ACCOUNTANT' },
                { role: 'ACCOUNTANT', title: { contains: 'главн', mode: 'insensitive' } }
              ]
            }
          });
          let targetProjectId = trip.projectId;
          if (!targetProjectId) {
            const firstProj = await prisma.project.findFirst({ select: { id: true } });
            targetProjectId = firstProj?.id || null;
          }
          if (targetProjectId && chiefAccs.length > 0 && !existing.paymentTaskId) {
            const createdTask = await prisma.task.create({
              data: {
                projectId: targetProjectId,
                name: `💳 Оплатить командировочные: ${trip.employee?.name || ''} (${trip.destination})`,
                description: `Командировка #${trip.id}: с ${formatDate(trip.startDate)} по ${formatDate(trip.endDate)}. Сумма к выплате: ${(trip.totalBudget || trip.budget).toLocaleString('ru-RU')} ₸.`,
                status: 'IN_PROGRESS',
                assignees: { connect: chiefAccs.map((c) => ({ id: c.id })) }
              }
            });
            await prisma.businessTrip.update({
              where: { id: trip.id },
              data: { paymentTaskId: createdTask.id }
            });
          }
          for (const ca of chiefAccs) {
            if (ca.telegramId) {
              await sendTelegramMessage(
                ca.telegramId,
                `💳 *Оплатить командировочные (#${trip.id})*\n\n` +
                `*Сотрудник:* ${trip.employee?.name}\n` +
                `*Маршрут:* ${trip.destination}\n` +
                `*Сумма к выплате:* *${(trip.totalBudget || trip.budget).toLocaleString('ru-RU')} ₸*`,
                { parse_mode: 'Markdown' }
              );
            }
          }
        }

        if (status === 'PAID') {
          if (existing.paymentTaskId) {
            await prisma.task.update({
              where: { id: existing.paymentTaskId },
              data: { status: 'DONE' }
            }).catch(() => {});
          }
          if (trip.employee?.telegramId) {
            await sendTelegramMessage(
              trip.employee.telegramId,
              `✅ *Командировочные по заявке #${trip.id} оплачены!*\n\n` +
              `*Маршрут:* ${trip.destination}\n` +
              `*Сумма:* *${(trip.totalBudget || trip.budget).toLocaleString('ru-RU')} ₸*\n\n` +
              `После возвращения не забудьте сдать отчётные документы в бухгалтерию.`,
              { parse_mode: 'Markdown' }
            );
          }
        }
      }
    } catch (tgErr) {
      console.error('Trip PATCH notification error:', tgErr);
    }

    await createAuditLog(user.id || null, 'UPDATE_TRIP', `Обновлена командировка #${id} (Статус: ${status || existing.status})`);
    return NextResponse.json(trip);
  } catch (error) {
    console.error('PATCH /api/trips error:', error);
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

    const existing = await prisma.businessTrip.findUnique({
      where: { id: Number(id) },
      include: {
        accommodationRequests: { select: { receiptFileUrl: true, closingReceiptUrl: true } },
        weeklyTranches: { select: { pdfUrl: true } },
      },
    });
    if (!existing) {
      return NextResponse.json({ error: 'Trip not found' }, { status: 404 });
    }

    const isAuthor = Boolean(existing.employeeId && existing.employeeId === user.id);
    const authorDeletableStatuses = [
      'PENDING_DEPARTMENT_HEAD',
      'PENDING_APPROVAL',
      'PENDING',
      'PENDING_BUDGET',
      'APPROVED_BY_DIRECTOR',
      'REJECTED',
    ];
    const canAuthorDelete = isAuthor && authorDeletableStatuses.includes(existing.status) && !existing.orderNumber;
    const canManagerDelete =
      user.role === 'MANAGER' &&
      (canApproveTripDepartment(user as any, existing.department) || existing.employeeId === user.id) &&
      !['PAID', 'DOCS_SUBMITTED'].includes(existing.status);

    if (user.role !== 'ADMIN' && !canAuthorDelete && !canManagerDelete) {
      return NextResponse.json(
        { error: 'Удалить командировку может только Директор, руководитель направления (до оплаты) или автор до выпуска приказа' },
        { status: 403 }
      );
    }

    if (existing.paymentTaskId) {
      await prisma.task.delete({ where: { id: existing.paymentTaskId } }).catch(() => {});
    }
    await prisma.task.deleteMany({
      where: {
        OR: [
          { description: { contains: `[TRIP_DEPT_${existing.id}]` } },
          { name: { contains: `командировку #${existing.id}` } },
        ],
      },
    }).catch(() => {});

    const urlsToCleanup: Array<string | null | undefined> = [
      existing.advanceReportFileUrl,
      existing.requestPdfUrl,
      ...(existing.ticketFileUrls || []),
      ...(existing.accommodationRequests || []).flatMap((a) => [a.receiptFileUrl, a.closingReceiptUrl]),
      ...(existing.weeklyTranches || []).map((tr) => tr.pdfUrl),
    ];

    await prisma.businessTrip.delete({
      where: { id: Number(id) },
    });

    await deleteBlobsIfUnused(urlsToCleanup);

    await createAuditLog(user.id || null, 'DELETE_TRIP', `Удалена командировка #${id} (${(user as any).name || user.role})`);

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/trips error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}


