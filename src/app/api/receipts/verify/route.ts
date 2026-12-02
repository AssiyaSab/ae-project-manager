import { NextResponse } from 'next/server';
import { validateAuth } from '@/lib/auth';
import { verifyReceiptBuffer } from '@/lib/receipt-verify';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const user = await validateAuth(request);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  if (!process.env.GEMINI_API_KEY) {
    return NextResponse.json({ error: 'GEMINI_API_KEY не настроен на сервере.' }, { status: 500 });
  }

  try {
    let buffer: Buffer | null = null;
    let mimeType = '';
    let filename = 'receipt.jpg';

    const contentType = request.headers.get('content-type') || '';
    if (contentType.includes('multipart/form-data')) {
      const formData = await request.formData();
      const file = formData.get('file') as File | null;
      if (file && typeof file === 'object' && 'arrayBuffer' in file) {
        filename = file.name || 'receipt.jpg';
        mimeType = file.type || '';
        buffer = Buffer.from(await file.arrayBuffer());
      }
    } else {
      const body = await request.json().catch(() => ({}));
      if (body.fileUrl && typeof body.fileUrl === 'string') {
        const res = await fetch(body.fileUrl);
        if (!res.ok) {
          return NextResponse.json({ error: 'Не удалось загрузить файл чека по ссылке.' }, { status: 400 });
        }
        mimeType = res.headers.get('content-type') || '';
        filename = body.fileUrl.split('?')[0].split('/').pop() || 'receipt.jpg';
        buffer = Buffer.from(await res.arrayBuffer());
      } else if (body.base64 && typeof body.base64 === 'string') {
        buffer = Buffer.from(body.base64, 'base64');
        mimeType = String(body.mimeType || 'image/jpeg');
        filename = String(body.filename || 'receipt.jpg');
      }
    }

    if (!buffer || buffer.length === 0) {
      return NextResponse.json({ error: 'Файл чека не передан.' }, { status: 400 });
    }

    const result = await verifyReceiptBuffer(buffer, mimeType, filename);
    return NextResponse.json(result);
  } catch (error: any) {
    console.error('Error in /api/receipts/verify:', error);
    return NextResponse.json(
      { error: error?.message || 'Ошибка при проверке чека через Gemini API' },
      { status: 500 }
    );
  }
}
