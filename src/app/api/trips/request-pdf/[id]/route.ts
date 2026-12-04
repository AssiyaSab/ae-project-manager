import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { generateAndSaveTripRequestPdf } from '@/lib/bakedTripPdfs';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id: idStr } = await context.params;
    const id = Number(idStr);
    if (!id || Number.isNaN(id)) {
      return NextResponse.json({ error: 'Invalid trip id' }, { status: 400 });
    }

    const { searchParams } = new URL(request.url);
    const refresh = searchParams.get('refresh') === '1';

    const trip = await prisma.businessTrip.findUnique({
      where: { id },
      select: { id: true, requestPdfUrl: true },
    });
    if (!trip) {
      return NextResponse.json({ error: 'Командировка не найдена' }, { status: 404 });
    }

    if (trip.requestPdfUrl && !refresh) {
      return NextResponse.redirect(trip.requestPdfUrl);
    }

    const url = await generateAndSaveTripRequestPdf(id);
    if (url) {
      return NextResponse.redirect(url);
    }

    return NextResponse.json({ error: 'Не удалось сформировать PDF заявки' }, { status: 502 });
  } catch (error) {
    console.error('GET /api/trips/request-pdf error:', error);
    return NextResponse.json({ error: 'Ошибка формирования PDF' }, { status: 500 });
  }
}
