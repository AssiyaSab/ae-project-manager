export const DEFAULT_RATE_TIER_3MRP = 12975; // 3 МРП
export const DEFAULT_RATE_TIER_SENIOR = 10000; // Спец. ставка
export const DEFAULT_RATE_TIER_STANDARD = 8400; // Остальные сотрудники

export const DEFAULT_TIER_3MRP_EMPLOYEES = [
  'Быкаев Канат',
  'Быкаев Жанат',
  'Канабеков Ерлик',
];

export const DEFAULT_TIER_SENIOR_EMPLOYEES = [
  'Ражапов Мырзабек',
  'Ан Александр',
];

export interface TripRates {
  tier3MrpRate: number;
  tierSeniorRate: number;
  standardRate: number;
  tier3MrpEmployees?: string[];
  tierSeniorEmployees?: string[];
}

export const DEFAULT_TRIP_RATES: TripRates = {
  tier3MrpRate: DEFAULT_RATE_TIER_3MRP,
  tierSeniorRate: DEFAULT_RATE_TIER_SENIOR,
  standardRate: DEFAULT_RATE_TIER_STANDARD,
  tier3MrpEmployees: DEFAULT_TIER_3MRP_EMPLOYEES,
  tierSeniorEmployees: DEFAULT_TIER_SENIOR_EMPLOYEES,
};

function normalizeName(name?: string | null): string {
  return (name || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchesEmployeeList(normalizedEmp: string, list: string[]): boolean {
  const empWords = normalizedEmp.split(/[\s.,]+/).filter(Boolean);
  for (const entry of list) {
    const normEntry = normalizeName(entry);
    if (!normEntry) continue;
    if (normalizedEmp === normEntry || normalizedEmp.includes(normEntry)) return true;
    const entryWords = normEntry.split(/[\s.,]+/).filter(Boolean);
    if (entryWords.length >= 2 && entryWords.every((w) => empWords.includes(w))) return true;
    // Also support "Фамилия И.О." matching "Фамилия Имя"
    if (entryWords.length >= 2 && empWords.length >= 2) {
      if (empWords[0] === entryWords[0] && empWords[1][0] === entryWords[1][0]) return true;
    }
  }
  return false;
}

export function getEmployeeDailyAllowanceRate(
  employeeName?: string | null,
  rates?: Partial<TripRates>
): number {
  const tier3MrpRate =
    Number(rates?.tier3MrpRate) > 0 ? Number(rates?.tier3MrpRate) : DEFAULT_RATE_TIER_3MRP;
  const tierSeniorRate =
    Number(rates?.tierSeniorRate) > 0 ? Number(rates?.tierSeniorRate) : DEFAULT_RATE_TIER_SENIOR;
  const standardRate =
    Number(rates?.standardRate) > 0 ? Number(rates?.standardRate) : DEFAULT_RATE_TIER_STANDARD;

  const n = normalizeName(employeeName);
  if (!n) return standardRate;

  const tier3List = Array.isArray(rates?.tier3MrpEmployees)
    ? rates!.tier3MrpEmployees!
    : DEFAULT_TIER_3MRP_EMPLOYEES;
  if (matchesEmployeeList(n, tier3List)) {
    return tier3MrpRate;
  }

  const tierSeniorList = Array.isArray(rates?.tierSeniorEmployees)
    ? rates!.tierSeniorEmployees!
    : DEFAULT_TIER_SENIOR_EMPLOYEES;
  if (matchesEmployeeList(n, tierSeniorList)) {
    return tierSeniorRate;
  }

  return standardRate;
}

export function calculateTripDays(startDate: Date | string, endDate: Date | string): number {
  if (!startDate || !endDate) return 1;
  const start = new Date(startDate);
  const end = new Date(endDate);
  if (isNaN(start.getTime()) || isNaN(end.getTime())) return 1;
  const startDay = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const endDay = new Date(end.getFullYear(), end.getMonth(), end.getDate());
  const diffTime = Math.abs(endDay.getTime() - startDay.getTime());
  return Math.max(1, Math.round(diffTime / (1000 * 60 * 60 * 24)) + 1);
}

export function calculateTripBudget(params: {
  startDate: Date | string;
  endDate: Date | string;
  employeeName?: string | null;
  rates?: Partial<TripRates>;
  transportCost?: number | string;
  accommodationCost?: number | string;
}) {
  const daysCount = calculateTripDays(params.startDate, params.endDate);
  const dailyAllowanceRate = getEmployeeDailyAllowanceRate(params.employeeName, params.rates);
  const dailyAllowanceTotal = daysCount * dailyAllowanceRate;
  const transportCost = Math.max(0, Number(params.transportCost) || 0);
  const accommodationCost = Math.max(0, Number(params.accommodationCost) || 0);
  const totalBudget = dailyAllowanceTotal + transportCost + accommodationCost;

  return {
    tripType: 'KZ',
    daysCount,
    dailyAllowanceRate,
    dailyAllowanceTotal,
    transportCost,
    accommodationCost,
    totalBudget,
  };
}

export function canApproveTripDepartment(
  user: { role?: string | null; department?: string | null; name?: string | null } | null | undefined,
  tripDepartment?: string | null
): boolean {
  if (!user) return false;
  if (user.role === 'ADMIN') return true;
  const nameLower = (user.name || '').toLowerCase();
  if (tripDepartment === 'KIPIA') {
    return user.department === 'KIPIA' || nameLower.includes('канабеков');
  }
  if (tripDepartment === 'ELECTRIC') {
    return (
      user.department === 'ELECTRIC' ||
      nameLower.includes('ан александр') ||
      /(^|\s)ан(\s|$)/i.test(user.name || '')
    );
  }
  return false;
}
