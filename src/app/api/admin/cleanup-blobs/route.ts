import { NextResponse } from 'next/server';
import { list, del } from '@vercel/blob';
import JSZip from 'jszip';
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
    const action = typeof body?.action === 'string' ? body.action : '';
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

    if (action === 'DOWNLOAD_ZIP') {
      const zip = new JSZip();
      const errors: string[] = [];
      for (let i = 0; i < orphaned.length; i += 8) {
        const batch = orphaned.slice(i, i + 8);
        await Promise.all(
          batch.map(async (b) => {
            try {
              const resp = await fetch(b.url);
              if (!resp.ok) {
                errors.push(`${b.pathname} (HTTP ${resp.status})`);
                return;
              }
              const arrBuf = await resp.arrayBuffer();
              const safePath = b.pathname.replace(/^\/+/, '');
              zip.file(safePath || `file_${i}`, arrBuf);
            } catch (e: any) {
              errors.push(`${b.pathname} (${e?.message || 'fetch error'})`);
            }
          })
        );
      }
      zip.file(
        '_manifest.json',
        JSON.stringify(
          {
            exportedAt: new Date().toISOString(),
            totalChecked: allBlobs.length,
            referencedCount: referencedUrls.size,
            candidatesCount: orphaned.length,
            errors,
            files: orphaned.map((b) => ({
              pathname: b.pathname,
              url: b.url,
              sizeBytes: b.size,
              uploadedAt: b.uploadedAt.toISOString(),
            })),
          },
          null,
          2
        )
      );
      if (errors.length > 0) {
        zip.file('_download_errors.txt', errors.join('\n'));
      }
      const zipBuffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
      const dateStr = new Date().toISOString().slice(0, 10);
      await createAuditLog(
        user.id || null,
        'DOWNLOAD_ORPHAN_BLOBS_ZIP',
        `Скачан ZIP-архив кандидатов на удаление (${orphaned.length} файлов, ${totalSizeMb} МБ)`
      );
      return new NextResponse(new Uint8Array(zipBuffer), {
        status: 200,
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="vercel_blob_orphans_${dateStr}.zip"`,
        },
      });
    }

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

    if (body?.confirmedBackup !== true) {
      return NextResponse.json(
        { error: 'Подтвердите, что скачали резервный архив или проверили список файлов перед удалением' },
        { status: 400 }
      );
    }

    let deletedCount = 0;
    let freedBytes = 0;
    const deletedPaths: string[] = [];

    for (let i = 0; i < orphaned.length; i += 100) {
      const batch = orphaned.slice(i, i + 100);
      await del(batch.map((b) => b.url));
      deletedCount += batch.length;
      freedBytes += batch.reduce((s, b) => s + (Number(b.size) || 0), 0);
      for (const b of batch) deletedPaths.push(b.pathname);
    }

    const freedMb = (freedBytes / (1024 * 1024)).toFixed(2);
    const message = `Удалено неиспользуемых файлов: ${deletedCount} (освобождено ${freedMb} МБ)`;
    const previewList = deletedPaths.slice(0, 50).join(', ');
    const moreSuffix = deletedPaths.length > 50 ? ` ...и ещё ${deletedPaths.length - 50}` : '';

    await createAuditLog(
      user.id || null,
      'CLEANUP_BLOBS',
      `Проверено файлов в Blob: ${allBlobs.length}. ${message}. Файлы: ${previewList}${moreSuffix}`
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
