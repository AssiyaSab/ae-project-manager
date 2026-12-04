import { NextResponse } from 'next/server';
import { list, del } from '@vercel/blob';
import { validateAuth, createAuditLog } from '@/lib/auth';
import { collectAllReferencedBlobUrls, normalizeBlobUrl } from '@/lib/blobCleanup';

export const dynamic = 'force-dynamic';

const ORPHAN_MIN_AGE_MS = 48 * 60 * 60 * 1000; // Защитный буфер 48 часов

export async function POST(request: Request) {
  const user = await validateAuth(request);
  if (!user || user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'Доступно только для роли ADMIN' }, { status: 403 });
  }

  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return NextResponse.json({ error: 'BLOB_READ_WRITE_TOKEN не настроен в окружении' }, { status: 500 });
  }

  try {
    const body = await request.json().catch(() => ({}));
    const dryRun = body?.dryRun !== false; // По умолчанию безопасный предпросмотр (dryRun: true)

    const referencedUrls = await collectAllReferencedBlobUrls();

    const allBlobs: { url: string; pathname: string; size: number; uploadedAt: Date }[] = [];
    let cursor: string | undefined = undefined;
    do {
      const page: Awaited<ReturnType<typeof list>> = await list({ limit: 1000, cursor });
      for (const b of page.blobs) {
        allBlobs.push({
          url: b.url,
          pathname: b.pathname,
          size: b.size,
          uploadedAt: new Date(b.uploadedAt),
        });
      }
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);

    const now = Date.now();
    const orphaned = allBlobs.filter((b) => {
      const normUrl = normalizeBlobUrl(b.url);
      if (referencedUrls.has(normUrl)) return false;
      const ageMs = now - b.uploadedAt.getTime();
      return ageMs > ORPHAN_MIN_AGE_MS;
    });

    const totalSizeBytes = orphaned.reduce((s, b) => s + (Number(b.size) || 0), 0);
    const totalSizeMb = (totalSizeBytes / (1024 * 1024)).toFixed(2);

    if (dryRun) {
      return NextResponse.json({
        success: true,
        dryRun: true,
        totalChecked: allBlobs.length,
        referencedCount: referencedUrls.size,
        candidatesCount: orphaned.length,
        totalSizeBytes,
        totalSizeMb,
        candidates: orphaned.map((b) => ({
          url: b.url,
          pathname: b.pathname,
          uploadedAt: b.uploadedAt.toISOString(),
          sizeKb: Math.max(1, Math.round((Number(b.size) || 0) / 1024)),
          sizeMb: ((Number(b.size) || 0) / (1024 * 1024)).toFixed(2),
        })),
      });
    }

    let deletedCount = 0;
    let freedBytes = 0;

    for (let i = 0; i < orphaned.length; i += 100) {
      const batch = orphaned.slice(i, i + 100);
      await del(batch.map((b) => b.url));
      deletedCount += batch.length;
      freedBytes += batch.reduce((s, b) => s + (Number(b.size) || 0), 0);
    }

    const freedMb = (freedBytes / (1024 * 1024)).toFixed(2);
    const message = `Удалено неиспользуемых файлов: ${deletedCount} (освобождено ${freedMb} МБ)`;

    await createAuditLog(
      user.id || null,
      'CLEANUP_BLOBS',
      `Проверено файлов в Blob: ${allBlobs.length}. ${message}`
    );

    return NextResponse.json({
      success: true,
      dryRun: false,
      totalChecked: allBlobs.length,
      referencedCount: referencedUrls.size,
      deletedCount,
      freedBytes,
      freedMb,
      message,
    });
  } catch (error) {
    console.error('POST /api/admin/cleanup-blobs error:', error);
    return NextResponse.json({ error: 'Ошибка очистки хранилища Vercel Blob' }, { status: 500 });
  }
}
