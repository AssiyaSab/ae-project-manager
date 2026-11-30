import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { validateAuth, isChiefAccountantUser, createAuditLog } from '@/lib/auth';
import { getTripRatesFromDb } from '@/lib/tripRulesServer';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const user = await validateAuth(request);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (!['ADMIN', 'CHIEF_ACCOUNTANT', 'ACCOUNTANT'].includes(user.role)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  const rates = await getTripRatesFromDb();
  return NextResponse.json(rates);
}

export async function PATCH(request: Request) {
  const user = await validateAuth(request);
  if (!user || !['ADMIN', 'CHIEF_ACCOUNTANT', 'ACCOUNTANT'].includes(user.role)) {
    return NextResponse.json(
      { error: 'Только Директор или Бухгалтерия могут изменять нормы суточных' },
      { status: 403 }
    );
  }

  try {
    const body = await request.json();
    const tier3MrpRate = Number(body.tier3MrpRate);
    const tierSeniorRate = Number(body.tierSeniorRate);
    const standardRate = Number(body.standardRate);
    const tier3MrpEmployees: string[] | undefined = Array.isArray(body.tier3MrpEmployees)
      ? Array.from(new Set(body.tier3MrpEmployees.map((s: any) => String(s).trim()).filter(Boolean)))
      : undefined;
    const tierSeniorEmployees: string[] | undefined = Array.isArray(body.tierSeniorEmployees)
      ? Array.from(new Set(body.tierSeniorEmployees.map((s: any) => String(s).trim()).filter(Boolean)))
      : undefined;

    if (
      !tier3MrpRate ||
      tier3MrpRate <= 0 ||
      !tierSeniorRate ||
      tierSeniorRate <= 0 ||
      !standardRate ||
      standardRate <= 0
    ) {
      return NextResponse.json(
        { error: 'Все ставки суточных должны быть положительными числами' },
        { status: 400 }
      );
    }

    const upserts = [
      prisma.systemSetting.upsert({
        where: { key: 'TRIP_RATE_TIER_3MRP' },
        update: { value: String(tier3MrpRate) },
        create: { key: 'TRIP_RATE_TIER_3MRP', value: String(tier3MrpRate) },
      }),
      prisma.systemSetting.upsert({
        where: { key: 'TRIP_RATE_TIER_SENIOR' },
        update: { value: String(tierSeniorRate) },
        create: { key: 'TRIP_RATE_TIER_SENIOR', value: String(tierSeniorRate) },
      }),
      prisma.systemSetting.upsert({
        where: { key: 'TRIP_RATE_STANDARD' },
        update: { value: String(standardRate) },
        create: { key: 'TRIP_RATE_STANDARD', value: String(standardRate) },
      }),
    ];

    if (tier3MrpEmployees !== undefined) {
      upserts.push(
        prisma.systemSetting.upsert({
          where: { key: 'TRIP_TIER_3MRP_EMPLOYEES' },
          update: { value: JSON.stringify(tier3MrpEmployees) },
          create: { key: 'TRIP_TIER_3MRP_EMPLOYEES', value: JSON.stringify(tier3MrpEmployees) },
        })
      );
    }
    if (tierSeniorEmployees !== undefined) {
      upserts.push(
        prisma.systemSetting.upsert({
          where: { key: 'TRIP_TIER_SENIOR_EMPLOYEES' },
          update: { value: JSON.stringify(tierSeniorEmployees) },
          create: { key: 'TRIP_TIER_SENIOR_EMPLOYEES', value: JSON.stringify(tierSeniorEmployees) },
        })
      );
    }

    await Promise.all(upserts);

    await createAuditLog(
      user.id,
      'UPDATE_TRIP_RATES',
      `Обновлены нормы суточных: 3 МРП = ${tier3MrpRate} ₸, спец. ставка = ${tierSeniorRate} ₸, остальные = ${standardRate} ₸`
    );

    const updated = await getTripRatesFromDb();
    return NextResponse.json(updated);
  } catch (error) {
    console.error('PATCH /api/trips/settings error:', error);
    return NextResponse.json({ error: 'Failed to update trip rates' }, { status: 500 });
  }
}
