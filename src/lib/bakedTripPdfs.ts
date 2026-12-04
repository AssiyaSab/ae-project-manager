import fs from 'fs';
import path from 'path';
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { put } from '@vercel/blob';
import { prisma } from '@/lib/db';
import { getWeeklyInitialPeriod } from '@/lib/tripRules';
import { deleteBlobIfUnused } from '@/lib/blobCleanup';
import { archivePdfToTelegram } from '@/lib/telegram';

const ROLE_LABELS: Record<string, string> = {
  ADMIN: 'Директор',
  MANAGER: 'Руководитель',
  CHIEF_ACCOUNTANT: 'Главный бухгалтер',
  ACCOUNTANT: 'Бухгалтер',
  SUPPLY: 'Снабженец',
  WAREHOUSE: 'Кладовщик',
  ENGINEER: 'Инженер',
  ASSEMBLER: 'Сборщик',
};

let cachedRegFont: Buffer | null = null;
let cachedBoldFont: Buffer | null = null;

function getFonts() {
  if (!cachedRegFont) {
    cachedRegFont = fs.readFileSync(path.join(process.cwd(), 'public', 'fonts', 'arial.ttf'));
  }
  if (!cachedBoldFont) {
    cachedBoldFont = fs.readFileSync(path.join(process.cwd(), 'public', 'fonts', 'arialbd.ttf'));
  }
  return { regBytes: cachedRegFont, boldBytes: cachedBoldFont };
}

function fmtMoney(n: number): string {
  return `${Math.round(n).toLocaleString('ru-RU')} тг`;
}

function fmtDate(d: any): string {
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return '';
  return dt.toLocaleDateString('ru-RU');
}

function fmtDateTime(d: any): string {
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return '';
  return `${dt.toLocaleDateString('ru-RU')} ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
}

function wrapText(text: string, maxLen: number): string[] {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > maxLen) {
      if (cur) lines.push(cur);
      cur = w;
    } else {
      cur = (cur + ' ' + w).trim();
    }
  }
  if (cur) lines.push(cur);
  return lines.length > 0 ? lines : [''];
}

function drawApprovalStamp(
  page: any,
  fontBold: any,
  fontReg: any,
  x: number,
  y: number,
  title: string,
  approver: string,
  dateStr: string
) {
  const boxW = 255;
  const boxH = 54;
  const green = rgb(0.016, 0.47, 0.34);
  page.drawRectangle({
    x,
    y,
    width: boxW,
    height: boxH,
    color: rgb(0.94, 0.99, 0.96),
    borderColor: green,
    borderWidth: 1.8,
  });
  page.drawText(title.slice(0, 44), { x: x + 8, y: y + boxH - 14, size: 8.5, font: fontBold, color: green });
  page.drawText(approver.slice(0, 42), { x: x + 8, y: y + boxH - 28, size: 8.5, font: fontBold, color: green });
  page.drawText(`Дата: ${dateStr}`, { x: x + 8, y: y + boxH - 42, size: 8, font: fontReg, color: green });
}

export async function generateAndSaveTripRequestPdf(tripId: number): Promise<string | null> {
  try {
    const trip = await prisma.businessTrip.findUnique({
      where: { id: tripId },
      include: {
        employee: true,
        project: true,
        participants: {
          include: { employee: { select: { id: true, name: true, role: true, title: true } } },
          orderBy: { id: 'asc' },
        },
        weeklyTranches: {
          include: { requester: { select: { id: true, name: true } } },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    if (!trip) return null;

    const pdfDoc = await PDFDocument.create();
    pdfDoc.registerFontkit(fontkit);
    const { regBytes, boldBytes } = getFonts();
    const fontReg = await pdfDoc.embedFont(regBytes);
    const fontBold = await pdfDoc.embedFont(boldBytes);

    let page = pdfDoc.addPage([595.28, 841.89]); // A4
    const black = rgb(0, 0, 0);
    const muted = rgb(0.35, 0.38, 0.42);
    const left = 40;
    const right = 555;
    let y = 800;

    const ensureSpace = (need: number) => {
      if (y - need < 45) {
        page = pdfDoc.addPage([595.28, 841.89]);
        y = 800;
      }
    };

    // Header right
    page.drawText('Директору ТОО «АзияЭнергоАвтоматика»', { x: 315, y, size: 10, font: fontBold, color: black });
    y -= 13;
    page.drawText('Быкаеву Канату Женисовичу', { x: 315, y, size: 10, font: fontBold, color: black });
    y -= 14;

    const participantsText =
      trip.participants.length > 0
        ? trip.participants
            .map((pt) => {
              const pos = pt.employee?.title || (pt.employee?.role ? ROLE_LABELS[pt.employee.role] || '' : '');
              return pos ? `${pt.employee?.name} (${pos})` : pt.employee?.name;
            })
            .filter(Boolean)
            .join(', ')
        : `${trip.employee?.name || 'Сотрудник'}`;

    for (const line of wrapText(`от ${participantsText}`, 44).slice(0, 3)) {
      page.drawText(line, { x: 315, y, size: 9, font: fontReg, color: black });
      y -= 12;
    }
    page.drawText(`Дата создания: ${fmtDate(trip.createdAt)}`, { x: 315, y, size: 9, font: fontReg, color: muted });
    y -= 26;

    // Title
    page.drawText(`ЗАЯВКА НА КОМАНДИРОВАНИЕ #${trip.id}`, { x: 170, y, size: 14, font: fontBold, color: black });
    y -= 24;

    const deptLabel = trip.department === 'KIPIA' ? 'КИПиА' : trip.department === 'ELECTRIC' ? 'Электрика' : 'Общие';
    const { initialDays, initialEnd } = getWeeklyInitialPeriod(trip.startDate, trip.endDate);
    const infoLines = [
      `Проект / объект: ${trip.project?.name || 'Общие работы / Вне проекта'}`,
      `Направление: ${deptLabel}`,
      `Город / место назначения: ${trip.destination}`,
      `Сроки командировки: с ${fmtDate(trip.startDate)} по ${fmtDate(trip.endDate)} (${trip.daysCount} дн.)`,
      ...(trip.allowanceMode === 'WEEKLY'
        ? [`Стартовый период суточных: с ${fmtDate(trip.startDate)} по ${fmtDate(initialEnd)} (${initialDays} дн. до первого вс из ${trip.daysCount} дн.)`]
        : []),
      `Цель и транспорт: ${trip.purpose}`,
    ];
    if (trip.orderNumber) {
      infoLines.push(`Приказ №${trip.orderNumber}${trip.certificateNumber ? `, Удостоверение №${trip.certificateNumber}` : ''}`);
    }
    for (const info of infoLines) {
      for (const l of wrapText(info, 88)) {
        ensureSpace(16);
        page.drawText(l, { x: left, y, size: 10, font: fontReg, color: black });
        y -= 14;
      }
    }
    y -= 10;

    // Expense breakdown table
    ensureSpace(80);
    page.drawText('Расчет командировочных расходов:', { x: left, y, size: 11, font: fontBold, color: black });
    y -= 16;

    const parts = trip.participants.length > 0
      ? trip.participants
      : [{
          employee: trip.employee,
          dailyAllowanceTotal: trip.dailyAllowanceTotal,
          transportCost: trip.transportCost,
          accommodationCost: trip.accommodationCost,
          totalBudget: trip.totalBudget || trip.budget,
        }];
    const pCount = Math.max(1, parts.length);
    const hasStored = parts.some(
      (pt: any) =>
        (Number(pt.dailyAllowanceTotal) || 0) > 0 ||
        (Number(pt.transportCost) || 0) > 0 ||
        (Number(pt.accommodationCost) || 0) > 0
    );
    const baseD = Number(trip.dailyAllowanceTotal) || 0;
    const baseT = Number(trip.transportCost) || 0;
    const baseA = Number(trip.accommodationCost) || 0;
    const evenD = Math.round((baseD / pCount) * 100) / 100;
    const evenT = Math.round((baseT / pCount) * 100) / 100;
    const evenA = Math.round((baseA / pCount) * 100) / 100;

    const drawRow = (cols: string[], bold = false, bg = false) => {
      ensureSpace(20);
      if (bg) {
        page.drawRectangle({ x: left, y: y - 4, width: right - left, height: 17, color: rgb(0.94, 0.96, 0.98) });
      }
      const f = bold ? fontBold : fontReg;
      const xs = [left + 4, left + 200, left + 290, left + 380, left + 465];
      cols.forEach((c, idx) => {
        page.drawText(c.slice(0, idx === 0 ? 34 : 16), { x: xs[idx], y, size: 8.5, font: f, color: black });
      });
      page.drawLine({ start: { x: left, y: y - 4 }, end: { x: right, y: y - 4 }, thickness: 0.5, color: rgb(0.75, 0.78, 0.82) });
      y -= 17;
    };

    drawRow(['Сотрудник', 'Суточные', 'Билеты/проезд', 'Проживание', 'Итого'], true, true);
    let sumD = 0, sumT = 0, sumA = 0, sumAll = 0;
    parts.forEach((pt: any, idx: number) => {
      const d = hasStored ? Number(pt.dailyAllowanceTotal) || 0 : idx === pCount - 1 ? Math.max(0, baseD - evenD * (pCount - 1)) : evenD;
      const tr = hasStored ? Number(pt.transportCost) || 0 : idx === pCount - 1 ? Math.max(0, baseT - evenT * (pCount - 1)) : evenT;
      const ac = hasStored ? Number(pt.accommodationCost) || 0 : idx === pCount - 1 ? Math.max(0, baseA - evenA * (pCount - 1)) : evenA;
      const tot = d + tr + ac;
      sumD += d; sumT += tr; sumA += ac; sumAll += tot;
      drawRow([pt.employee?.name || 'Сотрудник', fmtMoney(d), fmtMoney(tr), fmtMoney(ac), fmtMoney(tot)]);
    });
    drawRow(['Итого по заявке:', fmtMoney(sumD), fmtMoney(sumT), fmtMoney(sumA), fmtMoney(sumAll)], true, true);
    y -= 20;

    // Main Trip Approval Stamps (Dept Head + Director)
    const isApproved = ['APPROVED_BY_DIRECTOR', 'DOCS_READY', 'APPROVED_FOR_PAYMENT', 'APPROVED', 'PAID', 'DOCS_SUBMITTED', 'COMPLETED'].includes(trip.status);
    const isDeptRouted = trip.department === 'KIPIA' || trip.department === 'ELECTRIC';
    const hasDeptApproval = isDeptRouted && (Boolean(trip.deptHeadName) || Boolean(trip.deptHeadApprovedAt) || isApproved);
    if (hasDeptApproval || isApproved) {
      ensureSpace(70);
      if (hasDeptApproval) {
        const deptApprover = trip.deptHeadName || (trip.department === 'KIPIA' ? 'Канабеков Ерлик' : 'Ан Александр');
        const deptDate = fmtDateTime(trip.deptHeadApprovedAt || trip.approvedAt || trip.createdAt);
        drawApprovalStamp(page, fontBold, fontReg, left, y - 54, `СОГЛАСОВАНО (${deptLabel})`, deptApprover, deptDate);
      }
      if (isApproved) {
        const dirApprover = trip.approvedByName || trip.directorName || 'Директор Быкаев Канат';
        const dirDate = fmtDateTime(trip.directorApprovedAt || trip.approvedAt || trip.createdAt);
        drawApprovalStamp(page, fontBold, fontReg, right - 255, y - 54, 'ОДОБРЕНО ДИРЕКТОРОМ', dirApprover, dirDate);
      }
    }

    const pdfBytes = await pdfDoc.save();
    const outBuf = Buffer.from(pdfBytes);
    if (process.env.BLOB_READ_WRITE_TOKEN) {
      const prevUrl = trip.requestPdfUrl;
      const blob = await put(`trips-baked/trip_request_${trip.id}_${Date.now()}.pdf`, outBuf, {
        access: 'public',
        addRandomSuffix: true,
        contentType: 'application/pdf',
      });
      await prisma.businessTrip.update({
        where: { id: trip.id },
        data: { requestPdfUrl: blob.url },
      }).catch(() => {});
      await deleteBlobIfUnused(prevUrl, blob.url);
      await archivePdfToTelegram(
        outBuf,
        'Заявка на командировку',
        trip.id,
        trip.project?.name,
        `trip_request_${trip.id}.pdf`
      );
      return blob.url;
    }
    return null;
  } catch (err) {
    console.error(`generateAndSaveTripRequestPdf(${tripId}) error:`, err);
    return null;
  }
}

export async function generateAndSaveTranchePdf(trancheId: number): Promise<string | null> {
  try {
    const tranche = await prisma.tripWeeklyTranche.findUnique({
      where: { id: trancheId },
      include: {
        requester: { select: { id: true, name: true } },
        trip: {
          include: {
            employee: true,
            project: true,
            participants: {
              include: { employee: { select: { id: true, name: true, role: true, title: true } } },
              orderBy: { id: 'asc' },
            },
          },
        },
      },
    });
    if (!tranche) return null;

    const pdfDoc = await PDFDocument.create();
    pdfDoc.registerFontkit(fontkit);
    const { regBytes, boldBytes } = getFonts();
    const fontReg = await pdfDoc.embedFont(regBytes);
    const fontBold = await pdfDoc.embedFont(boldBytes);

    const page = pdfDoc.addPage([595.28, 841.89]);
    const black = rgb(0, 0, 0);
    const left = 40;
    const right = 555;
    let y = 795;

    page.drawText('Директору ТОО «АзияЭнергоАвтоматика»', { x: 315, y, size: 10, font: fontBold, color: black });
    y -= 13;
    page.drawText('Быкаеву Канату Женисовичу', { x: 315, y, size: 10, font: fontBold, color: black });
    y -= 14;
    page.drawText(`Инициатор: ${tranche.requester?.name || 'Руководитель'}`, { x: 315, y, size: 9, font: fontReg, color: black });
    y -= 12;
    page.drawText(`Дата: ${fmtDate(tranche.createdAt)}`, { x: 315, y, size: 9, font: fontReg, color: black });
    y -= 30;

    page.drawText(`ЗАЯВКА НА НЕДЕЛЬНЫЙ ТРАНШ #${tranche.id}`, { x: 155, y, size: 14, font: fontBold, color: black });
    y -= 24;

    const participantsNames =
      tranche.trip.participants.length > 0
        ? tranche.trip.participants.map((pt) => pt.employee?.name).filter(Boolean).join(', ')
        : tranche.trip.employee?.name || 'Сотрудник';

    const lines = [
      `Основание: Командировка #${tranche.tripId} (${tranche.trip.destination})`,
      `Проект: ${tranche.trip.project?.name || 'Общие работы'}`,
      `Участники: ${participantsNames}`,
      `Период транша: ${tranche.weekLabel} (${tranche.daysCount} дн.)`,
      ...(tranche.comment ? [`Комментарий: ${tranche.comment}`] : []),
    ];
    for (const ln of lines) {
      for (const wl of wrapText(ln, 85)) {
        page.drawText(wl, { x: left, y, size: 10, font: fontReg, color: black });
        y -= 15;
      }
    }
    y -= 12;

    const trParts =
      tranche.trip.participants.length > 0
        ? tranche.trip.participants
        : [{ employee: tranche.trip.employee }];
    const tpCount = Math.max(1, trParts.length);
    const totalD = Number(tranche.dailyAllowance) || 0;
    const totalA = Number(tranche.accommodationCost) || 0;
    const totalO = Number(tranche.otherExpenses) || 0;
    const evenD = Math.round((totalD / tpCount) * 100) / 100;
    const evenA = Math.round((totalA / tpCount) * 100) / 100;
    const evenO = Math.round((totalO / tpCount) * 100) / 100;

    const drawTrRow = (cols: string[], bold = false, bg = false) => {
      if (bg) {
        page.drawRectangle({ x: left, y: y - 4, width: right - left, height: 18, color: rgb(0.94, 0.96, 0.98) });
      }
      const f = bold ? fontBold : fontReg;
      const xs = [left + 4, left + 200, left + 290, left + 380, left + 465];
      cols.forEach((c, idx) => {
        page.drawText(c.slice(0, idx === 0 ? 34 : 16), { x: xs[idx], y, size: 8.5, font: f, color: black });
      });
      page.drawLine({ start: { x: left, y: y - 4 }, end: { x: right, y: y - 4 }, thickness: 0.5, color: rgb(0.75, 0.78, 0.82) });
      y -= 18;
    };

    drawTrRow(['Сотрудник (ФИО)', 'Суточные', 'Проживание', 'Прочие', 'Итого'], true, true);
    let sD = 0, sA = 0, sO = 0, sAll = 0;
    trParts.forEach((pt: any, idx: number) => {
      const d = idx === tpCount - 1 ? Math.max(0, Math.round((totalD - evenD * (tpCount - 1)) * 100) / 100) : evenD;
      const a = idx === tpCount - 1 ? Math.max(0, Math.round((totalA - evenA * (tpCount - 1)) * 100) / 100) : evenA;
      const o = idx === tpCount - 1 ? Math.max(0, Math.round((totalO - evenO * (tpCount - 1)) * 100) / 100) : evenO;
      const tot = Math.round((d + a + o) * 100) / 100;
      sD += d; sA += a; sO += o; sAll += tot;
      drawTrRow([pt.employee?.name || 'Сотрудник', fmtMoney(d), fmtMoney(a), fmtMoney(o), fmtMoney(tot)]);
    });
    drawTrRow(['Итого к выдаче по траншу:', fmtMoney(sD), fmtMoney(sA), fmtMoney(sO), fmtMoney(sAll)], true, true);
    y -= 24;

    if (tranche.status === 'APPROVED_BY_DIRECTOR' || tranche.status === 'PAID') {
      drawApprovalStamp(
        page,
        fontBold,
        fontReg,
        right - 245,
        y - 54,
        tranche.status === 'PAID' ? 'ОДОБРЕНО И ОПЛАЧЕНО' : 'ОДОБРЕНО ДИРЕКТОРОМ',
        tranche.approvedByName || 'Директор',
        fmtDateTime(tranche.directorApprovedAt || tranche.createdAt)
      );
    }

    const pdfBytes = await pdfDoc.save();
    const outBuf = Buffer.from(pdfBytes);
    if (process.env.BLOB_READ_WRITE_TOKEN) {
      const prevUrl = tranche.pdfUrl;
      const blob = await put(`trips-baked/tranche_${tranche.id}_${Date.now()}.pdf`, outBuf, {
        access: 'public',
        addRandomSuffix: true,
        contentType: 'application/pdf',
      });
      await prisma.tripWeeklyTranche.update({
        where: { id: tranche.id },
        data: { pdfUrl: blob.url },
      }).catch(() => {});
      await deleteBlobIfUnused(prevUrl, blob.url);
      await archivePdfToTelegram(
        outBuf,
        'Недельный транш',
        tranche.id,
        tranche.trip?.project?.name,
        `tranche_${tranche.id}.pdf`
      );
      return blob.url;
    }
    return null;
  } catch (err) {
    console.error(`generateAndSaveTranchePdf(${trancheId}) error:`, err);
    return null;
  }
}
