import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { prisma } from '@/lib/db';
import { getTelegramFileUrl } from '@/lib/telegram';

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

export const dynamic = 'force-dynamic';

const APPROVED_STATUSES = [
  'APPROVED_FOR_PAYMENT',
  'PAID_AND_ORDERED',
  'PAID',
  'POA_ISSUED',
  'IN_TRANSIT',
  'PARTIALLY_DELIVERED',
  'DELIVERED',
];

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
  const mime = res.headers.get('content-type') || (fetchUrl.toLowerCase().includes('.pdf') ? 'application/pdf' : 'image/jpeg');
  return { buffer: Buffer.from(arr), mime };
}

export async function GET(
  request: Request,
  context: { params: Promise<{ invoiceId: string }> }
) {
  try {
    const { invoiceId } = await context.params;
    const id = Number(invoiceId);
    if (!id || Number.isNaN(id)) {
      return NextResponse.json({ error: 'Invalid invoiceId' }, { status: 400 });
    }

    const { searchParams } = new URL(request.url);
    const kind = searchParams.get('kind'); // 'subinvoice' | null

    let rawFileUrl: string | null = null;
    let status = '';
    let projectName: string | null = null;
    let approvalDateStr = '';
    let poaEmployeeName: string | null = null;
    let poaDeliveryMethod: string | null = null;
    let supplierEdoAddress: string | null = null;
    let isService = false;

    if (kind === 'subinvoice') {
      const subInv = await prisma.purchaseInvoice.findUnique({
        where: { id },
        include: { purchase: { include: { project: true } } },
      });
      if (!subInv || !subInv.fileUrl) {
        return NextResponse.json({ error: 'Счет не найден' }, { status: 404 });
      }
      rawFileUrl = subInv.fileUrl;
      status = subInv.status;
      projectName = subInv.purchase?.project?.name || null;
      approvalDateStr = new Date(subInv.paidAt || subInv.createdAt).toLocaleDateString('ru-RU');
      isService = Boolean(subInv.purchase?.isService);
      poaEmployeeName = subInv.purchase?.poaEmployeeName || null;
      poaDeliveryMethod = subInv.purchase?.poaDeliveryMethod || null;
      supplierEdoAddress = subInv.purchase?.supplierEdoAddress || null;
    } else {
      const purchase = await prisma.purchaseRequest.findUnique({
        where: { id },
        include: { project: true },
      });
      if (!purchase || !purchase.invoiceFileUrl) {
        return NextResponse.json({ error: 'Счет на оплату не найден' }, { status: 404 });
      }
      rawFileUrl = purchase.invoiceFileUrl;
      status = purchase.status;
      projectName = purchase.project?.name || null;
      approvalDateStr = new Date(purchase.approvedAt || purchase.paidAt || purchase.updatedAt || purchase.createdAt).toLocaleDateString('ru-RU');
      isService = Boolean(purchase.isService);
      poaEmployeeName = purchase.poaEmployeeName || null;
      poaDeliveryMethod = purchase.poaDeliveryMethod || null;
      supplierEdoAddress = purchase.supplierEdoAddress || null;
    }

    const loaded = await loadRawFileBytes(rawFileUrl);
    if (!loaded) {
      return NextResponse.json({ error: 'Не удалось загрузить исходный файл счета' }, { status: 502 });
    }

    const lowerMime = loaded.mime.toLowerCase();
    const isPdf = lowerMime.includes('pdf') || /\.pdf(\?|$)/i.test(rawFileUrl);
    const isPng = lowerMime.includes('png') || /\.png(\?|$)/i.test(rawFileUrl);
    const isJpg = lowerMime.includes('jpeg') || lowerMime.includes('jpg') || /\.jpe?g(\?|$)/i.test(rawFileUrl);

    if (!isPdf && !isPng && !isJpg) {
      if (rawFileUrl.startsWith('http://') || rawFileUrl.startsWith('https://')) {
        return NextResponse.redirect(rawFileUrl);
      }
      return new NextResponse(new Uint8Array(loaded.buffer), {
        status: 200,
        headers: {
          'Content-Type': loaded.mime || 'application/octet-stream',
          'Content-Disposition': `inline; filename="schet_${id}"`,
          'Cache-Control': 'no-store',
        },
      });
    }

    let pdfDoc: PDFDocument;
    try {
      if (isPdf) {
        pdfDoc = await PDFDocument.load(loaded.buffer, { ignoreEncryption: true });
      } else {
        pdfDoc = await PDFDocument.create();
        const embeddedImg = isPng
          ? await pdfDoc.embedPng(loaded.buffer)
          : await pdfDoc.embedJpg(loaded.buffer);
        const { width, height } = embeddedImg.scale(1);
        const targetWidth = 595.28; // A4 width in pt
        const scale = targetWidth / width;
        const targetHeight = Math.max(400, height * scale);
        const page = pdfDoc.addPage([targetWidth, targetHeight]);
        page.drawImage(embeddedImg, {
          x: 0,
          y: 0,
          width: targetWidth,
          height: targetHeight,
        });
      }
    } catch (parseErr) {
      console.warn('invoice-stamped: fallback to raw file due to parse error:', parseErr);
      if (rawFileUrl.startsWith('http://') || rawFileUrl.startsWith('https://')) {
        return NextResponse.redirect(rawFileUrl);
      }
      return new NextResponse(new Uint8Array(loaded.buffer), {
        status: 200,
        headers: {
          'Content-Type': loaded.mime || 'application/pdf',
          'Content-Disposition': `inline; filename="schet_${id}"`,
          'Cache-Control': 'no-store',
        },
      });
    }

    pdfDoc.registerFontkit(fontkit);
    const { regularFontBytes, boldFontBytes } = getFonts();
    const fontRegular = await pdfDoc.embedFont(regularFontBytes);
    const fontBold = await pdfDoc.embedFont(boldFontBytes);

    const pages = pdfDoc.getPages();
    const targetPage = pages[pages.length - 1];
    const { width } = targetPage.getSize();

    const isApproved = APPROVED_STATUSES.includes(status);

    if (isApproved) {
      // 1. Зеленый штамп Директора в правом нижнем углу
      const dirBoxW = Math.min(220, width * 0.42);
      const dirBoxH = projectName ? 72 : 58;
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
      targetPage.drawText('Быкаев К.Ж.', {
        x: dirX + 10,
        y: dirY + dirBoxH - 30,
        size: 10,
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

      // 2. Фиолетовый штамп доверенности Д-1 в левом нижнем углу (только если НЕ услуга)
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
    }

    const outBytes = await pdfDoc.save();
    return new NextResponse(Buffer.from(outBytes), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="schet_${id}_stamped.pdf"`,
        'Cache-Control': 'private, max-age=300',
      },
    });
  } catch (error) {
    console.error('GET /api/purchases/invoice-stamped error:', error);
    return NextResponse.json({ error: 'Ошибка формирования штампованного счета' }, { status: 500 });
  }
}
