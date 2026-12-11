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

export function getWeeklyInitialPeriod(startDate: Date | string, endDate: Date | string) {
  const s = new Date(startDate);
  const e = new Date(endDate);
  if (isNaN(s.getTime()) || isNaN(e.getTime())) {
    return { initialDays: 1, totalDays: 1, start: s, initialEnd: s };
  }
  const start = new Date(s.getFullYear(), s.getMonth(), s.getDate());
  const end = new Date(e.getFullYear(), e.getMonth(), e.getDate());
  const totalDays = Math.max(1, Math.round((end.getTime() - start.getTime()) / 86400000) + 1);
  const dow = start.getDay(); // 0=Sun, 1=Mon..6=Sat
  const daysToSunday = dow === 0 ? 1 : 8 - dow;
  const initialDays = Math.min(totalDays, daysToSunday);
  const initialEnd = new Date(start.getTime() + (initialDays - 1) * 86400000);
  return { initialDays, totalDays, start, initialEnd };
}

export function getNextMondayTranchePeriod(
  tripStartDate: Date | string,
  tripEndDate: Date | string,
  existingNonRejectedCount: number
) {
  const { initialEnd } = getWeeklyInitialPeriod(tripStartDate, tripEndDate);
  const e = new Date(tripEndDate);
  const end = new Date(e.getFullYear(), e.getMonth(), e.getDate());
  const firstMonday = new Date(initialEnd.getTime() + 86400000);
  const trancheStart = new Date(firstMonday.getTime() + Math.max(0, existingNonRejectedCount) * 7 * 86400000);
  const trancheEndRaw = new Date(trancheStart.getTime() + 6 * 86400000);
  const trancheEnd = !isNaN(end.getTime()) && trancheEndRaw > end ? end : trancheEndRaw;
  const days =
    !isNaN(end.getTime()) && trancheStart <= end
      ? Math.max(1, Math.round((trancheEnd.getTime() - trancheStart.getTime()) / 86400000) + 1)
      : 7;
  const fmt = (d: Date) =>
    `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}`;
  const label = `с ${fmt(trancheStart)} по ${fmt(trancheEnd)}.${trancheEnd.getFullYear()}`;
  return { start: trancheStart, end: trancheEnd, days, label };
}

export function isAsiyaUser(user: any): boolean {
  if (!user) return false;
  const login = String(user.login || '').trim().toLowerCase();
  const name = String(user.name || '').trim().toLowerCase();
  return login === 'as.bykayeva' || user.id === 17 || name.includes('асия');
}

export function canFinancialApprove(user: any): boolean {
  if (!user || isAsiyaUser(user)) return false;
  if (user.id === 0) return true; // Мастер-аккаунт администратора
  const login = String(user.login || '').trim().toLowerCase();
  const name = String(user.name || '').trim().toLowerCase();
  return (
    login === 'k.bykayev' ||
    login === 'zh.bykayev' ||
    name.includes('быкаев канат') ||
    name.includes('быкаев жанат')
  );
}

export function isAccountingRole(user: any): boolean {
  if (!user) return false;
  if (['ADMIN', 'CHIEF_ACCOUNTANT', 'ACCOUNTANT'].includes(user.role)) return true;
  const title = String(user.title || '').toLowerCase();
  const position = String(user.position || '').toLowerCase();
  const dept = String(user.department || '').toLowerCase();
  return (
    title.includes('бухгалтер') ||
    position.includes('бухгалтер') ||
    dept.includes('бухгалтер')
  );
}

export function isChiefAccountingRole(user: any): boolean {
  if (!user) return false;
  if (user.role === 'ADMIN' || user.role === 'CHIEF_ACCOUNTANT') return true;
  if (!isAccountingRole(user)) return false;
  const title = String(user.title || '').toLowerCase();
  const position = String(user.position || '').toLowerCase();
  return title.includes('главн') || position.includes('главн');
}

/**
 * Строгий доступ к конфиденциальной категории «🔒 Работы».
 * Доступ имеют ТОЛЬКО 4 лица:
 * 1. Директор Быкаев Канат
 * 2. Технический директор Быкаев Жанат
 * 3. Главный бухгалтер (CHIEF_ACCOUNTANT или должность со словом «главн»)
 * 4. Админ Быкаева Асия
 * Рядовой бухгалтер, снабжение, склад, руководители отделов и инженеры доступа НЕ имеют.
 */
export function canAccessConfidentialWorks(user: any): boolean {
  if (!user) return false;
  if (canFinancialApprove(user)) return true;
  if (isAsiyaUser(user)) return true;
  if (user.role === 'CHIEF_ACCOUNTANT') return true;
  if (isAccountingRole(user)) {
    const title = String(user.title || '').toLowerCase();
    const position = String(user.position || '').toLowerCase();
    return title.includes('главн') || position.includes('главн');
  }
  return false;
}

export function isWarehouseRole(user: any): boolean {
  if (!user) return false;
  if (['WAREHOUSE', 'SUPPLY'].includes(user.role)) return true;
  const title = String(user.title || '').toLowerCase();
  const position = String(user.position || '').toLowerCase();
  const dept = String(user.department || '').toLowerCase();
  const combined = `${title} ${position} ${dept}`;
  return combined.includes('склад') || combined.includes('снабжен');
}

const POA_EXCLUDED_KEYWORDS = ['услуг', 'перевозк', 'доставк', 'аренд', 'монтаж', 'транспортн'];

export function isEligibleForPoa(p: any): boolean {
  if (!p) return false;
  if (p.isConfidential === true) return false;
  if (p.isService === true) return false;
  if (p.isReimbursement === true) return false;

  const typeStr = String(p.type || '').toUpperCase();
  const categoryStr = String(p.category || '').toUpperCase();
  if (
    typeStr === 'EXPENSE' ||
    typeStr === 'NO_RECEIPT_TRANSFER' ||
    typeStr === 'CARD_NO_DOCS' ||
    typeStr.includes('SERVICE') ||
    typeStr.includes('WORK') ||
    typeStr.includes('УСЛУГ') ||
    typeStr.includes('РАБОТ') ||
    categoryStr.includes('SERVICE') ||
    categoryStr.includes('WORK') ||
    categoryStr.includes('УСЛУГ') ||
    categoryStr.includes('РАБОТ')
  ) {
    return false;
  }

  const titleLower = String(p.title || '').toLowerCase();
  if (POA_EXCLUDED_KEYWORDS.some((kw) => titleLower.includes(kw))) {
    return false;
  }

  return Boolean(
    p.invoiceFileUrl ||
    p.stampedFileUrl ||
    p.invoiceNumber ||
    (Array.isArray(p.invoices) && p.invoices.length > 0)
  );
}

export function resolveManagerDepartment(user: any): 'KIPIA' | 'ELECTRIC' | null {
  if (!user) return null;
  const rawDept = String(user.department || '').trim().toUpperCase();
  if (rawDept === 'KIPIA' || rawDept === 'KIP' || rawDept.includes('КИП')) return 'KIPIA';
  if (rawDept === 'ELECTRIC' || rawDept === 'ELECTRO' || rawDept.includes('ЭЛЕКТР')) return 'ELECTRIC';
  if (rawDept === 'GENERAL') return null;
  const combined = `${user.title || ''} ${user.position || ''}`.toLowerCase();
  if (combined.includes('кипиа') || /\bкип\b/.test(combined)) return 'KIPIA';
  if (combined.includes('электрик') || combined.includes('энергет')) return 'ELECTRIC';
  return null;
}

export interface TripFinancialSummary {
  baseDaily: number;
  baseTransport: number;
  baseAccommodation: number;
  baseTotal: number;
  paidTopUpsTotal: number;
  unpaidTopUpsTotal: number;
  activeTopUpsTotal: number;
  paidFactAccomTotal: number;
  unpaidFactAccomTotal: number;
  activeFactAccomTotal: number;
  grandTotal: number;
}

/**
 * Единый расчёт финансов командировки без двойного суммирования доплат и проживания.
 * При оплате доплаты (status === 'PAID') или проживания (status === 'PAID' | 'AWAITING_RECEIPT')
 * их суммы уже прибавлены в BusinessTrip (dailyAllowanceTotal, transportCost, accommodationCost, totalBudget).
 * Функция выделяет чистую базовую сумму заявки и прибавляет все активные (неотклонённые) доплаты ровно один раз.
 */
export function computeTripFinancials(t: any): TripFinancialSummary {
  const activeTranches = Array.isArray(t?.weeklyTranches)
    ? t.weeklyTranches.filter((tr: any) => tr.status !== 'REJECTED')
    : [];
  const paidTranches = activeTranches.filter((tr: any) => tr.status === 'PAID');
  const unpaidTranches = activeTranches.filter((tr: any) => tr.status !== 'PAID');

  const paidTrDaily = paidTranches.reduce((s: number, tr: any) => s + (Number(tr.dailyAllowance) || 0), 0);
  const paidTrTrans = paidTranches.reduce((s: number, tr: any) => s + (Number(tr.otherExpenses) || 0), 0);
  const paidTrAccom = paidTranches.reduce((s: number, tr: any) => s + (Number(tr.accommodationCost) || 0), 0);
  const paidTopUpsTotal = paidTranches.reduce((s: number, tr: any) => s + (Number(tr.totalAmount) || 0), 0);
  const unpaidTopUpsTotal = unpaidTranches.reduce((s: number, tr: any) => s + (Number(tr.totalAmount) || 0), 0);
  const activeTopUpsTotal = Math.round((paidTopUpsTotal + unpaidTopUpsTotal) * 100) / 100;

  const activeAccoms = Array.isArray(t?.accommodationRequests)
    ? t.accommodationRequests.filter((a: any) => a.status !== 'REJECTED')
    : [];
  const paidAccoms = activeAccoms.filter((a: any) => ['PAID', 'AWAITING_RECEIPT'].includes(a.status));
  const unpaidAccoms = activeAccoms.filter((a: any) => !['PAID', 'AWAITING_RECEIPT'].includes(a.status));

  const paidFactAccomTotal = paidAccoms.reduce((s: number, a: any) => s + (Number(a.amount) || 0), 0);
  const unpaidFactAccomTotal = unpaidAccoms.reduce((s: number, a: any) => s + (Number(a.amount) || 0), 0);
  const activeFactAccomTotal = Math.round((paidFactAccomTotal + unpaidFactAccomTotal) * 100) / 100;

  const storedTotal = Number(t?.totalBudget) > 0 ? Number(t.totalBudget) : (Number(t?.budget) || 0);

  const baseDaily = Math.max(0, Math.round(((Number(t?.dailyAllowanceTotal) || 0) - paidTrDaily) * 100) / 100);
  const baseTransport = Math.max(0, Math.round(((Number(t?.transportCost) || 0) - paidTrTrans) * 100) / 100);
  const baseAccommodation = Math.max(
    0,
    Math.round(((Number(t?.accommodationCost) || 0) - paidTrAccom - paidFactAccomTotal) * 100) / 100
  );
  const baseTotal = Math.max(
    0,
    Math.round((storedTotal - paidTopUpsTotal - paidFactAccomTotal) * 100) / 100
  );
  const grandTotal = Math.round((baseTotal + activeTopUpsTotal + activeFactAccomTotal) * 100) / 100;

  return {
    baseDaily,
    baseTransport,
    baseAccommodation,
    baseTotal,
    paidTopUpsTotal,
    unpaidTopUpsTotal,
    activeTopUpsTotal,
    paidFactAccomTotal,
    unpaidFactAccomTotal,
    activeFactAccomTotal,
    grandTotal,
  };
}
