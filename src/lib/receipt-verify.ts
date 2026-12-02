import { GoogleGenerativeAI, Part } from '@google/generative-ai';

export interface ReceiptVerificationResult {
  isValidReceipt: boolean;
  documentType: string;
  amount: number | null;
  merchant: string | null;
  date: string | null;
  rejectionReason: string | null;
}

const RECEIPT_MODELS = [
  'gemini-2.5-flash',
  process.env.GEMINI_MODEL || 'gemini-2.5-flash',
  'gemini-flash-latest',
];

const RECEIPT_SYSTEM_PROMPT = `Ты — строгий финансовый контролер бухгалтерии компании в Казахстане.
Твоя задача — проверить присланное изображение или PDF-файл и определить, является ли оно реальным финансовым документом об оплате (чеком или квитанцией), а также извлечь сумму.

Верни СТРОГО валидный JSON-объект без пояснений и markdown-оберток:
{
  "isValidReceipt": boolean,
  "documentType": "фискальный чек | банковская квитанция Kaspi/Halyk | товарный чек | счет/накладная | не чек",
  "amount": number | null,
  "merchant": string | null,
  "date": string | null,
  "rejectionReason": string | null
}

Критерии проверки (isValidReceipt):
1. Ставь "isValidReceipt": true ТОЛЬКО если на изображении/PDF отчетливо виден финансовый документ об оплате (фискальный чек ККМ, квитанция перевода/оплаты Kaspi, Halyk или другого банка, товарный чек с печатью/подписью, накладная или квитанция об оплате проживания) с читаемой итоговой суммой.
2. Ставь "isValidReceipt": false для любых посторонних фото (селфи, пейзажи, фото товара/коробки/оборудования без чека, размытый или нечитаемый текст, обрезанная сумма, скриншоты чатов/мессенджеров без банковской квитанции, пустые страницы).
3. Если isValidReceipt === false, обязательно укажи понятную причину на русском языке в "rejectionReason" (например: "На фото изображен товар/коробка, а не фискальный чек или квитанция", "Текст на чеке размыт и сумма не читается", "Это постороннее изображение, не являющееся финансовым документом").
4. Если isValidReceipt === true:
   - "rejectionReason": null
   - "amount": итоговая сумма оплаты числом (например: 12500.5), если сумма читается; иначе null.
   - "merchant": название магазина / поставщика / получателя платежа (или null).
   - "date": дата платежа в формате YYYY-MM-DD (или null, если не видна).`;

export function detectReceiptMimeType(filename: string, providedMime?: string): string {
  const lower = (filename || '').toLowerCase();
  if (lower.endsWith('.pdf') || providedMime?.includes('pdf')) return 'application/pdf';
  if (lower.endsWith('.png') || providedMime?.includes('png')) return 'image/png';
  if (lower.endsWith('.webp') || providedMime?.includes('webp')) return 'image/webp';
  if (lower.endsWith('.gif') || providedMime?.includes('gif')) return 'image/gif';
  if (providedMime && providedMime.startsWith('image/')) return providedMime;
  return 'image/jpeg';
}

export async function verifyReceiptBuffer(
  buffer: Buffer,
  mimeType: string,
  filename = 'receipt.jpg'
): Promise<ReceiptVerificationResult> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY не настроен на сервере.');
  }

  const detectedMime = detectReceiptMimeType(filename, mimeType);
  const genAI = new GoogleGenerativeAI(apiKey);

  const filePart: Part = {
    inlineData: {
      data: buffer.toString('base64'),
      mimeType: detectedMime,
    },
  };

  let rawText = '';
  let lastErr: any = null;
  const uniqueModels = Array.from(new Set(RECEIPT_MODELS.filter(Boolean)));

  for (const modelName of uniqueModels) {
    try {
      const model = genAI.getGenerativeModel({
        model: modelName,
        systemInstruction: RECEIPT_SYSTEM_PROMPT,
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.1,
        },
      });
      const res = await model.generateContent([
        filePart,
        'Проверь этот файл: является ли он действительным чеком или квитанцией об оплате? Извлеки сумму, продавца и дату.',
      ]);
      rawText = res.response.text();
      if (rawText) break;
    } catch (err: any) {
      console.warn(`[receipt-verify] Model ${modelName} failed:`, err?.message || err);
      lastErr = err;
    }
  }

  if (!rawText) {
    throw lastErr || new Error('Не удалось проверить чек через Gemini API.');
  }

  let clean = rawText.trim();
  if (clean.startsWith('```json')) clean = clean.replace(/^```json\s*/, '').replace(/```\s*$/, '');
  else if (clean.startsWith('```')) clean = clean.replace(/^```\s*/, '').replace(/```\s*$/, '');

  const parsed = JSON.parse(clean);
  const data = Array.isArray(parsed) ? (parsed[0] || {}) : parsed;

  const isValid = Boolean(data.isValidReceipt);
  let parsedAmount: number | null = null;
  if (data.amount !== null && data.amount !== undefined && data.amount !== '') {
    const num =
      typeof data.amount === 'number'
        ? data.amount
        : parseFloat(String(data.amount).replace(/\s/g, '').replace(',', '.').replace(/[^\d.]/g, ''));
    if (Number.isFinite(num) && num > 0) {
      parsedAmount = Math.round(num * 100) / 100;
    }
  }

  return {
    isValidReceipt: isValid,
    documentType: String(data.documentType || (isValid ? 'фискальный чек' : 'не чек')).trim(),
    amount: parsedAmount,
    merchant: data.merchant ? String(data.merchant).trim() : null,
    date: data.date ? String(data.date).trim() : null,
    rejectionReason: isValid
      ? null
      : String(
          data.rejectionReason ||
            'На изображении не обнаружен читаемый финансовый документ (чек или квитанция об оплате).'
        ).trim(),
  };
}
