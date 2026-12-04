import { del } from '@vercel/blob';
import { prisma } from '@/lib/db';

export function normalizeBlobUrl(url: string): string {
  const trimmed = url.trim();
  const qIdx = trimmed.indexOf('?');
  return qIdx >= 0 ? trimmed.slice(0, qIdx) : trimmed;
}

export function isOurBlobUrl(url?: string | null): url is string {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  return /^https?:\/\//i.test(trimmed) && trimmed.toLowerCase().includes('blob.vercel-storage.com');
}

function addUrlToSet(set: Set<string>, val?: string | null) {
  if (!val || typeof val !== 'string') return;
  const trimmed = val.trim();
  if (!trimmed) return;
  if (trimmed.startsWith('[')) {
    try {
      const arr = JSON.parse(trimmed);
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (typeof item === 'string' && isOurBlobUrl(item)) {
            set.add(normalizeBlobUrl(item));
          }
        }
        return;
      }
    } catch {
      // ignore invalid json
    }
  }
  if (isOurBlobUrl(trimmed)) {
    set.add(normalizeBlobUrl(trimmed));
  }
}

export async function collectAllReferencedBlobUrls(): Promise<Set<string>> {
  const urls = new Set<string>();

  const [purchases, waybills, subInvoices, trips, accoms, tranches, sales] = await Promise.all([
    prisma.purchaseRequest.findMany({
      select: {
        fileUrl: true,
        invoiceFileUrl: true,
        stampedFileUrl: true,
        paymentReceiptUrl: true,
        poaFileUrl: true,
        receiptFileUrl: true,
        actFileUrl: true,
        deliveryNoteUrl: true,
      },
    }),
    prisma.purchaseWaybill.findMany({ select: { fileUrl: true } }),
    prisma.purchaseInvoice.findMany({ select: { fileUrl: true, stampedFileUrl: true } }),
    prisma.businessTrip.findMany({
      select: {
        advanceReportFileUrl: true,
        requestPdfUrl: true,
        ticketFileUrls: true,
      },
    }),
    prisma.tripAccommodationRequest.findMany({
      select: { receiptFileUrl: true, closingReceiptUrl: true },
    }),
    prisma.tripWeeklyTranche.findMany({ select: { pdfUrl: true } }),
    prisma.saleOrder.findMany({ select: { powerOfAttorneyFileUrl: true } }),
  ]);

  for (const p of purchases) {
    addUrlToSet(urls, p.fileUrl);
    addUrlToSet(urls, p.invoiceFileUrl);
    addUrlToSet(urls, p.stampedFileUrl);
    addUrlToSet(urls, p.paymentReceiptUrl);
    addUrlToSet(urls, p.poaFileUrl);
    addUrlToSet(urls, p.receiptFileUrl);
    addUrlToSet(urls, p.actFileUrl);
    addUrlToSet(urls, p.deliveryNoteUrl);
  }
  for (const w of waybills) addUrlToSet(urls, w.fileUrl);
  for (const inv of subInvoices) {
    addUrlToSet(urls, inv.fileUrl);
    addUrlToSet(urls, inv.stampedFileUrl);
  }
  for (const t of trips) {
    addUrlToSet(urls, t.advanceReportFileUrl);
    addUrlToSet(urls, t.requestPdfUrl);
    if (Array.isArray(t.ticketFileUrls)) {
      for (const u of t.ticketFileUrls) addUrlToSet(urls, u);
    }
  }
  for (const a of accoms) {
    addUrlToSet(urls, a.receiptFileUrl);
    addUrlToSet(urls, a.closingReceiptUrl);
  }
  for (const tr of tranches) addUrlToSet(urls, tr.pdfUrl);
  for (const s of sales) addUrlToSet(urls, s.powerOfAttorneyFileUrl);

  return urls;
}

async function isBlobUrlReferencedElsewhere(url: string): Promise<boolean> {
  const [p, w, inv, t, a, tr, s] = await Promise.all([
    prisma.purchaseRequest.findFirst({
      where: {
        OR: [
          { fileUrl: url },
          { invoiceFileUrl: url },
          { stampedFileUrl: url },
          { paymentReceiptUrl: url },
          { poaFileUrl: url },
          { receiptFileUrl: { contains: url } },
          { actFileUrl: url },
          { deliveryNoteUrl: url },
        ],
      },
      select: { id: true },
    }),
    prisma.purchaseWaybill.findFirst({ where: { fileUrl: url }, select: { id: true } }),
    prisma.purchaseInvoice.findFirst({
      where: { OR: [{ fileUrl: url }, { stampedFileUrl: url }] },
      select: { id: true },
    }),
    prisma.businessTrip.findFirst({
      where: {
        OR: [
          { advanceReportFileUrl: url },
          { requestPdfUrl: url },
          { ticketFileUrls: { has: url } },
        ],
      },
      select: { id: true },
    }),
    prisma.tripAccommodationRequest.findFirst({
      where: { OR: [{ receiptFileUrl: url }, { closingReceiptUrl: url }] },
      select: { id: true },
    }),
    prisma.tripWeeklyTranche.findFirst({ where: { pdfUrl: url }, select: { id: true } }),
    prisma.saleOrder.findFirst({ where: { powerOfAttorneyFileUrl: url }, select: { id: true } }),
  ]);

  return Boolean(p || w || inv || t || a || tr || s);
}

export async function deleteBlobIfUnused(
  oldUrl: string | null | undefined,
  newUrl?: string | null
): Promise<boolean> {
  try {
    if (!process.env.BLOB_READ_WRITE_TOKEN) return false;
    if (!isOurBlobUrl(oldUrl)) return false;
    const cleanOld = oldUrl.trim();
    if (newUrl && cleanOld === newUrl.trim()) return false;

    const stillUsed = await isBlobUrlReferencedElsewhere(cleanOld);
    if (stillUsed) return false;

    await del(cleanOld);
    return true;
  } catch (err) {
    console.error('deleteBlobIfUnused error:', err);
    return false;
  }
}

export async function deleteBlobsIfUnused(urls: Array<string | null | undefined>): Promise<void> {
  const unique = Array.from(new Set(urls.filter((u): u is string => isOurBlobUrl(u)).map((u) => u.trim())));
  if (unique.length === 0) return;
  await Promise.allSettled(unique.map((u) => deleteBlobIfUnused(u)));
}
