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

const BLOB_URL_REGEX = /https?:\/\/[^\s"'<>\\]*blob\.vercel-storage\.com[^\s"'<>\\]*/gi;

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
      // ignore invalid json and fall through to regex extraction
    }
  }
  const matches = trimmed.match(BLOB_URL_REGEX);
  if (matches) {
    for (const m of matches) {
      if (isOurBlobUrl(m)) {
        set.add(normalizeBlobUrl(m));
      }
    }
  }
}

export async function collectAllReferencedBlobUrls(): Promise<Set<string>> {
  const urls = new Set<string>();

  const [purchases, waybills, subInvoices, trips, accoms, tranches, sales, projects, tasks, tripComments, alerts, settings] = await Promise.all([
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
        supplyComment: true,
        invoiceComment: true,
      },
    }),
    prisma.purchaseWaybill.findMany({ select: { fileUrl: true } }),
    prisma.purchaseInvoice.findMany({ select: { fileUrl: true, stampedFileUrl: true } }),
    prisma.businessTrip.findMany({
      select: {
        advanceReportFileUrl: true,
        requestPdfUrl: true,
        ticketFileUrls: true,
        purpose: true,
      },
    }),
    prisma.tripAccommodationRequest.findMany({
      select: { receiptFileUrl: true, closingReceiptUrl: true, comment: true },
    }),
    prisma.tripWeeklyTranche.findMany({ select: { pdfUrl: true, comment: true } }),
    prisma.saleOrder.findMany({ select: { powerOfAttorneyFileUrl: true, notes: true } }),
    prisma.project.findMany({ select: { description: true } }),
    prisma.task.findMany({ select: { description: true } }),
    prisma.businessTripComment.findMany({ select: { text: true } }),
    prisma.alert.findMany({ select: { text: true } }),
    prisma.systemSetting.findMany({ select: { value: true } }),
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
    addUrlToSet(urls, p.supplyComment);
    addUrlToSet(urls, p.invoiceComment);
  }
  for (const w of waybills) addUrlToSet(urls, w.fileUrl);
  for (const inv of subInvoices) {
    addUrlToSet(urls, inv.fileUrl);
    addUrlToSet(urls, inv.stampedFileUrl);
  }
  for (const t of trips) {
    addUrlToSet(urls, t.advanceReportFileUrl);
    addUrlToSet(urls, t.requestPdfUrl);
    addUrlToSet(urls, t.purpose);
    if (Array.isArray(t.ticketFileUrls)) {
      for (const u of t.ticketFileUrls) addUrlToSet(urls, u);
    }
  }
  for (const a of accoms) {
    addUrlToSet(urls, a.receiptFileUrl);
    addUrlToSet(urls, a.closingReceiptUrl);
    addUrlToSet(urls, a.comment);
  }
  for (const tr of tranches) {
    addUrlToSet(urls, tr.pdfUrl);
    addUrlToSet(urls, tr.comment);
  }
  for (const s of sales) {
    addUrlToSet(urls, s.powerOfAttorneyFileUrl);
    addUrlToSet(urls, s.notes);
  }
  for (const proj of projects) addUrlToSet(urls, proj.description);
  for (const task of tasks) addUrlToSet(urls, task.description);
  for (const tc of tripComments) addUrlToSet(urls, tc.text);
  for (const al of alerts) addUrlToSet(urls, al.text);
  for (const st of settings) addUrlToSet(urls, st.value);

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
