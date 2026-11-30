import { prisma } from './db';
import {
  DEFAULT_RATE_TIER_3MRP,
  DEFAULT_RATE_TIER_SENIOR,
  DEFAULT_RATE_TIER_STANDARD,
  DEFAULT_TIER_3MRP_EMPLOYEES,
  DEFAULT_TIER_SENIOR_EMPLOYEES,
  TripRates,
} from './tripRules';

function parseEmpList(raw: string | undefined, fallback: string[]): string[] {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.map((s) => String(s).trim()).filter(Boolean);
    }
  } catch {}
  return fallback;
}

export async function getTripRatesFromDb(): Promise<TripRates> {
  try {
    const settings = await prisma.systemSetting.findMany({
      where: {
        key: {
          in: [
            'TRIP_RATE_TIER_3MRP',
            'TRIP_RATE_TIER_SENIOR',
            'TRIP_RATE_STANDARD',
            'TRIP_TIER_3MRP_EMPLOYEES',
            'TRIP_TIER_SENIOR_EMPLOYEES',
          ],
        },
      },
    });
    const map = new Map(settings.map((s) => [s.key, s.value]));
    const tier3MrpRate = Number(map.get('TRIP_RATE_TIER_3MRP'));
    const tierSeniorRate = Number(map.get('TRIP_RATE_TIER_SENIOR'));
    const standardRate = Number(map.get('TRIP_RATE_STANDARD'));

    return {
      tier3MrpRate: tier3MrpRate && tier3MrpRate > 0 ? tier3MrpRate : DEFAULT_RATE_TIER_3MRP,
      tierSeniorRate: tierSeniorRate && tierSeniorRate > 0 ? tierSeniorRate : DEFAULT_RATE_TIER_SENIOR,
      standardRate: standardRate && standardRate > 0 ? standardRate : DEFAULT_RATE_TIER_STANDARD,
      tier3MrpEmployees: parseEmpList(map.get('TRIP_TIER_3MRP_EMPLOYEES'), DEFAULT_TIER_3MRP_EMPLOYEES),
      tierSeniorEmployees: parseEmpList(map.get('TRIP_TIER_SENIOR_EMPLOYEES'), DEFAULT_TIER_SENIOR_EMPLOYEES),
    };
  } catch (err) {
    console.warn('getTripRatesFromDb fallback to defaults:', err);
    return {
      tier3MrpRate: DEFAULT_RATE_TIER_3MRP,
      tierSeniorRate: DEFAULT_RATE_TIER_SENIOR,
      standardRate: DEFAULT_RATE_TIER_STANDARD,
      tier3MrpEmployees: DEFAULT_TIER_3MRP_EMPLOYEES,
      tierSeniorEmployees: DEFAULT_TIER_SENIOR_EMPLOYEES,
    };
  }
}
