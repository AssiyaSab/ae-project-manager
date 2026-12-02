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

