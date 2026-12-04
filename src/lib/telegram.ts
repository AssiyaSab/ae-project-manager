/**
 * Serverless Telegram Bot API Helper for Next.js on Vercel.
 * Uses native fetch to avoid long-lived connection overhead in serverless environments.
 */
import { put } from '@vercel/blob';

const TELEGRAM_API_BASE = 'https://api.telegram.org/bot';

export async function sendTelegramMessage(
  chatId: string | number,
  text: string,
  options?: {
    parse_mode?: 'Markdown' | 'HTML';
    reply_markup?: any;
  }
) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    console.warn('⚠️ TELEGRAM_BOT_TOKEN is not set. Cannot send message to Telegram.');
    return null;
  }

  try {
    const payload: any = {
      chat_id: chatId,
      text: text,
      parse_mode: options?.parse_mode ?? 'Markdown',
    };

    if (options?.reply_markup) {
      payload.reply_markup = options.reply_markup;
    }

    const response = await fetch(`${TELEGRAM_API_BASE}${token}/sendMessage`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const result = await response.json();
    if (!result.ok) {
      // Fallback: If Markdown parsing failed, try sending as plain text
      if (result.description && result.description.includes("can't parse entities")) {
        console.warn('⚠️ Telegram Markdown parse error, retrying as plain text...');
        const plainResponse = await fetch(`${TELEGRAM_API_BASE}${token}/sendMessage`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            chat_id: chatId,
            text: text,
            reply_markup: options?.reply_markup,
          }),
        });
        return await plainResponse.json();
      }
      console.error('❌ Telegram API error:', result);
    }
    return result;
  } catch (error) {
    console.error('❌ Failed to call Telegram sendMessage:', error);
    return null;
  }
}

export async function answerTelegramCallbackQuery(
  callbackQueryId: string,
  text?: string,
  showAlert: boolean = false
) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return null;

  try {
    const response = await fetch(`${TELEGRAM_API_BASE}${token}/answerCallbackQuery`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        callback_query_id: callbackQueryId,
        text: text,
        show_alert: showAlert,
      }),
    });
    return await response.json();
  } catch (error) {
    console.error('❌ Failed to call Telegram answerCallbackQuery:', error);
    return null;
  }
}

export async function forwardTelegramMessage(
  chatId: string | number,
  fromChatId: string | number,
  messageId: string | number
) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return null;

  try {
    const response = await fetch(`${TELEGRAM_API_BASE}${token}/forwardMessage`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        chat_id: chatId,
        from_chat_id: fromChatId,
        message_id: messageId,
      }),
    });
    return await response.json();
  } catch (error) {
    console.error('❌ Failed to call Telegram forwardMessage:', error);
    return null;
  }
}

export async function getTelegramFileUrl(fileId: string): Promise<string | null> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return null;
  try {
    const res = await fetch(`${TELEGRAM_API_BASE}${token}/getFile?file_id=${fileId}`);
    const data = await res.json();
    if (data.ok && data.result?.file_path) {
      return `https://api.telegram.org/file/bot${token}/${data.result.file_path}`;
    }
    return null;
  } catch (err) {
    console.error('Failed to get Telegram file URL:', err);
    return null;
  }
}

export async function editTelegramMessageText(
  chatId: string | number,
  messageId: string | number,
  text: string,
  options?: {
    parse_mode?: 'Markdown' | 'HTML';
    reply_markup?: any;
  }
) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return null;

  try {
    const payload: any = {
      chat_id: chatId,
      message_id: messageId,
      text: text,
      parse_mode: options?.parse_mode ?? 'Markdown',
    };

    if (options?.reply_markup !== undefined) {
      payload.reply_markup = options.reply_markup;
    }

    const response = await fetch(`${TELEGRAM_API_BASE}${token}/editMessageText`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const result = await response.json();
    if (!result.ok && result.description && result.description.includes("can't parse entities")) {
      const plainRes = await fetch(`${TELEGRAM_API_BASE}${token}/editMessageText`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          message_id: messageId,
          text: text,
          ...(options?.reply_markup !== undefined ? { reply_markup: options.reply_markup } : {}),
        }),
      });
      return await plainRes.json();
    }
    return result;
  } catch (error) {
    console.error('❌ Failed to call Telegram editMessageText:', error);
    return null;
  }
}

export async function editTelegramMessageReplyMarkup(
  chatId: string | number,
  messageId: string | number,
  replyMarkup: any = { inline_keyboard: [] }
) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return null;

  try {
    const response = await fetch(`${TELEGRAM_API_BASE}${token}/editMessageReplyMarkup`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        chat_id: chatId,
        message_id: messageId,
        reply_markup: replyMarkup,
      }),
    });
    return await response.json();
  } catch (error) {
    console.error('❌ Failed to call Telegram editMessageReplyMarkup:', error);
    return null;
  }
}

export async function uploadTelegramFileToBlob(
  fileId: string,
  folder: string,
  fileName?: string
): Promise<string> {
  const fallbackUrl = `/api/files/telegram/${fileId}`;
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return fallbackUrl;
  }

  try {
    const tgUrl = await getTelegramFileUrl(fileId);
    if (!tgUrl) return fallbackUrl;

    const res = await fetch(tgUrl);
    if (!res.ok) return fallbackUrl;

    const arrayBuffer = await res.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    const extMatch = tgUrl.match(/\.([a-zA-Z0-9]+)(?:\?|$)/);
    const ext = extMatch ? extMatch[1] : 'bin';
    const baseName = (fileName || `tg_${fileId}.${ext}`).replace(/[^a-zA-Z0-9._-]/g, '_');
    const contentType = res.headers.get('content-type') || (ext === 'pdf' ? 'application/pdf' : 'image/jpeg');

    const blob = await put(`${folder}/${Date.now()}_${baseName}`, buffer, {
      access: 'public',
      addRandomSuffix: true,
      contentType,
    });
    return blob.url;
  } catch (error) {
    console.error('uploadTelegramFileToBlob failed, using proxy fallback:', error);
    return fallbackUrl;
  }
}

export async function setTelegramWebhook(webhookUrl: string) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN is not defined');

  const response = await fetch(`${TELEGRAM_API_BASE}${token}/setWebhook`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      url: webhookUrl,
      drop_pending_updates: true,
      allowed_updates: ['message', 'callback_query'],
    }),
  });

  return await response.json();
}

export async function getTelegramWebhookInfo() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN is not defined');

  const response = await fetch(`${TELEGRAM_API_BASE}${token}/getWebhookInfo`);
  return await response.json();
}

export async function setTelegramBotCommands() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN is not defined');

  try {
    const response = await fetch(`${TELEGRAM_API_BASE}${token}/setMyCommands`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        commands: [
          { command: 'start', description: '🔄 Главное меню / Перезапуск' },
          { command: 'purchase', description: '📝 Подать заявку на закупку' },
          { command: 'trip', description: '✈️ Заявка на командировку' },
          { command: 'tasks', description: '📋 Мои активные задачи' },
          { command: 'tools', description: '🛠 Мой инструмент' },
        ],
      }),
    });
    return await response.json();
  } catch (error) {
    console.error('❌ Failed to call Telegram setMyCommands:', error);
    return null;
  }
}

export async function notifyTelegramUsersParallel(
  chatIds: Array<string | number | null | undefined>,
  text: string,
  options?: {
    parse_mode?: 'Markdown' | 'HTML';
    reply_markup?: any;
  }
): Promise<void> {
  const uniqueIds = Array.from(
    new Set(
      chatIds
        .filter((id): id is string | number => id !== null && id !== undefined && String(id).trim() !== '')
        .map((id) => String(id).trim())
    )
  );
  if (uniqueIds.length === 0) return;
  await Promise.allSettled(
    uniqueIds.map((id) => sendTelegramMessage(id, text, options))
  );
}

export async function sendTelegramDocument(
  chatId: string | number,
  documentBuffer: Buffer,
  filename: string,
  caption?: string
) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return null;

  try {
    const fd = new FormData();
    fd.append('chat_id', String(chatId));
    if (caption) fd.append('caption', caption.slice(0, 1024));
    fd.append(
      'document',
      new Blob([new Uint8Array(documentBuffer)], { type: 'application/pdf' }),
      filename
    );

    const response = await fetch(`${TELEGRAM_API_BASE}${token}/sendDocument`, {
      method: 'POST',
      body: fd,
      signal: AbortSignal.timeout(20000),
    });
    return await response.json();
  } catch (error) {
    console.error('❌ Failed to call Telegram sendDocument:', error);
    return null;
  }
}

export async function archivePdfToTelegram(
  documentBuffer: Buffer,
  docType: string,
  id: number,
  projectName?: string | null,
  filename?: string
): Promise<void> {
  const archiveChatId = process.env.TELEGRAM_ARCHIVE_CHAT_ID?.trim();
  if (!archiveChatId) return;

  try {
    const dateStr = new Date().toLocaleDateString('ru-RU');
    const caption = `🗄 Архив PDF | ${docType} #${id} | ${projectName || 'Без проекта'} | ${dateStr}`;
    await sendTelegramDocument(
      archiveChatId,
      documentBuffer,
      filename || `${docType.replace(/[^a-zA-Z0-9_-]/g, '_')}_${id}.pdf`,
      caption
    );
  } catch (error) {
    console.error('archivePdfToTelegram error:', error);
  }
}
