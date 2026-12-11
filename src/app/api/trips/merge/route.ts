import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { validateAuth, createAuditLog } from '@/lib/auth';
import { canFinancialApprove, isAccountingRole, computeTripFinancials } from '@/lib/tripRules';
import { generateAndSaveTripRequestPdf } from '@/lib/bakedTripPdfs';

export const dynamic = 'force-dynamic';

const CLOSED_STATUSES = ['DOCS_SUBMITTED', 'COMPLETED', 'REJECTED'];

export async function POST(request: Request) {
  const user = await validateAuth(request);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const canMerge = isAccountingRole(user) || canFinancialApprove(user) || user.role === 'ADMIN';
  if (!canMerge) {
    return NextResponse.json(
      { error: 'Объединять командировки в группу могут только Бухгалтерия, Директор или Админ' },
      { status: 403 }
    );
  }

  try {
    const body = await request.json().catch(() => ({}));
    const primaryTripId = Number(body?.primaryTripId);
    const rawSourceIds: number[] = Array.isArray(body?.sourceTripIds)
      ? Array.from(
          new Set(
            body.sourceTripIds
              .map((x: any) => Number(x))
              .filter((n: number) => Number.isFinite(n) && n > 0 && n !== primaryTripId)
          )
        )
      : [];

    if (!primaryTripId || Number.isNaN(primaryTripId) || rawSourceIds.length === 0) {
      return NextResponse.json(
        { error: 'Укажите основную заявку (primaryTripId) и хотя бы одну присоединяемую заявку (sourceTripIds)' },
        { status: 400 }
      );
    }

    const allIds = [primaryTripId, ...rawSourceIds];
    const trips = await prisma.businessTrip.findMany({
      where: { id: { in: allIds } },
      include: {
        employee: { select: { id: true, name: true, role: true, title: true } },
        participants: {
          include: { employee: { select: { id: true, name: true, role: true, title: true } } },
        },
        accommodationRequests: true,
        weeklyTranches: true,
        comments: true,
      },
    });

    const primaryTrip = trips.find((t) => t.id === primaryTripId);
    if (!primaryTrip) {
      return NextResponse.json({ error: 'Основная командировка не найдена' }, { status: 404 });
    }
    const sourceTrips = rawSourceIds
      .map((sid) => trips.find((t) => t.id === sid))
      .filter((t): t is NonNullable<typeof t> => Boolean(t));

    if (sourceTrips.length !== rawSourceIds.length) {
      return NextResponse.json({ error: 'Одна или несколько присоединяемых командировок не найдены' }, { status: 404 });
    }

    for (const t of [primaryTrip, ...sourceTrips]) {
      if (CLOSED_STATUSES.includes(t.status)) {
        return NextResponse.json(
          { error: `Командировка #${t.id} уже закрыта или отклонена (${t.status}) и не может быть объединена` },
          { status: 400 }
        );
      }
    }

    type MergedParticipant = {
      employeeId: number;
      status: string;
      orderNumber: string | null;
      certificateNumber: string | null;
      dailyAllowanceTotal: number;
      transportCost: number;
      accommodationCost: number;
      totalBudget: number;
      requireCertificate: boolean;
      requireTickets: boolean;
      requireAccommodation: boolean;
      processedAt: Date | null;
    };

    const participantMap = new Map<number, MergedParticipant>();
    const pushTripParticipants = (t: (typeof trips)[number]) => {
      const isReadyTripStatus = ['DOCS_READY', 'PAID', 'APPROVED_FOR_PAYMENT', 'APPROVED'].includes(t.status);
      if (Array.isArray(t.participants) && t.participants.length > 0) {
        for (const pt of t.participants) {
          const prev = participantMap.get(pt.employeeId);
          const d = Number(pt.dailyAllowanceTotal) || 0;
          const tr = Number(pt.transportCost) || 0;
          const ac = Number(pt.accommodationCost) || 0;
          const tot = Number(pt.totalBudget) || Math.round((d + tr + ac) * 100) / 100;
          const nextOrder = pt.orderNumber || t.orderNumber || null;
          const nextCert = pt.certificateNumber || t.certificateNumber || null;
          const nextStatus =
            pt.status === 'DOCS_READY' || (isReadyTripStatus && Boolean(nextOrder || nextCert))
              ? 'DOCS_READY'
              : pt.status || 'PENDING';
          if (prev) {
            participantMap.set(pt.employeeId, {
              employeeId: pt.employeeId,
              status: prev.status === 'DOCS_READY' || nextStatus === 'DOCS_READY' ? 'DOCS_READY' : prev.status,
              orderNumber: prev.orderNumber || nextOrder,
              certificateNumber: prev.certificateNumber || nextCert,
              dailyAllowanceTotal: Math.round((prev.dailyAllowanceTotal + d) * 100) / 100,
              transportCost: Math.round((prev.transportCost + tr) * 100) / 100,
              accommodationCost: Math.round((prev.accommodationCost + ac) * 100) / 100,
              totalBudget: Math.round((prev.totalBudget + tot) * 100) / 100,
              requireCertificate: prev.requireCertificate || pt.requireCertificate,
              requireTickets: prev.requireTickets || pt.requireTickets,
              requireAccommodation: prev.requireAccommodation || pt.requireAccommodation,
              processedAt: prev.processedAt || pt.processedAt || (nextStatus === 'DOCS_READY' ? new Date() : null),
            });
          } else {
            participantMap.set(pt.employeeId, {
              employeeId: pt.employeeId,
              status: nextStatus,
              orderNumber: nextOrder,
              certificateNumber: nextCert,
              dailyAllowanceTotal: d,
              transportCost: tr,
              accommodationCost: ac,
              totalBudget: tot,
              requireCertificate: pt.requireCertificate,
              requireTickets: pt.requireTickets,
              requireAccommodation: pt.requireAccommodation,
              processedAt: pt.processedAt || (nextStatus === 'DOCS_READY' ? new Date() : null),
            });
          }
        }
      } else {
        const d = Number(t.dailyAllowanceTotal) || 0;
        const tr = Number(t.transportCost) || 0;
        const ac = Number(t.accommodationCost) || 0;
        const tot = Number(t.totalBudget || t.budget) || Math.round((d + tr + ac) * 100) / 100;
        const nextOrder = t.orderNumber || null;
        const nextCert = t.certificateNumber || null;
        const nextStatus =
          isReadyTripStatus && Boolean(nextOrder || nextCert || t.status === 'DOCS_READY' || t.status === 'PAID')
            ? 'DOCS_READY'
            : 'PENDING';
        const prev = participantMap.get(t.employeeId);
        if (prev) {
          participantMap.set(t.employeeId, {
            employeeId: t.employeeId,
            status: prev.status === 'DOCS_READY' || nextStatus === 'DOCS_READY' ? 'DOCS_READY' : prev.status,
            orderNumber: prev.orderNumber || nextOrder,
            certificateNumber: prev.certificateNumber || nextCert,
            dailyAllowanceTotal: Math.round((prev.dailyAllowanceTotal + d) * 100) / 100,
            transportCost: Math.round((prev.transportCost + tr) * 100) / 100,
            accommodationCost: Math.round((prev.accommodationCost + ac) * 100) / 100,
            totalBudget: Math.round((prev.totalBudget + tot) * 100) / 100,
            requireCertificate: prev.requireCertificate || t.requireCertificate,
            requireTickets: prev.requireTickets || t.requireTickets,
            requireAccommodation: prev.requireAccommodation || t.requireAccommodation,
            processedAt: prev.processedAt || (nextStatus === 'DOCS_READY' ? t.updatedAt || new Date() : null),
          });
        } else {
          participantMap.set(t.employeeId, {
            employeeId: t.employeeId,
            status: nextStatus,
            orderNumber: nextOrder,
            certificateNumber: nextCert,
            dailyAllowanceTotal: d,
            transportCost: tr,
            accommodationCost: ac,
            totalBudget: tot,
            requireCertificate: t.requireCertificate,
            requireTickets: t.requireTickets,
            requireAccommodation: t.requireAccommodation,
            processedAt: nextStatus === 'DOCS_READY' ? t.updatedAt || new Date() : null,
          });
        }
      }
    };

    for (const t of [primaryTrip, ...sourceTrips]) {
      pushTripParticipants(t);
    }

    const mergedParticipants = Array.from(participantMap.values());
    const sumDaily = Math.round(mergedParticipants.reduce((s, p) => s + p.dailyAllowanceTotal, 0) * 100) / 100;
    const sumTransport = Math.round(mergedParticipants.reduce((s, p) => s + p.transportCost, 0) * 100) / 100;
    const sumAccom = Math.round(mergedParticipants.reduce((s, p) => s + p.accommodationCost, 0) * 100) / 100;
    const sumBaseBudget = Math.round((sumDaily + sumTransport + sumAccom) * 100) / 100;

    const mergedTicketFiles = Array.from(
      new Set(
        [primaryTrip, ...sourceTrips]
          .flatMap((t) => (Array.isArray(t.ticketFileUrls) ? t.ticketFileUrls : []))
          .map((u) => String(u || '').trim())
          .filter(Boolean)
      )
    );
    const sumTicketAmount = Math.round(
      [primaryTrip, ...sourceTrips].reduce((s, t) => s + (Number(t.ticketAmount) || 0), 0) * 100
    ) / 100;
    const sumTransitAmount = Math.round(
      [primaryTrip, ...sourceTrips].reduce((s, t) => s + (Number(t.transitAmount) || 0), 0) * 100
    ) / 100;

    const actorName = (user as any).name || user.role;
    const sourceLabels = sourceTrips.map((s) => `#${s.id} (${s.employee?.name || 'Сотрудник'})`).join(', ');
    const nextGroupId = primaryTrip.groupId || `GRP-${Date.now()}`;

    await prisma.$transaction(async (tx) => {
      for (const mp of mergedParticipants) {
        await tx.tripParticipant.upsert({
          where: { tripId_employeeId: { tripId: primaryTripId, employeeId: mp.employeeId } },
          update: {
            status: mp.status,
            orderNumber: mp.orderNumber,
            certificateNumber: mp.certificateNumber,
            dailyAllowanceTotal: mp.dailyAllowanceTotal,
            transportCost: mp.transportCost,
            accommodationCost: mp.accommodationCost,
            totalBudget: mp.totalBudget,
            requireCertificate: mp.requireCertificate,
            requireTickets: mp.requireTickets,
            requireAccommodation: mp.requireAccommodation,
            processedAt: mp.processedAt,
          },
          create: {
            tripId: primaryTripId,
            employeeId: mp.employeeId,
            status: mp.status,
            orderNumber: mp.orderNumber,
            certificateNumber: mp.certificateNumber,
            dailyAllowanceTotal: mp.dailyAllowanceTotal,
            transportCost: mp.transportCost,
            accommodationCost: mp.accommodationCost,
            totalBudget: mp.totalBudget,
            requireCertificate: mp.requireCertificate,
            requireTickets: mp.requireTickets,
            requireAccommodation: mp.requireAccommodation,
            processedAt: mp.processedAt,
          },
        });
      }

      await tx.tripWeeklyTranche.updateMany({
        where: { tripId: { in: rawSourceIds } },
        data: { tripId: primaryTripId },
      });
      await tx.tripAccommodationRequest.updateMany({
        where: { tripId: { in: rawSourceIds } },
        data: { tripId: primaryTripId },
      });
      await tx.businessTripComment.updateMany({
        where: { tripId: { in: rawSourceIds } },
        data: { tripId: primaryTripId },
      });

      await tx.businessTrip.update({
        where: { id: primaryTripId },
        data: {
          groupId: nextGroupId,
          dailyAllowanceTotal: sumDaily,
          transportCost: sumTransport,
          accommodationCost: sumAccom,
          totalBudget: sumBaseBudget,
          budget: sumBaseBudget,
          ticketAmount: sumTicketAmount,
          transitAmount: sumTransitAmount,
          ticketFileUrls: mergedTicketFiles,
          requireCertificate: mergedParticipants.some((p) => p.requireCertificate),
          requireTickets: mergedParticipants.some((p) => p.requireTickets),
          requireAccommodation: mergedParticipants.some((p) => p.requireAccommodation),
        },
      });

      await tx.businessTripComment.create({
        data: {
          tripId: primaryTripId,
          userId: user.id && user.id > 0 && user.id !== 999 ? user.id : null,
          authorName: actorName,
          text: `🔗 Объединено в групповую командировку: присоединены ${sourceLabels}`,
        },
      });

      for (const sid of rawSourceIds) {
        await tx.task.deleteMany({
          where: {
            OR: [
              { description: { contains: `[TRIP_DEPT_${sid}]` } },
              { name: { contains: `#${sid} (` } },
            ],
          },
        }).catch(() => {});
      }

      await tx.businessTrip.deleteMany({
        where: { id: { in: rawSourceIds } },
      });
    });

    await generateAndSaveTripRequestPdf(primaryTripId).catch(() => null);

    const updatedTrip = await prisma.businessTrip.findUnique({
      where: { id: primaryTripId },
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
          orderBy: { createdAt: 'asc' },
        },
        comments: {
          include: { user: { select: { id: true, name: true, role: true, title: true } } },
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    const fin = updatedTrip ? computeTripFinancials(updatedTrip) : null;
    await createAuditLog(
      user.id || null,
      'MERGE_TRIPS',
      `Объединены командировки в группу #${primaryTripId}: присоединены ${sourceLabels}. Итого участников: ${mergedParticipants.length}, бюджет: ${fin ? fin.grandTotal : sumBaseBudget} ₸ (${actorName})`
    );

    return NextResponse.json({
      success: true,
      trip: updatedTrip,
      mergedIds: rawSourceIds,
      grandTotal: fin ? fin.grandTotal : sumBaseBudget,
    });
  } catch (error) {
    console.error('POST /api/trips/merge error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
