import fs from 'fs';
import path from 'path';
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { put } from '@vercel/blob';
import * as XLSX from 'xlsx';
import mammoth from 'mammoth';
import { prisma } from '@/lib/db';
import { getTelegramFileUrl } from '@/lib/telegram';

const APPROVED_STATUSES = [
  'APPROVED_FOR_PAYMENT',
  'PAID_AND_ORDERED',
  'PAID',
  'IN_PRODUCTION',
  'ON_ORDER',
  'POA_ISSUED',
  'AWAITING_ACT',
  'IN_TRANSIT',
  'PARTIALLY_DELIVERED',
  'DELIVERED',
  'COMPLETED',
];

const PAID_STATUSES = [
  'PAID_AND_ORDERED',
  'PAID',
  'IN_PRODUCTION',
  'ON_ORDER',
  'POA_ISSUED',
  'AWAITING_ACT',
  'IN_TRANSIT',
  'PARTIALLY_DELIVERED',
  'DELIVERED',
  'COMPLETED',
];

let cachedRegularFont: Buffer | null = null;
let cachedBoldFont: Buffer | null = null;

function getFonts() {
  if (!cachedRegularFont) {
    cachedRegularFont = fs.readFileSync(path.join(process.cwd(), 'public', 'fonts', 'arial.ttf'));
  }
  if (!cachedBoldFont) {
    cachedBoldFont = fs.readFileSync(path.join(process.cwd(), 'public', 'fonts', 'arialbd.ttf'));
  }
  return { regularFontBytes: cachedRegularFont, boldFontBytes: cachedBoldFont };
}

async function loadRawFileBytes(fileUrl: string): Promise<{ buffer: Buffer; mime: string } | null> {
  const trimmed = fileUrl.trim();
  if (trimmed.startsWith('data:')) {
    const match = trimmed.match(/^data:([^;]+);base64,([\s\S]+)$/);
    if (!match) return null;
    return { mime: match[1], buffer: Buffer.from(match[2], 'base64') };
  }

  let fetchUrl = trimmed;
  if (trimmed.startsWith('/api/files/telegram/')) {
    const fileId = decodeURIComponent(trimmed.replace('/api/files/telegram/', ''));
    const tgUrl = await getTelegramFileUrl(fileId);
    if (!tgUrl) return null;
    fetchUrl = tgUrl;
  } else if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
    const tgUrl = await getTelegramFileUrl(trimmed);
    if (!tgUrl) return null;
    fetchUrl = tgUrl;
  }

  const res = await fetch(fetchUrl, { signal: AbortSignal.timeout(12000) });
  if (!res.ok) return null;
  const arr = await res.arrayBuffer();
  const mime =
    res.headers.get('content-type') ||
    (fetchUrl.toLowerCase().includes('.pdf') ? 'application/pdf' : 'image/jpeg');
  return { buffer: Buffer.from(arr), mime };
}

export async function generateAndSaveStampedInvoice(
  id: number,
  kind: 'main' | 'subinvoice' = 'main'
): Promise<{ url: string | null; buffer?: Buffer } | null> {
  try {
    let rawFileUrl: string | null = null;
    let status = '';
    let projectName: string | null = null;
    let approvalDateStr = '';
    let approvedByName: string | null = null;
    let poaEmployeeName: string | null = null;
    let poaDeliveryMethod: string | null = null;
    let supplierEdoAddress: string | null = null;
    let isService = false;

    if (kind === 'subinvoice') {
      const subInv = await prisma.purchaseInvoice.findUnique({
        where: { id },
        include: { purchase: { include: { project: true } } },
      });
      if (!subInv || !subInv.fileUrl) return null;
      rawFileUrl = subInv.fileUrl;
      status = subInv.status;
      projectName = subInv.purchase?.project?.name || null;
      approvalDateStr = new Date(subInv.paidAt || subInv.updatedAt || subInv.createdAt).toLocaleDateString('ru-RU');
      approvedByName = subInv.purchase?.approvedByName || 'Директор Быкаев К.Ж.';
      isService = Boolean(subInv.purchase?.isService);
      poaEmployeeName = subInv.purchase?.poaEmployeeName || null;
      poaDeliveryMethod = subInv.purchase?.poaDeliveryMethod || null;
      supplierEdoAddress = subInv.purchase?.edoEmail || subInv.purchase?.supplierEdoAddress || null;
    } else {
      const purchase = await prisma.purchaseRequest.findUnique({
        where: { id },
        include: { project: true },
      });
      if (!purchase || !purchase.invoiceFileUrl) return null;
      rawFileUrl = purchase.invoiceFileUrl;
      status = purchase.status;
      projectName = purchase.project?.name || null;
      approvalDateStr = new Date(
        purchase.approvedAt || purchase.paidAt || purchase.updatedAt || purchase.createdAt
      ).toLocaleDateString('ru-RU');
      approvedByName = purchase.approvedByName || 'Директор Быкаев К.Ж.';
      isService = Boolean(purchase.isService);
      poaEmployeeName = purchase.poaEmployeeName || null;
      poaDeliveryMethod = purchase.poaDeliveryMethod || null;
      supplierEdoAddress = purchase.edoEmail || purchase.supplierEdoAddress || null;
    }

    const isApproved = APPROVED_STATUSES.includes(status);
    if (!isApproved) {
      if (kind === 'subinvoice') {
        await prisma.purchaseInvoice.update({ where: { id }, data: { stampedFileUrl: null } }).catch(() => {});
      } else {
        await prisma.purchaseRequest.update({ where: { id }, data: { stampedFileUrl: null } }).catch(() => {});
      }
      return null;
    }

    const loaded = await loadRawFileBytes(rawFileUrl);
    if (!loaded) return null;

    const lowerMime = loaded.mime.toLowerCase();
    const isPdf = lowerMime.includes('pdf') || /\.pdf(\?|$)/i.test(rawFileUrl);
    const isPng = lowerMime.includes('png') || /\.png(\?|$)/i.test(rawFileUrl);
    const isJpg = lowerMime.includes('jpeg') || lowerMime.includes('jpg') || /\.jpe?g(\?|$)/i.test(rawFileUrl);
    const isExcel =
      lowerMime.includes('spreadsheet') ||
      lowerMime.includes('excel') ||
      /\.xlsx?(\?|$)/i.test(rawFileUrl);
    const isDocx =
      lowerMime.includes('wordprocessingml') ||
      lowerMime.includes('msword') ||
      /\.docx?(\?|$)/i.test(rawFileUrl);

    if (!isPdf && !isPng && !isJpg && !isExcel && !isDocx) {
      return null;
    }

    const { regularFontBytes, boldFontBytes } = getFonts();

    let pdfDoc: PDFDocument;
    if (isPdf) {
      pdfDoc = await PDFDocument.load(loaded.buffer, { ignoreEncryption: true });
      pdfDoc.registerFontkit(fontkit);
    } else if (isExcel) {
      pdfDoc = await PDFDocument.create();
      pdfDoc.registerFontkit(fontkit);
      const fReg = await pdfDoc.embedFont(regularFontBytes);
      const fBold = await pdfDoc.embedFont(boldFontBytes);
      const wb = XLSX.read(loaded.buffer, { type: 'buffer' });
      const sheetName = wb.SheetNames[0];
      const sheet = sheetName ? wb.Sheets[sheetName] : null;
      const rawRows: any[][] = sheet
        ? (XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' }) as any[][])
        : [];
      const nonEmptyRows = rawRows.filter((r) => Array.isArray(r) && r.some((c) => String(c ?? '').trim() !== ''));
      // Determine used column indices across all rows
      const usedColsSet = new Set<number>();
      for (const r of nonEmptyRows) {
        r.forEach((c, idx) => {
          if (String(c ?? '').trim() !== '') usedColsSet.add(idx);
        });
      }
      const usedCols = Array.from(usedColsSet).sort((a, b) => a - b);
      const colCount = Math.max(1, usedCols.length);
      const isLandscape = colCount > 5;
      const pageW = isLandscape ? 841.89 : 595.28;
      const pageH = isLandscape ? 595.28 : 841.89;
      const margin = 24;
      const usableW = pageW - margin * 2;

      // Compute proportional column widths (fitToPage width)
      const colWeights = usedCols.map((cIdx) => {
        let maxLen = 4;
        for (const r of nonEmptyRows.slice(0, 60)) {
          const len = String(r[cIdx] ?? '').trim().length;
          if (len > maxLen) maxLen = Math.min(36, len);
        }
        return maxLen;
      });
      const totalWeight = colWeights.reduce((s, w) => s + w, 0) || 1;
      const colWidths = colWeights.map((w) => (w / totalWeight) * usableW);

      let page = pdfDoc.addPage([pageW, pageH]);
      let curY = pageH - margin;
      const black = rgb(0, 0, 0);
      const gridColor = rgb(0.75, 0.78, 0.82);
      const fontSize = colCount > 8 ? 6.5 : 7.5;
      const lineH = fontSize + 2.5;

      for (let rIdx = 0; rIdx < nonEmptyRows.length; rIdx++) {
        const row = nonEmptyRows[rIdx];
        const rowText = row.map((c) => String(c ?? '')).join(' ').toLowerCase();
        const isBoldRow =
          rIdx < 3 ||
          rowText.includes('итого') ||
          rowText.includes('всего') ||
          rowText.includes('счет на оплату') ||
          rowText.includes('наименование');

        // Wrap text in each cell
        const cellLines: string[][] = usedCols.map((cIdx, pos) => {
          const txt = String(row[cIdx] ?? '').replace(/\r?\n/g, ' ').trim();
          if (!txt) return [''];
          const maxChars = Math.max(4, Math.floor((colWidths[pos] - 6) / (fontSize * 0.52)));
          const lines: string[] = [];
          let rem = txt;
          while (rem.length > 0 && lines.length < 4) {
            if (rem.length <= maxChars) {
              lines.push(rem);
              break;
            }
            let cut = rem.lastIndexOf(' ', maxChars);
            if (cut <= 0) cut = maxChars;
            lines.push(rem.slice(0, cut).trim());
            rem = rem.slice(cut).trim();
          }
          return lines.length > 0 ? lines : [''];
        });

        const maxLines = Math.max(1, ...cellLines.map((l) => l.length));
        const rowH = maxLines * lineH + 5;

        if (curY - rowH < 95) {
          page = pdfDoc.addPage([pageW, pageH]);
          curY = pageH - margin;
        }

        let curX = margin;
        usedCols.forEach((_, pos) => {
          const w = colWidths[pos];
          page.drawRectangle({
            x: curX,
            y: curY - rowH,
            width: w,
            height: rowH,
            borderColor: gridColor,
            borderWidth: 0.4,
          });
          const lines = cellLines[pos];
          lines.forEach((ln, lIdx) => {
            if (!ln) return;
            page.drawText(ln, {
              x: curX + 3,
              y: curY - 3 - fontSize - lIdx * lineH,
              size: fontSize,
              font: isBoldRow ? fBold : fReg,
              color: black,
            });
          });
          curX += w;
        });

        curY -= rowH;
      }
    } else if (isDocx) {
      pdfDoc = await PDFDocument.create();
      pdfDoc.registerFontkit(fontkit);
      const fReg = await pdfDoc.embedFont(regularFontBytes);
      const res = await mammoth.extractRawText({ buffer: loaded.buffer }).catch(() => ({ value: '' }));
      const rawLines = (res.value || '').split(/\r?\n/);
      const pageW = 595.28;
      const pageH = 841.89;
      const margin = 35;
      let page = pdfDoc.addPage([pageW, pageH]);
      let curY = pageH - margin;
      const black = rgb(0, 0, 0);
      const fontSize = 9;
      const maxChars = 92;

      for (const rawLine of rawLines) {
        const clean = rawLine.trim();
        if (!clean) {
          curY -= 8;
          continue;
        }
        let rem = clean;
        while (rem.length > 0) {
          if (curY < 105) {
            page = pdfDoc.addPage([pageW, pageH]);
            curY = pageH - margin;
          }
          let chunk = rem;
          if (rem.length > maxChars) {
            let cut = rem.lastIndexOf(' ', maxChars);
            if (cut <= 0) cut = maxChars;
            chunk = rem.slice(0, cut).trim();
            rem = rem.slice(cut).trim();
          } else {
            rem = '';
          }
          page.drawText(chunk, { x: margin, y: curY, size: fontSize, font: fReg, color: black });
          curY -= 12.5;
        }
      }
    } else {
      pdfDoc = await PDFDocument.create();
      pdfDoc.registerFontkit(fontkit);
      const embeddedImg = isPng
        ? await pdfDoc.embedPng(loaded.buffer)
        : await pdfDoc.embedJpg(loaded.buffer);
      const { width, height } = embeddedImg.scale(1);
      const targetWidth = 595.28;
      const scale = targetWidth / width;
      const targetHeight = Math.max(400, height * scale);
      const page = pdfDoc.addPage([targetWidth, targetHeight]);
      page.drawImage(embeddedImg, { x: 0, y: 0, width: targetWidth, height: targetHeight });
    }

    const fontRegular = await pdfDoc.embedFont(regularFontBytes);
    const fontBold = await pdfDoc.embedFont(boldFontBytes);

    const pages = pdfDoc.getPages();
    const targetPage = pages[pages.length - 1];
    const { width } = targetPage.getSize();

    const isPaid = PAID_STATUSES.includes(status);
    const dirBoxW = Math.min(235, width * 0.44);
    const dirBoxH = (projectName ? 72 : 58) + (isPaid ? 14 : 0);
    const dirX = Math.max(25, width - dirBoxW - 25);
    const dirY = 25;
    const green = rgb(0.016, 0.47, 0.34);

    targetPage.drawRectangle({
      x: dirX,
      y: dirY,
      width: dirBoxW,
      height: dirBoxH,
      color: rgb(0.925, 0.992, 0.96),
      borderColor: green,
      borderWidth: 2,
    });
    targetPage.drawText('ОДОБРЕНО ДИРЕКТОРОМ', {
      x: dirX + 10,
      y: dirY + dirBoxH - 16,
      size: 9.5,
      font: fontBold,
      color: green,
    });
    const sigText = approvedByName.length > 32 ? approvedByName.slice(0, 31) + '…' : approvedByName;
    targetPage.drawText(sigText, {
      x: dirX + 10,
      y: dirY + dirBoxH - 30,
      size: 9.5,
      font: fontBold,
      color: green,
    });
    let nextDirY = dirY + dirBoxH - 44;
    if (projectName) {
      const cleanProj = projectName.length > 30 ? projectName.slice(0, 29) + '…' : projectName;
      targetPage.drawText(`Объект: ${cleanProj}`, {
        x: dirX + 10,
        y: nextDirY,
        size: 8,
        font: fontBold,
        color: green,
      });
      nextDirY -= 12;
    }
    targetPage.drawText(`Дата: ${approvalDateStr}`, {
      x: dirX + 10,
      y: nextDirY,
      size: 8,
      font: fontRegular,
      color: green,
    });
    if (isPaid) {
      targetPage.drawText('ОПЛАЧЕНО БУХГАЛТЕРИЕЙ', {
        x: dirX + 10,
        y: nextDirY - 13,
        size: 8.5,
        font: fontBold,
        color: rgb(0.02, 0.38, 0.65),
      });
    }

    if (!isService && (poaEmployeeName || poaDeliveryMethod)) {
      const purple = rgb(0.48, 0.17, 0.75);
      const poaBoxW = Math.min(265, width * 0.48);
      const poaBoxH = 58;
      const poaX = 25;
      const poaY = 25;

      const empLine = `Выписать на: ${poaEmployeeName || 'Не указано'}`;
      const fmtLine =
        poaDeliveryMethod === 'EDO'
          ? `Формат: По ЭДО (${supplierEdoAddress || 'адрес не указан'})`
          : 'Формат: Общепринятый вариант';

      targetPage.drawRectangle({
        x: poaX,
        y: poaY,
        width: poaBoxW,
        height: poaBoxH,
        color: rgb(0.965, 0.935, 0.995),
        borderColor: purple,
        borderWidth: 1.8,
      });
      targetPage.drawText('ДОВЕРЕННОСТЬ Д-1', {
        x: poaX + 10,
        y: poaY + poaBoxH - 15,
        size: 9.5,
        font: fontBold,
        color: purple,
      });
      targetPage.drawText(empLine.length > 42 ? empLine.slice(0, 41) + '…' : empLine, {
        x: poaX + 10,
        y: poaY + poaBoxH - 30,
        size: 8.5,
        font: fontBold,
        color: purple,
      });
      targetPage.drawText(fmtLine.length > 45 ? fmtLine.slice(0, 44) + '…' : fmtLine, {
        x: poaX + 10,
        y: poaY + poaBoxH - 44,
        size: 8,
        font: fontRegular,
        color: purple,
      });
    }

    const outBytes = await pdfDoc.save();
    const outBuffer = Buffer.from(outBytes);

    if (process.env.BLOB_READ_WRITE_TOKEN) {
      const blob = await put(`invoices-stamped/${kind}_${id}_${Date.now()}.pdf`, outBuffer, {
        access: 'public',
        addRandomSuffix: true,
        contentType: 'application/pdf',
      });
      if (kind === 'subinvoice') {
        await prisma.purchaseInvoice.update({ where: { id }, data: { stampedFileUrl: blob.url } }).catch(() => {});
      } else {
        await prisma.purchaseRequest.update({ where: { id }, data: { stampedFileUrl: blob.url } }).catch(() => {});
      }
      return { url: blob.url, buffer: outBuffer };
    }

    return { url: null, buffer: outBuffer };
  } catch (err) {
    console.error(`generateAndSaveStampedInvoice(${kind}, ${id}) error:`, err);
    return null;
  }
}
