import { NextResponse } from 'next/server';
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import { prisma } from '@/lib/db';
import { validateAuth, createAuditLog } from '@/lib/auth';
import { isOurBlobUrl } from '@/lib/blobCleanup';

export const dynamic = 'force-dynamic';

function fmtDate(d: Date | string | null | undefined): string {
  if (!d) return '';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return '';
  return dt.toLocaleDateString('ru-RU');
}

function fmtDateTime(d: Date | string | null | undefined): string {
  if (!d) return '';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return '';
  return dt.toLocaleString('ru-RU');
}

function sanitizeSegment(str: string | null | undefined, fallback: string, maxLen = 40): string {
  const cleaned = String(str || '')
    .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, maxLen);
  return cleaned || fallback;
}

function guessExt(url: string, contentType?: string | null): string {
  if (contentType) {
    if (contentType.includes('pdf')) return '.pdf';
    if (contentType.includes('png')) return '.png';
    if (contentType.includes('jpeg') || contentType.includes('jpg')) return '.jpg';
    if (contentType.includes('webp')) return '.webp';
  }
  const clean = url.split('?')[0].toLowerCase();
  if (clean.endsWith('.pdf')) return '.pdf';
  if (clean.endsWith('.png')) return '.png';
  if (clean.endsWith('.jpg') || clean.endsWith('.jpeg')) return '.jpg';
  if (clean.endsWith('.webp')) return '.webp';
  return '.pdf';
}

function extractUrls(val: string | null | undefined): string[] {
  if (!val || typeof val !== 'string') return [];
  const trimmed = val.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    try {
      const arr = JSON.parse(trimmed);
      if (Array.isArray(arr)) {
        return arr.filter((x): x is string => typeof x === 'string' && isOurBlobUrl(x));
      }
    } catch {
      // fall through
    }
  }
  return isOurBlobUrl(trimmed) ? [trimmed] : [];
}

export async function GET(request: Request) {
  const user = await validateAuth(request);
  if (!user || user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'Доступно только для роли ADMIN' }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const type = searchParams.get('type') === 'zip' ? 'zip' : 'excel';
  const dateStr = new Date().toISOString().slice(0, 10);

  try {
    if (type === 'excel') {
      const [projects, purchases, purchaseItems, trips, participants, tranches, tasks, users] = await Promise.all([
        prisma.project.findMany({
          include: { manager: { select: { name: true } } },
          orderBy: { id: 'asc' },
        }),
        prisma.purchaseRequest.findMany({
          include: {
            project: { select: { name: true } },
            requester: { select: { name: true } },
            supplyUser: { select: { name: true } },
          },
          orderBy: { id: 'asc' },
        }),
        prisma.purchaseItem.findMany({
          include: {
            purchase: { select: { id: true, title: true } },
            invoice: { select: { invoiceNumber: true, supplierName: true } },
          },
          orderBy: { id: 'asc' },
        }),
        prisma.businessTrip.findMany({
          include: {
            project: { select: { name: true } },
            employee: { select: { name: true } },
          },
          orderBy: { id: 'asc' },
        }),
        prisma.tripParticipant.findMany({
          include: {
            trip: { select: { id: true, destination: true } },
            employee: { select: { name: true } },
          },
          orderBy: { id: 'asc' },
        }),
        prisma.tripWeeklyTranche.findMany({
          include: {
            trip: { select: { id: true, destination: true } },
            requester: { select: { name: true } },
          },
          orderBy: { id: 'asc' },
        }),
        prisma.task.findMany({
          include: {
            project: { select: { name: true } },
            assignees: { select: { name: true } },
          },
          orderBy: { id: 'asc' },
        }),
        prisma.user.findMany({
          select: {
            id: true,
            name: true,
            login: true,
            role: true,
            title: true,
            department: true,
            phone: true,
            isActive: true,
            telegramId: true,
          },
          orderBy: { id: 'asc' },
        }),
      ]);

      const wb = XLSX.utils.book_new();

      const sheetProjects = projects.map((p) => ({
        'ID': p.id,
        'Название проекта': p.name,
        'Статус': p.status,
        'Бюджет (₸)': p.budget ?? 0,
        'Руководитель': p.manager?.name || '',
        'Описание': p.description || '',
        'Создан': fmtDateTime(p.createdAt),
      }));
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheetProjects), 'Проекты');

      const sheetPurchases = purchases.map((p) => ({
        'ID': p.id,
        'Тип': p.type,
        'Отдел': p.department,
        'Статус': p.status,
        'Проект': p.project?.name || '',
        'Наименование': p.title,
        'Поставщик': p.supplierName || '',
        '№ Счёта': p.invoiceNumber || '',
        'Сумма (₸)': p.amount || 0,
        'Заявитель': p.requester?.name || '',
        'Снабженец': p.supplyUser?.name || '',
        'Утвердил (Директор)': p.approvedByName || '',
        'Дата утверждения': fmtDateTime(p.approvedAt),
        'Дата оплаты': fmtDateTime(p.paidAt),
        'Способ закрытия': p.closingDocType || '',
        'Создана': fmtDateTime(p.createdAt),
        'PDF Заявка / Спецификация': p.fileUrl || '',
        'PDF Счёт': p.invoiceFileUrl || '',
        'PDF Счёт со штампом': p.stampedFileUrl || '',
        'PDF Платёжка': p.paymentReceiptUrl || '',
        'PDF Доверенность Д-1': p.poaFileUrl || '',
        'PDF Накладная': p.deliveryNoteUrl || '',
        'PDF АВР': p.actFileUrl || '',
        'PDF / Фото Чека': p.receiptFileUrl || '',
      }));
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheetPurchases), 'Закупки ТМЦ');

      const sheetItems = purchaseItems.map((it) => ({
        'ID позиции': it.id,
        'ID заявки': it.purchaseId,
        'Заявка': it.purchase?.title || '',
        'Наименование ТМЦ': it.name,
        'Кол-во': it.quantity,
        'Ед. изм.': it.unit,
        'Цена (₸)': it.price,
        'Сумма (₸)': it.total,
        'Источник': it.sourceType,
        'Поставщик (счёт)': it.invoice?.supplierName || '',
        '№ Счёта': it.invoice?.invoiceNumber || '',
        'Оплачено': it.isPaid ? 'Да' : 'Нет',
        'Принято на склад': it.deliveredQty,
      }));
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheetItems), 'Позиции закупок');

      const sheetTrips = trips.map((t) => ({
        'ID': t.id,
        'Статус': t.status,
        'Отдел': t.department,
        'Проект': t.project?.name || '',
        'Сотрудник (инициатор)': t.employee?.name || '',
        'Город / Направление': t.destination,
        'Цель': t.purpose,
        'Дата начала': fmtDate(t.startDate),
        'Дата окончания': fmtDate(t.endDate),
        'Дней': t.daysCount,
        'Суточные (₸)': t.dailyAllowanceTotal,
        'Транспорт (₸)': t.transportCost,
        'Проживание (₸)': t.accommodationCost,
        'Итого бюджет (₸)': t.totalBudget,
        '№ Приказа': t.orderNumber || '',
        '№ Удостоверения': t.certificateNumber || '',
        'Утвердил (Директор)': t.approvedByName || t.directorName || '',
        'PDF Заявка': t.requestPdfUrl || '',
        'PDF Авансовый отчёт': t.advanceReportFileUrl || '',
        'Файлы билетов': Array.isArray(t.ticketFileUrls) ? t.ticketFileUrls.join(', ') : '',
        'Создана': fmtDateTime(t.createdAt),
      }));
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheetTrips), 'Командировки');

      const sheetParticipantsAndTranches = [
        ...participants.map((tp) => ({
          'Тип записи': 'Участник',
          'ID командировки': tp.tripId,
          'Город': tp.trip?.destination || '',
          'Сотрудник': tp.employee?.name || '',
          'Статус / Период': tp.status,
          '№ Приказа': tp.orderNumber || '',
          '№ Удостоверения': tp.certificateNumber || '',
          'Суточные (₸)': tp.dailyAllowanceTotal,
          'Проезд / Прочее (₸)': tp.transportCost,
          'Проживание (₸)': tp.accommodationCost,
          'Итого (₸)': tp.totalBudget,
          'PDF Документ': '',
        })),
        ...tranches.map((tr) => ({
          'Тип записи': 'Недельный транш',
          'ID командировки': tr.tripId,
          'Город': tr.trip?.destination || '',
          'Сотрудник': tr.requester?.name || '',
          'Статус / Период': `${tr.status} (${tr.weekLabel})`,
          '№ Приказа': '',
          '№ Удостоверения': '',
          'Суточные (₸)': tr.dailyAllowance,
          'Проезд / Прочее (₸)': tr.otherExpenses,
          'Проживание (₸)': tr.accommodationCost,
          'Итого (₸)': tr.totalAmount,
          'PDF Документ': tr.pdfUrl || '',
        })),
      ];
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheetParticipantsAndTranches), 'Участники и транши');

      const sheetTasks = tasks.map((tk) => ({
        'ID': tk.id,
        'Проект': tk.project?.name || '',
        'Задача': tk.name,
        'Статус': tk.status,
        'Отдел': tk.department,
        'Затраты (₸)': tk.cost ?? 0,
        'Исполнители': tk.assignees.map((a) => a.name).join(', '),
        'Описание': tk.description || '',
        'Обновлена': fmtDateTime(tk.updatedAt),
      }));
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheetTasks), 'Задачи');

      const sheetUsers = users.map((u) => ({
        'ID': u.id,
        'ФИО': u.name,
        'Логин': u.login || '',
        'Роль': u.role,
        'Должность': u.title || '',
        'Отдел': u.department || '',
        'Телефон': u.phone || '',
        'Активен': u.isActive ? 'Да' : 'Нет',
        'Telegram ID': u.telegramId || '',
      }));
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheetUsers), 'Сотрудники');

      const xlsxBuffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
      await createAuditLog(user.id || null, 'BACKUP_EXPORT_EXCEL', `Выгружен полный Excel-бэкап БД (${dateStr})`);

      return new NextResponse(new Uint8Array(xlsxBuffer), {
        status: 200,
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="AE_Project_Manager_Backup_${dateStr}.xlsx"`,
        },
      });
    }

    // type === 'zip'
    const [
      users,
      projects,
      tasks,
      purchases,
      purchaseItems,
      purchaseInvoices,
      purchaseWaybills,
      trips,
      tripParticipants,
      tripAccommodations,
      tripTranches,
    ] = await Promise.all([
      prisma.user.findMany({
        select: {
          id: true,
          name: true,
          login: true,
          role: true,
          title: true,
          department: true,
          phone: true,
          isActive: true,
          telegramId: true,
        },
        orderBy: { id: 'asc' },
      }),
      prisma.project.findMany({ orderBy: { id: 'asc' } }),
      prisma.task.findMany({ orderBy: { id: 'asc' } }),
      prisma.purchaseRequest.findMany({
        include: { invoices: true, waybills: true },
        orderBy: { id: 'asc' },
      }),
      prisma.purchaseItem.findMany({ orderBy: { id: 'asc' } }),
      prisma.purchaseInvoice.findMany({ orderBy: { id: 'asc' } }),
      prisma.purchaseWaybill.findMany({ orderBy: { id: 'asc' } }),
      prisma.businessTrip.findMany({
        include: { weeklyTranches: true, accommodationRequests: true },
        orderBy: { id: 'asc' },
      }),
      prisma.tripParticipant.findMany({ orderBy: { id: 'asc' } }),
      prisma.tripAccommodationRequest.findMany({ orderBy: { id: 'asc' } }),
      prisma.tripWeeklyTranche.findMany({ orderBy: { id: 'asc' } }),
    ]);

    const zip = new JSZip();
    const snapshot = {
      exportedAt: new Date().toISOString(),
      users,
      projects,
      tasks,
      purchases,
      purchaseItems,
      purchaseInvoices,
      purchaseWaybills,
      trips,
      tripParticipants,
      tripAccommodations,
      tripTranches,
    };
    zip.file('database_snapshot.json', JSON.stringify(snapshot, null, 2));

    interface DownloadTask {
      zipPathWithoutExt: string;
      url: string;
    }
    const downloadQueue: DownloadTask[] = [];
    const seenPaths = new Map<string, number>();
    const enqueue = (folder: string, baseName: string, url: string | null | undefined) => {
      for (const u of extractUrls(url)) {
        const rawKey = `${folder}/${baseName}`;
        const count = seenPaths.get(rawKey) || 0;
        seenPaths.set(rawKey, count + 1);
        const suffix = count > 0 ? `_${count + 1}` : '';
        downloadQueue.push({ zipPathWithoutExt: `${rawKey}${suffix}`, url: u });
      }
    };

    for (const p of purchases) {
      const folder = `Закупки/Заявка_#${p.id}_${sanitizeSegment(p.supplierName || p.title, 'Без_поставщика')}`;
      enqueue(folder, 'Заявка_Спецификация', p.fileUrl);
      enqueue(folder, 'Счет', p.invoiceFileUrl);
      enqueue(folder, 'Счет_со_штампом', p.stampedFileUrl);
      enqueue(folder, 'Платежка', p.paymentReceiptUrl);
      enqueue(folder, 'Доверенность_Д1', p.poaFileUrl);
      enqueue(folder, 'Накладная', p.deliveryNoteUrl);
      enqueue(folder, 'АВР', p.actFileUrl);
      enqueue(folder, 'Чек', p.receiptFileUrl);
      for (const inv of p.invoices || []) {
        const invTag = sanitizeSegment(inv.invoiceNumber || inv.supplierName, `Счет_${inv.id}`);
        enqueue(folder, `Доп_счет_${invTag}`, inv.fileUrl);
        enqueue(folder, `Доп_счет_штамп_${invTag}`, inv.stampedFileUrl);
      }
      for (const wb of p.waybills || []) {
        const wbTag = sanitizeSegment(wb.waybillNumber, `Накладная_${wb.id}`);
        enqueue(folder, `Накладная_${wbTag}`, wb.fileUrl);
      }
    }

    for (const t of trips) {
      const folder = `Командировки/Командировка_#${t.id}_${sanitizeSegment(t.destination, 'Город')}`;
      enqueue(folder, 'Заявка_Командировка', t.requestPdfUrl);
      enqueue(folder, 'Авансовый_отчет', t.advanceReportFileUrl);
      for (let idx = 0; idx < (t.ticketFileUrls || []).length; idx++) {
        enqueue(folder, `Билет_${idx + 1}`, t.ticketFileUrls[idx]);
      }
      for (const tr of t.weeklyTranches || []) {
        enqueue(folder, `Транш_${tr.id}_${sanitizeSegment(tr.weekLabel, 'неделя')}`, tr.pdfUrl);
      }
      for (const acc of t.accommodationRequests || []) {
        enqueue(folder, `Проживание_${acc.id}_заявка`, acc.receiptFileUrl);
        enqueue(folder, `Проживание_${acc.id}_чек`, acc.closingReceiptUrl);
      }
    }

    const errors: string[] = [];
    for (let i = 0; i < downloadQueue.length; i += 8) {
      const batch = downloadQueue.slice(i, i + 8);
      await Promise.all(
        batch.map(async (item) => {
          try {
            const resp = await fetch(item.url);
            if (!resp.ok) {
              errors.push(`${item.zipPathWithoutExt} -> HTTP ${resp.status} (${item.url})`);
              return;
            }
            const buf = await resp.arrayBuffer();
            const ext = guessExt(item.url, resp.headers.get('content-type'));
            zip.file(`${item.zipPathWithoutExt}${ext}`, buf);
          } catch (e: any) {
            errors.push(`${item.zipPathWithoutExt} -> ${e?.message || 'fetch error'} (${item.url})`);
          }
        })
      );
    }

    if (errors.length > 0) {
      zip.file('_download_errors.txt', errors.join('\n'));
    }

    const zipBuffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
    await createAuditLog(
      user.id || null,
      'BACKUP_EXPORT_ZIP',
      `Выгружен ZIP-архив актуальных документов (${downloadQueue.length - errors.length}/${downloadQueue.length} файлов)`
    );

    return new NextResponse(new Uint8Array(zipBuffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="AE_Project_Manager_Docs_${dateStr}.zip"`,
      },
    });
  } catch (error) {
    console.error('GET /api/admin/backup error:', error);
    return NextResponse.json({ error: 'Ошибка формирования резервной копии' }, { status: 500 });
  }
}
