import { NextResponse } from 'next/server';
import { put } from '@vercel/blob';
import { prisma } from '@/lib/db';
import { validateAuth, createAuditLog } from '@/lib/auth';

export const dynamic = 'force-dynamic';

function extFromMime(mime: string): string {
  const m = mime.toLowerCase();
  if (m.includes('pdf')) return 'pdf';
  if (m.includes('png')) return 'png';
  if (m.includes('webp')) return 'webp';
  if (m.includes('jpeg') || m.includes('jpg')) return 'jpg';
  return 'bin';
}

async function uploadDataUriToBlob(dataUri: string, folder: string, prefix: string): Promise<string | null> {
  const match = dataUri.match(/^data:([^;]+);base64,([\s\S]+)$/);
  if (!match) return null;
  const mime = match[1];
  const buffer = Buffer.from(match[2], 'base64');
  const ext = extFromMime(mime);
  const blob = await put(`${folder}/${prefix}_${Date.now()}.${ext}`, buffer, {
    access: 'public',
    addRandomSuffix: true,
    contentType: mime,
  });
  return blob.url;
}

export async function POST(request: Request) {
  const user = await validateAuth(request);
  if (!user || user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'Доступно только для роли ADMIN' }, { status: 403 });
  }
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return NextResponse.json({ error: 'BLOB_READ_WRITE_TOKEN не настроен' }, { status: 500 });
  }

  try {
    let migrated = 0;

    const purchases = await prisma.purchaseRequest.findMany({
      where: {
        OR: [
          { fileUrl: { startsWith: 'data:' } },
          { invoiceFileUrl: { startsWith: 'data:' } },
          { paymentReceiptUrl: { startsWith: 'data:' } },
          { poaFileUrl: { startsWith: 'data:' } },
          { receiptFileUrl: { startsWith: 'data:' } },
          { actFileUrl: { startsWith: 'data:' } },
          { deliveryNoteUrl: { startsWith: 'data:' } },
        ],
      },
      select: {
        id: true,
        fileUrl: true,
        invoiceFileUrl: true,
        paymentReceiptUrl: true,
        poaFileUrl: true,
        receiptFileUrl: true,
        actFileUrl: true,
        deliveryNoteUrl: true,
      },
    });

    for (const p of purchases) {
      const updates: Record<string, string> = {};
      const fields: Array<[keyof typeof p, string]> = [
        ['fileUrl', 'files'],
        ['invoiceFileUrl', 'invoices'],
        ['paymentReceiptUrl', 'receipts'],
        ['poaFileUrl', 'poa'],
        ['receiptFileUrl', 'receipts'],
        ['actFileUrl', 'acts'],
        ['deliveryNoteUrl', 'waybills'],
      ];
      for (const [field, folder] of fields) {
        const val = p[field];
        if (typeof val === 'string' && val.startsWith('data:')) {
          const url = await uploadDataUriToBlob(val, folder, `pur_${p.id}_${String(field)}`);
          if (url) {
            updates[String(field)] = url;
            migrated++;
          }
        }
      }
      if (Object.keys(updates).length > 0) {
        await prisma.purchaseRequest.update({ where: { id: p.id }, data: updates });
      }
    }

    const subInvoices = await prisma.purchaseInvoice.findMany({
      where: { fileUrl: { startsWith: 'data:' } },
      select: { id: true, fileUrl: true },
    });
    for (const inv of subInvoices) {
      if (inv.fileUrl?.startsWith('data:')) {
        const url = await uploadDataUriToBlob(inv.fileUrl, 'invoices', `subinv_${inv.id}`);
        if (url) {
          await prisma.purchaseInvoice.update({ where: { id: inv.id }, data: { fileUrl: url } });
          migrated++;
        }
      }
    }

    const waybills = await prisma.purchaseWaybill.findMany({
      where: { fileUrl: { startsWith: 'data:' } },
      select: { id: true, fileUrl: true },
    });
    for (const wb of waybills) {
      if (wb.fileUrl.startsWith('data:')) {
        const url = await uploadDataUriToBlob(wb.fileUrl, 'waybills', `wb_${wb.id}`);
        if (url) {
          await prisma.purchaseWaybill.update({ where: { id: wb.id }, data: { fileUrl: url } });
          migrated++;
        }
      }
    }

    const trips = await prisma.businessTrip.findMany({
      where: { advanceReportFileUrl: { startsWith: 'data:' } },
      select: { id: true, advanceReportFileUrl: true },
    });
    for (const t of trips) {
      if (t.advanceReportFileUrl?.startsWith('data:')) {
        const url = await uploadDataUriToBlob(t.advanceReportFileUrl, 'trips', `trip_${t.id}`);
        if (url) {
          await prisma.businessTrip.update({ where: { id: t.id }, data: { advanceReportFileUrl: url } });
          migrated++;
        }
      }
    }

    await createAuditLog(user.id || null, 'MIGRATE_BASE64_TO_BLOB', `Перенесено base64-файлов в Vercel Blob: ${migrated}`);
    return NextResponse.json({ success: true, migrated });
  } catch (error) {
    console.error('POST /api/admin/migrate-base64 error:', error);
    return NextResponse.json({ error: 'Ошибка миграции base64 в Vercel Blob' }, { status: 500 });
  }
}
