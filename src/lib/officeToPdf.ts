export const FORBIDDEN_OFFICE_INVOICE_ERROR =
  'Загрузка счетов в формате Excel и Word запрещена. Сохраните счёт в PDF (Файл → Сохранить как PDF) или прикрепите фото/скан';

export function isForbiddenOfficeFile(urlOrMime?: string | null): boolean {
  if (!urlOrMime) return false;
  const lower = String(urlOrMime).toLowerCase().trim();
  return (
    /\.(xlsx?|docx?)(\?|#|$)/i.test(lower) ||
    lower.includes('spreadsheet') ||
    lower.includes('excel') ||
    lower.includes('wordprocessingml') ||
    lower.includes('msword')
  );
}

export async function officeToPdf(
  _buffer: Buffer,
  extOrMime: string
): Promise<Uint8Array> {
  throw new Error(
    `Офисный формат (${extOrMime}) не поддерживается для авто-конвертации на сервере. Замените файл на PDF кнопкой «📄 Заменить файл на PDF».`
  );
}
