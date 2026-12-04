import 'dotenv/config';
import { prisma } from '../src/lib/db';
import { generateAndSaveStampedInvoice } from '../src/lib/stampedInvoice';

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

async function main() {
  console.log('=== Аудит и восстановление stampedFileUrl (Единый PDF-слепок) ===\n');

  const purchases = await prisma.purchaseRequest.findMany({
    where: {
      invoiceFileUrl: { not: null },
      OR: [
        { status: { in: APPROVED_STATUSES } },
        { approvedAt: { not: null } },
      ],
    },
    orderBy: { id: 'asc' },
    select: {
      id: true,
      title: true,
      supplierName: true,
      invoiceNumber: true,
      amount: true,
      status: true,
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
    include: {
      purchase: {
        select: { id: true, title: true, approvedByName: true, status: true },
      },
    },
    orderBy: { id: 'asc' },
  });

  let totalChecked = 0;
  let alreadyValid = 0;
  const restored: string[] = [];
  const failed: string[] = [];

  for (const p of purchases) {
    totalChecked++;
    const ok = await isValidBlobUrl(p.stampedFileUrl, p.invoiceFileUrl);
    if (ok) {
      alreadyValid++;
      continue;
    }
    const res = await generateAndSaveStampedInvoice(p.id, 'main');
    if (res?.url) {
      restored.push(
        `[Заявка #${p.id}] ${p.supplierName || 'Поставщик'} | Счет №${p.invoiceNumber || 'б/н'} | ${p.amount} ₸ | Утвердил: ${p.approvedByName || 'Директор Быкаев Канат'} -> ${res.url}`
      );
    } else {
      failed.push(`[Заявка #${p.id}] ${p.supplierName || 'Поставщик'} | ${p.invoiceFileUrl}`);
    }
  }

  for (const inv of subInvoices) {
    totalChecked++;
    const ok = await isValidBlobUrl(inv.stampedFileUrl, inv.fileUrl);
    if (ok) {
      alreadyValid++;
      continue;
    }
    const res = await generateAndSaveStampedInvoice(inv.id, 'subinvoice');
    if (res?.url) {
      restored.push(
        `[Счет #${inv.id} к заявке #${inv.purchaseId}] ${inv.supplierName || 'Поставщик'} | Счет №${inv.invoiceNumber || 'б/н'} | ${inv.amount} ₸ | Утвердил: ${inv.purchase?.approvedByName || 'Директор Быкаев Канат'} -> ${res.url}`
      );
    } else {
      failed.push(`[Счет #${inv.id} к заявке #${inv.purchaseId}] ${inv.fileUrl}`);
    }
  }

  console.log(`Всего проверено утвержденных счетов: ${totalChecked}`);
  console.log(`Уже имели корректный stampedFileUrl: ${alreadyValid}`);
  console.log(`Восстановлено и перезаписано в Vercel Blob: ${restored.length}`);
  if (restored.length > 0) {
    console.log('\n--- Восстановленные счета ---');
    restored.forEach((line) => console.log(line));
  }
  if (failed.length > 0) {
    console.log(`\n⚠️ Не удалось обработать (${failed.length}):`);
    failed.forEach((line) => console.log(line));
  }
}

main()
  .catch((err) => {
    console.error('Fatal error:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
