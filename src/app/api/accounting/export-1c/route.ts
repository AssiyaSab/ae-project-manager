import { NextResponse } from 'next/server';
import * as XLSX from 'xlsx';
import { prisma } from '@/lib/db';
import { validateAuth, createAuditLog, canAccessConfidentialWorks } from '@/lib/auth';
import { computeTripFinancials, isAccountingRole, isEligibleForPoa } from '@/lib/tripRules';

export const dynamic = 'force-dynamic';

function fmtDate(d: Date | string | null | undefined): string {
  if (!d) return '';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return '';
  return dt.toLocaleDateString('ru-RU');
}

function getPeriodBounds(period: string): { start?: Date; end?: Date; label: string } {
  const now = new Date();
  if (period === 'current_month') {
    const start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    return { start, end: now, label: 'Текущий_месяц' };
  }
  if (period === 'prev_month') {
    const start = new Date(now.getFullYear(), now.getMonth() - 1, 1, 0, 0, 0, 0);
    const end = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    return { start, end, label: 'Прошлый_месяц' };
  }
  return { label: 'Весь_период' };
}

function extractBin(text?: string | null): string {
  if (!text) return '-';
  const m = text.match(/(?:БИН|ИИН|BIN|IIN)?[:\s]*(\d{12})\b/i);
  return m ? m[1] : '-';
}

function mapClosingDocLabel(closingDocType?: string | null, status?: string): string {
  if (closingDocType === 'EDO') return 'ЭДО';
  if (closingDocType === 'PAPER_FROM_WAREHOUSE') return 'Бумага';
  if (status === 'COMPLETED') return 'Закрыто';
  return 'Ожидается';
}

function mapPaymentStatusLabel(status: string, paidAt: Date | null): string {
  if (paidAt || ['PAID', 'PAID_AND_ORDERED', 'POA_ISSUED', 'IN_TRANSIT', 'PARTIALLY_DELIVERED', 'RECEIVED_PENDING_DOCS', 'DELIVERED', 'AWAITING_ACT', 'COMPLETED', 'PAID_EXPENSE'].includes(status)) {
    return paidAt ? `Оплачено (${fmtDate(paidAt)})` : 'Оплачено';
  }
  if (status === 'APPROVED_FOR_PAYMENT' || status === 'APPROVED_EXPENSE') return 'На оплате';
  if (status === 'REJECTED') return 'Отклонено';
  return status;
}

export async function GET(request: Request) {
  const user = await validateAuth(request);
  if (!user || !isAccountingRole(user)) {
    return NextResponse.json({ error: 'Доступно только для бухгалтерии и директора' }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const period = searchParams.get('period') || 'current_month';
  const { start, end, label } = getPeriodBounds(period);
  const dateFilter = start ? { gte: start, ...(end ? { lt: end } : {}) } : undefined;

  const canSeeConf = canAccessConfidentialWorks(user);

  try {
    const [purchases, trips, sales] = await Promise.all([
      prisma.purchaseRequest.findMany({
        where: {
          ...(dateFilter ? { createdAt: dateFilter } : {}),
          ...(!canSeeConf ? { isConfidential: false } : {}),
        },
        include: {
          project: { select: { name: true } },
          requester: { select: { name: true } },
          items: { select: { name: true, quantity: true, unit: true } },
          invoices: { select: { id: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.businessTrip.findMany({
        where: dateFilter ? { startDate: dateFilter } : undefined,
        include: {
          project: { select: { name: true } },
          employee: { select: { id: true, name: true, title: true } },
          participants: {
            include: { employee: { select: { id: true, name: true, title: true } } },
          },
          accommodationRequests: { select: { amount: true, status: true, employeeId: true } },
          weeklyTranches: {
            select: {
              dailyAllowance: true,
              accommodationCost: true,
              otherExpenses: true,
              totalAmount: true,
              status: true,
              targetParticipantIds: true,
            },
          },
        },
        orderBy: { startDate: 'desc' },
      }),
      prisma.saleOrder.findMany({
        where: dateFilter ? { createdAt: dateFilter } : undefined,
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const wb = XLSX.utils.book_new();

    // Лист 1: Закупки ТМЦ
    let totalPurchasesSum = 0;
    let totalNoReceiptSum = 0;
    let totalNoReceiptCount = 0;
    const purchaseRows = purchases.map((p) => {
      const amount = Number(p.amount) || 0;
      totalPurchasesSum += amount;
      const isNoReceipt = p.type === 'NO_RECEIPT_TRANSFER';
      if (isNoReceipt) {
        totalNoReceiptSum += amount;
        totalNoReceiptCount += 1;
      }
      const itemsText =
        p.items && p.items.length > 0
          ? p.items.map((it) => `${it.name} (${it.quantity} ${it.unit})`).join('; ')
          : p.title;
      const invInfo = [p.invoiceNumber ? `№${p.invoiceNumber}` : '', p.invoiceDate ? `от ${fmtDate(p.invoiceDate)}` : '']
        .filter(Boolean)
        .join(' ');
      return {
        '№ заявки': p.id,
        'Дата': fmtDate(p.createdAt),
        'Проект': p.project?.name || 'Без проекта',
        'Отдел': p.department === 'KIPIA' ? 'КИПиА' : p.department === 'ELECTRIC' ? 'Электрика' : 'Общий',
        'Поставщик': isNoReceipt ? (p.requester?.name || 'Сотрудник (на счёт)') : (p.supplierName || '-'),
        'БИН/ИИН': extractBin(`${p.supplierName || ''} ${p.invoiceComment || ''}`),
        'Способ оплаты': p.isConfidential
          ? (isNoReceipt ? '🔒 Работы (На счёт)' : '🔒 Работы (Безнал)')
          : isNoReceipt
            ? 'На счёт (без чеков)'
            : p.isReimbursement || p.type === 'EXPENSE'
              ? 'Подотчёт / Возмещение'
              : 'Безналичный расчёт',
        '№ и дата счёта': invInfo || '-',
        'Позиции': itemsText,
        'Сумма (₸)': amount,
        'Статус оплаты': mapPaymentStatusLabel(p.status, p.paidAt),
        'Способ закрытия': p.isConfidential
          ? '🔒 Работы'
          : isNoReceipt
            ? 'Без закрывающих документов'
            : mapClosingDocLabel(p.closingDocType, p.status),
      };
    });
    purchaseRows.push({
      '№ заявки': '' as any,
      'Дата': '',
      'Проект': '',
      'Отдел': '',
      'Поставщик': '',
      'БИН/ИИН': '',
      'Способ оплаты': '',
      '№ и дата счёта': '',
      'Позиции': 'ИТОГО:',
      'Сумма (₸)': totalPurchasesSum,
      'Статус оплаты': `Всего заявок: ${purchases.length}`,
      'Способ закрытия': '',
    });
    purchaseRows.push({
      '№ заявки': '' as any,
      'Дата': '',
      'Проект': '',
      'Отдел': '',
      'Поставщик': '',
      'БИН/ИИН': '',
      'Способ оплаты': 'На счёт (без чеков)',
      '№ и дата счёта': '',
      'Позиции': 'в т.ч. На счёт (без чеков):',
      'Сумма (₸)': totalNoReceiptSum,
      'Статус оплаты': `Заявок без чеков: ${totalNoReceiptCount}`,
      'Способ закрытия': 'Без первичных документов',
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(purchaseRows), 'Закупки ТМЦ');

    // Лист 2: Командировочные расходы (с распределением доплат по сотрудникам)
    let totalTripsSum = 0;
    const tripRows: any[] = [];
    for (const t of trips) {
      const fin = computeTripFinancials(t);
      const activeAccom = (t.accommodationRequests || []).filter((a) => a.status !== 'REJECTED');
      const activeTranches = (t.weeklyTranches || []).filter((tr) => tr.status !== 'REJECTED');
      const reportStatus =
        t.status === 'DOCS_SUBMITTED'
          ? 'Авансовый отчёт сдан'
          : t.status === 'PAID'
          ? 'Оплачено (ожидает отчёт)'
          : t.status;

      const parts = t.participants && t.participants.length > 0 ? t.participants : null;
      if (parts && parts.length > 0) {
        const allPartEmpIds = parts.map((pt) => pt.employeeId);
        const pCount = parts.length;
        const evenDaily = Math.round((fin.baseDaily / pCount) * 100) / 100;
        const evenTrans = Math.round((fin.baseTransport / pCount) * 100) / 100;
        const evenAccom = Math.round((fin.baseAccommodation / pCount) * 100) / 100;
        const hasPerPart = parts.some(
          (pt) => (Number(pt.dailyAllowanceTotal) || 0) + (Number(pt.transportCost) || 0) + (Number(pt.accommodationCost) || 0) > 0
        );

        for (const pt of parts) {
          const daily = hasPerPart ? Number(pt.dailyAllowanceTotal) || 0 : evenDaily;
          const trans = hasPerPart ? Number(pt.transportCost) || 0 : evenTrans;
          const baseAccom = hasPerPart ? Number(pt.accommodationCost) || 0 : evenAccom;
          const factAccom = activeAccom
            .filter((a) => a.employeeId === pt.employeeId)
            .reduce((s, a) => s + (Number(a.amount) || 0), 0);
          const partTopUps = activeTranches.reduce((s, tr) => {
            const targetIds =
              Array.isArray(tr.targetParticipantIds) && tr.targetParticipantIds.length > 0
                ? tr.targetParticipantIds
                : allPartEmpIds;
            if (!targetIds.includes(pt.employeeId)) return s;
            return s + Math.round(((Number(tr.totalAmount) || 0) / targetIds.length) * 100) / 100;
          }, 0);
          const rowTotal = Math.round((daily + trans + baseAccom + factAccom + partTopUps) * 100) / 100;
          totalTripsSum += rowTotal;
          tripRows.push({
            '№ командировки': t.id,
            'Проект': t.project?.name || 'Без проекта',
            'Город': t.destination,
            'Даты (с – по)': `${fmtDate(t.startDate)} – ${fmtDate(t.endDate)}`,
            'Дней': t.daysCount,
            'ФИО сотрудника': pt.employee?.name || '-',
            'Должность': pt.employee?.title || '-',
            '№ приказа': pt.orderNumber || t.orderNumber || '-',
            '№ удостоверения': pt.certificateNumber || t.certificateNumber || '-',
            'Суточные (₸)': daily,
            'Проезд (₸)': trans,
            'Проживание (основное + по факту) (₸)': baseAccom + factAccom,
            'Доплаты к командировке (₸)': partTopUps,
            'Итого (₸)': rowTotal,
            'Статус отчёта': reportStatus,
          });
        }
      } else {
        totalTripsSum += fin.grandTotal;
        tripRows.push({
          '№ командировки': t.id,
          'Проект': t.project?.name || 'Без проекта',
          'Город': t.destination,
          'Даты (с – по)': `${fmtDate(t.startDate)} – ${fmtDate(t.endDate)}`,
          'Дней': t.daysCount,
          'ФИО сотрудника': t.employee?.name || '-',
          'Должность': t.employee?.title || '-',
          '№ приказа': t.orderNumber || '-',
          '№ удостоверения': t.certificateNumber || '-',
          'Суточные (₸)': fin.baseDaily,
          'Проезд (₸)': fin.baseTransport,
          'Проживание (основное + по факту) (₸)': fin.baseAccommodation + fin.activeFactAccomTotal,
          'Доплаты к командировке (₸)': fin.activeTopUpsTotal,
          'Итого (₸)': fin.grandTotal,
          'Статус отчёта': reportStatus,
        });
      }
    }
    tripRows.push({
      '№ командировки': '' as any,
      'Проект': '',
      'Город': '',
      'Даты (с – по)': '',
      'Дней': '' as any,
      'ФИО сотрудника': '',
      'Должность': '',
      '№ приказа': '',
      '№ удостоверения': '',
      'Суточные (₸)': '' as any,
      'Проезд (₸)': '' as any,
      'Проживание (основное + по факту) (₸)': '' as any,
      'Доплаты к командировке (₸)': 'ИТОГО:' as any,
      'Итого (₸)': Math.round(totalTripsSum * 100) / 100,
      'Статус отчёта': `Всего командировок: ${trips.length}`,
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(tripRows), 'Командировочные');

    // Лист 3: Доверенности и отгрузки
    const poaRows = [
      ...purchases
        .filter((p) => isEligibleForPoa(p) && (p.poaNumber || p.status === 'POA_ISSUED'))
        .map((p) => ({
          'Дата': fmtDate(p.poaDate || p.paidAt || p.createdAt),
          '№ доверенности': p.poaNumber || `Заявка #${p.id}`,
          'Контрагент': p.supplierName || '-',
          'Проект': p.project?.name || 'Без проекта',
          'Сумма (₸)': Number(p.amount) || 0,
          'Статус': p.status === 'COMPLETED' ? 'Закрыто' : p.status === 'RECEIVED_PENDING_DOCS' ? 'Товар на складе' : 'Доверенность Д-1 выдана',
        })),
      ...sales.map((s) => ({
        'Дата': fmtDate(s.powerOfAttorneyDate || s.shippedAt || s.createdAt),
        '№ доверенности': s.powerOfAttorneyNumber || s.orderNumber,
        'Контрагент': s.customerName,
        'Проект': `Продажа (${s.brand || 'ONKA'})`,
        'Сумма (₸)': Number(s.totalAmount) || 0,
        'Статус': s.status === 'SHIPPED' ? 'Отгружено (Закрыто)' : s.status === 'PAID' ? 'Оплачено' : s.status,
      })),
    ];
    if (poaRows.length === 0) {
      poaRows.push({
        'Дата': '',
        '№ доверенности': '',
        'Контрагент': 'Нет записей за выбранный период',
        'Проект': '',
        'Сумма (₸)': 0,
        'Статус': '',
      });
    }
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(poaRows), 'Доверенности и отгрузки');

    const xlsxBuffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const dateStr = new Date().toISOString().slice(0, 10);
    await createAuditLog(user.id || null, 'EXPORT_1C_EXCEL', `Выгружен сводный реестр 1С (${label})`);

    return new NextResponse(new Uint8Array(xlsxBuffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="Reestr_1C_${label}_${dateStr}.xlsx"`,
      },
    });
  } catch (error) {
    console.error('GET /api/accounting/export-1c error:', error);
    return NextResponse.json({ error: 'Ошибка формирования Excel-реестра для 1С' }, { status: 500 });
  }
}
