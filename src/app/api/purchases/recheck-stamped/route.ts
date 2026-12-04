import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { validateAuth } from '@/lib/auth';
import { generateAndSaveStampedInvoice } from '@/lib/stampedInvoice';

export const dynamic = 'force-dynamic';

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

async function isValidBlobUrl(url: string | null | undefined, rawUrl: string | null | undefined): Promise<boolean> {
  if (!url || !url.trim()) return false;
  if (rawUrl && url.trim() === rawUrl.trim()) return false;
  if (!url.includes('public.blob.vercel-storage.com')) return false;
  try {
    const res = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(8000) });
    return res.ok;
  } catch {
    return false;
  }
}

export async function POST(request: Request) {
  const user = await validateAuth(request);
  if (!user || user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'Admin only' }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const body = await request.json().catch(() => ({}));
  const forceAll = searchParams.get('force') === 'true' || body?.force === true;
  const forceOffice = searchParams.get('force') === 'office' || body?.force === 'office';
  const targetIds: number[] = Array.isArray(body?.ids) ? body.ids.map(Number).filter(Boolean) : [];

  const purchases = await prisma.purchaseRequest.findMany({
    where: {
      invoiceFileUrl: { not: null },
      OR: [{ status: { in: APPROVED_STATUSES } }, { approvedAt: { not: null } }],
    },
    select: {
      id: true,
      supplierName: true,
      invoiceNumber: true,
      amount: true,
      approvedByName: true,
      invoiceFileUrl: true,
      stampedFileUrl: true,
    },
  });

  const subInvoices = await prisma.purchaseInvoice.findMany({
    where: {
      fileUrl: { not: null },
      OR: [
        { status: { in: ['APPROVED_FOR_PAYMENT', 'PAID'] } },
        { purchase: { status: { in: APPROVED_STATUSES } } },
      ],
    },
    select: {
      id: true,
      purchaseId: true,
      supplierName: true,
      invoiceNumber: true,
      amount: true,
      fileUrl: true,
      stampedFileUrl: true,
    },
  });

  let totalChecked = 0;
  let alreadyValid = 0;
  const restored: any[] = [];
  const failed: any[] = [];

  for (const p of purchases) {
    if (targetIds.length > 0 && !targetIds.includes(p.id)) continue;
    totalChecked++;
    const isOffice = /\.(xlsx?|docx?)(\?|$)/i.test(p.invoiceFileUrl || '');
    const shouldForce = forceAll || (forceOffice && isOffice) || targetIds.includes(p.id);
    if (!shouldForce && (await isValidBlobUrl(p.stampedFileUrl, p.invoiceFileUrl))) {
      alreadyValid++;
      continue;
    }
    const res = await generateAndSaveStampedInvoice(p.id, 'main');
    if (res?.url) {
      restored.push({ kind: 'main', id: p.id, supplierName: p.supplierName, amount: p.amount, stampedFileUrl: res.url });
    } else {
      failed.push({ kind: 'main', id: p.id, invoiceFileUrl: p.invoiceFileUrl });
    }
  }

  for (const inv of subInvoices) {
    if (targetIds.length > 0 && !targetIds.includes(inv.purchaseId)) continue;
    totalChecked++;
    const isOffice = /\.(xlsx?|docx?)(\?|$)/i.test(inv.fileUrl || '');
    const shouldForce = forceAll || (forceOffice && isOffice) || targetIds.includes(inv.purchaseId);
    if (!shouldForce && (await isValidBlobUrl(inv.stampedFileUrl, inv.fileUrl))) {
      alreadyValid++;
      continue;
    }
    const res = await generateAndSaveStampedInvoice(inv.id, 'subinvoice');
    if (res?.url) {
      restored.push({ kind: 'subinvoice', id: inv.id, purchaseId: inv.purchaseId, supplierName: inv.supplierName, amount: inv.amount, stampedFileUrl: res.url });
    } else {
      failed.push({ kind: 'subinvoice', id: inv.id, fileUrl: inv.fileUrl });
    }
  }

  return NextResponse.json({
    totalChecked,
    alreadyValid,
    restoredCount: restored.length,
    failedCount: failed.length,
    restored,
    failed,
  });
}
