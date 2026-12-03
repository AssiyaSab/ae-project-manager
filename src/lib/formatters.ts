export function formatDate(dateStr: string | Date | null | undefined): string {
  if (!dateStr) return '-';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return '-';
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  return day + '/' + month + '/' + year;
}

export function formatDateTime(dateStr: string | Date | null | undefined): string {
  if (!dateStr) return '-';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return '-';
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  const hours = String(d.getHours()).padStart(2, '0');
  const minutes = String(d.getMinutes()).padStart(2, '0');
  return day + '/' + month + '/' + year + ' ' + hours + ':' + minutes;
}

export function parseMoney(value: number | string | null | undefined): number {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.round(value * 100) / 100 : 0;
  }
  const normalized = String(value)
    .replace(/[\s\u00A0]+/g, '')
    .replace(',', '.');
  const num = Number(normalized);
  return Number.isFinite(num) ? Math.round(num * 100) / 100 : 0;
}

export function roundMoney(value: number | string | null | undefined): number {
  return parseMoney(value);
}

export function formatMoney(value: number | string | null | undefined, withCurrency = true): string {
  const num = parseMoney(value);
  const hasTiyin = Math.round(Math.abs(num) * 100) % 100 !== 0;
  const formatted = num.toLocaleString('ru-RU', {
    minimumFractionDigits: hasTiyin ? 2 : 0,
    maximumFractionDigits: 2,
  });
  return withCurrency ? `${formatted} ₸` : formatted;
}

export const formatCurrency = formatMoney;

export function parseReceiptFileUrls(raw?: string | null): string[] {
  if (!raw) return [];
  const trimmed = String(raw).trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map((u) => String(u || '').trim()).filter(Boolean);
      }
    } catch {
      // fallback to single string
    }
  }
  return [trimmed];
}

export function serializeReceiptFileUrls(urls: string[]): string | null {
  const clean = urls.map((u) => String(u || '').trim()).filter(Boolean);
  if (clean.length === 0) return null;
  if (clean.length === 1) return clean[0];
  return JSON.stringify(clean);
}

export function formatShortDateTime(d: string | Date | null | undefined): string {
  if (!d) return '';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return '';
  return `${String(dt.getDate()).padStart(2, '0')}.${String(dt.getMonth() + 1).padStart(2, '0')} ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
}

export function formatDirectorSignature(name?: string | null, title?: string | null): string {
  const cleanName = String(name || '').trim();
  if (!cleanName || /^Директор$/i.test(cleanName)) return 'Директор';
  if (/^Технический директор$/i.test(cleanName)) return 'Технический директор';
  if (/^(Технический директор|Директор)\s+/i.test(cleanName)) return cleanName;
  const cleanTitle = String(title || '').trim();
  if (cleanTitle) return `${cleanTitle} ${cleanName}`;
  if (cleanName.includes('Жанат')) return `Технический директор ${cleanName}`;
  if (cleanName.includes('Канат')) return `Директор ${cleanName}`;
  return `Директор ${cleanName}`;
}

export function buildPurchaseTimelineSteps(p: {
  createdAt?: string | Date | null;
  deptHeadApprovedAt?: string | Date | null;
  inWorkAt?: string | Date | null;
  approvedAt?: string | Date | null;
  approvedByName?: string | null;
  paidAt?: string | Date | null;
  inTransitAt?: string | Date | null;
  actAcceptedAt?: string | Date | null;
  deliveredAt?: string | Date | null;
}): string[] {
  const steps: string[] = [];
  const isImmediateInWork =
    Boolean(p.createdAt) &&
    Boolean(p.inWorkAt) &&
    !p.deptHeadApprovedAt &&
    Math.abs(new Date(p.inWorkAt!).getTime() - new Date(p.createdAt!).getTime()) < 10_000;

  if (isImmediateInWork) {
    steps.push(`Создана и передана в работу ${formatShortDateTime(p.inWorkAt)}`);
  } else {
    if (p.createdAt) steps.push(`Создана ${formatShortDateTime(p.createdAt)}`);
    if (p.deptHeadApprovedAt) steps.push(`Согласована ${formatShortDateTime(p.deptHeadApprovedAt)}`);
    if (p.inWorkAt) steps.push(`В работе ${formatShortDateTime(p.inWorkAt)}`);
  }
  if (p.approvedAt) {
    steps.push(
      p.approvedByName
        ? `✅ Утверждено: ${formatDirectorSignature(p.approvedByName)} (${formatShortDateTime(p.approvedAt)})`
        : `Утверждена ${formatShortDateTime(p.approvedAt)}`
    );
  }
  if (p.paidAt) steps.push(`Оплачена ${formatShortDateTime(p.paidAt)}`);
  if (p.inTransitAt) steps.push(`В пути ${formatShortDateTime(p.inTransitAt)}`);
  if (p.actAcceptedAt) {
    steps.push(`Принята (АВР) ${formatShortDateTime(p.actAcceptedAt)}`);
  } else if (p.deliveredAt) {
    steps.push(`Принята ${formatShortDateTime(p.deliveredAt)}`);
  }
  return steps;
}



