import fs from 'fs';
import path from 'path';
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { put } from '@vercel/blob';
import { prisma } from '@/lib/db';
import { getTelegramFileUrl } from '@/lib/telegram';
import { archivePdfToTelegram } from '@/lib/telegram';
import { officeToPdf } from '@/lib/officeToPdf';
import { deleteBlobIfUnused } from '@/lib/blobCleanup';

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
    let previousStampedUrl: string | null = null;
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
      previousStampedUrl = subInv.stampedFileUrl || null;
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
      previousStampedUrl = purchase.stampedFileUrl || null;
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
      await deleteBlobIfUnused(previousStampedUrl, null);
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
    } else if (isExcel || isDocx) {
      const convertedBytes = await officeToPdf(loaded.buffer, `${lowerMime} ${rawFileUrl}`);
      pdfDoc = await PDFDocument.load(convertedBytes, { ignoreEncryption: true });
      pdfDoc.registerFontkit(fontkit);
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
    const dirBoxW = Math.min(285, width * 0.48);
    const maxDirTextW = dirBoxW - 20;
    const green = rgb(0.016, 0.47, 0.34);

    // Fit approvedByName without ellipsis truncation: try 8.5pt -> 7.5pt, or wrap into 2 lines
    let sigLines: string[] = [approvedByName];
    let sigFontSize = 8.5;
    if (fontBold.widthOfTextAtSize(approvedByName, 8.5) > maxDirTextW) {
      if (fontBold.widthOfTextAtSize(approvedByName, 7.5) <= maxDirTextW) {
        sigFontSize = 7.5;
      } else {
        const words = approvedByName.split(/\s+/).filter(Boolean);
        const lines: string[] = [];
        let cur = '';
        for (const w of words) {
          const cand = cur ? `${cur} ${w}` : w;
          if (fontBold.widthOfTextAtSize(cand, 8) <= maxDirTextW) {
            cur = cand;
          } else {
            if (cur) lines.push(cur);
            cur = w;
          }
        }
        if (cur) lines.push(cur);
        sigLines = lines.length > 0 ? lines.slice(0, 2) : [approvedByName];
        sigFontSize = 8;
      }
    }

    const extraSigH = sigLines.length > 1 ? 11 * (sigLines.length - 1) : 0;
    const dirBoxH = (projectName ? 72 : 58) + (isPaid ? 14 : 0) + extraSigH;
    const dirX = Math.max(20, width - dirBoxW - 20);
    const dirY = 25;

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
    let nextDirY = dirY + dirBoxH - 30;
    for (const ln of sigLines) {
      targetPage.drawText(ln, {
        x: dirX + 10,
        y: nextDirY,
        size: sigFontSize,
        font: fontBold,
        color: green,
      });
      nextDirY -= 11;
    }
    nextDirY -= 3;
    if (projectName) {
      let cleanProj = `Объект: ${projectName}`;
      while (cleanProj.length > 12 && fontBold.widthOfTextAtSize(cleanProj, 8) > maxDirTextW) {
        cleanProj = cleanProj.slice(0, -2) + '…';
      }
      targetPage.drawText(cleanProj, {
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
      await deleteBlobIfUnused(previousStampedUrl, blob.url);
      await archivePdfToTelegram(
        outBuffer,
        kind === 'subinvoice' ? 'Счет (подсчет)' : 'Счет со штампом',
        id,
        projectName,
        `${kind}_${id}_stamped.pdf`
      );
      return { url: blob.url, buffer: outBuffer };
    }

    return { url: null, buffer: outBuffer };
  } catch (err) {
    console.error(`generateAndSaveStampedInvoice(${kind}, ${id}) error:`, err);
    return null;
  }
}

export async function generateAndSaveBakedReceiptPdf(
  purchaseId: number,
  actorName?: string
): Promise<{ url: string | null; buffer?: Buffer } | null> {
  try {
    const purchase = await prisma.purchaseRequest.findUnique({
      where: { id: purchaseId },
      include: { project: true, requester: true },
    });
    if (!purchase || !purchase.receiptFileUrl) return null;

    let rawUrl = purchase.receiptFileUrl.trim();
    if (rawUrl.startsWith('[')) {
      try {
        const arr = JSON.parse(rawUrl);
        if (Array.isArray(arr) && arr[0]) rawUrl = String(arr[0]).trim();
      } catch {
        // keep as is
      }
    }

    const loaded = await loadRawFileBytes(rawUrl);
    if (!loaded) return null;

    const lowerMime = loaded.mime.toLowerCase();
    const isPdf = lowerMime.includes('pdf') || /\.pdf(\?|$)/i.test(rawUrl);
    const isPng = lowerMime.includes('png') || /\.png(\?|$)/i.test(rawUrl);
    const isJpg = lowerMime.includes('jpeg') || lowerMime.includes('jpg') || /\.jpe?g(\?|$)/i.test(rawUrl);
    if (!isPdf && !isPng && !isJpg) return null;

    const { regularFontBytes, boldFontBytes } = getFonts();
    let pdfDoc: PDFDocument;
    if (isPdf) {
      pdfDoc = await PDFDocument.load(loaded.buffer, { ignoreEncryption: true });
      pdfDoc.registerFontkit(fontkit);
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

    const boxW = Math.min(285, width * 0.5);
    const boxH = 68;
    const boxX = Math.max(20, width - boxW - 20);
    const boxY = 25;
    const amber = rgb(0.71, 0.33, 0.04);

    targetPage.drawRectangle({
      x: boxX,
      y: boxY,
      width: boxW,
      height: boxH,
      color: rgb(1, 0.97, 0.92),
      borderColor: amber,
      borderWidth: 2,
    });
    targetPage.drawText(
      purchase.isReimbursement ? 'НАЛИЧНЫЕ (ЗА СВОЙ СЧЁТ / ВОЗМЕЩЕНИЕ)' : 'НАЛИЧНЫЕ / ПОДОТЧЁТ СНАБЖЕНИЯ',
      { x: boxX + 10, y: boxY + boxH - 16, size: 8.5, font: fontBold, color: amber }
    );
    const who = actorName || purchase.requester?.name || 'Сотрудник';
    targetPage.drawText(`Заявка #${purchase.id} · ${who}`.slice(0, 42), {
      x: boxX + 10,
      y: boxY + boxH - 30,
      size: 8.5,
      font: fontBold,
      color: amber,
    });
    if (purchase.project?.name) {
      targetPage.drawText(`Объект: ${purchase.project.name}`.slice(0, 42), {
        x: boxX + 10,
        y: boxY + boxH - 43,
        size: 8,
        font: fontRegular,
        color: amber,
      });
    }
    targetPage.drawText(`Сумма: ${Math.round(purchase.amount || 0).toLocaleString('ru-RU')} тг · ${new Date().toLocaleDateString('ru-RU')}`, {
      x: boxX + 10,
      y: boxY + boxH - 56,
      size: 8,
      font: fontRegular,
      color: amber,
    });

    const outBytes = await pdfDoc.save();
    const outBuffer = Buffer.from(outBytes);
    const previousStampedUrl = purchase.stampedFileUrl || null;

    if (process.env.BLOB_READ_WRITE_TOKEN) {
      const blob = await put(`invoices-stamped/receipt_${purchase.id}_${Date.now()}.pdf`, outBuffer, {
        access: 'public',
        addRandomSuffix: true,
        contentType: 'application/pdf',
      });
      await prisma.purchaseRequest.update({
        where: { id: purchase.id },
        data: { stampedFileUrl: blob.url },
      }).catch(() => {});
      await deleteBlobIfUnused(previousStampedUrl, blob.url);
      await archivePdfToTelegram(
        outBuffer,
        'Чек (подотчет)',
        purchase.id,
        purchase.project?.name,
        `receipt_${purchase.id}.pdf`
      );
      return { url: blob.url, buffer: outBuffer };
    }
    return { url: null, buffer: outBuffer };
  } catch (err) {
    console.error(`generateAndSaveBakedReceiptPdf(${purchaseId}) error:`, err);
    return null;
  }
}
