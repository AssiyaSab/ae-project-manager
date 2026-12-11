import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { validateAuth, canAccessConfidentialWorks } from '@/lib/auth';
import { generateAndSaveStampedInvoice } from '@/lib/stampedInvoice';

export const dynamic = 'force-dynamic';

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
    const kind = searchParams.get('kind') === 'subinvoice' ? 'subinvoice' : 'main';
    const refresh = searchParams.get('refresh') === '1';

    let existingStampedUrl: string | null = null;
    let rawFileUrl: string | null = null;
    let isConfidential = false;

    if (kind === 'subinvoice') {
      const subInv = await prisma.purchaseInvoice.findUnique({
        where: { id },
        select: { stampedFileUrl: true, fileUrl: true, purchase: { select: { isConfidential: true } } },
      });
      if (!subInv || !subInv.fileUrl) {
        return NextResponse.json({ error: 'Счет не найден' }, { status: 404 });
      }
      existingStampedUrl = subInv.stampedFileUrl;
      rawFileUrl = subInv.fileUrl;
      isConfidential = Boolean(subInv.purchase?.isConfidential);
    } else {
      const purchase = await prisma.purchaseRequest.findUnique({
        where: { id },
        select: { stampedFileUrl: true, invoiceFileUrl: true, isConfidential: true },
      });
      if (!purchase || !purchase.invoiceFileUrl) {
        return NextResponse.json({ error: 'Счет на оплату не найден' }, { status: 404 });
      }
      existingStampedUrl = purchase.stampedFileUrl;
      rawFileUrl = purchase.invoiceFileUrl;
      isConfidential = Boolean(purchase.isConfidential);
    }

    if (isConfidential) {
      const user = await validateAuth(request);
      if (!user || !canAccessConfidentialWorks(user)) {
        return NextResponse.json({ error: 'Доступ запрещён' }, { status: 403 });
      }
    }

    if (existingStampedUrl && !refresh) {
      return NextResponse.redirect(existingStampedUrl);
    }

    const result = await generateAndSaveStampedInvoice(id, kind);
    if (result?.url) {
      return NextResponse.redirect(result.url);
    }
    if (result?.buffer) {
      return new NextResponse(new Uint8Array(result.buffer), {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `inline; filename="schet_${id}_stamped.pdf"`,
          'Cache-Control': 'private, max-age=300',
        },
      });
    }

    if (rawFileUrl.startsWith('http://') || rawFileUrl.startsWith('https://')) {
      return NextResponse.redirect(rawFileUrl);
    }

    return NextResponse.json({ error: 'Не удалось сформировать счет' }, { status: 502 });
  } catch (error) {
    console.error('GET /api/purchases/invoice-stamped error:', error);
    return NextResponse.json({ error: 'Ошибка формирования штампованного счета' }, { status: 500 });
  }
}
