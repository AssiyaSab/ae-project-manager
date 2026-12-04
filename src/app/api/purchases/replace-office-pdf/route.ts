import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { validateAuth, createAuditLog } from '@/lib/auth';
import { generateAndSaveStampedInvoice } from '@/lib/stampedInvoice';
import { isForbiddenOfficeFile, FORBIDDEN_OFFICE_INVOICE_ERROR } from '@/lib/officeToPdf';
import { deleteBlobIfUnused } from '@/lib/blobCleanup';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const user = await validateAuth(request);
  if (!user || user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'Доступно только для роли ADMIN' }, { status: 403 });
  }

  try {
    const body = await request.json().catch(() => ({}));
    const kind = body?.kind === 'subinvoice' ? 'subinvoice' : 'main';
    const id = Number(body?.id);
    const fileUrl = typeof body?.fileUrl === 'string' ? body.fileUrl.trim() : '';

    if (!id || Number.isNaN(id) || !fileUrl) {
      return NextResponse.json({ error: 'Необходимо указать id и fileUrl нового PDF' }, { status: 400 });
    }

    if (isForbiddenOfficeFile(fileUrl)) {
      return NextResponse.json({ error: FORBIDDEN_OFFICE_INVOICE_ERROR }, { status: 400 });
    }

    let oldFileUrl: string | null = null;
    let oldStampedUrl: string | null = null;

    if (kind === 'subinvoice') {
      const existing = await prisma.purchaseInvoice.findUnique({ where: { id } });
      if (!existing) {
        return NextResponse.json({ error: 'Счет не найден' }, { status: 404 });
      }
      oldFileUrl = existing.fileUrl;
      oldStampedUrl = existing.stampedFileUrl;
      await prisma.purchaseInvoice.update({
        where: { id },
        data: { fileUrl, stampedFileUrl: null },
      });
    } else {
      const existing = await prisma.purchaseRequest.findUnique({ where: { id } });
      if (!existing) {
        return NextResponse.json({ error: 'Заявка не найдена' }, { status: 404 });
      }
      oldFileUrl = existing.invoiceFileUrl;
      oldStampedUrl = existing.stampedFileUrl;
      await prisma.purchaseRequest.update({
        where: { id },
        data: { invoiceFileUrl: fileUrl, stampedFileUrl: null },
      });
    }

    const stampRes = await generateAndSaveStampedInvoice(id, kind).catch(() => null);
    const stampedFileUrl = stampRes?.url || null;

    await Promise.allSettled([
      deleteBlobIfUnused(oldFileUrl, fileUrl),
      deleteBlobIfUnused(oldStampedUrl, stampedFileUrl),
    ]);

    await createAuditLog(
      user.id || null,
      'REPLACE_OFFICE_WITH_PDF',
      `ADMIN заменил офисный файл счета (${kind} #${id}) на PDF без сброса статуса/печатей`
    );

    return NextResponse.json({
      success: true,
      fileUrl,
      stampedFileUrl,
    });
  } catch (error) {
    console.error('POST /api/purchases/replace-office-pdf error:', error);
    return NextResponse.json({ error: 'Ошибка замены файла на PDF' }, { status: 500 });
  }
}
