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
    totalChecked++;
    if (await isValidBlobUrl(p.stampedFileUrl, p.invoiceFileUrl)) {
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
    totalChecked++;
    if (await isValidBlobUrl(inv.stampedFileUrl, inv.fileUrl)) {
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
