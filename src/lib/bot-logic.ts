import { prisma } from './db';
import { analyzeReport } from './gemini';
import { sendTelegramMessage, forwardTelegramMessage, editTelegramMessageText, editTelegramMessageReplyMarkup, uploadTelegramFileToBlob, getTelegramFileUrl } from './telegram';
import { formatDate, formatMoney, parseMoney, parseReceiptFileUrls, serializeReceiptFileUrls, formatDirectorSignature } from './formatters';
import { verifyReceiptBuffer } from './receipt-verify';
import { createOrUpdateSupplyTask, completeSupplyTask, cancelSupplyTask, createOrUpdatePaymentTask, completePaymentTask, createOrUpdateWarehouseTask, completeWarehouseTask } from './supply-tasks';
import { isChiefAccountantUser, canAccessConfidentialWorks } from './auth';
import { calculateTripBudget, canApproveTripDepartment } from './tripRules';
import { getTripRatesFromDb } from './tripRulesServer';
import { START_PWA_BLOCK, OPEN_APP_INLINE_KEYBOARD, getRoleGuideText } from './role-guides';
import { generateAndSaveStampedInvoice } from './stampedInvoice';
import { generateAndSaveTranchePdf } from './bakedTripPdfs';

export interface BotResponse {
  replyText: string;
  keyboard?: any; // Telegram keyboard markup
  extraMessages?: { text: string; keyboard?: any }[];
  updatedTask?: any;
  createdAlert?: any;
  isUnregistered?: boolean;
  alertText?: string;
}

export const defaultUserKeyboard = {
  keyboard: [
    [{ text: '📝 Подать заявку на закупку' }, { text: '✈️ Заявка на командировку' }],
    [{ text: '📋 Мои заявки' }, { text: '✈️ Мои командировки' }],
    [{ text: '📋 Мои задачи' }, { text: '🛠 Мой инструмент' }],
    [{ text: '📖 Инструкция и установка' }, { text: '🔄 Главное меню (/start)' }]
  ],
  resize_keyboard: true,
  is_persistent: true,
};

export const warehouseUserKeyboard = {
  keyboard: [
    [{ text: '📦 К приемке на склад' }],
    [{ text: '📝 Подать заявку на закупку' }, { text: '✈️ Заявка на командировку' }],
    [{ text: '📋 Мои заявки' }, { text: '✈️ Мои командировки' }],
    [{ text: '📋 Мои задачи' }, { text: '🛠 Мой инструмент' }],
    [{ text: '📖 Инструкция и установка' }, { text: '🔄 Главное меню (/start)' }]
  ],
  resize_keyboard: true,
  is_persistent: true,
};

export const adminUserKeyboard = {
  keyboard: [
    [{ text: '📋 Утверждённые мной' }],
    [{ text: '📝 Подать заявку на закупку' }, { text: '✈️ Заявка на командировку' }],
    [{ text: '📋 Мои заявки' }, { text: '✈️ Мои командировки' }],
    [{ text: '📋 Мои задачи' }, { text: '🛠 Мой инструмент' }],
    [{ text: '📖 Инструкция и установка' }, { text: '🔄 Главное меню (/start)' }]
  ],
  resize_keyboard: true,
  is_persistent: true,
};

function getMenuKeyboard(role?: string) {
  if (role === 'ADMIN') return adminUserKeyboard;
  return role === 'WAREHOUSE' ? warehouseUserKeyboard : defaultUserKeyboard;
}

async function notifyOtherDirectorsDecision(
  actingUser: { id: number; name: string; role: string; title?: string | null },
  entityLabel: string,
  actionWord: 'утверждена' | 'отклонена'
) {
  if (actingUser.role !== 'ADMIN') return;
  const sig = formatDirectorSignature(actingUser.name, actingUser.title);
  const now = new Date();
  const dd = String(now.getDate()).padStart(2, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const yyyy = now.getFullYear();
  const hh = String(now.getHours()).padStart(2, '0');
  const min = String(now.getMinutes()).padStart(2, '0');
  const stamp = `${dd}.${mm}.${yyyy} ${hh}:${min}`;
  const otherAdmins = await prisma.user.findMany({
    where: {
      role: 'ADMIN',
      id: { not: actingUser.id },
      telegramId: { not: null },
      isActive: true,
    },
  });
  for (const adm of otherAdmins) {
    if (adm.telegramId) {
      await sendTelegramMessage(
        adm.telegramId,
        `ℹ️ *${entityLabel}* уже ${actionWord}: *${sig}* (${stamp})`,
        { parse_mode: 'Markdown' }
      ).catch(() => {});
    }
  }
}

function getInvoicePublicUrl(pur: { id: number; invoiceFileUrl?: string | null }): string {
  if (!pur.invoiceFileUrl) return '';
  const base = process.env.NEXT_PUBLIC_APP_URL || 'https://ae-project-manager-nu.vercel.app';
  if (pur.invoiceFileUrl.startsWith('data:')) {
    return `${base}/api/purchases/invoice-file?id=${pur.id}`;
  }
  return pur.invoiceFileUrl;
}

async function notifyAfterPurchaseCreated(
  purchase: { id: number; status: string; title: string; amount: number; department?: string | null; isReimbursement?: boolean; receiptFileUrl?: string | null; project?: { name: string } | null },
  user: { name: string; role: string; department?: string | null },
  fileUrl?: string | null
): Promise<string> {
  if (purchase.status === 'PENDING_DEPARTMENT_HEAD') {
    const purDept = purchase.department || 'GENERAL';
    const deptLabel = purDept === 'KIPIA' ? 'КИПиА' : 'Электрика';
    const deptHeads = await prisma.user.findMany({
      where: {
        role: 'MANAGER',
        OR: [
          { department: purDept },
          ...(purDept === 'KIPIA'
            ? [{ name: { contains: 'Канабеков', mode: 'insensitive' as const } }]
            : [{ name: { contains: 'Ан Александр', mode: 'insensitive' as const } }]),
        ],
      },
    });
    const docLink = purchase.isReimbursement ? (parseReceiptFileUrls(purchase.receiptFileUrl)[0] || fileUrl) : fileUrl;
    const msg =
      `${purchase.isReimbursement ? '💳 *Возмещение по чеку (командировка)' : '🛒 *Новая заявка на закупку'} #${purchase.id} (${deptLabel})*\n\n` +
      `• *Проект:* ${purchase.project?.name || 'Не указан'}\n` +
      `• *Позиция:* ${purchase.title}\n` +
      `• *Инициатор:* ${user.name}\n` +
      (purchase.amount > 0 ? `• *Сумма:* ${purchase.amount.toLocaleString('ru-RU')} ₸\n` : '') +
      (docLink ? `📎 [Открыть файл / чек](${docLink})\n\n` : '\n') +
      `👉 Согласовать заявку как руководитель направления?`;
    const kb = {
      inline_keyboard: [[
        { text: `✅ Согласовать (${deptLabel})`, callback_data: `pur_dept_approve_${purchase.id}` },
        { text: '❌ Отклонить', callback_data: `pur_dept_reject_${purchase.id}` },
      ]],
    };
    for (const dh of deptHeads) {
      if (dh.telegramId) await sendTelegramMessage(dh.telegramId, msg, { parse_mode: 'Markdown', reply_markup: kb });
    }
    return `⏳ Заявка направлена руководителю направления (*${deptLabel}*) на согласование.`;
  }

  if (purchase.isReimbursement && purchase.status === 'PENDING_PAYMENT_APPROVAL') {
    const directors = await prisma.user.findMany({
      where: { role: 'ADMIN', telegramId: { not: null } }
    });
    const docLink = purchase.receiptFileUrl || fileUrl;
    const msg =
      `💳 *Заявка на возмещение по чеку #${purchase.id}*\n\n` +
      `• *Проект:* ${purchase.project?.name || 'Не указан'}\n` +
      `• *Куплено:* ${purchase.title}\n` +
      `• *Сумма к возмещению:* ${purchase.amount.toLocaleString('ru-RU')} ₸\n` +
      `• *Сотрудник:* ${user.name}\n` +
      (docLink ? `📎 [Открыть фото/PDF чека](${docLink})\n\n` : '\n') +
      `👉 Утвердить возмещение сотруднику?`;
    const kb = {
      inline_keyboard: [[
        { text: '💳 Утвердить возмещение', callback_data: `pur_approve_inv_${purchase.id}` },
        { text: '❌ Отклонить', callback_data: `pur_reject_${purchase.id}` },
      ]],
    };
    for (const d of directors) {
      if (d.telegramId) await sendTelegramMessage(d.telegramId, msg, { parse_mode: 'Markdown', reply_markup: kb });
    }
    return `⏳ Заявка на возмещение направлена Директору на утверждение.`;
  }

  if (purchase.status === 'APPROVED_FOR_PAYMENT') {
    await createOrUpdatePaymentTask(purchase.id);
    const chiefAccountants = await prisma.user.findMany({
      where: {
        OR: [
          { role: 'CHIEF_ACCOUNTANT' },
          { role: 'ACCOUNTANT', title: { contains: 'главн', mode: 'insensitive' } },
        ],
        telegramId: { not: null },
      },
    });
    const notifyChiefs =
      chiefAccountants.length > 0
        ? chiefAccountants
        : await prisma.user.findMany({ where: { role: 'ACCOUNTANT', telegramId: { not: null } } });
    const msg =
      `✅ *Счет создан и утвержден Директором к оплате! (#${purchase.id})*\n\n` +
      `• *Проект:* ${purchase.project?.name || 'Не указан'}\n` +
      `• *Назначение:* ${purchase.title}\n` +
      (purchase.amount > 0 ? `• *К оплате:* ${purchase.amount.toLocaleString('ru-RU')} ₸\n` : '') +
      (fileUrl ? `📎 [Открыть счет поставщика](${fileUrl})\n\n` : '\n') +
      `👉 Произведите оплату и подтвердите в боте:`;
    const paymentKeyboard = {
      inline_keyboard: [[{ text: '💳 Подтвердить: Оплачено', callback_data: `pur_pay_inv_${purchase.id}` }]],
    };
    for (const acc of notifyChiefs) {
      if (acc.telegramId) await sendTelegramMessage(acc.telegramId, msg, { parse_mode: 'Markdown', reply_markup: paymentKeyboard });
    }
    return `✅ Заявка сразу утверждена к оплате и передана Главному бухгалтеру.`;
  }

  if (purchase.status === 'NEW' || purchase.status === 'IN_SUPPLY' || purchase.status === 'IN_PROCUREMENT') {
    if (purchase.status !== 'NEW') {
      await createOrUpdateSupplyTask(purchase.id);
    }
    const isDeptHead = user.role === 'MANAGER' && ['KIPIA', 'ELECTRIC'].includes(user.department || '');
    const supplyUsers = await prisma.user.findMany({
      where: { role: 'SUPPLY', telegramId: { not: null } }
    });
    const deptLabel = user.department === 'KIPIA' ? 'КИПиА' : user.department === 'ELECTRIC' ? 'Электрика' : 'Руководитель';
    const supplyMsg =
      (purchase.status === 'NEW'
        ? `🆕 *Новая заявка #${purchase.id} ожидает взятия в работу снабжением*\n\n`
        : isDeptHead
          ? `📥 *Поступила заявка №${purchase.id} от руководителя (${deptLabel}: ${user.name}) — сразу в работу на подбор счетов*\n\n`
          : `📦 *Заявка #${purchase.id} сразу передана в снабжение*\n\n`) +
      `• *Проект:* ${purchase.project?.name || 'Не указан'}\n` +
      `• *Потребность:* ${purchase.title}\n` +
      `• *Инициатор:* ${user.name} (${user.role})\n` +
      (purchase.amount > 0 ? `• *Ориент. сумма:* ${purchase.amount.toLocaleString('ru-RU')} ₸\n` : '') +
      (fileUrl ? `📎 [Открыть файл / спецификацию](${fileUrl})\n\n` : '\n') +
      (purchase.status === 'NEW' ? `👉 Возьмите заявку в работу или прикрепите счет:` : `👉 Запросите счет у поставщика и прикрепите его:`);
    const supplyKeyboard = {
      inline_keyboard: [[
        ...(purchase.status === 'NEW' ? [{ text: '⚙️ Взять в работу', callback_data: `pur_take_${purchase.id}` }] : []),
        { text: '📎 Прикрепить счет поставщика', callback_data: `attach_invoice_${purchase.id}` }
      ]]
    };
    for (const sUser of supplyUsers) {
      if (sUser.telegramId) {
        await sendTelegramMessage(sUser.telegramId, supplyMsg, { parse_mode: 'Markdown', reply_markup: supplyKeyboard });
      }
    }
    return `✅ Заявка сразу передана в Снабжение (без дополнительного согласования).`;
  }

  const admins = await prisma.user.findMany({
    where: { role: { in: ['ADMIN', 'MANAGER'] }, telegramId: { not: null } }
  });
  const notifyMsg = `🛒 *Новая заявка на закупку ТМЦ #${purchase.id}*\n\n` +
    `• *Проект:* ${purchase.project?.name || 'Не указан'}\n` +
    `• *Инициатор:* ${user.name} (${user.role})\n` +
    `• *ТМЦ:* ${purchase.title}\n` +
    (purchase.amount > 0 ? `• *Ориент. сумма:* ${purchase.amount.toLocaleString('ru-RU')} ₸\n` : '') +
    (fileUrl ? `📎 [Скан / Фото документа](${fileUrl})\n\n` : '\n') +
    `👉 Выберите действие для согласования:`;
  const keyboard = {
    inline_keyboard: [
      [
        { text: 'Одобрить ✅', callback_data: `pur_approve_need_${purchase.id}` },
        { text: 'Отклонить ❌', callback_data: `pur_reject_${purchase.id}` }
      ]
    ]
  };
  for (const admin of admins) {
    if (admin.telegramId) {
      await sendTelegramMessage(admin.telegramId, notifyMsg, { parse_mode: 'Markdown', reply_markup: keyboard });
    }
  }
  return `⏳ Заявка передана Директору/Руководителю на согласование потребности.`;
}

export const FSM_ACTIONS = [
  'PENDING_PIN_APPROVAL',
  'APPROVE_PURCHASE_PIN',
  'PUR_WIZ_TYPE',
  'PUR_WIZ_DEPT',
  'PUR_WIZ_NAME',
  'PUR_WIZ_AMOUNT',
  'PUR_WIZ_PHOTO',
  'PUR_WIZ_REIMB_RECEIPT',
  'PUR_WIZ_REIMB_AMT',
  'PUR_WIZ_REIMB_DEPT',
  'PUR_WIZ_REIMB_TITLE',
  'SUPPLY_WIZ_AMOUNT',
  'SUPPLY_WIZ_FIRST_TIME',
  'SUPPLY_WIZ_EDO_ADDR',
  'SUPPLY_WIZ_POA_EMP',
  'SUPPLY_WIZ_POA_METHOD',
  'SUPPLY_WIZ_EDO_EMAIL',
  'SUPPLY_WIZ_READINESS',
  'SUPPLY_WIZ_FILE',
  'ACC_WIZ_POA_INFO',
  'ACC_WIZ_POA_FILE',
  'IN_TRANSIT_WIZ_DATE',
  'WH_PARTIAL_QTY',
  'WH_WAYBILL_FILE',
  'TRIP_WIZ_DEPT',
  'TRIP_WIZ_DEST',
  'TRIP_WIZ_DATES',
  'TRIP_WIZ_BUDGET',
  'TRIP_ACCOM_WIZ_MODE',
  'TRIP_ACCOM_WIZ_AMOUNT',
  'TRIP_ACCOM_WIZ_COMMENT',
  'TRIP_ACCOM_WIZ_PHOTO',
  'TRIP_ACCOM_CLOSING_PHOTO',
  'AWAITING_PURCHASE_SPEC',
  'SERVICE_ACT_FILE',
];

function formatRoleName(role: string): string {
  const map: Record<string, string> = {
    ADMIN: 'Директор',
    MANAGER: 'Руководитель',
    CHIEF_ACCOUNTANT: 'Главный бухгалтер',
    ACCOUNTANT: 'Бухгалтер',
    SUPPLY: 'Снабжение',
    WAREHOUSE: 'Кладовщик',
    ENGINEER: 'Инженер',
    ASSEMBLER: 'Сборщик',
  };
  return map[role] || role;
}

function formatCompletedStamp(user: { name: string; role: string }): string {
  const now = new Date();
  const dd = String(now.getDate()).padStart(2, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const yyyy = now.getFullYear();
  const hh = String(now.getHours()).padStart(2, '0');
  const min = String(now.getMinutes()).padStart(2, '0');
  return `\n\n✅ Выполнено: ${user.name} (${formatRoleName(user.role)}) — ${dd}.${mm}.${yyyy} ${hh}:${min}`;
}

function isStrictChiefAccountant(user: { role: string; title?: string | null }): boolean {
  return (
    user.role === 'CHIEF_ACCOUNTANT' ||
    (user.role === 'ACCOUNTANT' && Boolean(user.title?.toLowerCase().includes('главн')))
  );
}

async function checkCallbackPermissionAndStatus(
  actionText: string,
  user: { id: number; name: string; role: string; department?: string | null; title?: string | null },
  chatId: string | null,
  messageId: string | null
): Promise<string | null> {
  const m = actionText.match(
    /^(pur_del|trip_del|pur_take|pur_dept_approve|pur_dept_reject|pur_approve_need|pur_approve_inv|pur_reject|pur_pay_inv|pur_delivered|pur_partial|pur_act|pur_act_edo|attach_invoice|pur_intransit|attach_poa|trip_dept_approve|trip_dept_reject|trip_approve|trip_reject|trip_accom_approve|trip_accom_reject|trip_accom_pay|trip_tranche_approve|trip_tranche_reject|trip_tranche_pay)_(\d+)$/
  );
  if (!m) return null;
  const [, action, idStr] = m;
  const itemId = Number(idStr);

  const clearButtons = async () => {
    if (chatId && messageId) {
      await editTelegramMessageReplyMarkup(chatId, messageId, { inline_keyboard: [] }).catch(() => {});
    }
  };

  if (action.startsWith('pur_') || action === 'attach_invoice' || action === 'attach_poa') {
    const pur = await prisma.purchaseRequest.findUnique({ where: { id: itemId } });
    if (!pur) return '⚠️ Заявка не найдена.';
    if (pur.isConfidential && !canAccessConfidentialWorks(user)) {
      return '⛔ Доступ запрещён.';
    }

    if (action === 'pur_del') {
      const purFull = await prisma.purchaseRequest.findUnique({
        where: { id: itemId },
        include: { invoices: { select: { status: true, paidAt: true } } },
      });
      if (!purFull) return '⚠️ Заявка не найдена.';
      const hasPaidInv = (purFull.invoices || []).some((inv) => inv.status === 'PAID' || inv.paidAt !== null);
      const allowedDelStatuses = [
        'NEW',
        'PENDING_DEPARTMENT_HEAD',
        'PENDING_APPROVAL',
        'PENDING',
        'IN_SUPPLY',
        'IN_PROCUREMENT',
        'PENDING_PAYMENT_APPROVAL',
        'REJECTED',
      ];
      const canDel =
        user.role === 'ADMIN' ||
        (purFull.requesterId === user.id && allowedDelStatuses.includes(purFull.status) && !hasPaidInv && !purFull.paidAt);
      if (!canDel) {
        return '⛔ Доступ запрещен: удалить заявку может только её автор до оплаты или Директор.';
      }
    } else if (action === 'pur_take') {
      if (user.role !== 'SUPPLY') return '⛔ Доступ запрещен: это действие выполняет только Снабжение.';
      if (pur.status !== 'NEW') {
        await clearButtons();
        return 'ℹ️ Эта заявка уже переведена на следующий этап.';
      }
    } else if (action === 'pur_dept_approve' || action === 'pur_dept_reject') {
      const deptLabel = pur.department === 'KIPIA' ? 'КИПиА' : pur.department === 'ELECTRIC' ? 'Электрика' : 'Отдел';
      if (user.role !== 'MANAGER' || !canApproveTripDepartment(user as any, pur.department)) {
        return `⛔ Доступ запрещен: это действие выполняет только Руководитель направления (${deptLabel}).`;
      }
      if (pur.status !== 'PENDING_DEPARTMENT_HEAD') {
        await clearButtons();
        return 'ℹ️ Эта заявка уже переведена на следующий этап.';
      }
    } else if (action === 'pur_approve_need' || action === 'pur_approve_inv' || action === 'pur_reject') {
      if (user.role !== 'ADMIN') {
        return '⛔ Доступ запрещен: это действие выполняет только Директор.';
      }
      const allowedStatuses =
        action === 'pur_approve_inv'
          ? ['PENDING_PAYMENT_APPROVAL']
          : action === 'pur_approve_need'
            ? ['NEW', 'PENDING_APPROVAL', 'PENDING']
            : ['PENDING_PAYMENT_APPROVAL', 'PENDING_APPROVAL', 'PENDING', 'PENDING_EXPENSE', 'NEW'];
      if (!allowedStatuses.includes(pur.status)) {
        await clearButtons();
        return 'ℹ️ Эта заявка уже переведена на следующий этап.';
      }
    } else if (action === 'pur_pay_inv') {
      if (!isStrictChiefAccountant(user)) {
        return '⛔ Доступ запрещен: это действие выполняет только Главный бухгалтер.';
      }
      if (pur.status !== 'APPROVED_FOR_PAYMENT') {
        await clearButtons();
        return 'ℹ️ Эта заявка уже переведена на следующий этап.';
      }
    } else if (action === 'pur_delivered' || action === 'pur_partial') {
      const isPoaAssignee = Boolean(pur.poaEmployeeId && pur.poaEmployeeId === user.id);
      if (user.role !== 'WAREHOUSE' && !isPoaAssignee) {
        return '⛔ Доступ запрещен: это действие выполняет только Кладовщик или получатель по доверенности Д-1.';
      }
      if (!['IN_TRANSIT', 'PARTIALLY_DELIVERED'].includes(pur.status)) {
        await clearButtons();
        return 'ℹ️ Эта заявка уже переведена на следующий этап.';
      }
    } else if (action === 'pur_act' || action === 'pur_act_edo') {
      if (pur.requesterId !== user.id) {
        return '⛔ Доступ запрещен: это действие выполняет только автор заявки.';
      }
      if (pur.status !== 'AWAITING_ACT') {
        await clearButtons();
        return 'ℹ️ Эта заявка уже переведена на следующий этап.';
      }
    } else if (action === 'attach_invoice') {
      if (user.role !== 'SUPPLY') {
        return '⛔ Доступ запрещен: это действие выполняет только Снабжение.';
      }
    } else if (action === 'pur_intransit') {
      const allowed = pur.isDirectByManager ? user.role === 'MANAGER' : user.role === 'SUPPLY';
      if (!allowed) {
        return `⛔ Доступ запрещен: это действие выполняет только ${pur.isDirectByManager ? 'Руководитель' : 'Снабжение'}.`;
      }
    } else if (action === 'attach_poa') {
      if (!['ACCOUNTANT', 'CHIEF_ACCOUNTANT'].includes(user.role) || pur.requesterId === user.id) {
        return '⛔ Доступ запрещен: это действие выполняет только Бухгалтерия.';
      }
    }
  } else if (action.startsWith('trip_accom_')) {
    const accom = await prisma.tripAccommodationRequest.findUnique({ where: { id: itemId } });
    if (!accom) return '⚠️ Заявка на проживание не найдена.';
    if (action === 'trip_accom_approve' || action === 'trip_accom_reject') {
      if (user.role !== 'ADMIN') {
        return '⛔ Доступ запрещен: это действие выполняет только Директор.';
      }
      if (accom.status !== 'PENDING_DIRECTOR') {
        await clearButtons();
        return 'ℹ️ Эта заявка на проживание уже обработана.';
      }
    } else if (action === 'trip_accom_pay') {
      if (!isStrictChiefAccountant(user)) {
        return '⛔ Доступ запрещен: это действие выполняет только Главный бухгалтер.';
      }
      if (accom.status !== 'APPROVED_BY_DIRECTOR') {
        await clearButtons();
        return 'ℹ️ Эта заявка на проживание уже обработана.';
      }
    }
  } else if (action.startsWith('trip_tranche_')) {
    const tranche = await prisma.tripWeeklyTranche.findUnique({ where: { id: itemId } });
    if (!tranche) return '⚠️ Заявка на недельный транш не найдена.';
    if (action === 'trip_tranche_approve' || action === 'trip_tranche_reject') {
      if (user.role !== 'ADMIN') {
        return '⛔ Доступ запрещен: это действие выполняет только Директор.';
      }
      if (tranche.status !== 'PENDING_DIRECTOR') {
        await clearButtons();
        return 'ℹ️ Этот недельный транш уже обработан.';
      }
    } else if (action === 'trip_tranche_pay') {
      if (!isStrictChiefAccountant(user) && user.role !== 'ADMIN') {
        return '⛔ Доступ запрещен: это действие выполняет только Главный бухгалтер.';
      }
      if (tranche.status !== 'APPROVED_BY_DIRECTOR') {
        await clearButtons();
        return 'ℹ️ Этот недельный транш уже обработан.';
      }
    }
  } else if (action.startsWith('trip_')) {
    const trip = await prisma.businessTrip.findUnique({ where: { id: itemId } });
    if (!trip) return '⚠️ Командировка не найдена.';
    if (action === 'trip_del') {
      const allowedTripDel = [
        'PENDING_DEPARTMENT_HEAD',
        'PENDING_APPROVAL',
        'PENDING',
        'PENDING_BUDGET',
        'APPROVED_BY_DIRECTOR',
        'REJECTED',
      ];
      const canDel =
        user.role === 'ADMIN' ||
        (trip.employeeId === user.id && allowedTripDel.includes(trip.status) && !trip.orderNumber);
      if (!canDel) {
        return '⛔ Доступ запрещен: удалить командировку может только её автор до выпуска приказа или Директор.';
      }
    } else if (action === 'trip_dept_approve' || action === 'trip_dept_reject') {
      const deptLabel = trip.department === 'KIPIA' ? 'КИПиА' : trip.department === 'ELECTRIC' ? 'Электрика' : 'Отдел';
      if (user.role !== 'MANAGER' || !canApproveTripDepartment(user as any, trip.department)) {
        return `⛔ Доступ запрещен: это действие выполняет только Руководитель направления (${deptLabel}).`;
      }
      if (trip.status !== 'PENDING_DEPARTMENT_HEAD') {
        await clearButtons();
        return 'ℹ️ Эта командировка уже переведена на следующий этап.';
      }
    } else if (action === 'trip_approve' || action === 'trip_reject') {
      if (user.role !== 'ADMIN') {
        return '⛔ Доступ запрещен: это действие выполняет только Директор.';
      }
      if (!['PENDING_APPROVAL', 'PENDING', 'PENDING_BUDGET'].includes(trip.status)) {
        await clearButtons();
        return 'ℹ️ Эта командировка уже переведена на следующий этап.';
      }
    }
  }
  return null;
}

function formatPoaBadgeLine(pur: { poaEmployeeName?: string | null; poaIssuedTo?: string | null; poaDeliveryMethod?: string | null; supplierEdoAddress?: string | null; edoEmail?: string | null }) {
  const emp = pur.poaEmployeeName || pur.poaIssuedTo || 'Не указано';
  const method = pur.poaDeliveryMethod === 'EDO'
    ? `ЭДО${pur.edoEmail ? ` | Почта ЭДО: ${pur.edoEmail}` : ''}${pur.supplierEdoAddress ? ` (${pur.supplierEdoAddress})` : ''}`
    : 'Общепринятый вариант';
  return `🟣 *Доверенность на:* ${emp} | ${method}`;
}

export async function hasActiveFsmState(userId: number): Promise<boolean> {
  const activeLog = await prisma.auditLog.findFirst({
    where: {
      userId,
      action: { in: FSM_ACTIONS },
      createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) },
    },
    orderBy: { createdAt: 'desc' },
  });
  return !!activeLog;
}

export function isFsmCommandOrMenuButton(text: string): boolean {
  if (!text) return false;
  const clean = text.trim();
  if (clean.startsWith('/')) return true;
  const menuButtons = [
    '📋 Утверждённые мной',
    '📋 Утвержденные мной',
    'Утверждённые мной',
    'Утвержденные мной',
    '📦 К приемке на склад',
    '📝 Подать заявку на закупку',
    '✈️ Заявка на командировку',
    '📋 Мои заявки',
    '✈️ Мои командировки',
    '📋 Мои задачи',
    '🛠 Мой инструмент',
    '📖 Инструкция',
    '📖 Инструкция и установка',
    '🔄 Главное меню (/start)',
  ];
  return menuButtons.includes(clean);
}

function parseDateRange(dateStr: string) {
  const currentYear = new Date().getFullYear();
  const parts = dateStr.split(/(?:-|—|по|\.\.\.)/).map(s => s.trim());
  let start = new Date();
  let end = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000);

  const parseSingleDate = (dStr: string) => {
    const match = dStr.match(/(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?/);
    if (match) {
      const day = parseInt(match[1], 10);
      const month = parseInt(match[2], 10) - 1;
      let yr = match[3] ? parseInt(match[3], 10) : currentYear;
      if (yr < 100) yr += 2000;
      return new Date(yr, month, day);
    }
    return null;
  };

  if (parts.length >= 2) {
    const parsedStart = parseSingleDate(parts[0]);
    const parsedEnd = parseSingleDate(parts[1]);
    if (parsedStart && !isNaN(parsedStart.getTime())) start = parsedStart;
    if (parsedEnd && !isNaN(parsedEnd.getTime())) end = parsedEnd;
  } else if (parts.length === 1) {
    const parsedStart = parseSingleDate(parts[0]);
    if (parsedStart && !isNaN(parsedStart.getTime())) {
      start = parsedStart;
      end = new Date(start.getTime() + 3 * 24 * 60 * 60 * 1000);
    }
  }

  if (end < start) end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
}

/**
 * Sends notifications to GIP / Project Managers when a task blocker occurs
 */
async function notifyManagersAboutBlocker(
  project: { name: string; manager?: { telegramId: string | null } | null },
  task: { name: string },
  user: { name: string; role: string; telegramId?: string | null },
  reason: string
) {
  try {
    const recipients = new Set<string>();

    if (project.manager?.telegramId) {
      recipients.add(project.manager.telegramId);
    }

    const admins = await prisma.user.findMany({
      where: { role: { in: ['ADMIN', 'MANAGER'] }, telegramId: { not: null }, isActive: true },
    });

    admins.forEach((admin) => {
      if (admin.telegramId) recipients.add(admin.telegramId);
    });

    if (user.telegramId) {
      recipients.delete(user.telegramId);
    }

    const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://ae-project-manager-nu.vercel.app';
    const alertMessage =
      `🚨 *ВНИМАНИЕ, ДИРЕКТОР! ОБНАРУЖЕН БЛОКЕР*\n\n` +
      `• Объект: *${project.name}*\n` +
      `• Раздел / Задача: *${task.name}*\n` +
      `• Исполнитель: *${user.name}* (${user.role})\n` +
      `• Причина: _${reason}_\n\n` +
      `🔗 [Открыть панель управления](${appUrl})`;

    for (const chatId of recipients) {
      await sendTelegramMessage(chatId, alertMessage);
    }
  } catch (error) {
    console.error('Failed to notify project managers about blocker:', error);
  }
}

export async function handleIncomingBotMessage(
  identifier: { phone?: string; telegramId?: string; username?: string },
  text: string,
  fileContext: any = null,
  messageId: string | null = null,
  chatId: string | null = null
): Promise<BotResponse> {
  const { phone, telegramId, username } = identifier;
  let cleanText = text.trim();

  if (cleanText === 'noop') {
    return { replyText: '' };
  }

  // 1. Find or bind user
  let user = null;
  if (telegramId) {
    user = await prisma.user.findUnique({ where: { telegramId } });
  }

  let candidatePhone = phone;
  if (!candidatePhone) {
    const phoneMatch = cleanText.match(/(?:\+?7|8)?[\s\-(\.]*(\d{3})[\s\-)\.]*(\d{3})[\s\-.]*(\d{2})[\s\-.]*(\d{2})/);
    if (phoneMatch) candidatePhone = cleanText.replace(/[\s\-\(\)\.]/g, '');
  }

  if (!user && candidatePhone) {
    const cleanPhoneDigits = candidatePhone.replace(/\D/g, '');
    if (cleanPhoneDigits.length >= 10) {
      const last10 = cleanPhoneDigits.substring(cleanPhoneDigits.length - 10);
      user = await prisma.user.findFirst({ where: { phone: { contains: last10 } } });
      if (user && telegramId && !user.telegramId) {
        user = await prisma.user.update({ where: { id: user.id }, data: { telegramId } });
      }
    }
  }

  if (!user && username) {
    const cleanUsername = username.replace('@', '').toLowerCase();
    const candidates = await prisma.user.findMany({ where: { telegramId: null } });
    const matchedCandidate = candidates.find((c) => c.name.toLowerCase().includes(cleanUsername));
    if (matchedCandidate && telegramId) {
      user = await prisma.user.update({ where: { id: matchedCandidate.id }, data: { telegramId } });
    }
  }

  if (!user) {
    return {
      replyText:
        `👋 Здравствуйте!\n\nВы еще не авторизованы в системе *AE Project Manager*.\n\n` +
        `📱 Чтобы привязать свой аккаунт, нажмите кнопку *«Поделиться контактом»* ниже или просто отправьте свой номер телефона в чат.\n\n` +
        `_Ваш Telegram ID: \`${telegramId || 'Неизвестен'}\`_`,
      isUnregistered: true,
      keyboard: {
        keyboard: [[{ text: '📱 Поделиться контактом для авторизации', request_contact: true }]],
        one_time_keyboard: true,
        resize_keyboard: true,
      },
    };
  }

  // =========================================================================
  // 1.4 Two-step confirmation for critical inline actions + strict role/status check
  // =========================================================================
  if (cleanText.startsWith('cancel_confirm_') && chatId && messageId) {
    const orig = cleanText.slice('cancel_confirm_'.length);
    const idMatch = orig.match(/_(\d+)$/);
    const itemId = idMatch ? idMatch[1] : '';
    let restoreKeyboard: any[][] = [];
    if (orig.startsWith('pur_take_')) {
      restoreKeyboard = [[{ text: '⚙️ Взять в работу', callback_data: `pur_take_${itemId}` }, { text: '📎 Прикрепить счет поставщика', callback_data: `attach_invoice_${itemId}` }]];
    } else if (orig.startsWith('trip_dept_approve_') || orig.startsWith('trip_dept_reject_')) {
      restoreKeyboard = [[{ text: '✅ Согласовать', callback_data: `trip_dept_approve_${itemId}` }, { text: '❌ Отклонить', callback_data: `trip_dept_reject_${itemId}` }]];
    } else if (orig.startsWith('trip_approve_') || orig.startsWith('trip_reject_')) {
      restoreKeyboard = [[{ text: '✅ Одобрить', callback_data: `trip_approve_${itemId}` }, { text: '❌ Отклонить', callback_data: `trip_reject_${itemId}` }]];
    } else if (orig.startsWith('trip_accom_approve_') || orig.startsWith('trip_accom_reject_')) {
      restoreKeyboard = [[{ text: '✅ Одобрить проживание', callback_data: `trip_accom_approve_${itemId}` }, { text: '❌ Отклонить', callback_data: `trip_accom_reject_${itemId}` }]];
    } else if (orig.startsWith('trip_accom_pay_')) {
      restoreKeyboard = [[{ text: '💳 Оплачено на счет сотрудника', callback_data: `trip_accom_pay_${itemId}` }]];
    } else if (orig.startsWith('trip_tranche_approve_') || orig.startsWith('trip_tranche_reject_')) {
      restoreKeyboard = [[{ text: '✅ Утвердить транш', callback_data: `trip_tranche_approve_${itemId}` }, { text: '❌ Отклонить', callback_data: `trip_tranche_reject_${itemId}` }]];
    } else if (orig.startsWith('trip_tranche_pay_')) {
      restoreKeyboard = [[{ text: '💳 Выплатить транш', callback_data: `trip_tranche_pay_${itemId}` }]];
    } else if (orig.startsWith('pur_dept_approve_') || orig.startsWith('pur_dept_reject_')) {
      restoreKeyboard = [[{ text: '✅ Согласовать', callback_data: `pur_dept_approve_${itemId}` }, { text: '❌ Отклонить', callback_data: `pur_dept_reject_${itemId}` }]];
    } else if (orig.startsWith('pur_approve_need_')) {
      restoreKeyboard = [[{ text: 'Одобрить ✅', callback_data: `pur_approve_need_${itemId}` }, { text: 'Отклонить ❌', callback_data: `pur_reject_${itemId}` }]];
    } else if (orig.startsWith('pur_approve_inv_') || orig.startsWith('pur_reject_')) {
      restoreKeyboard = [[{ text: '✅ Утвердить счет', callback_data: `pur_approve_inv_${itemId}` }, { text: '❌ Отклонить', callback_data: `pur_reject_${itemId}` }]];
    } else if (orig.startsWith('pur_pay_inv_')) {
      restoreKeyboard = [[{ text: '💳 Подтвердить оплату', callback_data: `pur_pay_inv_${itemId}` }]];
    } else if (orig.startsWith('pur_delivered_') || orig.startsWith('pur_partial_')) {
      restoreKeyboard = [
        [{ text: '📥 Принять на склад', callback_data: `pur_delivered_${itemId}` }],
        [{ text: '📦 Принято частично', callback_data: `pur_partial_${itemId}` }],
      ];
    } else if (orig.startsWith('pur_act_edo_')) {
      restoreKeyboard = [[{ text: '📡 АВР подписан по ЭДО', callback_data: `pur_act_edo_${itemId}` }]];
    } else if (orig.startsWith('pur_del_')) {
      restoreKeyboard = [[{ text: `🗑️ Отменить и удалить №${itemId}`, callback_data: `pur_del_${itemId}` }]];
    } else if (orig.startsWith('trip_del_')) {
      restoreKeyboard = [[{ text: `🗑️ Отменить и удалить №${itemId}`, callback_data: `trip_del_${itemId}` }]];
    }
    if (restoreKeyboard.length > 0) {
      await editTelegramMessageReplyMarkup(chatId, messageId, { inline_keyboard: restoreKeyboard }).catch(() => {});
    }
    return { replyText: '', alertText: '↩️ Действие отменено' };
  }

  const criticalConfirmMatch = cleanText.match(
    /^(pur_del|trip_del|pur_take|trip_dept_approve|trip_dept_reject|trip_approve|trip_reject|trip_accom_approve|trip_accom_reject|trip_accom_pay|trip_tranche_approve|trip_tranche_reject|trip_tranche_pay|pur_dept_approve|pur_dept_reject|pur_approve_need|pur_approve_inv|pur_reject|pur_pay_inv|pur_delivered|pur_partial|pur_act_edo)_(\d+)$/
  );
  if (criticalConfirmMatch && chatId && messageId) {
    const denyReason = await checkCallbackPermissionAndStatus(cleanText, user, chatId, messageId);
    if (denyReason) {
      return { replyText: '', alertText: denyReason };
    }
    const isDeleteAction = criticalConfirmMatch[1] === 'pur_del' || criticalConfirmMatch[1] === 'trip_del';
    await editTelegramMessageReplyMarkup(chatId, messageId, {
      inline_keyboard: [
        [
          { text: isDeleteAction ? '✅ Да, удалить' : '✅ Да, подтвердить действие', callback_data: `confirm_${cleanText}` },
          { text: '↩️ Отмена', callback_data: `cancel_confirm_${cleanText}` },
        ],
      ],
    }).catch(() => {});
    return {
      replyText: '',
      alertText: isDeleteAction ? 'Нажмите «✅ Да, удалить» для подтверждения' : 'Подтвердите действие: нажмите «✅ Да, подтвердить действие»',
    };
  }

  if (cleanText.startsWith('confirm_')) {
    cleanText = cleanText.slice('confirm_'.length);
    const denyReason = await checkCallbackPermissionAndStatus(cleanText, user, chatId, messageId);
    if (denyReason) {
      return { replyText: '', alertText: denyReason };
    }
    if (chatId && messageId) {
      await editTelegramMessageReplyMarkup(chatId, messageId, { inline_keyboard: [] }).catch(() => {});
    }
  } else {
    const denyReason = await checkCallbackPermissionAndStatus(cleanText, user, chatId, messageId);
    if (denyReason) {
      return { replyText: '', alertText: denyReason };
    }
  }

  const purDelMatch = cleanText.match(/^pur_del_(\d+)$/);
  if (purDelMatch) {
    const purId = Number(purDelMatch[1]);
    await cancelSupplyTask(purId);
    await prisma.task.deleteMany({
      where: {
        OR: [
          { description: { contains: `[PUR_DEPT_${purId}]` } },
          { description: { contains: `[WH_PURCHASE_${purId}]` } },
        ],
      },
    }).catch(() => {});
    await prisma.purchaseRequest.delete({ where: { id: purId } });
    if (chatId && messageId) {
      await editTelegramMessageText(
        chatId,
        messageId,
        `🗑️ *Заявка на закупку №${purId} отменена и удалена.*${formatCompletedStamp(user)}`
      ).catch(() => {});
    }
    return {
      replyText: `🗑️ Заявка на закупку №${purId} отменена и удалена.`,
      keyboard: getMenuKeyboard(user.role),
    };
  }

  const tripDelMatch = cleanText.match(/^trip_del_(\d+)$/);
  if (tripDelMatch) {
    const tripId = Number(tripDelMatch[1]);
    const tr = await prisma.businessTrip.findUnique({ where: { id: tripId } });
    if (tr?.paymentTaskId) {
      await prisma.task.delete({ where: { id: tr.paymentTaskId } }).catch(() => {});
    }
    await prisma.task.deleteMany({
      where: {
        OR: [
          { description: { contains: `[TRIP_DEPT_${tripId}]` } },
          { name: { contains: `командировку #${tripId}` } },
        ],
      },
    }).catch(() => {});
    await prisma.businessTrip.delete({ where: { id: tripId } });
    if (chatId && messageId) {
      await editTelegramMessageText(
        chatId,
        messageId,
        `🗑️ *Командировка №${tripId} отменена и удалена.*${formatCompletedStamp(user)}`
      ).catch(() => {});
    }
    return {
      replyText: `🗑️ Командировка №${tripId} отменена и удалена.`,
      keyboard: getMenuKeyboard(user.role),
    };
  }

  // =========================================================================
  // 1.5 Handle File Upload (Document / Photo)
  // =========================================================================
  if (fileContext && messageId && chatId) {
    // 1.5.0-reimb Check if user is in Reimbursement Receipt Upload step (PUR_WIZ_REIMB_RECEIPT)
    const pendingReimbReceipt = await prisma.auditLog.findFirst({
      where: { userId: user.id, action: 'PUR_WIZ_REIMB_RECEIPT', createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
      orderBy: { createdAt: 'desc' }
    });

    if (pendingReimbReceipt && pendingReimbReceipt.details) {
      try {
        const reimbData = JSON.parse(pendingReimbReceipt.details);
        const existingReceipts: { url: string; amount: number; merchant?: string | null; documentType?: string | null }[] = Array.isArray(reimbData.receipts) ? reimbData.receipts : [];
        const tgUrl = await getTelegramFileUrl(fileContext.fileId);
        if (!tgUrl) {
          return {
            replyText: '⚠️ Не удалось получить файл из Telegram. Пожалуйста, попробуйте отправить фото или PDF чека ещё раз.',
          };
        }
        const fileRes = await fetch(tgUrl);
        if (!fileRes.ok) {
          return {
            replyText: '⚠️ Не удалось скачать файл из Telegram. Пожалуйста, попробуйте ещё раз.',
          };
        }
        const buffer = Buffer.from(await fileRes.arrayBuffer());
        const mimeType = fileRes.headers.get('content-type') || (fileContext.type === 'photo' ? 'image/jpeg' : '');
        const filename = fileContext.fileName || (fileContext.type === 'photo' ? 'receipt.jpg' : 'receipt.pdf');

        const verify = await verifyReceiptBuffer(buffer, mimeType, filename);
        if (!verify.isValidReceipt) {
          const totalExisting = Math.round(existingReceipts.reduce((s, r) => s + (Number(r.amount) || 0), 0) * 100) / 100;
          const retryKb: any[] = [];
          if (existingReceipts.length > 0) {
            retryKb.push([{ text: '➕ Добавить еще чек', callback_data: 'pur_wiz_reimb_more' }]);
            retryKb.push([{
              text: totalExisting > 0
                ? `✅ Сформировать заявку на ${totalExisting.toLocaleString('ru-RU')} ₸`
                : '✅ Сформировать заявку (указать сумму)',
              callback_data: 'pur_wiz_reimb_confirm'
            }]);
          }
          retryKb.push([{ text: '❌ Отмена', callback_data: 'pur_cancel' }]);
          return {
            replyText:
              `❌ Файл отклонен: ${verify.rejectionReason || 'не обнаружен читаемый чек об оплате'}.\n\n` +
              `Пожалуйста, отправьте четкое фото фискального чека или квитанции об оплате.`,
            keyboard: { inline_keyboard: retryKb },
          };
        }

        const savedUrl = await uploadTelegramFileToBlob(fileContext.fileId, 'receipts', fileContext.fileName);
        const newReceipts = [
          ...existingReceipts,
          {
            url: savedUrl,
            amount: verify.amount || 0,
            merchant: verify.merchant || null,
            documentType: verify.documentType || null,
          },
        ];
        const totalAmount = Math.round(newReceipts.reduce((s, r) => s + (Number(r.amount) || 0), 0) * 100) / 100;

        await prisma.auditLog.update({
          where: { id: pendingReimbReceipt.id },
          data: { details: JSON.stringify({ ...reimbData, receipts: newReceipts }) },
        });

        const confirmBtnText =
          totalAmount > 0
            ? `✅ Сформировать заявку на ${totalAmount.toLocaleString('ru-RU')} ₸`
            : '✅ Сформировать заявку (указать сумму)';

        return {
          replyText:
            `✅ *Чек #${newReceipts.length} проверен и принят!*\n` +
            `• *Тип:* ${verify.documentType || 'чек'}\n` +
            (verify.merchant ? `• *Продавец:* ${verify.merchant}\n` : '') +
            (verify.amount ? `• *Сумма по чеку:* ${formatMoney(verify.amount)}\n` : `• *Сумма:* не распознана (можно указать вручную)\n`) +
            `\n💰 *Итого по загруженным чекам (${newReceipts.length} шт.):* ${formatMoney(totalAmount)}\n\n` +
            `Выберите дальнейшее действие:`,
          keyboard: {
            inline_keyboard: [
              [{ text: '➕ Добавить еще чек', callback_data: 'pur_wiz_reimb_more' }],
              [{ text: confirmBtnText, callback_data: 'pur_wiz_reimb_confirm' }],
              [{ text: '✏️ Изменить сумму вручную', callback_data: 'pur_wiz_reimb_edit_amt' }],
              [{ text: '❌ Отмена', callback_data: 'pur_cancel' }],
            ],
          },
        };
      } catch (err) {
        console.error('Error verifying receipt in PUR_WIZ_REIMB_RECEIPT:', err);
        return {
          replyText: '⚠️ Не удалось проверить чек. Пожалуйста, отправьте четкое фото или PDF чека ещё раз.',
          keyboard: { inline_keyboard: [[{ text: '❌ Отмена', callback_data: 'pur_cancel' }]] },
        };
      }
    }

    const pendingWaybillLog = await prisma.auditLog.findFirst({
      where: { userId: user.id, action: 'WH_WAYBILL_FILE', createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
      orderBy: { createdAt: 'desc' }
    });
    const pendingSupplyFile = await prisma.auditLog.findFirst({
      where: { userId: user.id, action: 'SUPPLY_WIZ_FILE', createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
      orderBy: { createdAt: 'desc' }
    });
    const pendingPoaFile = await prisma.auditLog.findFirst({
      where: { userId: user.id, action: 'ACC_WIZ_POA_FILE', createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
      orderBy: { createdAt: 'desc' }
    });
    const pendingServiceActFile = await prisma.auditLog.findFirst({
      where: { userId: user.id, action: 'SERVICE_ACT_FILE', createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
      orderBy: { createdAt: 'desc' }
    });
    // 1.5.0-accom-closing Trip Accommodation Closing Receipt Upload (TRIP_ACCOM_CLOSING_PHOTO)
    const pendingTripAccomClosing = await prisma.auditLog.findFirst({
      where: { userId: user.id, action: 'TRIP_ACCOM_CLOSING_PHOTO', createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
      orderBy: { createdAt: 'desc' }
    });
    if (pendingTripAccomClosing && pendingTripAccomClosing.details) {
      try {
        const clData = JSON.parse(pendingTripAccomClosing.details);
        const tgUrl = await getTelegramFileUrl(fileContext.fileId);
        if (!tgUrl) {
          return { replyText: '⚠️ Не удалось получить файл из Telegram. Пожалуйста, отправьте фото или PDF ещё раз.' };
        }
        const fileRes = await fetch(tgUrl);
        if (!fileRes.ok) {
          return { replyText: '⚠️ Не удалось скачать файл из Telegram. Пожалуйста, отправьте ещё раз.' };
        }
        const buffer = Buffer.from(await fileRes.arrayBuffer());
        const mimeType = fileRes.headers.get('content-type') || (fileContext.type === 'photo' ? 'image/jpeg' : '');
        const filename = fileContext.fileName || (fileContext.type === 'photo' ? 'receipt.jpg' : 'receipt.pdf');
        const verify = await verifyReceiptBuffer(buffer, mimeType, filename);
        if (!verify.isValidReceipt) {
          return {
            replyText:
              `❌ Файл отклонен: ${verify.rejectionReason || 'не обнаружен читаемый чек или АВР'}.\n\n` +
              `Пожалуйста, отправьте четкое фото чека об оплате или АВР.`,
          };
        }

        const savedUrl = await uploadTelegramFileToBlob(fileContext.fileId, 'trip-accom', fileContext.fileName);
        const accom = await prisma.tripAccommodationRequest.findUnique({
          where: { id: Number(clData.accomId) },
          include: { trip: true, employee: true },
        });
        if (accom) {
          await prisma.tripAccommodationRequest.update({
            where: { id: accom.id },
            data: {
              closingReceiptUrl: savedUrl,
              receiptFileUrl: accom.receiptFileUrl || savedUrl,
              status: 'PAID',
            },
          });
          const remaining = await prisma.tripAccommodationRequest.count({
            where: { tripId: accom.tripId, status: 'AWAITING_RECEIPT' },
          });
          if (remaining === 0) {
            await prisma.businessTrip.update({
              where: { id: accom.tripId },
              data: { submittedAccommodation: true },
            });
          }
          const accountants = await prisma.user.findMany({
            where: { role: { in: ['ACCOUNTANT', 'CHIEF_ACCOUNTANT'] }, telegramId: { not: null } },
          });
          for (const acc of accountants) {
            if (acc.telegramId) {
              await sendTelegramMessage(
                acc.telegramId,
                `🧾✅ *Загружен закрывающий чек/АВР по авансу #${accom.id}*\n• Командировка: #${accom.tripId} (${accom.trip.destination})\n• Сотрудник: ${accom.employee?.name || user.name}\n• Сумма: ${accom.amount.toLocaleString('ru-RU')} ₸\n📎 [Открыть чек / АВР](${savedUrl})`,
                { parse_mode: 'Markdown' }
              ).catch(() => {});
            }
          }
        }
        await prisma.auditLog.delete({ where: { id: pendingTripAccomClosing.id } }).catch(() => {});
        return {
          replyText: `✅ *Закрывающий чек/АВР принят и проверен ИИ!* Расход по проживанию закрыт.`,
          keyboard: getMenuKeyboard(user.role),
        };
      } catch (err) {
        console.error('Error handling TRIP_ACCOM_CLOSING_PHOTO:', err);
        return { replyText: '⚠️ Не удалось проверить чек. Пожалуйста, отправьте фото или PDF ещё раз.' };
      }
    }

    const pendingTripAccomPhoto = await prisma.auditLog.findFirst({
      where: { userId: user.id, action: 'TRIP_ACCOM_WIZ_PHOTO', createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
      orderBy: { createdAt: 'desc' }
    });
    if (pendingTripAccomPhoto && pendingTripAccomPhoto.details) {
      try {
        const acData = JSON.parse(pendingTripAccomPhoto.details);
        const isReimbMode = acData.paymentMode === 'REIMBURSEMENT';
        if (isReimbMode) {
          const tgUrl = await getTelegramFileUrl(fileContext.fileId);
          if (!tgUrl) {
            return { replyText: '⚠️ Не удалось получить файл из Telegram. Отправьте чек ещё раз.' };
          }
          const fileRes = await fetch(tgUrl);
          if (!fileRes.ok) {
            return { replyText: '⚠️ Не удалось скачать файл из Telegram. Попробуйте ещё раз.' };
          }
          const buffer = Buffer.from(await fileRes.arrayBuffer());
          const mimeType = fileRes.headers.get('content-type') || (fileContext.type === 'photo' ? 'image/jpeg' : '');
          const filename = fileContext.fileName || (fileContext.type === 'photo' ? 'receipt.jpg' : 'receipt.pdf');
          const verify = await verifyReceiptBuffer(buffer, mimeType, filename);
          if (!verify.isValidReceipt) {
            return {
              replyText:
                `❌ Файл отклонен: ${verify.rejectionReason || 'не обнаружен читаемый чек об оплате'}.\n\n` +
                `Для режима возмещения отправьте четкое фото фискального чека или квитанции об оплате.`,
            };
          }
        }
      } catch (err) {
        console.error('Error pre-verifying TRIP_ACCOM_WIZ_PHOTO:', err);
      }
    }
    const blobFolder = pendingWaybillLog
      ? 'waybills'
      : pendingTripAccomPhoto
        ? 'trip-accom'
        : pendingServiceActFile
          ? 'acts'
          : pendingSupplyFile
            ? 'invoices'
            : pendingPoaFile
              ? 'poa'
              : 'purchases';
    const fileUrl = await uploadTelegramFileToBlob(fileContext.fileId, blobFolder, fileContext.fileName);

    // 1.5.0-accom Trip Accommodation Receipt Upload (TRIP_ACCOM_WIZ_PHOTO)
    if (pendingTripAccomPhoto && pendingTripAccomPhoto.details) {
      try {
        const acData = JSON.parse(pendingTripAccomPhoto.details);
        const trip = await prisma.businessTrip.findUnique({ where: { id: Number(acData.tripId) } });
        if (trip) {
          const accomMode = acData.paymentMode === 'REIMBURSEMENT' ? 'REIMBURSEMENT' : 'ADVANCE';
          const accomReq = await prisma.tripAccommodationRequest.create({
            data: {
              tripId: trip.id,
              employeeId: user.id,
              amount: Number(acData.amount) || 0,
              comment: acData.comment || null,
              paymentMode: accomMode,
              receiptFileUrl: fileUrl,
              status: 'PENDING_DIRECTOR',
            },
          });
          await prisma.auditLog.delete({ where: { id: pendingTripAccomPhoto.id } }).catch(() => {});

          const directors = await prisma.user.findMany({ where: { role: 'ADMIN', telegramId: { not: null } } });
          const modeLabel = accomMode === 'REIMBURSEMENT' ? '🧾 Уже оплатил сам (Возмещение)' : '💸 Нужны деньги ДО оплаты (Аванс)';
          const dirMsg =
            `🏠 *Заявка на проживание / расходы #${accomReq.id}*\n\n` +
            `• *Режим:* ${modeLabel}\n` +
            `• *Командировка:* #${trip.id} (${trip.destination})\n` +
            `• *Сотрудник:* ${user.name}\n` +
            `• *Сумма:* ${accomReq.amount.toLocaleString('ru-RU')} ₸\n` +
            (accomReq.comment ? `• *Комментарий:* ${accomReq.comment}\n` : '') +
            `📎 [Открыть чек / квитанцию](${fileUrl})\n\n` +
            `👉 Утвердить проживание?`;
          const dirKb = {
            inline_keyboard: [[
              { text: '✅ Одобрить проживание', callback_data: `trip_accom_approve_${accomReq.id}` },
              { text: '❌ Отклонить', callback_data: `trip_accom_reject_${accomReq.id}` },
            ]],
          };
          for (const d of directors) {
            if (d.telegramId) await sendTelegramMessage(d.telegramId, dirMsg, { parse_mode: 'Markdown', reply_markup: dirKb });
          }
          return {
            replyText: `✅ Заявка на проживание *#${accomReq.id}* (${accomReq.amount.toLocaleString('ru-RU')} ₸) отправлена Директору!`,
            keyboard: getMenuKeyboard(user.role),
          };
        }
      } catch (err) {
        console.error('Error handling TRIP_ACCOM_WIZ_PHOTO:', err);
      }
    }

    // 1.5.0-act Service AVR Upload (SERVICE_ACT_FILE)
    if (pendingServiceActFile && pendingServiceActFile.details) {
      try {
        const actData = JSON.parse(pendingServiceActFile.details);
        const targetPurId = Number(actData.purchaseId);
        const actNumberVal = cleanText && !cleanText.startsWith('/') ? cleanText.substring(0, 80) : null;
        const now = new Date();
        const updatedPur = await prisma.purchaseRequest.update({
          where: { id: targetPurId },
          data: {
            status: 'COMPLETED',
            actFileUrl: fileUrl,
            actNumber: actNumberVal,
            actAcceptedAt: now,
            deliveredAt: now,
          },
          include: { project: true, requester: true },
        });
        await completeSupplyTask(updatedPur.id);
        await prisma.auditLog.delete({ where: { id: pendingServiceActFile.id } }).catch(() => {});

        const recipients = await prisma.user.findMany({
          where: { role: { in: ['ACCOUNTANT', 'CHIEF_ACCOUNTANT', 'SUPPLY', 'ADMIN'] }, telegramId: { not: null } }
        });
        const notifyText =
          `✅ *Услуга по заявке #${updatedPur.id} принята по АВР!*\n\n` +
          `*Проект:* ${updatedPur.project?.name || 'Без проекта'}\n` +
          `*Услуга:* ${updatedPur.title}\n` +
          `*Заявитель:* ${updatedPur.requester?.name || user.name}\n` +
          (actNumberVal ? `*АВР:* ${actNumberVal}\n` : '') +
          `📎 [Открыть скан АВР](${fileUrl})`;
        for (const r of recipients) {
          if (r.telegramId && r.id !== user.id) {
            await sendTelegramMessage(r.telegramId, notifyText, { parse_mode: 'Markdown' });
          }
        }

        return {
          replyText: `✅ *Услуга по заявке #${updatedPur.id} принята по АВР!*\n\n📎 [Открыть скан АВР](${fileUrl})`,
          keyboard: defaultUserKeyboard,
        };
      } catch (err) {
        console.error('Error handling SERVICE_ACT_FILE:', err);
      }
    }

    // 1.5.0-wh Warehouse Waybill Upload (WH_WAYBILL_FILE)
    if (pendingWaybillLog && pendingWaybillLog.details) {
      try {
        const wbData = JSON.parse(pendingWaybillLog.details);
        const targetPurId = Number(wbData.purchaseId);
        await prisma.purchaseWaybill.create({
          data: {
            purchaseId: targetPurId,
            waybillNumber: cleanText && !cleanText.startsWith('/') ? cleanText.substring(0, 60) : null,
            fileUrl,
            receivedBy: user.name,
          }
        });
        await prisma.auditLog.delete({ where: { id: pendingWaybillLog.id } }).catch(() => {});

        if (wbData.completeOnUpload) {
          const purExisting = await prisma.purchaseRequest.findUnique({
            where: { id: targetPurId },
            include: { items: true },
          });
          if (purExisting?.items && purExisting.items.length > 0) {
            for (const it of purExisting.items) {
              if ((Number(it.deliveredQty) || 0) < (Number(it.quantity) || 0)) {
                await prisma.purchaseItem.update({
                  where: { id: it.id },
                  data: { deliveredQty: Number(it.quantity) || 0 },
                });
              }
            }
          }
          const pur = await prisma.purchaseRequest.update({
            where: { id: targetPurId },
            data: {
              status: 'DELIVERED',
              deliveredAt: new Date(),
              receivedByUserId: user.id,
              deliveryNoteUrl: fileUrl,
            },
            include: { project: true, requester: true, supplyUser: true },
          });
          await completeSupplyTask(pur.id);
          await completeWarehouseTask(pur.id);
          if (pur.requester?.telegramId) {
            await sendTelegramMessage(
              pur.requester.telegramId,
              `🎉 *Материалы поступили!*\n\nПо вашей заявке *#${pur.id}* (${pur.title}) для проекта *${pur.project?.name || 'Склад'}* заказ доставлен и принят на склад.`
            );
          }
          if (pur.supplyUser?.telegramId && pur.supplyUser.telegramId !== user.telegramId) {
            await sendTelegramMessage(
              pur.supplyUser.telegramId,
              `📦 ТМЦ по заявке *#${pur.id}* (${pur.title}) успешно приняты на склад.`
            );
          }
          return {
            replyText: `✅ *Приемка на склад по заявке #${pur.id} завершена!*\n\n📎 [Открыть скан накладной](${fileUrl})`,
            keyboard: getMenuKeyboard(user.role),
          };
        }

        await prisma.purchaseRequest.update({
          where: { id: targetPurId },
          data: { deliveryNoteUrl: fileUrl },
        }).catch(() => {});

        return {
          replyText: `✅ *Накладная по заявке #${targetPurId} сохранена в архив!*\n\n📎 [Открыть скан накладной](${fileUrl})`,
          keyboard: getMenuKeyboard(user.role),
        };
      } catch (err) {
        console.error('Error handling WH_WAYBILL_FILE:', err);
      }
    }

    // 1.5.0 Check if user is in step 3 of Purchase Wizard (PUR_WIZ_PHOTO)
    const wizPhotoLog = await prisma.auditLog.findFirst({
      where: {
        userId: user.id,
        action: 'PUR_WIZ_PHOTO',
        createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) }
      },
      orderBy: { createdAt: 'desc' }
    });

    if (wizPhotoLog && wizPhotoLog.details) {
      try {
        const wizardData = JSON.parse(wizPhotoLog.details);
        const project = await prisma.project.findUnique({ where: { id: Number(wizardData.projectId) } });

        if (project) {
          const purDept = ['KIPIA', 'ELECTRIC', 'GENERAL'].includes(wizardData.department) ? wizardData.department : 'GENERAL';
          const isReimb = Boolean(wizardData.isReimbursement);
          const isAdminDirectInvoice = !isReimb && user.role === 'ADMIN' && cleanText.toLowerCase().includes('счет');
          const isManagerDirectInvoice = !isReimb && user.role === 'MANAGER' && cleanText.toLowerCase().includes('счет');
          const reqType = (!isReimb && wizardData.amount > 0 && cleanText.toLowerCase().includes('чек')) ? 'EXPENSE' : 'INVOICE';
          const isDeptHead = user.role === 'MANAGER' && ['KIPIA', 'ELECTRIC'].includes(user.department || '');
          const isEngOrAsm = ['ENGINEER', 'ASSEMBLER'].includes(user.role);
          const needsDeptHead =
            isReimb &&
            (purDept === 'KIPIA' || purDept === 'ELECTRIC') &&
            user.role !== 'ADMIN' &&
            !canApproveTripDepartment(user, purDept);
          const initialStatus = isReimb
            ? (needsDeptHead ? 'PENDING_DEPARTMENT_HEAD' : 'PENDING_PAYMENT_APPROVAL')
            : reqType === 'EXPENSE'
              ? 'PENDING_EXPENSE'
              : isAdminDirectInvoice
                ? 'APPROVED_FOR_PAYMENT'
                : isManagerDirectInvoice
                  ? 'PENDING_PAYMENT_APPROVAL'
                  : (isDeptHead || user.role === 'SUPPLY' || user.role === 'ADMIN')
                    ? 'IN_SUPPLY'
                    : isEngOrAsm
                      ? 'NEW'
                      : (user.role === 'MANAGER' ? 'IN_PROCUREMENT' : 'PENDING_APPROVAL');
          const purchase = await prisma.purchaseRequest.create({
            data: {
              type: reqType,
              title: wizardData.title,
              amount: Number(wizardData.amount) || 0,
              projectId: project.id,
              requesterId: user.id,
              fileUrl: (isManagerDirectInvoice || isAdminDirectInvoice || isReimb) ? null : (fileUrl || null),
              invoiceFileUrl: (isManagerDirectInvoice || isAdminDirectInvoice) ? (fileUrl || null) : null,
              receiptFileUrl: isReimb ? (fileUrl || null) : null,
              isDirectByManager: isManagerDirectInvoice,
              isService: isReimb ? false : Boolean(wizardData.isService),
              isReimbursement: isReimb,
              department: purDept,
              inWorkAt: (initialStatus === 'IN_SUPPLY' || initialStatus === 'IN_PROCUREMENT' || isAdminDirectInvoice) ? new Date() : null,
              approvedAt: isAdminDirectInvoice ? new Date() : null,
              status: initialStatus,
            },
            include: { project: true, requester: true }
          });

          await prisma.auditLog.delete({ where: { id: wizPhotoLog.id } }).catch(() => {});

          const statusNote = await notifyAfterPurchaseCreated(purchase, user, fileUrl);

          return {
            replyText: `🎉 *Заявка на закупку #${purchase.id} успешно создана!*\n\n` +
              `• *Проект:* ${project.name}\n` +
              `• *ТМЦ:* ${purchase.title}\n` +
              (purchase.amount > 0 ? `• *Сумма:* ${purchase.amount.toLocaleString('ru-RU')} ₸\n` : '') +
              `• *Файл:* Прикреплен 📎\n\n` +
              statusNote,
            keyboard: defaultUserKeyboard,
          };
        }
      } catch (err) {
        console.error('Error parsing PUR_WIZ_PHOTO:', err);
      }
    }

    // 1.5.0.1 Supply Invoice File Upload (SUPPLY_WIZ_FILE)
    const supplyWizFileLog = await prisma.auditLog.findFirst({
      where: {
        userId: user.id,
        action: 'SUPPLY_WIZ_FILE',
        createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) }
      },
      orderBy: { createdAt: 'desc' }
    });

    if (supplyWizFileLog && supplyWizFileLog.details) {
      try {
        const data = JSON.parse(supplyWizFileLog.details);
        const updated = await prisma.purchaseRequest.update({
          where: { id: Number(data.purchaseId) },
          data: {
            amount: Number(data.amount) || 0,
            invoiceFileUrl: fileUrl,
            isFirstTimeSupplier: Boolean(data.isFirstTimeSupplier),
            supplierEdoAddress: data.supplierEdoAddress || null,
            poaEmployeeId: data.poaEmployeeId ? Number(data.poaEmployeeId) : null,
            poaEmployeeName: data.poaEmployeeName || null,
            poaDeliveryMethod: data.poaDeliveryMethod === 'EDO' ? 'EDO' : 'STANDARD',
            poaIsEdo: data.poaDeliveryMethod === 'EDO',
            edoEmail: data.edoEmail || null,
            readinessType: data.readinessType || 'IN_STOCK',
            status: 'PENDING_PAYMENT_APPROVAL',
            supplyUserId: user.id
          },
          include: { project: true, requester: true, supplyUser: true }
        });

        await prisma.auditLog.delete({ where: { id: supplyWizFileLog.id } }).catch(() => {});

        // Notify Directors (ADMIN)
        const admins = await prisma.user.findMany({
          where: { role: 'ADMIN', telegramId: { not: null } }
        });

        const readinessLabel = updated.readinessType === 'IN_PRODUCTION'
          ? '🏭 На изготовлении'
          : updated.readinessType === 'ON_ORDER'
            ? '⚙️ Под заказ'
            : '🚚 В наличии';

        const dirMsg = `📑 *Счет поставщика прикреплен и ожидает утверждения*\n\n` +
          `• *Заявка:* #${updated.id}\n` +
          `• *Проект:* ${updated.project?.name || 'Без проекта'}\n` +
          `• *ТМЦ:* ${updated.title}\n` +
          `• *Снабженец:* ${user.name}\n` +
          `• *Итоговая сумма:* ${updated.amount.toLocaleString('ru-RU')} ₸\n` +
          (updated.isService ? `• *Тип:* 🛠️ Услуга (без Д-1)\n\n` : `• *Готовность:* ${readinessLabel}\n${formatPoaBadgeLine(updated)}\n\n`) +
          (fileUrl ? `📎 [Открыть прикрепленный счет поставщика](${fileUrl})\n\n` : '') +
          `👉 Выберите действие для утверждения счета:`;

        const dirKeyboard = {
          inline_keyboard: [
            [
              { text: '✅ Утвердить счет', callback_data: `pur_approve_inv_${updated.id}` },
              { text: '❌ Отклонить', callback_data: `pur_reject_${updated.id}` }
            ],
            [
              { text: '🔄 Пересогласовать', callback_data: `pur_renegotiate_${updated.id}` }
            ]
          ]
        };

        for (const admin of admins) {
          if (admin.telegramId) {
            await sendTelegramMessage(admin.telegramId, dirMsg, { parse_mode: 'Markdown', reply_markup: dirKeyboard });
          }
        }

        return {
          replyText: `✅ *Счет по заявке #${updated.id} успешно прикреплен!*\n\n` +
            `• *Сумма:* ${updated.amount.toLocaleString('ru-RU')} ₸\n` +
            `• *Документ:* [Открыть счет](${fileUrl})\n` +
            `• *Статус:* Передано Директору на утверждение к оплате\n\n` +
            `⏳ Руководству направлено сообщение с кнопками [ Одобрить к оплате ✅ ] и [ Вернуть на пересогласование 🔄 ].`,
          keyboard: defaultUserKeyboard,
        };
      } catch (err) {
        console.error('Error handling SUPPLY_WIZ_FILE:', err);
      }
    }

    // 1.5.0.2 Accountant POA File Upload (ACC_WIZ_POA_FILE)
    const accWizPoaFileLog = await prisma.auditLog.findFirst({
      where: {
        userId: user.id,
        action: 'ACC_WIZ_POA_FILE',
        createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) }
      },
      orderBy: { createdAt: 'desc' }
    });

    if (accWizPoaFileLog && accWizPoaFileLog.details) {
      try {
        const data = JSON.parse(accWizPoaFileLog.details);
        const existingPur = await prisma.purchaseRequest.findUnique({ where: { id: Number(data.purchaseId) } });
        if (!existingPur || !['ACCOUNTANT', 'CHIEF_ACCOUNTANT'].includes(user.role) || user.id === existingPur.requesterId) {
          await prisma.auditLog.delete({ where: { id: accWizPoaFileLog.id } }).catch(() => {});
          return {
            replyText: '⛔ Оформлять доверенность может только бухгалтер, но не инициатор заявки.',
            keyboard: defaultUserKeyboard,
          };
        }
        const updated = await prisma.purchaseRequest.update({
          where: { id: Number(data.purchaseId) },
          data: {
            poaNumber: data.poaNumber || 'б/н',
            poaDate: data.poaDate ? new Date(data.poaDate) : new Date(),
            poaIssuedTo: data.poaIssuedTo || 'Сотрудник',
            poaFileUrl: fileUrl,
            status: 'POA_ISSUED'
          },
          include: { project: true, requester: true, supplyUser: true }
        });

        await prisma.auditLog.delete({ where: { id: accWizPoaFileLog.id } }).catch(() => {});

        // Notify Supply OR Manager (depending on isDirectByManager)
        const transitRoleFilter = updated.isDirectByManager ? ['MANAGER', 'ADMIN'] : ['SUPPLY', 'ADMIN'];
        const transitUsers = await prisma.user.findMany({
          where: { role: { in: transitRoleFilter }, telegramId: { not: null } }
        });

        const poaDateStr = updated.poaDate ? formatDate(updated.poaDate) : '';
        const sMsg = `📜 *Готова доверенность на получение ТМЦ!*\n\n` +
          `• *Заявка:* #${updated.id}\n` +
          `• *Проект:* ${updated.project?.name || 'Без проекта'}\n` +
          `• *ТМЦ:* ${updated.title}\n` +
          `• *Поставщик:* ${updated.supplierName || 'Поставщик'}\n` +
          `• *Доверенность:* №${updated.poaNumber} ${poaDateStr ? `от ${poaDateStr}` : ''}\n` +
          `• *Выдана на:* ${updated.poaIssuedTo}\n\n` +
          (fileUrl ? `📎 [Скачать скан доверенности Д-1](${fileUrl})\n\n` : '') +
          `👉 После получения груза нажмите «В пути» и укажите дату доставки:`;

        const sKeyboard = {
          inline_keyboard: [
            [{ text: '🚚 В пути', callback_data: `pur_intransit_${updated.id}` }]
          ]
        };

        for (const sUser of transitUsers) {
          if (sUser.telegramId) {
            await sendTelegramMessage(sUser.telegramId, sMsg, { parse_mode: 'Markdown', reply_markup: sKeyboard });
          }
        }

        if (updated.requester?.telegramId) {
          await sendTelegramMessage(
            updated.requester.telegramId,
            `📜 По вашей заявке *#${updated.id}* (${updated.title}) бухгалтерия оформила доверенность Д-1 №${updated.poaNumber}.`
          );
        }

        return {
          replyText: `✅ *Доверенность по заявке #${updated.id} успешно сохранена!*\n\n` +
            `• *Номер:* №${updated.poaNumber}\n` +
            `• *Выдана на:* ${updated.poaIssuedTo}\n` +
            `• *Скан:* [Открыть документ](${fileUrl})\n` +
            `• *Статус:* ДОВЕРЕННОСТЬ Д-1 ВЫДАНА\n\n` +
            `Снабженцу отправлено уведомление со ссылкой на скачивание скана доверенности.`,
          keyboard: defaultUserKeyboard,
        };
      } catch (err) {
        console.error('Error handling ACC_WIZ_POA_FILE:', err);
      }
    }

    // 1.5.1 Check if user has an active pending specification creation request (AWAITING_PURCHASE_SPEC)
    const pendingSpecLog = await prisma.auditLog.findFirst({
      where: {
        userId: user.id,
        action: 'AWAITING_PURCHASE_SPEC',
        createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) }
      },
      orderBy: { createdAt: 'desc' }
    });

    if (pendingSpecLog && pendingSpecLog.details) {
      const projectId = Number(pendingSpecLog.details);
      const project = await prisma.project.findUnique({ where: { id: projectId } });
      if (project) {
        const reqTitle = cleanText || fileContext.fileName || 'Спецификация комплектующих и материалов';
        
        const purchase = await prisma.purchaseRequest.create({
          data: {
            type: 'INVOICE',
            title: reqTitle,
            projectId: project.id,
            requesterId: user.id,
            fileUrl: fileUrl || null,
            status: user.role === 'MANAGER' ? 'IN_PROCUREMENT' : 'PENDING_APPROVAL',
            amount: 0
          },
          include: { project: true, requester: true }
        });

        await prisma.auditLog.delete({ where: { id: pendingSpecLog.id } }).catch(() => {});

        const statusNote = await notifyAfterPurchaseCreated(purchase, user, fileUrl);

        return {
          replyText: `🎉 *Заявка на закупку #${purchase.id} успешно создана!*\n\n` +
            `*Проект:* ${project.name}\n` +
            `*Описание:* ${reqTitle}\n` +
            `*Файл:* ${fileContext.fileName || 'Спецификация'}\n\n` +
            statusNote,
          keyboard: defaultUserKeyboard,
        };
      }
    }

    // 1.5.2 Check if file is an invoice attached to a purchase request (caption has "#12" or "заявка 12")
    const purchaseMatch = cleanText.match(/(?:#|заявк[аи]\s*)(\d+)/i);
    if (purchaseMatch && fileContext.fileId) {
      const purId = Number(purchaseMatch[1]);
      const pur = await prisma.purchaseRequest.findUnique({
        where: { id: purId },
        include: { project: true }
      });
      if (pur && fileUrl) {
        const amountMatch = cleanText.match(/(\d[\d\s]{2,})\s*(?:₸|kzt|тенге|руб)?/i);
        const parsedAmount = amountMatch ? Number(amountMatch[1].replace(/\s/g, '')) : undefined;

        let supplierName = pur.supplierName;
        const cleanWithoutPur = cleanText.replace(purchaseMatch[0], '').trim();
        if (cleanWithoutPur.length > 2) {
          supplierName = cleanWithoutPur;
        }

        await prisma.purchaseRequest.update({
          where: { id: purId },
          data: {
            invoiceFileUrl: fileUrl,
            status: 'PENDING_PAYMENT_APPROVAL',
            ...(parsedAmount ? { amount: parsedAmount } : {}),
            ...(supplierName ? { supplierName } : {}),
            supplyUserId: user.id
          }
        });

        const admins = await prisma.user.findMany({
          where: { role: 'ADMIN', telegramId: { not: null } }
        });
        const alertMsg = `📑 *Счет прикреплен к заявке #${pur.id}*\n\n` +
          `*Проект:* ${pur.project.name}\n` +
          `*ТМЦ:* ${pur.title}\n` +
          `*Поставщик:* ${supplierName || 'Поставщик'}\n` +
          `*Сумма:* ${(parsedAmount || pur.amount).toLocaleString('ru-RU')} ₸\n` +
          `📎 [Скачать прикрепленный счет](${fileUrl})\n\n` +
          `👉 Подтвердите оплату счета:`;
        
        const keyboard = {
          inline_keyboard: [
            [
              { text: 'Одобрить счет ✅', callback_data: `pur_approve_inv_${pur.id}` },
              { text: 'Отклонить ❌', callback_data: `pur_reject_${pur.id}` }
            ]
          ]
        };

        for (const admin of admins) {
          if (admin.telegramId) await sendTelegramMessage(admin.telegramId, alertMsg, { parse_mode: 'Markdown', reply_markup: keyboard });
        }

        return {
          replyText: `✅ Счет успешно прикреплен к заявке *#${pur.id}* и отправлен Директору на утверждение!`,
          keyboard: defaultUserKeyboard,
        };
      }
    }

    // Default file forward
    const admins = await prisma.user.findMany({
      where: { role: { in: ['ADMIN', 'MANAGER'] }, telegramId: { not: null }, isActive: true },
    });
    
    let forwardedCount = 0;
    for (const admin of admins) {
      if (admin.telegramId && admin.telegramId !== telegramId) {
        await sendTelegramMessage(
          admin.telegramId, 
          `📎 *Новый файл от сотрудника: ${user.name}* (${user.role})\n` +
          `${cleanText ? `Комментарий: _${cleanText}_\n` : ''}` +
          `Пересылаю сам файл:`
        );
        await forwardTelegramMessage(admin.telegramId, chatId, messageId);
        forwardedCount++;
      }
    }

    return {
      replyText: forwardedCount > 0 ? `✅ Файл успешно получен и переслан руководству.` : `✅ Файл получен.`,
      keyboard: defaultUserKeyboard,
    };
  }

  // =========================================================================
  // 1.7 Global /cancel Command
  // =========================================================================
  if (cleanText === '/cancel' || cleanText === 'pur_cancel' || cleanText.toLowerCase() === 'отмена') {
    await prisma.auditLog.deleteMany({
      where: { 
        userId: user.id, 
        action: { 
          in: [
            'AWAITING_PURCHASE_SPEC', 
            'PENDING_PIN_APPROVAL', 
            'PUR_WIZ_NAME', 
            'PUR_WIZ_AMOUNT', 
            'PUR_WIZ_PHOTO',
            'PUR_WIZ_REIMB_RECEIPT',
            'PUR_WIZ_REIMB_AMT',
            'PUR_WIZ_REIMB_DEPT',
            'PUR_WIZ_REIMB_TITLE',
            'SUPPLY_WIZ_AMOUNT',
            'SUPPLY_WIZ_FILE',
            'SUPPLY_WIZ_EDO_EMAIL',
            'ACC_WIZ_POA_INFO',
            'ACC_WIZ_POA_FILE',
            'TRIP_WIZ_DEST',
            'TRIP_WIZ_DATES',
            'TRIP_WIZ_BUDGET'
          ] 
        } 
      }
    }).catch(() => {});

    return {
      replyText: 'Операция отменена. Чем еще могу помочь?',
      keyboard: getMenuKeyboard(user.role),
    };
  }

  if (
    cleanText === '📋 Утверждённые мной' ||
    cleanText === '📋 Утвержденные мной' ||
    cleanText.toLowerCase() === 'утверждённые мной' ||
    cleanText.toLowerCase() === 'утвержденные мной' ||
    cleanText === '/approved' ||
    cleanText === '/my_approved'
  ) {
    if (user.role !== 'ADMIN') {
      return { replyText: '⛔ Этот раздел доступен только Директорам.', keyboard: getMenuKeyboard(user.role) };
    }
    const escMd = (s?: string | null) => String(s || '').replace(/[_*[\]`]/g, '');
    const shortStr = (s?: string | null, max = 60) => {
      const clean = escMd(s).trim();
      return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
    };
    const lastName = user.name.split(' ').filter(Boolean).pop() || user.name;
    const [purs, trips, accoms] = await Promise.all([
      prisma.purchaseRequest.findMany({
        where: { approvedById: user.id },
        include: { project: true },
        orderBy: { approvedAt: 'desc' },
        take: 15,
      }),
      prisma.businessTrip.findMany({
        where: {
          OR: [
            { approvedById: user.id },
            { approvedById: null, directorName: { contains: lastName, mode: 'insensitive' } },
          ],
        },
        include: { project: true, employee: true },
        orderBy: { directorApprovedAt: 'desc' },
        take: 15,
      }),
      prisma.tripAccommodationRequest.findMany({
        where: { approvedById: user.id },
        include: { trip: { include: { project: true } }, employee: true },
        orderBy: { directorApprovedAt: 'desc' },
        take: 15,
      }),
    ]);

    const combined: { ts: number; line: string }[] = [];
    for (const p of purs) {
      const dt = p.approvedAt || p.createdAt;
      combined.push({
        ts: new Date(dt).getTime(),
        line: `🛒 *Закупка #${p.id}* (${shortStr(p.project?.name || 'Без проекта', 35)})\n   ${shortStr(p.title, 60)} • *${formatMoney(p.amount)}* • _${formatDate(dt)}_`,
      });
    }
    for (const t of trips) {
      const dt = t.directorApprovedAt || t.approvedAt || t.createdAt;
      combined.push({
        ts: new Date(dt).getTime(),
        line: `✈️ *Командировка #${t.id}* (${shortStr(t.project?.name || 'Без проекта', 35)})\n   ${shortStr(t.employee?.name, 30)} → ${shortStr(t.destination, 30)} • *${formatMoney(t.totalBudget || t.budget)}* • _${formatDate(dt)}_`,
      });
    }
    for (const a of accoms) {
      const dt = a.directorApprovedAt || a.createdAt;
      combined.push({
        ts: new Date(dt).getTime(),
        line: `🏠 *Проживание #${a.id}* (${shortStr(a.trip?.project?.name || a.trip?.destination || '', 35)})\n   ${shortStr(a.employee?.name, 30)} • *${formatMoney(a.amount)}* • _${formatDate(dt)}_`,
      });
    }

    combined.sort((x, y) => y.ts - x.ts);
    const top15 = combined.slice(0, 15);
    const dirSig = formatDirectorSignature(user.name, (user as any).title);
    if (top15.length === 0) {
      return {
        replyText: `📋 *Утверждённые вами заявки (${escMd(dirSig)}):*\n\nПока нет заявок с вашей визой.`,
        keyboard: getMenuKeyboard(user.role),
      };
    }
    let body = `📋 *Последние ${top15.length} заявок, утверждённых вами (${escMd(dirSig)}):*\n\n`;
    for (let i = 0; i < top15.length; i++) {
      const entry = `${i + 1}. ${top15[i].line}\n\n`;
      if (body.length + entry.length > 3850) break;
      body += entry;
    }
    return {
      replyText: body.trim(),
      keyboard: getMenuKeyboard(user.role),
    };
  }

  // =========================================================================
  // 1.8 4-Digit PIN Code Check for Large Invoices (>= 500k KZT)
  // =========================================================================
  if (/^\d{4}$/.test(cleanText)) {
    const pendingLog = await prisma.auditLog.findFirst({
      where: {
        userId: user.id,
        action: 'PENDING_PIN_APPROVAL',
        createdAt: { gte: new Date(Date.now() - 15 * 60 * 1000) }
      },
      orderBy: { createdAt: 'desc' }
    });

    if (pendingLog && pendingLog.details) {
      const purId = Number(pendingLog.details);
      const pur = await prisma.purchaseRequest.findUnique({
        where: { id: purId },
        include: { project: true, supplyUser: true }
      });

      if (pur) {
        if (user.pinCode && cleanText === user.pinCode) {
          await prisma.purchaseRequest.update({
            where: { id: purId },
            data: {
              status: 'APPROVED_FOR_PAYMENT',
              approvedAt: new Date(),
              approvedById: user.id,
              approvedByName: formatDirectorSignature(user.name, (user as any).title),
            }
          });
          await generateAndSaveStampedInvoice(purId, 'main').catch(() => null);
          await notifyOtherDirectorsDecision(user, `Закупка №${pur.id} (${pur.title})`, 'утверждена');

          await prisma.auditLog.create({
            data: {
              userId: user.id,
              action: 'APPROVE_PURCHASE_PIN',
              details: `Утвержден крупный счет #${pur.id} (${pur.amount.toLocaleString('ru-RU')} ₸) с вводом личного ПИН-кода`
            }
          });

          await prisma.auditLog.delete({ where: { id: pendingLog.id } }).catch(() => {});

          // Создаем задачу на оплату для Главного бухгалтера
          await createOrUpdatePaymentTask(pur.id);

          const chiefAccountants = await prisma.user.findMany({
            where: {
              OR: [
                { role: 'CHIEF_ACCOUNTANT' },
                { role: 'ACCOUNTANT', title: { contains: 'главн', mode: 'insensitive' } },
              ],
              telegramId: { not: null }
            }
          });
          const targetAccountants = chiefAccountants.length > 0 
            ? chiefAccountants 
            : await prisma.user.findMany({ where: { role: 'ACCOUNTANT', telegramId: { not: null } } });

          const accMsg = `💳 *Крупный счет утвержден к оплате!*\n\n` +
            `*Проект:* ${pur.project?.name || 'Без проекта'}\n` +
            `*ТМЦ:* ${pur.title}\n` +
            `*Поставщик:* ${pur.supplierName || 'Поставщик'}\n` +
            `*Сумма:* ${pur.amount.toLocaleString('ru-RU')} ₸\n` +
            `${formatPoaBadgeLine(pur)}\n` +
            `*Утвердил:* ${user.name} (с подтверждением личного ПИН-кода)\n\n` +
            (pur.invoiceFileUrl ? `📎 [Скачать счет](${pur.invoiceFileUrl})\n\n` : '') +
            `👉 Произведите оплату в клиент-банке:`;
          
          const accKeyboard = {
            inline_keyboard: [
              [{ text: '💳 Подтвердить оплату', callback_data: `pur_pay_inv_${pur.id}` }]
            ]
          };

          for (const acc of targetAccountants) {
            if (acc.telegramId) await sendTelegramMessage(acc.telegramId, accMsg, { parse_mode: 'Markdown', reply_markup: accKeyboard });
          }

          return {
            replyText: `✅ *Личный ПИН-код подтвержден!*\n\nСчет по заявке *#${pur.id}* на сумму *${pur.amount.toLocaleString('ru-RU')} ₸* успешно утвержден и передан в бухгалтерию на оплату.`,
            keyboard: defaultUserKeyboard,
          };
        } else {
          return {
            replyText: `❌ *Неверный ПИН-код!*\nПожалуйста, введите правильный 4-значный ПИН-код из вашего профиля.`
          };
        }
      }
    }
  }

  // =========================================================================
  // 1.9 Purchase Wizard (Пошаговый диалог заявки на закупку)
  // =========================================================================
  if (
    cleanText === '/purchase' || 
    cleanText === '📝 Подать заявку на закупку' || 
    cleanText === '📝 Заявка на закупку' || 
    cleanText === '🛒 Заявка на закупку' || 
    cleanText.toLowerCase() === 'закупка' || 
    cleanText === 'pur_new_request'
  ) {
    const activeProjects = await prisma.project.findMany({
      where: { status: { not: 'DONE' } },
      orderBy: { updatedAt: 'desc' },
      take: 12
    });

    if (activeProjects.length === 0) {
      return {
        replyText: 'В системе пока нет активных проектов для создания заявки на закупку.',
        keyboard: defaultUserKeyboard,
      };
    }

    const inline_keyboard = activeProjects.map(p => [
      { text: `📁 ${p.name}`, callback_data: `pur_wiz_proj_${p.id}` }
    ]);
    inline_keyboard.push([{ text: '❌ Отмена', callback_data: 'pur_cancel' }]);

    return {
      replyText: `🛒 *Создание заявки на закупку ТМЦ*\n\nШаг 1 из 3: Выберите проект, для которого требуются материалы или оборудование:`,
      keyboard: { inline_keyboard }
    };
  }

  // Handle Project Selection for Wizard: pur_wiz_proj_(\d+)
  const purWizProjMatch = cleanText.match(/^pur_wiz_proj_(\d+)$/);
  if (purWizProjMatch) {
    const projectId = Number(purWizProjMatch[1]);
    const project = await prisma.project.findUnique({ where: { id: projectId } });
    if (!project) return { replyText: '⚠️ Проект не найден.' };

    await prisma.auditLog.deleteMany({
      where: { userId: user.id, action: { in: ['PUR_WIZ_TYPE', 'PUR_WIZ_DEPT', 'PUR_WIZ_NAME', 'PUR_WIZ_AMOUNT', 'PUR_WIZ_PHOTO', 'PUR_WIZ_REIMB_RECEIPT', 'PUR_WIZ_REIMB_AMT', 'PUR_WIZ_REIMB_DEPT', 'PUR_WIZ_REIMB_TITLE'] } }
    }).catch(() => {});

    await prisma.auditLog.create({
      data: {
        userId: user.id,
        action: 'PUR_WIZ_TYPE',
        details: JSON.stringify({ projectId: project.id, projectName: project.name })
      }
    });

    return {
      replyText: `📁 Выбран проект: *${project.name}*\n\nВыберите тип заявки:`,
      keyboard: {
        inline_keyboard: [
          [
            { text: '📦 ТМЦ (Товар)', callback_data: 'pur_wiz_type_goods' },
            { text: '🛠️ Услуга', callback_data: 'pur_wiz_type_service' }
          ],
          [{ text: '💳 За свой счет (Возмещение по чеку)', callback_data: 'pur_wiz_type_reimb' }],
          [{ text: '❌ Отмена', callback_data: 'pur_cancel' }]
        ]
      }
    };
  }

  // Handle Type Selection for Wizard: pur_wiz_type_goods / pur_wiz_type_service / pur_wiz_type_reimb
  if (cleanText === 'pur_wiz_type_goods' || cleanText === 'pur_wiz_type_service' || cleanText === 'pur_wiz_type_reimb') {
    const typeLog = await prisma.auditLog.findFirst({
      where: { userId: user.id, action: 'PUR_WIZ_TYPE', createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
      orderBy: { createdAt: 'desc' }
    });
    if (typeLog && typeLog.details) {
      const data = JSON.parse(typeLog.details);
      const isService = cleanText === 'pur_wiz_type_service';
      const isReimbursement = cleanText === 'pur_wiz_type_reimb';
      await prisma.auditLog.delete({ where: { id: typeLog.id } }).catch(() => {});

      if (isReimbursement) {
        await prisma.auditLog.create({
          data: {
            userId: user.id,
            action: 'PUR_WIZ_REIMB_RECEIPT',
            details: JSON.stringify({ ...data, isService: false, isReimbursement: true, receipts: [] })
          }
        });
        return {
          replyText:
            `💳 Выбрано: *Куплено за свой счет (Возмещение по чеку)*\n` +
            `📁 Проект: *${data.projectName}*\n\n` +
            `📸 Отправьте фото или PDF-файл чека об оплате (можно отправить несколько чеков по очереди).\n\n` +
            `_(Для отмены отправьте /cancel)_`,
          keyboard: {
            inline_keyboard: [[{ text: '❌ Отмена', callback_data: 'pur_cancel' }]]
          }
        };
      }

      await prisma.auditLog.create({
        data: {
          userId: user.id,
          action: 'PUR_WIZ_DEPT',
          details: JSON.stringify({ ...data, isService, isReimbursement: false })
        }
      });
      const typeLabel = isService
        ? '🛠️ Выбрано: *Услуга* (без Д-1 и склада)'
        : '📦 Выбрано: *ТМЦ (Товар)*';
      return {
        replyText: `${typeLabel}\n\nВыберите *раздел согласования*:`,
        keyboard: {
          inline_keyboard: [
            [{ text: '🔧 КИПиА', callback_data: 'pur_wiz_dept_KIPIA' }, { text: '⚡ Электрика', callback_data: 'pur_wiz_dept_ELECTRIC' }],
            [{ text: '🏢 Общие', callback_data: 'pur_wiz_dept_GENERAL' }],
            [{ text: '❌ Отмена', callback_data: 'pur_cancel' }]
          ]
        }
      };
    }
  }

  // Reimbursement Wizard: Add another receipt
  if (cleanText === 'pur_wiz_reimb_more') {
    const reimbLog = await prisma.auditLog.findFirst({
      where: { userId: user.id, action: 'PUR_WIZ_REIMB_RECEIPT', createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
      orderBy: { createdAt: 'desc' }
    });
    if (reimbLog) {
      return {
        replyText: `📸 Отправьте следующий фото или PDF-файл чека об оплате:\n\n_(Для отмены отправьте /cancel)_`,
        keyboard: { inline_keyboard: [[{ text: '❌ Отмена', callback_data: 'pur_cancel' }]] }
      };
    }
  }

  // Reimbursement Wizard: Edit total amount manually
  if (cleanText === 'pur_wiz_reimb_edit_amt') {
    const reimbLog = await prisma.auditLog.findFirst({
      where: { userId: user.id, action: 'PUR_WIZ_REIMB_RECEIPT', createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
      orderBy: { createdAt: 'desc' }
    });
    if (reimbLog && reimbLog.details) {
      const data = JSON.parse(reimbLog.details);
      if (!Array.isArray(data.receipts) || data.receipts.length === 0) {
        return {
          replyText: '❌ Сначала загрузите хотя бы один проверенный файл чека.',
          keyboard: { inline_keyboard: [[{ text: '❌ Отмена', callback_data: 'pur_cancel' }]] }
        };
      }
      await prisma.auditLog.delete({ where: { id: reimbLog.id } }).catch(() => {});
      await prisma.auditLog.create({
        data: { userId: user.id, action: 'PUR_WIZ_REIMB_AMT', details: JSON.stringify(data) }
      });
      return {
        replyText: `✏️ Введите итоговую сумму к возмещению в тенге числом (например: \`15450.50\`):\n\n_(Для отмены отправьте /cancel)_`,
        keyboard: { inline_keyboard: [[{ text: '❌ Отмена', callback_data: 'pur_cancel' }]] }
      };
    }
  }

  // Reimbursement Wizard: Confirm receipts & proceed to amount/department
  if (cleanText === 'pur_wiz_reimb_confirm') {
    const reimbLog = await prisma.auditLog.findFirst({
      where: { userId: user.id, action: 'PUR_WIZ_REIMB_RECEIPT', createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
      orderBy: { createdAt: 'desc' }
    });
    if (reimbLog && reimbLog.details) {
      const data = JSON.parse(reimbLog.details);
      const receipts = Array.isArray(data.receipts) ? data.receipts : [];
      if (receipts.length === 0) {
        return {
          replyText: '❌ Нельзя сформировать заявку без проверенного чека. Отправьте фото или PDF-файл чека об оплате.',
          keyboard: { inline_keyboard: [[{ text: '❌ Отмена', callback_data: 'pur_cancel' }]] }
        };
      }
      const totalAmount = Math.round(receipts.reduce((s: number, r: any) => s + (Number(r.amount) || 0), 0) * 100) / 100;
      await prisma.auditLog.delete({ where: { id: reimbLog.id } }).catch(() => {});

      if (totalAmount <= 0) {
        await prisma.auditLog.create({
          data: { userId: user.id, action: 'PUR_WIZ_REIMB_AMT', details: JSON.stringify(data) }
        });
        return {
          replyText: `💰 Сумма на чеке не распознана автоматически. Введите итоговую сумму к возмещению в тенге числом (например: \`15450\`):\n\n_(Для отмены отправьте /cancel)_`,
          keyboard: { inline_keyboard: [[{ text: '❌ Отмена', callback_data: 'pur_cancel' }]] }
        };
      }

      await prisma.auditLog.create({
        data: { userId: user.id, action: 'PUR_WIZ_REIMB_DEPT', details: JSON.stringify({ ...data, amount: totalAmount }) }
      });
      return {
        replyText: `💰 Итого по чекам: *${formatMoney(totalAmount)}*\n\nВыберите *раздел согласования*:`,
        keyboard: {
          inline_keyboard: [
            [{ text: '🔧 КИПиА', callback_data: 'pur_wiz_reimb_dept_KIPIA' }, { text: '⚡ Электрика', callback_data: 'pur_wiz_reimb_dept_ELECTRIC' }],
            [{ text: '🏢 Общие', callback_data: 'pur_wiz_reimb_dept_GENERAL' }],
            [{ text: '❌ Отмена', callback_data: 'pur_cancel' }]
          ]
        }
      };
    }
  }

  // Reimbursement Wizard: Handle manual amount text (PUR_WIZ_REIMB_AMT)
  const reimbAmtLog = await prisma.auditLog.findFirst({
    where: { userId: user.id, action: 'PUR_WIZ_REIMB_AMT', createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
    orderBy: { createdAt: 'desc' }
  });
  if (reimbAmtLog && reimbAmtLog.details && !cleanText.startsWith('/') && !cleanText.startsWith('pur_') && !cleanText.startsWith('trip_')) {
    const data = JSON.parse(reimbAmtLog.details);
    const parsedAmt = parseMoney(cleanText.replace(/[^\d.,\s]/g, ''));
    if (parsedAmt <= 0) {
      return {
        replyText: '⚠️ Пожалуйста, введите корректную положительную сумму в тенге числом (например: `12500.50`).'
      };
    }
    await prisma.auditLog.delete({ where: { id: reimbAmtLog.id } }).catch(() => {});
    await prisma.auditLog.create({
      data: { userId: user.id, action: 'PUR_WIZ_REIMB_DEPT', details: JSON.stringify({ ...data, amount: parsedAmt }) }
    });
    return {
      replyText: `💰 Сумма к возмещению: *${formatMoney(parsedAmt)}*\n\nВыберите *раздел согласования*:`,
      keyboard: {
        inline_keyboard: [
          [{ text: '🔧 КИПиА', callback_data: 'pur_wiz_reimb_dept_KIPIA' }, { text: '⚡ Электрика', callback_data: 'pur_wiz_reimb_dept_ELECTRIC' }],
          [{ text: '🏢 Общие', callback_data: 'pur_wiz_reimb_dept_GENERAL' }],
          [{ text: '❌ Отмена', callback_data: 'pur_cancel' }]
        ]
      }
    };
  }

  // Reimbursement Wizard: Handle department selection (pur_wiz_reimb_dept_*)
  const reimbDeptMatch = cleanText.match(/^pur_wiz_reimb_dept_(KIPIA|ELECTRIC|GENERAL)$/);
  if (reimbDeptMatch) {
    const department = reimbDeptMatch[1];
    const reimbDeptLog = await prisma.auditLog.findFirst({
      where: { userId: user.id, action: 'PUR_WIZ_REIMB_DEPT', createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
      orderBy: { createdAt: 'desc' }
    });
    if (reimbDeptLog && reimbDeptLog.details) {
      const data = JSON.parse(reimbDeptLog.details);
      await prisma.auditLog.delete({ where: { id: reimbDeptLog.id } }).catch(() => {});
      await prisma.auditLog.create({
        data: { userId: user.id, action: 'PUR_WIZ_REIMB_TITLE', details: JSON.stringify({ ...data, department }) }
      });
      const deptLabel = department === 'KIPIA' ? '🔧 КИПиА' : department === 'ELECTRIC' ? '⚡ Электрика' : '🏢 Общие';
      return {
        replyText: `🧭 Раздел: *${deptLabel}*\n\n📝 Напишите, *что именно купили за свой счет* (например: \`Автоматы и кабель на объект\`):\n\n_(Для отмены отправьте /cancel)_`,
        keyboard: { inline_keyboard: [[{ text: '❌ Отмена', callback_data: 'pur_cancel' }]] }
      };
    }
  }

  // Reimbursement Wizard: Handle description/title text & create PurchaseRequest (PUR_WIZ_REIMB_TITLE)
  const reimbTitleLog = await prisma.auditLog.findFirst({
    where: { userId: user.id, action: 'PUR_WIZ_REIMB_TITLE', createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
    orderBy: { createdAt: 'desc' }
  });
  if (reimbTitleLog && reimbTitleLog.details && !cleanText.startsWith('/') && !cleanText.startsWith('pur_') && !cleanText.startsWith('trip_')) {
    const data = JSON.parse(reimbTitleLog.details);
    const receipts = Array.isArray(data.receipts) ? data.receipts : [];
    const receiptUrls = receipts.map((r: any) => String(r.url || '').trim()).filter(Boolean);
    const finalAmount = Number(data.amount) || 0;
    const project = await prisma.project.findUnique({ where: { id: Number(data.projectId) } });

    if (!project || receiptUrls.length === 0 || finalAmount <= 0) {
      await prisma.auditLog.delete({ where: { id: reimbTitleLog.id } }).catch(() => {});
      return {
        replyText: '❌ Невозможно создать заявку на возмещение без проверенного чека и положительной суммы.',
        keyboard: defaultUserKeyboard,
      };
    }

    const purDept = ['KIPIA', 'ELECTRIC', 'GENERAL'].includes(data.department) ? data.department : 'GENERAL';
    const needsDeptHead =
      (purDept === 'KIPIA' || purDept === 'ELECTRIC') &&
      user.role !== 'ADMIN' &&
      !canApproveTripDepartment(user, purDept);
    const initialStatus = needsDeptHead ? 'PENDING_DEPARTMENT_HEAD' : 'PENDING_PAYMENT_APPROVAL';
    const serializedReceiptUrl = serializeReceiptFileUrls(receiptUrls);

    const purchase = await prisma.purchaseRequest.create({
      data: {
        type: 'INVOICE',
        title: cleanText,
        amount: finalAmount,
        projectId: project.id,
        requesterId: user.id,
        fileUrl: null,
        invoiceFileUrl: null,
        receiptFileUrl: serializedReceiptUrl,
        isDirectByManager: false,
        isService: false,
        isReimbursement: true,
        department: purDept,
        status: initialStatus,
      },
      include: { project: true, requester: true }
    });

    await prisma.auditLog.delete({ where: { id: reimbTitleLog.id } }).catch(() => {});

    const statusNote = await notifyAfterPurchaseCreated(purchase, user, receiptUrls[0]);

    return {
      replyText:
        `🎉 *Заявка на возмещение #${purchase.id} успешно создана!*\n\n` +
        `• *Проект:* ${project.name}\n` +
        `• *Назначение:* ${purchase.title}\n` +
        `• *Сумма:* ${formatMoney(purchase.amount)}\n` +
        `• *Чеков прикреплено:* ${receiptUrls.length} шт. 📎\n\n` +
        statusNote,
      keyboard: defaultUserKeyboard,
    };
  }

  // Fallback text handler when waiting for receipt photo/PDF in PUR_WIZ_REIMB_RECEIPT
  const pendingReimbTextWait = await prisma.auditLog.findFirst({
    where: { userId: user.id, action: 'PUR_WIZ_REIMB_RECEIPT', createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
    orderBy: { createdAt: 'desc' }
  });
  if (pendingReimbTextWait && pendingReimbTextWait.details && !cleanText.startsWith('/') && !cleanText.startsWith('pur_') && !cleanText.startsWith('trip_')) {
    const data = JSON.parse(pendingReimbTextWait.details);
    const receipts = Array.isArray(data.receipts) ? data.receipts : [];
    const totalAmount = Math.round(receipts.reduce((s: number, r: any) => s + (Number(r.amount) || 0), 0) * 100) / 100;
    const kb: any[] = [];
    if (receipts.length > 0) {
      kb.push([{ text: '➕ Добавить еще чек', callback_data: 'pur_wiz_reimb_more' }]);
      kb.push([{
        text: totalAmount > 0
          ? `✅ Сформировать заявку на ${totalAmount.toLocaleString('ru-RU')} ₸`
          : '✅ Сформировать заявку (указать сумму)',
        callback_data: 'pur_wiz_reimb_confirm'
      }]);
    }
    kb.push([{ text: '❌ Отмена', callback_data: 'pur_cancel' }]);
    return {
      replyText: '📸 Пожалуйста, отправьте *фото или PDF-файл чека об оплате* (текстом чек не принимается).\n\n_(Для отмены отправьте /cancel)_',
      keyboard: { inline_keyboard: kb }
    };
  }

  // Handle Department Selection for Purchase Wizard: pur_wiz_dept_(KIPIA|ELECTRIC|GENERAL)
  const purWizDeptMatch = cleanText.match(/^pur_wiz_dept_(KIPIA|ELECTRIC|GENERAL)$/);
  if (purWizDeptMatch) {
    const department = purWizDeptMatch[1];
    const deptLog = await prisma.auditLog.findFirst({
      where: { userId: user.id, action: 'PUR_WIZ_DEPT', createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
      orderBy: { createdAt: 'desc' }
    });
    if (deptLog && deptLog.details) {
      const data = JSON.parse(deptLog.details);
      await prisma.auditLog.delete({ where: { id: deptLog.id } }).catch(() => {});
      await prisma.auditLog.create({
        data: {
          userId: user.id,
          action: 'PUR_WIZ_NAME',
          details: JSON.stringify({ ...data, department })
        }
      });
      const deptLabel = department === 'KIPIA' ? '🔧 КИПиА' : department === 'ELECTRIC' ? '⚡ Электрика' : '🏢 Общие';
      return {
        replyText: `🧭 Раздел: *${deptLabel}*\n\n` +
          `Напишите *${data.isReimbursement ? 'что купили за свой счет' : data.isService ? 'наименование услуги / работ' : 'наименование ТМЦ'}*:\n\n_(Для отмены отправьте /cancel)_`
      };
    }
  }

  // Handle Step 2 Text (Item Name): PUR_WIZ_NAME
  const purNameLog = await prisma.auditLog.findFirst({
    where: {
      userId: user.id,
      action: 'PUR_WIZ_NAME',
      createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) }
    },
    orderBy: { createdAt: 'desc' }
  });

  if (purNameLog && purNameLog.details && !cleanText.startsWith('/') && !cleanText.startsWith('pur_') && !cleanText.startsWith('trip_')) {
    try {
      const data = JSON.parse(purNameLog.details);
      data.title = cleanText;

      await prisma.auditLog.delete({ where: { id: purNameLog.id } }).catch(() => {});

      await prisma.auditLog.create({
        data: {
          userId: user.id,
          action: 'PUR_WIZ_AMOUNT',
          details: JSON.stringify(data)
        }
      });

      return {
        replyText: `📦 Наименование: *${cleanText}*\n\n` +
          `Шаг 3 из 3: Введите *ориентировочную сумму* в тенге цифрами (или нажмите кнопку «Пропустить сумму»):`,
        keyboard: {
          inline_keyboard: [
            [{ text: '➡️ Пропустить сумму (определит снабженец)', callback_data: 'pur_wiz_skip_amt' }],
            [{ text: '❌ Отмена', callback_data: 'pur_cancel' }]
          ]
        }
      };
    } catch (e) {
      console.error(e);
    }
  }

  // Handle Amount Skip or Text: PUR_WIZ_AMOUNT
  const isSkipAmt = cleanText === 'pur_wiz_skip_amt';
  const purAmtLog = await prisma.auditLog.findFirst({
    where: {
      userId: user.id,
      action: 'PUR_WIZ_AMOUNT',
      createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) }
    },
    orderBy: { createdAt: 'desc' }
  });

  if (purAmtLog && purAmtLog.details && (isSkipAmt || !cleanText.startsWith('/'))) {
    try {
      const data = JSON.parse(purAmtLog.details);
      let parsedAmount = 0;
      if (!isSkipAmt) {
        const numMatch = cleanText.replace(/\s/g, '').match(/\d+/);
        if (numMatch) parsedAmount = Number(numMatch[0]);
      }
      data.amount = parsedAmount;

      await prisma.auditLog.delete({ where: { id: purAmtLog.id } }).catch(() => {});

      await prisma.auditLog.create({
        data: {
          userId: user.id,
          action: 'PUR_WIZ_PHOTO',
          details: JSON.stringify(data)
        }
      });

      return {
        replyText: `💰 Сумма: *${parsedAmount > 0 ? parsedAmount.toLocaleString('ru-RU') + ' ₸' : 'Определит снабженец'}*\n\n` +
          `📎 Теперь *отправьте фото счета, чека или файл спецификации*.\n\n` +
          `Если файла нет, нажмите кнопку *«Завершить без файла»*:`,
        keyboard: {
          inline_keyboard: [
            [{ text: '🚀 Завершить без файла', callback_data: 'pur_wiz_nofile' }],
            [{ text: '❌ Отмена', callback_data: 'pur_cancel' }]
          ]
        }
      };
    } catch (e) {
      console.error(e);
    }
  }

  // Handle "Finish without file": pur_wiz_nofile
  if (cleanText === 'pur_wiz_nofile') {
    const wizPhotoLog = await prisma.auditLog.findFirst({
      where: {
        userId: user.id,
        action: 'PUR_WIZ_PHOTO',
        createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) }
      },
      orderBy: { createdAt: 'desc' }
    });

    if (wizPhotoLog && wizPhotoLog.details) {
      const data = JSON.parse(wizPhotoLog.details);
      const project = await prisma.project.findUnique({ where: { id: Number(data.projectId) } });

      if (project) {
        if (data.isReimbursement) {
          return {
            replyText: '📎 Для возмещения по чеку *обязательно отправьте фото или PDF чека о покупке* в этот чат!',
          };
        }
        const purDept = ['KIPIA', 'ELECTRIC', 'GENERAL'].includes(data.department) ? data.department : 'GENERAL';
        const isDeptHead = user.role === 'MANAGER' && ['KIPIA', 'ELECTRIC'].includes(user.department || '');
        const isEngOrAsm = ['ENGINEER', 'ASSEMBLER'].includes(user.role);
        const initialStatus = (isDeptHead || user.role === 'SUPPLY' || user.role === 'ADMIN')
          ? 'IN_SUPPLY'
          : isEngOrAsm
            ? 'NEW'
            : user.role === 'MANAGER'
              ? 'IN_PROCUREMENT'
              : 'PENDING_APPROVAL';
        const purchase = await prisma.purchaseRequest.create({
          data: {
            type: 'INVOICE',
            title: data.title,
            amount: Number(data.amount) || 0,
            projectId: project.id,
            requesterId: user.id,
            isService: Boolean(data.isService),
            department: purDept,
            ...(initialStatus === 'IN_SUPPLY' || initialStatus === 'IN_PROCUREMENT' ? { inWorkAt: new Date() } : {}),
            status: initialStatus,
          },
          include: { project: true, requester: true }
        });

        await prisma.auditLog.delete({ where: { id: wizPhotoLog.id } }).catch(() => {});

        const statusNote = await notifyAfterPurchaseCreated(purchase, user, null);

        return {
          replyText: `🎉 *Заявка на закупку #${purchase.id} успешно создана!*\n\n` +
            `• *Проект:* ${project.name}\n` +
            `• *ТМЦ:* ${purchase.title}\n` +
            (purchase.amount > 0 ? `• *Сумма:* ${purchase.amount.toLocaleString('ru-RU')} ₸\n\n` : '\n') +
            statusNote,
          keyboard: defaultUserKeyboard,
        };
      }
    }
  }

  // =========================================================================
  // 1.9.5 Supply Invoice Wizard - Step 1: Amount input
  // =========================================================================
  const supplyWizAmtLog = await prisma.auditLog.findFirst({
    where: {
      userId: user.id,
      action: 'SUPPLY_WIZ_AMOUNT',
      createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) }
    },
    orderBy: { createdAt: 'desc' }
  });

  if (supplyWizAmtLog && supplyWizAmtLog.details && !cleanText.startsWith('/') && !cleanText.startsWith('pur_') && !cleanText.startsWith('attach_') && !cleanText.startsWith('trip_')) {
    try {
      const data = JSON.parse(supplyWizAmtLog.details);
      const numMatch = cleanText.replace(/\s/g, '').match(/\d+/);
      const amount = numMatch ? Number(numMatch[0]) : 0;

      if (amount <= 0) {
        return {
          replyText: `⚠️ Пожалуйста, введите корректную сумму по счету числом (например: \`185000\`):\n\n_(Для отмены отправьте /cancel)_`
        };
      }

      const pur = await prisma.purchaseRequest.findUnique({ where: { id: Number(data.purchaseId) }, select: { isService: true } });
      await prisma.auditLog.delete({ where: { id: supplyWizAmtLog.id } }).catch(() => {});

      if (pur?.isService) {
        await prisma.auditLog.create({
          data: {
            userId: user.id,
            action: 'SUPPLY_WIZ_FILE',
            details: JSON.stringify({ purchaseId: data.purchaseId, amount, isService: true })
          }
        });
        return {
          replyText: `💰 Сумма по услуге зафиксирована: *${amount.toLocaleString('ru-RU')} ₸*\n\n` +
            `👉 Теперь отправьте *файл счета (PDF) или фото* в этот чат:\n\n_(Для отмены отправьте /cancel)_`
        };
      }

      await prisma.auditLog.create({
        data: {
          userId: user.id,
          action: 'SUPPLY_WIZ_FIRST_TIME',
          details: JSON.stringify({ purchaseId: data.purchaseId, amount })
        }
      });

      return {
        replyText: `💰 Сумма счета зафиксирована: *${amount.toLocaleString('ru-RU')} ₸*\n\n` +
          `👉 *Шаг 2 из 5:* Покупка у этого поставщика первый раз?`,
        keyboard: {
          inline_keyboard: [
            [
              { text: 'Да', callback_data: 'sup_ft_yes' },
              { text: 'Нет', callback_data: 'sup_ft_no' }
            ],
            [{ text: '❌ Отмена', callback_data: 'pur_cancel' }]
          ]
        }
      };
    } catch (e) {
      console.error(e);
    }
  }

  // Supply Wizard Step 2: First-time supplier? (sup_ft_yes / sup_ft_no)
  if (cleanText === 'sup_ft_yes' || cleanText === 'sup_ft_no') {
    const ftLog = await prisma.auditLog.findFirst({
      where: { userId: user.id, action: 'SUPPLY_WIZ_FIRST_TIME', createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
      orderBy: { createdAt: 'desc' }
    });
    if (ftLog && ftLog.details) {
      const data = JSON.parse(ftLog.details);
      await prisma.auditLog.delete({ where: { id: ftLog.id } }).catch(() => {});
      if (cleanText === 'sup_ft_yes') {
        await prisma.auditLog.create({
          data: {
            userId: user.id,
            action: 'SUPPLY_WIZ_EDO_ADDR',
            details: JSON.stringify({ ...data, isFirstTimeSupplier: true })
          }
        });
        return {
          replyText: `🏢 Отмечено: *первая покупка у поставщика*.\n\n👉 Укажите *Адрес ЭДО поставщика* (или напишите \`нет\`, если без ЭДО):`
        };
      }
      await prisma.auditLog.create({
        data: {
          userId: user.id,
          action: 'SUPPLY_WIZ_POA_EMP',
          details: JSON.stringify({ ...data, isFirstTimeSupplier: false, supplierEdoAddress: null })
        }
      });
      return {
        replyText: `👉 *Шаг 3 из 5:* Укажите *ФИО сотрудника*, на которого выписывать доверенность Д-1 (например: \`Морожников Сергей\`):`,
        keyboard: {
          inline_keyboard: [[{ text: 'Пропустить', callback_data: 'sup_poa_emp_skip' }]]
        }
      };
    }
  }

  // Supply Wizard Step 2b: EDO Address input
  const supplyEdoAddrLog = await prisma.auditLog.findFirst({
    where: { userId: user.id, action: 'SUPPLY_WIZ_EDO_ADDR', createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
    orderBy: { createdAt: 'desc' }
  });
  if (supplyEdoAddrLog && supplyEdoAddrLog.details && !cleanText.startsWith('/') && !cleanText.startsWith('pur_') && !cleanText.startsWith('sup_')) {
    const data = JSON.parse(supplyEdoAddrLog.details);
    const edoAddr = cleanText.toLowerCase() === 'нет' ? null : cleanText;
    await prisma.auditLog.delete({ where: { id: supplyEdoAddrLog.id } }).catch(() => {});
    await prisma.auditLog.create({
      data: {
        userId: user.id,
        action: 'SUPPLY_WIZ_POA_EMP',
        details: JSON.stringify({ ...data, supplierEdoAddress: edoAddr })
      }
    });
    return {
      replyText: `👉 *Шаг 3 из 5:* Укажите *ФИО сотрудника*, на которого выписывать доверенность Д-1:`,
      keyboard: {
        inline_keyboard: [[{ text: 'Пропустить', callback_data: 'sup_poa_emp_skip' }]]
      }
    };
  }

  // Supply Wizard Step 3: POA Employee input
  const supplyPoaEmpLog = await prisma.auditLog.findFirst({
    where: { userId: user.id, action: 'SUPPLY_WIZ_POA_EMP', createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
    orderBy: { createdAt: 'desc' }
  });
  if (supplyPoaEmpLog && supplyPoaEmpLog.details && (cleanText === 'sup_poa_emp_skip' || (!cleanText.startsWith('/') && !cleanText.startsWith('pur_') && !cleanText.startsWith('sup_')))) {
    const data = JSON.parse(supplyPoaEmpLog.details);
    const empName = cleanText === 'sup_poa_emp_skip' ? null : cleanText;
    const matchedEmp = empName
      ? await prisma.user.findFirst({ where: { name: { contains: empName, mode: 'insensitive' } }, select: { id: true, name: true } })
      : null;
    await prisma.auditLog.delete({ where: { id: supplyPoaEmpLog.id } }).catch(() => {});
    await prisma.auditLog.create({
      data: {
        userId: user.id,
        action: 'SUPPLY_WIZ_POA_METHOD',
        details: JSON.stringify({
          ...data,
          poaEmployeeId: matchedEmp?.id || null,
          poaEmployeeName: matchedEmp?.name || empName,
        })
      }
    });
    return {
      replyText: `👉 *Шаг 4 из 5:* Выберите *формат доверенности Д-1*:`,
      keyboard: {
        inline_keyboard: [
          [
            { text: '📡 По ЭДО', callback_data: 'sup_poa_edo' },
            { text: '📄 Общепринятый вариант', callback_data: 'sup_poa_std' }
          ],
          [{ text: '❌ Отмена', callback_data: 'pur_cancel' }]
        ]
      }
    };
  }

  // Supply Wizard Step 4: POA Format choice -> EDO Email (if EDO) or Step 4b: Readiness Type
  if (cleanText === 'sup_poa_edo' || cleanText === 'sup_poa_std') {
    const methodLog = await prisma.auditLog.findFirst({
      where: { userId: user.id, action: 'SUPPLY_WIZ_POA_METHOD', createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
      orderBy: { createdAt: 'desc' }
    });
    if (methodLog && methodLog.details) {
      const data = JSON.parse(methodLog.details);
      await prisma.auditLog.delete({ where: { id: methodLog.id } }).catch(() => {});

      if (cleanText === 'sup_poa_edo') {
        await prisma.auditLog.create({
          data: {
            userId: user.id,
            action: 'SUPPLY_WIZ_EDO_EMAIL',
            details: JSON.stringify({ ...data, poaDeliveryMethod: 'EDO' })
          }
        });
        return {
          replyText: `📡 Выбран формат *ЭДО*.\n\n📧 Введите *адрес электронной почты ЭДО* (например: \`edo@company.kz\`), или нажмите кнопку *«⏭️ Пропустить / Указать позже»*:`,
          keyboard: {
            inline_keyboard: [
              [{ text: '⏭️ Пропустить / Указать позже', callback_data: 'sup_edo_email_skip' }],
              [{ text: '❌ Отмена', callback_data: 'pur_cancel' }]
            ]
          }
        };
      }

      await prisma.auditLog.create({
        data: {
          userId: user.id,
          action: 'SUPPLY_WIZ_READINESS',
          details: JSON.stringify({
            ...data,
            poaDeliveryMethod: 'STANDARD',
            edoEmail: null
          })
        }
      });
      return {
        replyText: `👉 *Выберите готовность товара у поставщика:*`,
        keyboard: {
          inline_keyboard: [
            [{ text: '1. 🚚 В наличии', callback_data: 'sup_ready_in_stock' }],
            [{ text: '2. 🏭 На изготовлении', callback_data: 'sup_ready_in_prod' }],
            [{ text: '3. ⚙️ Под заказ', callback_data: 'sup_ready_on_order' }],
            [{ text: '❌ Отмена', callback_data: 'pur_cancel' }]
          ]
        }
      };
    }
  }

  // Supply Wizard Step 4a: EDO Email input or skip
  const isSkipEdoEmail = cleanText === 'sup_edo_email_skip';
  const supEdoEmailLog = await prisma.auditLog.findFirst({
    where: { userId: user.id, action: 'SUPPLY_WIZ_EDO_EMAIL', createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
    orderBy: { createdAt: 'desc' }
  });
  if (supEdoEmailLog && supEdoEmailLog.details && (isSkipEdoEmail || (!cleanText.startsWith('/') && !cleanText.startsWith('pur_') && !cleanText.startsWith('sup_')))) {
    const data = JSON.parse(supEdoEmailLog.details);
    const edoEmailVal = isSkipEdoEmail ? null : cleanText.trim();
    await prisma.auditLog.delete({ where: { id: supEdoEmailLog.id } }).catch(() => {});
    await prisma.auditLog.create({
      data: {
        userId: user.id,
        action: 'SUPPLY_WIZ_READINESS',
        details: JSON.stringify({ ...data, poaDeliveryMethod: 'EDO', edoEmail: edoEmailVal })
      }
    });
    return {
      replyText: `${edoEmailVal ? `📧 Почта ЭДО: *${edoEmailVal}*\n\n` : ''}👉 *Выберите готовность товара у поставщика:*`,
      keyboard: {
        inline_keyboard: [
          [{ text: '1. 🚚 В наличии', callback_data: 'sup_ready_in_stock' }],
          [{ text: '2. 🏭 На изготовлении', callback_data: 'sup_ready_in_prod' }],
          [{ text: '3. ⚙️ Под заказ', callback_data: 'sup_ready_on_order' }],
          [{ text: '❌ Отмена', callback_data: 'pur_cancel' }]
        ]
      }
    };
  }

  // Supply Wizard Step 4b: Readiness Type -> Step 5: Invoice File
  if (cleanText === 'sup_ready_in_stock' || cleanText === 'sup_ready_in_prod' || cleanText === 'sup_ready_on_order') {
    const readyLog = await prisma.auditLog.findFirst({
      where: { userId: user.id, action: 'SUPPLY_WIZ_READINESS', createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
      orderBy: { createdAt: 'desc' }
    });
    if (readyLog && readyLog.details) {
      const data = JSON.parse(readyLog.details);
      const readinessType = cleanText === 'sup_ready_in_prod' ? 'IN_PRODUCTION' : cleanText === 'sup_ready_on_order' ? 'ON_ORDER' : 'IN_STOCK';
      await prisma.auditLog.delete({ where: { id: readyLog.id } }).catch(() => {});
      await prisma.auditLog.create({
        data: {
          userId: user.id,
          action: 'SUPPLY_WIZ_FILE',
          details: JSON.stringify({ ...data, readinessType })
        }
      });
      return {
        replyText: `👉 *Шаг 5 из 5:* Отправьте *файл документа (PDF) или четкое фото счета* поставщика в этот чат:\n\n_(Для отмены отправьте /cancel)_`
      };
    }
  }

  // In-Transit Wizard: Expected Delivery Date input (ДД.ММ.ГГГГ)
  const inTransitDateLog = await prisma.auditLog.findFirst({
    where: { userId: user.id, action: 'IN_TRANSIT_WIZ_DATE', createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
    orderBy: { createdAt: 'desc' }
  });
  if (inTransitDateLog && inTransitDateLog.details && !cleanText.startsWith('/') && !cleanText.startsWith('pur_')) {
    const m = cleanText.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
    if (!m) {
      return {
        replyText: `⚠️ Укажите предполагаемую дату доставки в формате *ДД.ММ.ГГГГ* (например: \`02.12.2026\`):`
      };
    }
    const day = Number(m[1]);
    const month = Number(m[2]) - 1;
    const year = Number(m[3]);
    const parsedDate = new Date(year, month, day, 9, 0, 0);
    if (isNaN(parsedDate.getTime())) {
      return { replyText: `⚠️ Некорректная дата. Введите в формате *ДД.ММ.ГГГГ*:` };
    }
    const data = JSON.parse(inTransitDateLog.details);
    await prisma.auditLog.delete({ where: { id: inTransitDateLog.id } }).catch(() => {});

    const pur = await prisma.purchaseRequest.update({
      where: { id: Number(data.purchaseId) },
      data: { status: 'IN_TRANSIT', inTransitAt: new Date(), expectedDeliveryDate: parsedDate },
      include: { project: true, requester: true, supplyUser: true, items: true }
    });

    if (!pur.isService) {
      await createOrUpdateWarehouseTask(pur.id);
    }

    const warehouseUsers = await prisma.user.findMany({
      where: { role: 'WAREHOUSE', telegramId: { not: null } }
    });
    const poaAssignee = pur.poaEmployeeId
      ? await prisma.user.findUnique({ where: { id: pur.poaEmployeeId } })
      : null;
    const recipientIds = new Set<string>();
    for (const wh of warehouseUsers) {
      if (wh.telegramId) recipientIds.add(wh.telegramId);
    }
    if (poaAssignee?.telegramId) recipientIds.add(poaAssignee.telegramId);

    const itemsList = (pur.items && pur.items.length > 0)
      ? `\n*Позиции:*\n` + pur.items.map((it: any) => `• ${it.name} — ${it.quantity} ${it.unit} (принято: ${it.deliveredQty || 0})`).join('\n')
      : '';
    const itemsCount = pur.items?.length || 0;
    // Без отображения цен и сумм для Складовщика и получателя!
    const whMsg = `🚚 *Груз в пути по заявке №${pur.id} (Проект: ${pur.project?.name || 'Складской запас'})*\n\n` +
      `• *ТМЦ:* ${pur.title}\n` +
      `• *Позиций:* ${itemsCount}\n` +
      `• *Поставщик:* ${pur.supplierName || 'Поставщик'}\n` +
      `• *Ожидаемая дата:* ${formatDate(parsedDate)}` +
      itemsList +
      `\n\n👉 Кладовщику: сверьте счет и примите товар на склад:`;
    const whKeyboard = {
      inline_keyboard: [
        [
          ...(pur.invoiceFileUrl ? [{ text: '📄 Счет', callback_data: `pur_view_inv_${pur.id}` }] : []),
          { text: '📥 Принять на склад', callback_data: `pur_delivered_${pur.id}` }
        ],
        [
          { text: '📦 Принято частично', callback_data: `pur_partial_${pur.id}` }
        ]
      ]
    };
    for (const tgId of recipientIds) {
      await sendTelegramMessage(tgId, whMsg, { parse_mode: 'Markdown', reply_markup: whKeyboard });
    }
    return {
      replyText: `🚚 Заявка *#${pur.id}* переведена в статус *«В пути»* (ожидаемая дата доставки: ${formatDate(parsedDate)}). Складовщик уведомлён.`,
      keyboard: defaultUserKeyboard
    };
  }

  // Warehouse Partial Reception Quantity Input
  const whPartialLog = await prisma.auditLog.findFirst({
    where: { userId: user.id, action: 'WH_PARTIAL_QTY', createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
    orderBy: { createdAt: 'desc' }
  });
  if (whPartialLog && whPartialLog.details && !cleanText.startsWith('/') && !cleanText.startsWith('pur_')) {
    const data = JSON.parse(whPartialLog.details);
    const pur = await prisma.purchaseRequest.findUnique({
      where: { id: Number(data.purchaseId) },
      include: { items: true, project: true }
    });
    if (pur) {
      const nums = cleanText.split(/[\s,;]+/).map(s => Number(s.replace(',', '.'))).filter(n => !isNaN(n) && n >= 0);
      if (nums.length === 0) {
        return { replyText: `⚠️ Введите числа (принятое количество по позициям через запятую или пробел, например: \`5, 10\`):` };
      }
      if (pur.items && pur.items.length > 0) {
        for (let i = 0; i < pur.items.length; i++) {
          const it = pur.items[i];
          const addQty = nums.length === 1 ? nums[0] : (nums[i] ?? 0);
          if (addQty > 0) {
            await prisma.purchaseItem.update({
              where: { id: it.id },
              data: { deliveredQty: (Number(it.deliveredQty) || 0) + addQty }
            });
          }
        }
      }
      const updatedPur = await prisma.purchaseRequest.findUnique({
        where: { id: pur.id },
        include: { items: true }
      });
      const allDone = updatedPur?.items && updatedPur.items.length > 0
        ? updatedPur.items.every((it: any) => (Number(it.deliveredQty) || 0) >= (Number(it.quantity) || 0))
        : false;
      const isEdoPoa = Boolean(pur.poaIsEdo || pur.poaDeliveryMethod === 'EDO');
      const canFinishWithoutWaybill = allDone && isEdoPoa;
      await prisma.purchaseRequest.update({
        where: { id: pur.id },
        data: {
          status: canFinishWithoutWaybill ? 'DELIVERED' : 'PARTIALLY_DELIVERED',
          ...(canFinishWithoutWaybill ? { deliveredAt: new Date(), receivedByUserId: user.id } : {}),
        }
      });
      if (canFinishWithoutWaybill) {
        await completeSupplyTask(pur.id);
        await completeWarehouseTask(pur.id);
      }
      await prisma.auditLog.delete({ where: { id: whPartialLog.id } }).catch(() => {});
      await prisma.auditLog.create({
        data: {
          userId: user.id,
          action: 'WH_WAYBILL_FILE',
          details: JSON.stringify({ purchaseId: pur.id, completeOnUpload: !canFinishWithoutWaybill && allDone }),
        }
      });
      const invLink = getInvoicePublicUrl(pur);
      return {
        replyText:
          `${canFinishWithoutWaybill ? '✅ Все позиции закрыты полностью!' : allDone ? '📋 Все позиции отмечены. Для завершения приемки по бумажной Д-1 требуется фото накладной!' : '📦 Частичная приёмка зафиксирована (остаток ожидается).'}\n\n` +
          (invLink ? `📄 [Открыть счет поставщика](${invLink})\n\n` : '') +
          `📎 ${isEdoPoa ? 'При желании отправьте' : 'Обязательно отправьте'} *фото или PDF-скан накладной* в этот чат (в подписи можно указать номер накладной):`,
        keyboard: getMenuKeyboard(user.role),
      };
    }
  }

  // =========================================================================
  // 1.9.6 Accountant POA Wizard - Step 1: POA Details input
  // =========================================================================
  const accWizPoaLog = await prisma.auditLog.findFirst({
    where: {
      userId: user.id,
      action: 'ACC_WIZ_POA_INFO',
      createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) }
    },
    orderBy: { createdAt: 'desc' }
  });

  if (accWizPoaLog && accWizPoaLog.details && !cleanText.startsWith('/') && !cleanText.startsWith('pur_') && !cleanText.startsWith('attach_') && !cleanText.startsWith('trip_')) {
    try {
      const data = JSON.parse(accWizPoaLog.details);
      const existingPur = await prisma.purchaseRequest.findUnique({ where: { id: Number(data.purchaseId) } });
      if (!existingPur || !['ACCOUNTANT', 'CHIEF_ACCOUNTANT'].includes(user.role) || user.id === existingPur.requesterId) {
        await prisma.auditLog.delete({ where: { id: accWizPoaLog.id } }).catch(() => {});
        return {
          replyText: '⛔ Оформлять доверенность может только бухгалтер, но не инициатор заявки.',
          keyboard: defaultUserKeyboard,
        };
      }

      // Extract number: e.g. № 14, №14/2, 14
      const numMatch = cleanText.match(/(?:№|номер)?\s*([0-9А-Яа-яA-Za-z\/-]+)/i);
      const poaNumber = numMatch ? numMatch[1].replace(/№/g, '').trim() : cleanText.substring(0, 20).trim();

      // Extract date (e.g. 02.11.2026 or 02/11/2026)
      const dateMatch = cleanText.match(/(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?/);
      let poaDateIso = new Date().toISOString();
      if (dateMatch) {
        const day = parseInt(dateMatch[1], 10);
        const month = parseInt(dateMatch[2], 10) - 1;
        let yr = dateMatch[3] ? parseInt(dateMatch[3], 10) : new Date().getFullYear();
        if (yr < 100) yr += 2000;
        const parsed = new Date(yr, month, day);
        if (!isNaN(parsed.getTime())) poaDateIso = parsed.toISOString();
      }

      // Extract name if provided
      let poaIssuedTo = '';
      if (cleanText.includes(',')) {
        poaIssuedTo = cleanText.split(',').slice(1).join(',').trim();
      } else if (/на\s+([А-Яа-яЁё\s]+)/i.test(cleanText)) {
        const nameMatch = cleanText.match(/на\s+([А-Яа-яЁё\s]+)/i);
        if (nameMatch) poaIssuedTo = nameMatch[1].trim();
      }
      if (!poaIssuedTo) poaIssuedTo = 'Сотрудник снабжения';

      await prisma.auditLog.delete({ where: { id: accWizPoaLog.id } }).catch(() => {});

      await prisma.auditLog.create({
        data: {
          userId: user.id,
          action: 'ACC_WIZ_POA_FILE',
          details: JSON.stringify({
            purchaseId: data.purchaseId,
            poaNumber,
            poaDate: poaDateIso,
            poaIssuedTo
          })
        }
      });

      return {
        replyText: `📜 Реквизиты доверенности приняты:\n` +
          `• *Номер:* №${poaNumber}\n` +
          `• *Дата:* ${formatDate(poaDateIso)}\n` +
          `• *Выдана на:* ${poaIssuedTo}\n\n` +
          `👉 *Шаг 2 из 2:* Теперь отправьте *скан или фото доверенности формы Д-1* (PDF или фото) в этот чат:\n\n` +
          `_(Для отмены отправьте /cancel)_`
      };
    } catch (e) {
      console.error(e);
    }
  }

  // =========================================================================
  // 1.9.9 Trip Accommodation (по факту на месте) — FSM & Callbacks
  // =========================================================================
  const tripAccomStartMatch = cleanText.match(/^trip_accom_start_(\d+)$/);
  if (tripAccomStartMatch) {
    const tripId = Number(tripAccomStartMatch[1]);
    const trip = await prisma.businessTrip.findUnique({ where: { id: tripId } });
    if (!trip) return { replyText: '⚠️ Командировка не найдена.' };
    await prisma.auditLog.deleteMany({
      where: { userId: user.id, action: { in: ['TRIP_ACCOM_WIZ_MODE', 'TRIP_ACCOM_WIZ_AMOUNT', 'TRIP_ACCOM_WIZ_COMMENT', 'TRIP_ACCOM_WIZ_PHOTO'] } },
    }).catch(() => {});
    await prisma.auditLog.create({
      data: { userId: user.id, action: 'TRIP_ACCOM_WIZ_MODE', details: JSON.stringify({ tripId: trip.id }) },
    });
    return {
      replyText:
        `🏠 *Проживание и расходы по командировке #${trip.id}* (${trip.destination})\n\n` +
        `Выберите подходящий режим:\n` +
        `• *💸 Нужны деньги ДО оплаты* — если своих денег нет (чек на старте не нужен, прикрепите после оплаты).\n` +
        `• *🧾 Уже оплатил сам* — если уже оплатили из своих средств (потребуется фото/PDF чека).`,
      keyboard: {
        inline_keyboard: [
          [{ text: '💸 Нужны деньги ДО оплаты (Аванс на карту)', callback_data: 'trip_accom_mode_adv' }],
          [{ text: '🧾 Уже оплатил сам (Возмещение по чеку)', callback_data: 'trip_accom_mode_reimb' }],
        ],
      },
    };
  }

  if (cleanText === 'trip_accom_mode_adv' || cleanText === 'trip_accom_mode_reimb') {
    const modeLog = await prisma.auditLog.findFirst({
      where: { userId: user.id, action: 'TRIP_ACCOM_WIZ_MODE', createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
      orderBy: { createdAt: 'desc' },
    });
    if (modeLog && modeLog.details) {
      const d = JSON.parse(modeLog.details);
      const paymentMode = cleanText === 'trip_accom_mode_reimb' ? 'REIMBURSEMENT' : 'ADVANCE';
      await prisma.auditLog.delete({ where: { id: modeLog.id } }).catch(() => {});
      await prisma.auditLog.create({
        data: { userId: user.id, action: 'TRIP_ACCOM_WIZ_AMOUNT', details: JSON.stringify({ ...d, paymentMode }) },
      });
      return {
        replyText:
          `${paymentMode === 'REIMBURSEMENT' ? '🧾 Выбрано: *Уже оплатил сам (Возмещение по чеку)*' : '💸 Выбрано: *Нужны деньги ДО оплаты (Аванс на карту)*'}\n\n` +
          `Шаг 1 из 3: Введите сумму за жилье/расходы в тенге (например: \`65000\`):`,
      };
    }
  }

  const tripAccomUploadClosingMatch = cleanText.match(/^trip_accom_upload_closing_(\d+)$/);
  if (tripAccomUploadClosingMatch) {
    const accomId = Number(tripAccomUploadClosingMatch[1]);
    const accom = await prisma.tripAccommodationRequest.findUnique({ where: { id: accomId }, include: { trip: true } });
    if (!accom) return { replyText: '⚠️ Заявка на проживание не найдена.' };
    await prisma.auditLog.deleteMany({
      where: { userId: user.id, action: 'TRIP_ACCOM_CLOSING_PHOTO' },
    }).catch(() => {});
    await prisma.auditLog.create({
      data: { userId: user.id, action: 'TRIP_ACCOM_CLOSING_PHOTO', details: JSON.stringify({ accomId: accom.id }) },
    });
    return {
      replyText: `📎 Отправьте *фото или PDF закрывающего чека / АВР* по авансу #${accom.id} (${accom.amount.toLocaleString('ru-RU')} ₸) в этот чат:`,
    };
  }

  const tripAccomApproveMatch = cleanText.match(/^trip_accom_approve_(\d+)$/);
  const tripAccomRejectMatch = cleanText.match(/^trip_accom_reject_(\d+)$/);
  const tripAccomPayMatch = cleanText.match(/^trip_accom_pay_(\d+)$/);
  if (tripAccomApproveMatch || tripAccomRejectMatch || tripAccomPayMatch) {
    const accomId = Number((tripAccomApproveMatch || tripAccomRejectMatch || tripAccomPayMatch)![1]);
    const accom = await prisma.tripAccommodationRequest.findUnique({
      where: { id: accomId },
      include: { trip: true, employee: true },
    });
    if (!accom) return { replyText: '⚠️ Заявка на проживание не найдена.' };

    if (tripAccomApproveMatch) {
      if (user.role !== 'ADMIN') return { replyText: '', alertText: '⛔ Только Директор может одобрить проживание.' };
      await prisma.tripAccommodationRequest.update({
        where: { id: accom.id },
        data: {
          status: 'APPROVED_BY_DIRECTOR',
          directorApprovedAt: new Date(),
          approvedById: user.id,
          approvedByName: formatDirectorSignature(user.name, (user as any).title),
        },
      });
      await notifyOtherDirectorsDecision(user, `Проживание №${accom.id} (командировка #${accom.tripId})`, 'утверждена');
      if (chatId && messageId) {
        await editTelegramMessageText(
          chatId,
          messageId,
          `🏠✅ *Проживание #${accom.id} ОДОБРЕНО ДИРЕКТОРОМ*\n• Командировка: #${accom.tripId} (${accom.trip.destination})\n• Сотрудник: ${accom.employee?.name}\n• Сумма: ${accom.amount.toLocaleString('ru-RU')} ₸${formatCompletedStamp(user)}`
        );
      }
      const chiefAccs = await prisma.user.findMany({
        where: {
          OR: [{ role: 'CHIEF_ACCOUNTANT' }, { role: 'ACCOUNTANT', title: { contains: 'главн', mode: 'insensitive' } }],
          telegramId: { not: null },
        },
      });
      const msg =
        `🏠✅ *Проживание #${accom.id} одобрено Директором!*\n\n` +
        `• *Командировка:* #${accom.tripId} (${accom.trip.destination})\n` +
        `• *Сотрудник:* ${accom.employee?.name}\n` +
        `• *Сумма к оплате:* ${accom.amount.toLocaleString('ru-RU')} ₸\n` +
        (accom.comment ? `• *Комментарий:* ${accom.comment}\n` : '') +
        (accom.receiptFileUrl ? `📎 [Открыть чек](${accom.receiptFileUrl})\n` : '') +
        `\n👉 Перечислите сумму на счет сотрудника:`;
      const kb = { inline_keyboard: [[{ text: '💳 Оплачено на счет сотрудника', callback_data: `trip_accom_pay_${accom.id}` }]] };
      for (const ca of chiefAccs) {
        if (ca.telegramId) await sendTelegramMessage(ca.telegramId, msg, { parse_mode: 'Markdown', reply_markup: kb });
      }
      return { replyText: `✅ Проживание #${accom.id} одобрено и передано Главному бухгалтеру.`, keyboard: getMenuKeyboard(user.role) };
    }

    if (tripAccomPayMatch) {
      if (!isChiefAccountantUser(user)) return { replyText: '', alertText: '⛔ Только Главный бухгалтер может подтвердить оплату.' };
      const isAdvanceMode = accom.paymentMode !== 'REIMBURSEMENT' && !accom.closingReceiptUrl;
      const targetStatus = isAdvanceMode ? 'AWAITING_RECEIPT' : 'PAID';
      if (accom.status !== 'PAID' && accom.status !== 'AWAITING_RECEIPT') {
        await prisma.tripAccommodationRequest.update({
          where: { id: accom.id },
          data: { status: targetStatus, paidAt: new Date() },
        });
        const nextAccCost = (Number(accom.trip.accommodationCost) || 0) + (Number(accom.amount) || 0);
        const nextTotal = (Number(accom.trip.totalBudget) || Number(accom.trip.budget) || 0) + (Number(accom.amount) || 0);
        const openAwaitingCount = await prisma.tripAccommodationRequest.count({
          where: { tripId: accom.tripId, status: 'AWAITING_RECEIPT' },
        });
        await prisma.businessTrip.update({
          where: { id: accom.tripId },
          data: {
            accommodationCost: nextAccCost,
            totalBudget: nextTotal,
            budget: nextTotal,
            requireAccommodation: true,
            submittedAccommodation: openAwaitingCount === 0 && Boolean(accom.receiptFileUrl || accom.closingReceiptUrl),
          },
        });
      }
      if (chatId && messageId) {
        await editTelegramMessageText(
          chatId,
          messageId,
          `${isAdvanceMode ? '💳⏳ *Аванс на проживание #' + accom.id + ' ВЫДАН (Ждем чек/АВР)*' : '✅ *Возмещение #' + accom.id + ' ОПЛАЧЕНО И ЗАКРЫТО*'} (${accom.amount.toLocaleString('ru-RU')} ₸)\n• Командировка: #${accom.tripId} (${accom.trip.destination})\n• Сотрудник: ${accom.employee?.name}${formatCompletedStamp(user)}`
        );
      }
      if (accom.employee?.telegramId) {
        if (isAdvanceMode) {
          await sendTelegramMessage(
            accom.employee.telegramId,
            `💳 *Деньги на проживание #${accom.id} (${accom.amount.toLocaleString('ru-RU')} ₸) по командировке #${accom.tripId} выданы на вашу карту!*\n\nПосле оплаты жилья обязательно нажмите кнопку ниже и прикрепите чек или АВР:`,
            {
              parse_mode: 'Markdown',
              reply_markup: {
                inline_keyboard: [[{ text: '📎 Загрузить чек или АВР', callback_data: `trip_accom_upload_closing_${accom.id}` }]],
              },
            }
          );
        } else {
          await sendTelegramMessage(
            accom.employee.telegramId,
            `✅ *Возмещение #${accom.id} (${accom.amount.toLocaleString('ru-RU')} ₸) по командировке #${accom.tripId} перечислено и закрыто!*`,
            { parse_mode: 'Markdown' }
          );
        }
      }
      return { replyText: `💳 Оплата проживания #${accom.id} подтверждена.`, keyboard: getMenuKeyboard(user.role) };
    }

    if (tripAccomRejectMatch) {
      if (!['ADMIN', 'CHIEF_ACCOUNTANT'].includes(user.role)) return { replyText: '', alertText: '⛔ Недостаточно прав.' };
      await prisma.tripAccommodationRequest.update({ where: { id: accom.id }, data: { status: 'REJECTED' } });
      await notifyOtherDirectorsDecision(user, `Проживание №${accom.id} (командировка #${accom.tripId})`, 'отклонена');
      if (chatId && messageId) {
        await editTelegramMessageText(chatId, messageId, `❌ *Заявка на проживание #${accom.id} отклонена*`);
      }
      if (accom.employee?.telegramId) {
        await sendTelegramMessage(accom.employee.telegramId, `❌ Ваша заявка на проживание #${accom.id} отклонена.`, { parse_mode: 'Markdown' });
      }
      return { replyText: `❌ Проживание #${accom.id} отклонено.`, keyboard: getMenuKeyboard(user.role) };
    }
  }

  // =========================================================================
  // 1.9.10 Trip Weekly Tranche — Callbacks
  // =========================================================================
  const tripTrancheApproveMatch = cleanText.match(/^trip_tranche_approve_(\d+)$/);
  const tripTrancheRejectMatch = cleanText.match(/^trip_tranche_reject_(\d+)$/);
  const tripTranchePayMatch = cleanText.match(/^trip_tranche_pay_(\d+)$/);
  if (tripTrancheApproveMatch || tripTrancheRejectMatch || tripTranchePayMatch) {
    const trancheId = Number((tripTrancheApproveMatch || tripTrancheRejectMatch || tripTranchePayMatch)![1]);
    const tranche = await prisma.tripWeeklyTranche.findUnique({
      where: { id: trancheId },
      include: { trip: true, requester: true },
    });
    if (!tranche) return { replyText: '⚠️ Заявка на недельный транш не найдена.' };

    if (tripTrancheApproveMatch) {
      if (user.role !== 'ADMIN') return { replyText: '', alertText: '⛔ Только Директор может утвердить недельный транш.' };
      const dirSig = formatDirectorSignature(user.name, (user as any).title);
      await prisma.tripWeeklyTranche.update({
        where: { id: tranche.id },
        data: {
          status: 'APPROVED_BY_DIRECTOR',
          directorApprovedAt: new Date(),
          approvedById: user.id,
          approvedByName: dirSig,
        },
      });
      await notifyOtherDirectorsDecision(user, `Недельный транш №${tranche.id} (командировка #${tranche.tripId})`, 'утверждена');
      await generateAndSaveTranchePdf(tranche.id).catch(() => null);
      if (chatId && messageId) {
        await editTelegramMessageText(
          chatId,
          messageId,
          `💵✅ *Недельный транш #${tranche.id} УТВЕРЖДЁН ДИРЕКТОРОМ*\n• Командировка: #${tranche.tripId} (${tranche.trip.destination})\n• Период: ${tranche.weekLabel} (${tranche.daysCount} дн.)\n• Сумма: ${tranche.totalAmount.toLocaleString('ru-RU')} ₸${formatCompletedStamp(user)}`
        );
      }
      const chiefAccs = await prisma.user.findMany({
        where: {
          OR: [{ role: 'CHIEF_ACCOUNTANT' }, { role: 'ACCOUNTANT', title: { contains: 'главн', mode: 'insensitive' } }],
          telegramId: { not: null },
        },
      });
      const msg =
        `💵✅ *Недельный транш #${tranche.id} одобрен (${dirSig})!*\n\n` +
        `• *Командировка:* #${tranche.tripId} (${tranche.trip.destination})\n` +
        `• *Период:* ${tranche.weekLabel} (${tranche.daysCount} дн.)\n` +
        `• *Сумма к выплате:* *${tranche.totalAmount.toLocaleString('ru-RU')} ₸*\n` +
        (tranche.comment ? `• *Комментарий:* ${tranche.comment}\n` : '') +
        `\n👉 Подтвердите перечисление средств:`;
      const kb = { inline_keyboard: [[{ text: '💳 Выплатить транш', callback_data: `trip_tranche_pay_${tranche.id}` }]] };
      for (const ca of chiefAccs) {
        if (ca.telegramId) await sendTelegramMessage(ca.telegramId, msg, { parse_mode: 'Markdown', reply_markup: kb });
      }
      return { replyText: `✅ Недельный транш #${tranche.id} одобрен и передан Главному бухгалтеру.`, keyboard: getMenuKeyboard(user.role) };
    }

    if (tripTranchePayMatch) {
      if (!isChiefAccountantUser(user) && user.role !== 'ADMIN') {
        return { replyText: '', alertText: '⛔ Только Главный бухгалтер может подтвердить выплату транша.' };
      }
      if (tranche.status !== 'PAID') {
        await prisma.tripWeeklyTranche.update({
          where: { id: tranche.id },
          data: { status: 'PAID', paidAt: new Date() },
        });
        const nextDaily = (Number(tranche.trip.dailyAllowanceTotal) || 0) + (Number(tranche.dailyAllowance) || 0);
        const nextAccom = (Number(tranche.trip.accommodationCost) || 0) + (Number(tranche.accommodationCost) || 0);
        const nextTrans = (Number(tranche.trip.transportCost) || 0) + (Number(tranche.otherExpenses) || 0);
        const nextTotal = (Number(tranche.trip.totalBudget) || Number(tranche.trip.budget) || 0) + (Number(tranche.totalAmount) || 0);
        await prisma.businessTrip.update({
          where: { id: tranche.tripId },
          data: {
            dailyAllowanceTotal: nextDaily,
            accommodationCost: nextAccom,
            transportCost: nextTrans,
            totalBudget: nextTotal,
            budget: nextTotal,
            ...(tranche.accommodationCost > 0 ? { requireAccommodation: true } : {}),
          },
        });
        await generateAndSaveTranchePdf(tranche.id).catch(() => null);
      }
      if (chatId && messageId) {
        await editTelegramMessageText(
          chatId,
          messageId,
          `💳✅ *Недельный транш #${tranche.id} ВЫПЛАЧЕН* (${tranche.totalAmount.toLocaleString('ru-RU')} ₸)\n• Командировка: #${tranche.tripId} (${tranche.trip.destination})\n• Период: ${tranche.weekLabel}${formatCompletedStamp(user)}`
        );
      }
      if (tranche.requester?.telegramId) {
        await sendTelegramMessage(
          tranche.requester.telegramId,
          `💳 *Недельный транш #${tranche.id} (${tranche.totalAmount.toLocaleString('ru-RU')} ₸) по командировке #${tranche.tripId} (${tranche.trip.destination}) выплачен!*\n• Период: ${tranche.weekLabel}`,
          { parse_mode: 'Markdown' }
        ).catch(() => {});
      }
      return { replyText: `💳 Выплата недельного транша #${tranche.id} подтверждена.`, keyboard: getMenuKeyboard(user.role) };
    }

    if (tripTrancheRejectMatch) {
      if (!['ADMIN', 'CHIEF_ACCOUNTANT'].includes(user.role)) return { replyText: '', alertText: '⛔ Недостаточно прав.' };
      await prisma.tripWeeklyTranche.update({ where: { id: tranche.id }, data: { status: 'REJECTED' } });
      await notifyOtherDirectorsDecision(user, `Недельный транш №${tranche.id} (командировка #${tranche.tripId})`, 'отклонена');
      if (chatId && messageId) {
        await editTelegramMessageText(chatId, messageId, `❌ *Недельный транш #${tranche.id} отклонён*${formatCompletedStamp(user)}`);
      }
      if (tranche.requester?.telegramId) {
        await sendTelegramMessage(
          tranche.requester.telegramId,
          `❌ Ваш запрос на недельный транш #${tranche.id} (${tranche.totalAmount.toLocaleString('ru-RU')} ₸) по командировке #${tranche.tripId} отклонён.`,
          { parse_mode: 'Markdown' }
        ).catch(() => {});
      }
      return { replyText: `❌ Недельный транш #${tranche.id} отклонён.`, keyboard: getMenuKeyboard(user.role) };
    }
  }

  const accomAmtLog = await prisma.auditLog.findFirst({
    where: { userId: user.id, action: 'TRIP_ACCOM_WIZ_AMOUNT', createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
    orderBy: { createdAt: 'desc' },
  });
  if (accomAmtLog && accomAmtLog.details && !cleanText.startsWith('/') && !cleanText.startsWith('trip_')) {
    const amt = Number(cleanText.replace(/[^\d.,]/g, '').replace(',', '.'));
    if (isNaN(amt) || amt <= 0) {
      return { replyText: '⚠️ Укажите корректную сумму в тенге (число больше 0, например: `65000`):' };
    }
    const d = JSON.parse(accomAmtLog.details);
    await prisma.auditLog.delete({ where: { id: accomAmtLog.id } }).catch(() => {});
    await prisma.auditLog.create({
      data: { userId: user.id, action: 'TRIP_ACCOM_WIZ_COMMENT', details: JSON.stringify({ ...d, amount: amt }) },
    });
    return {
      replyText: `Шаг 2 из 3: Введите комментарий (например: \`Квартира 5 суток, г. Павлодар\`):`,
    };
  }

  const accomCommentLog = await prisma.auditLog.findFirst({
    where: { userId: user.id, action: 'TRIP_ACCOM_WIZ_COMMENT', createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
    orderBy: { createdAt: 'desc' },
  });
  if (accomCommentLog && accomCommentLog.details && !cleanText.startsWith('/') && !cleanText.startsWith('trip_')) {
    const d = JSON.parse(accomCommentLog.details);
    await prisma.auditLog.delete({ where: { id: accomCommentLog.id } }).catch(() => {});
    await prisma.auditLog.create({
      data: { userId: user.id, action: 'TRIP_ACCOM_WIZ_PHOTO', details: JSON.stringify({ ...d, comment: cleanText }) },
    });
    if (d.paymentMode === 'REIMBURSEMENT') {
      return {
        replyText: `Шаг 3 из 3: 📎 Обязательно отправьте *фото или PDF чека об оплате* в этот чат (проверяется ИИ):`,
      };
    }
    return {
      replyText: `Шаг 3 из 3: 📎 При желании отправьте скрин брони/счёта от арендодателя, либо нажмите кнопку *«⏭️ Отправить без файла»*:`,
      keyboard: {
        inline_keyboard: [[{ text: '⏭️ Отправить без файла', callback_data: 'trip_accom_nofile' }]],
      },
    };
  }

  const accomPhotoTextLog = await prisma.auditLog.findFirst({
    where: { userId: user.id, action: 'TRIP_ACCOM_WIZ_PHOTO', createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
    orderBy: { createdAt: 'desc' },
  });
  if (accomPhotoTextLog && accomPhotoTextLog.details && (cleanText === 'trip_accom_nofile' || cleanText.toLowerCase() === 'без чека')) {
    const d = JSON.parse(accomPhotoTextLog.details);
    if (d.paymentMode === 'REIMBURSEMENT') {
      return {
        replyText: '❌ В режиме «Уже оплатил сам (Возмещение по чеку)» фото или PDF чека об оплате строго обязателен! Отправьте чек в этот чат.',
      };
    }
    const trip = await prisma.businessTrip.findUnique({ where: { id: Number(d.tripId) } });
    if (trip) {
      const accomReq = await prisma.tripAccommodationRequest.create({
        data: {
          tripId: trip.id,
          employeeId: user.id,
          amount: Number(d.amount) || 0,
          comment: d.comment || null,
          paymentMode: 'ADVANCE',
          receiptFileUrl: null,
          status: 'PENDING_DIRECTOR',
        },
      });
      await prisma.auditLog.delete({ where: { id: accomPhotoTextLog.id } }).catch(() => {});
      const directors = await prisma.user.findMany({ where: { role: 'ADMIN', telegramId: { not: null } } });
      const dirMsg =
        `🏠 *Заявка на проживание / расходы #${accomReq.id}*\n\n` +
        `• *Режим:* 💸 Нужны деньги ДО оплаты (Аванс)\n` +
        `• *Командировка:* #${trip.id} (${trip.destination})\n` +
        `• *Сотрудник:* ${user.name}\n` +
        `• *Сумма:* ${accomReq.amount.toLocaleString('ru-RU')} ₸\n` +
        (accomReq.comment ? `• *Комментарий:* ${accomReq.comment}\n` : '') +
        `\n👉 Утвердить проживание?`;
      const dirKb = {
        inline_keyboard: [[
          { text: '✅ Одобрить проживание', callback_data: `trip_accom_approve_${accomReq.id}` },
          { text: '❌ Отклонить', callback_data: `trip_accom_reject_${accomReq.id}` },
        ]],
      };
      for (const dir of directors) {
        if (dir.telegramId) await sendTelegramMessage(dir.telegramId, dirMsg, { parse_mode: 'Markdown', reply_markup: dirKb });
      }
      return {
        replyText: `✅ Заявка на проживание *#${accomReq.id}* (${accomReq.amount.toLocaleString('ru-RU')} ₸) отправлена Директору!`,
        keyboard: getMenuKeyboard(user.role),
      };
    }
  }

  if (cleanText === 'trip_my_active_accom' || cleanText === '/my_trips') {
    const myTrips = await prisma.businessTrip.findMany({
      where: {
        status: { notIn: ['REJECTED', 'DOCS_SUBMITTED'] },
        OR: [{ employeeId: user.id }, { participants: { some: { employeeId: user.id } } }],
      },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });
    if (myTrips.length === 0) {
      return { replyText: 'У вас нет активных командировок.', keyboard: getMenuKeyboard(user.role) };
    }
    return {
      replyText: '🏠 *Выберите активную командировку для подачи заявки на проживание (по факту):*',
      keyboard: {
        inline_keyboard: myTrips.map((tr) => [
          { text: `🏠 #${tr.id} • ${tr.destination} (${formatDate(tr.startDate)})`, callback_data: `trip_accom_start_${tr.id}` },
        ]),
      },
    };
  }

  // =========================================================================
  // 1.10 Business Trip Wizard (Пошаговый диалог заявки на командировку)
  // =========================================================================
  if (
    cleanText === '/trip' || 
    cleanText === '✈️ Заявка на командировку' || 
    cleanText === '✈️ Командировка' || 
    cleanText.toLowerCase() === 'командировка' ||
    cleanText === 'trip_new_request'
  ) {
    const activeProjects = await prisma.project.findMany({
      where: { status: { not: 'DONE' } },
      orderBy: { updatedAt: 'desc' },
      take: 10
    });

    const inline_keyboard: any[] = activeProjects.map(p => [
      { text: `📁 ${p.name}`, callback_data: `trip_wiz_proj_${p.id}` }
    ]);
    inline_keyboard.push([{ text: '🌐 Общие работы / Вне проекта', callback_data: 'trip_wiz_proj_0' }]);
    inline_keyboard.push([{ text: '🏠 Заявка на проживание по активной командировке', callback_data: 'trip_my_active_accom' }]);
    inline_keyboard.push([{ text: '❌ Отмена', callback_data: 'pur_cancel' }]);

    return {
      replyText: `✈️ *Оформление заявки на командировку*\n\nШаг 1 из 4: Выберите проект (или общие работы):`,
      keyboard: { inline_keyboard }
    };
  }

  // Handle Project Selection for Trip: trip_wiz_proj_(\d+)
  const tripWizProjMatch = cleanText.match(/^trip_wiz_proj_(\d+)$/);
  if (tripWizProjMatch) {
    const projectId = Number(tripWizProjMatch[1]);
    let projectName = 'Вне проекта';
    if (projectId > 0) {
      const p = await prisma.project.findUnique({ where: { id: projectId } });
      if (p) projectName = p.name;
    }

    await prisma.auditLog.deleteMany({
      where: { userId: user.id, action: { in: ['TRIP_WIZ_DEPT', 'TRIP_WIZ_DEST', 'TRIP_WIZ_DATES', 'TRIP_WIZ_BUDGET'] } }
    }).catch(() => {});

    await prisma.auditLog.create({
      data: {
        userId: user.id,
        action: 'TRIP_WIZ_DEPT',
        details: JSON.stringify({ projectId, projectName })
      }
    });

    return {
      replyText: `📁 Проект: *${projectName}*\n\n` +
        `Шаг 2 из 5: Выберите *направление* командировки:`,
      keyboard: {
        inline_keyboard: [
          [{ text: '🔧 КИПиА', callback_data: 'trip_wiz_dept_KIPIA' }, { text: '⚡ Электрика', callback_data: 'trip_wiz_dept_ELECTRIC' }],
          [{ text: '🏢 Общие', callback_data: 'trip_wiz_dept_GENERAL' }],
        ]
      }
    };
  }

  // Handle Department Selection for Trip: trip_wiz_dept_(KIPIA|ELECTRIC|GENERAL)
  const tripWizDeptMatch = cleanText.match(/^trip_wiz_dept_(KIPIA|ELECTRIC|GENERAL)$/);
  if (tripWizDeptMatch) {
    const department = tripWizDeptMatch[1];
    const deptLog = await prisma.auditLog.findFirst({
      where: { userId: user.id, action: 'TRIP_WIZ_DEPT' },
      orderBy: { createdAt: 'desc' }
    });
    const baseData = deptLog?.details ? JSON.parse(deptLog.details) : { projectId: 0, projectName: 'Вне проекта' };
    await prisma.auditLog.deleteMany({
      where: { userId: user.id, action: { in: ['TRIP_WIZ_DEPT', 'TRIP_WIZ_DEST'] } }
    }).catch(() => {});

    await prisma.auditLog.create({
      data: {
        userId: user.id,
        action: 'TRIP_WIZ_DEST',
        details: JSON.stringify({ ...baseData, department })
      }
    });

    const deptLabel = department === 'KIPIA' ? '🔧 КИПиА' : department === 'ELECTRIC' ? '⚡ Электрика' : '🏢 Общие';
    return {
      replyText: `📁 Проект: *${baseData.projectName}*\n🧭 Направление: *${deptLabel}*\n\n` +
        `Шаг 3 из 5: Введите *город назначения* или объект (например: _Астана, ТЭЦ-3_ или _Атырау, м. Тенгиз_):\n\n` +
        `_(Для отмены отправьте /cancel)_`
    };
  }

  // Handle Trip Destination: TRIP_WIZ_DEST
  const tripDestLog = await prisma.auditLog.findFirst({
    where: {
      userId: user.id,
      action: 'TRIP_WIZ_DEST',
      createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) }
    },
    orderBy: { createdAt: 'desc' }
  });

  if (tripDestLog && tripDestLog.details && !cleanText.startsWith('/') && !cleanText.startsWith('trip_') && !cleanText.startsWith('pur_')) {
    try {
      const data = JSON.parse(tripDestLog.details);
      data.destination = cleanText;

      await prisma.auditLog.delete({ where: { id: tripDestLog.id } }).catch(() => {});

      await prisma.auditLog.create({
        data: {
          userId: user.id,
          action: 'TRIP_WIZ_DATES',
          details: JSON.stringify(data)
        }
      });

      return {
        replyText: `📍 Город: *${cleanText}*\n\n` +
          `Шаг 3 из 4: Введите *даты поездки* (например: _10.11.2026 - 15.11.2026_ или _10.11 - 15.11_):`
      };
    } catch (e) {
      console.error(e);
    }
  }

  // Handle Trip Dates: TRIP_WIZ_DATES
  const tripDatesLog = await prisma.auditLog.findFirst({
    where: {
      userId: user.id,
      action: 'TRIP_WIZ_DATES',
      createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) }
    },
    orderBy: { createdAt: 'desc' }
  });

  if (tripDatesLog && tripDatesLog.details && !cleanText.startsWith('/') && !cleanText.startsWith('trip_') && !cleanText.startsWith('pur_')) {
    try {
      const data = JSON.parse(tripDatesLog.details);
      data.datesText = cleanText;

      const { start, end } = parseDateRange(cleanText);
      const rates = await getTripRatesFromDb();
      const calc = calculateTripBudget({
        startDate: start,
        endDate: end,
        employeeName: user.name,
        rates,
      });

      data.startDate = start.toISOString();
      data.endDate = end.toISOString();
      data.calc = calc;

      await prisma.auditLog.delete({ where: { id: tripDatesLog.id } }).catch(() => {});

      await prisma.auditLog.create({
        data: {
          userId: user.id,
          action: 'TRIP_WIZ_BUDGET',
          details: JSON.stringify(data)
        }
      });

      return {
        replyText:
          `📅 *Даты:* с ${formatDate(start)} по ${formatDate(end)} (*${calc.daysCount} дн.*)\n\n` +
          `Шаг 4 из 4: Укажите *вид транспорта и потребность в жилье* (например: \`Поезд, требуется жилье\` или \`Самолет, без жилья\`), либо нажмите кнопку ниже:`,
        keyboard: {
          inline_keyboard: [
            [
              {
                text: '🚗 Служебное авто / Без жилья',
                callback_data: 'trip_wiz_only_daily',
              }
            ]
          ]
        }
      };
    } catch (e) {
      console.error(e);
    }
  }

  // Handle Trip Budget: TRIP_WIZ_BUDGET (кнопка "Только суточные" или ввод суммы на проезд/проживание)
  const tripBudgetLog = await prisma.auditLog.findFirst({
    where: {
      userId: user.id,
      action: 'TRIP_WIZ_BUDGET',
      createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) }
    },
    orderBy: { createdAt: 'desc' }
  });

  if (
    tripBudgetLog &&
    tripBudgetLog.details &&
    (cleanText === 'trip_wiz_only_daily' || (!cleanText.startsWith('/') && !cleanText.startsWith('trip_') && !cleanText.startsWith('pur_')))
  ) {
    try {
      const data = JSON.parse(tripBudgetLog.details);
      const logisticsNote = cleanText === 'trip_wiz_only_daily' ? 'Служебное авто / Без жилья' : cleanText;

      const start = data.startDate ? new Date(data.startDate) : parseDateRange(data.datesText || '').start;
      const end = data.endDate ? new Date(data.endDate) : parseDateRange(data.datesText || '').end;
      const rates = await getTripRatesFromDb();
      const calc = calculateTripBudget({
        startDate: start,
        endDate: end,
        employeeName: user.name,
        rates,
        transportCost: 0,
        accommodationCost: 0,
      });

      const dept = ['KIPIA', 'ELECTRIC', 'GENERAL'].includes(data.department) ? data.department : 'GENERAL';
      const deptLabel = dept === 'KIPIA' ? 'КИПиА' : dept === 'ELECTRIC' ? 'Электрика' : 'Общие';
      const isSameDeptHead = user.role === 'MANAGER' && (dept === 'KIPIA' || dept === 'ELECTRIC') && canApproveTripDepartment(user, dept);
      const needsDeptHead = (dept === 'KIPIA' || dept === 'ELECTRIC') && user.role !== 'ADMIN' && !isSameDeptHead;
      const initialStatus = isSameDeptHead
        ? 'APPROVED_BY_DIRECTOR'
        : needsDeptHead
          ? 'PENDING_DEPARTMENT_HEAD'
          : 'PENDING_APPROVAL';
      const now = new Date();

      const trip = await prisma.businessTrip.create({
        data: {
          employeeId: user.id,
          destination: data.destination,
          purpose: `Выездные работы по проекту ${data.projectName || ''} (${logisticsNote})`.trim(),
          startDate: start,
          endDate: end,
          tripType: calc.tripType,
          daysCount: calc.daysCount,
          dailyAllowanceRate: calc.dailyAllowanceRate,
          dailyAllowanceTotal: calc.dailyAllowanceTotal,
          transportCost: 0,
          accommodationCost: 0,
          totalBudget: calc.totalBudget,
          budget: calc.totalBudget,
          projectId: data.projectId > 0 ? Number(data.projectId) : null,
          department: dept,
          status: initialStatus,
          ...(isSameDeptHead
            ? {
                deptHeadApprovedAt: now,
                deptHeadName: user.name,
                approvedAt: now,
              }
            : {}),
        },
        include: { employee: true, project: true }
      });

      await prisma.auditLog.delete({ where: { id: tripBudgetLog.id } }).catch(() => {});

      if (initialStatus === 'APPROVED_BY_DIRECTOR') {
        const accs = await prisma.user.findMany({
          where: { role: { in: ['ACCOUNTANT', 'CHIEF_ACCOUNTANT'] }, telegramId: { not: null } }
        });
        const accMsg = `✅ *Командировка #${trip.id} согласована руководителем направления (${deptLabel}: ${user.name}) и передана в бухгалтерию*\n\n` +
          `• *Сотрудник:* ${user.name}\n` +
          `• *Город:* ${trip.destination}\n` +
          `• *Даты:* с ${formatDate(trip.startDate)} по ${formatDate(trip.endDate)} (${calc.daysCount} дн.)\n\n` +
          `👉 Откройте раздел «Командировки» и нажмите *«⚙️ Принять в работу»* для формирования документов.`;
        for (const a of accs) {
          if (a.telegramId) await sendTelegramMessage(a.telegramId, accMsg, { parse_mode: 'Markdown' });
        }
        return {
          replyText: `🎉 *Заявка на командировку #${trip.id} создана и сразу передана в бухгалтерию!*\n\n` +
            `• *Направление:* ${deptLabel}\n` +
            `• *Город:* ${trip.destination}\n` +
            `• *Даты:* с ${formatDate(trip.startDate)} по ${formatDate(trip.endDate)} (${calc.daysCount} дн.)\n\n` +
            `✅ Виза руководителя направления зафиксирована автоматически.`,
          keyboard: defaultUserKeyboard,
        };
      }

      if (initialStatus === 'PENDING_DEPARTMENT_HEAD') {
        const deptHeads = await prisma.user.findMany({
          where: { role: 'MANAGER', department: dept }
        });

        try {
          let targetProjectId = trip.projectId;
          if (!targetProjectId) {
            const firstProj = await prisma.project.findFirst({ select: { id: true } });
            targetProjectId = firstProj?.id || null;
          }
          if (targetProjectId && deptHeads.length > 0) {
            await prisma.task.create({
              data: {
                projectId: targetProjectId,
                name: `✈️ Согласовать командировку #${trip.id} (${deptLabel}): ${user.name}`,
                description: `Направление: ${deptLabel}\nМаршрут: ${trip.destination}\nДаты: с ${formatDate(trip.startDate)} по ${formatDate(trip.endDate)}`,
                status: 'IN_PROGRESS',
                department: dept,
                assignees: { connect: deptHeads.map((u) => ({ id: u.id })) },
              },
            });
          }
        } catch (taskErr) {
          console.error('TG dept head task error:', taskErr);
        }

        const deptMsg = `✈️ *Новая заявка на командировку #${trip.id} (${deptLabel})*\n\n` +
          `• *Сотрудник:* ${user.name}\n` +
          `• *Направление:* ${deptLabel}\n` +
          `• *Пункт назначения:* ${trip.destination}\n` +
          `• *Объект / Проект:* ${trip.project?.name || 'Вне проекта'}\n` +
          `• *Транспорт / жилье:* ${logisticsNote}\n` +
          `• *Даты:* с ${formatDate(trip.startDate)} по ${formatDate(trip.endDate)} (${calc.daysCount} дн.)\n\n` +
          `👉 Согласовать командировку как руководитель направления?`;

        const deptKb = {
          inline_keyboard: [[
            { text: `✅ Согласовать (${deptLabel})`, callback_data: `trip_dept_approve_${trip.id}` },
            { text: '❌ Отклонить', callback_data: `trip_dept_reject_${trip.id}` }
          ]]
        };
        for (const dh of deptHeads) {
          if (dh.telegramId) {
            await sendTelegramMessage(dh.telegramId, deptMsg, { parse_mode: 'Markdown', reply_markup: deptKb });
          }
        }

        return {
          replyText: `🎉 *Заявка на командировку #${trip.id} успешно создана!*\n\n` +
            `• *Направление:* ${deptLabel}\n` +
            `• *Город:* ${trip.destination}\n` +
            `• *Даты:* с ${formatDate(trip.startDate)} по ${formatDate(trip.endDate)} (${calc.daysCount} дн.)\n` +
            `• *Транспорт / жилье:* ${logisticsNote}\n\n` +
            `⏳ Заявка направлена руководителю направления (*${deptLabel}*) на согласование.`,
          keyboard: defaultUserKeyboard,
        };
      }

      // Notify Director (ADMIN only)
      const approvers = await prisma.user.findMany({
        where: { role: 'ADMIN', telegramId: { not: null } }
      });

      const notifyMsg = `✈️ *Новая заявка на командировку #${trip.id}*\n\n` +
        `• *Сотрудник:* ${user.name} (${user.role})\n` +
        `• *Направление:* ${deptLabel}\n` +
        `• *Пункт назначения:* ${trip.destination}\n` +
        `• *Объект / Проект:* ${trip.project?.name || 'Вне проекта'}\n` +
        `• *Транспорт / жилье:* ${logisticsNote}\n` +
        `• *Даты:* с ${formatDate(trip.startDate)} по ${formatDate(trip.endDate)} (${calc.daysCount} дн.)\n\n` +
        `👉 Согласовать командировку?`;

      const keyboard = {
        inline_keyboard: [
          [
            { text: '✅ Одобрить', callback_data: `trip_approve_${trip.id}` },
            { text: '❌ Отклонить', callback_data: `trip_reject_${trip.id}` }
          ]
        ]
      };

      for (const approver of approvers) {
        if (approver.telegramId) {
          await sendTelegramMessage(approver.telegramId, notifyMsg, { parse_mode: 'Markdown', reply_markup: keyboard });
        }
      }

      return {
        replyText: `🎉 *Заявка на командировку #${trip.id} успешно создана!*\n\n` +
          `• *Направление:* ${deptLabel}\n` +
          `• *Город:* ${trip.destination}\n` +
          `• *Даты:* с ${formatDate(trip.startDate)} по ${formatDate(trip.endDate)} (${calc.daysCount} дн.)\n` +
          `• *Транспорт / жилье:* ${logisticsNote}\n\n` +
          `⏳ Заявка направлена Директору на согласование.`,
        keyboard: defaultUserKeyboard,
      };
    } catch (e) {
      console.error(e);
    }
  }

  // =========================================================================
  // 1.10-dept Department Head Trip Approvals (trip_dept_approve_ / trip_dept_reject_)
  // =========================================================================
  const tripDeptApproveMatch = cleanText.match(/^trip_dept_approve_(\d+)$/);
  const tripDeptRejectMatch = cleanText.match(/^trip_dept_reject_(\d+)$/);

  if (tripDeptApproveMatch || tripDeptRejectMatch) {
    const tripId = Number((tripDeptApproveMatch || tripDeptRejectMatch)![1]);
    const tripBefore = await prisma.businessTrip.findUnique({ where: { id: tripId } });
    if (!tripBefore) return { replyText: '⚠️ Заявка не найдена.' };

    const isMatchingDeptHead = canApproveTripDepartment(user, tripBefore.department);
    if (!isMatchingDeptHead) {
      return { replyText: '', alertText: '⛔ Согласовывать может только руководитель соответствующего направления или Директор.' };
    }

    if (messageId && chatId) {
      await editTelegramMessageReplyMarkup(chatId, messageId, {
        inline_keyboard: []
      }).catch(() => {});
    }

    const isApprove = Boolean(tripDeptApproveMatch);
    const now = new Date();
    const trip = await prisma.businessTrip.update({
      where: { id: tripId },
      data: {
        status: isApprove ? 'APPROVED_BY_DIRECTOR' : 'REJECTED',
        ...(isApprove ? { deptHeadApprovedAt: now, deptHeadName: user.name, approvedAt: now } : {}),
      },
      include: { employee: true, project: true }
    });
    await prisma.task.updateMany({
      where: { description: { contains: `[TRIP_DEPT_${trip.id}]` } },
      data: { status: 'DONE' },
    }).catch(() => {});

    if (messageId && chatId) {
      const statusText = isApprove ? 'СОГЛАСОВАНА (ПЕРЕДАНА В БУХГАЛТЕРИЮ) ✅' : 'ОТКЛОНЕНА ❌';
      await editTelegramMessageText(
        chatId,
        messageId,
        `✈️ *Командировка #${trip.id} ${statusText}*\n\n` +
        `• *Сотрудник:* ${trip.employee.name}\n` +
        `• *Город:* ${trip.destination}\n` +
        `• *Даты:* с ${formatDate(trip.startDate)} по ${formatDate(trip.endDate)}${formatCompletedStamp(user)}`
      );
    }

    if (isApprove) {
      const accs = await prisma.user.findMany({
        where: { role: { in: ['ACCOUNTANT', 'CHIEF_ACCOUNTANT'] }, telegramId: { not: null } }
      });
      const deptLabel = trip.department === 'KIPIA' ? 'КИПиА' : trip.department === 'ELECTRIC' ? 'Электрика' : 'Общие';
      const accMsg = `✅ *Командировка #${trip.id} согласована руководителем направления (${deptLabel}: ${user.name})*\n\n` +
        `• *Сотрудник:* ${trip.employee.name}\n` +
        `• *Направление:* ${deptLabel}\n` +
        `• *Город:* ${trip.destination}\n` +
        `• *Даты:* с ${formatDate(trip.startDate)} по ${formatDate(trip.endDate)}\n\n` +
        `👉 Бухгалтерии: откройте раздел «Командировки» и нажмите *«⚙️ Принять в работу»* для формирования документов.`;
      for (const a of accs) {
        if (a.telegramId) await sendTelegramMessage(a.telegramId, accMsg, { parse_mode: 'Markdown' });
      }
      if (trip.employee.telegramId) {
        await sendTelegramMessage(
          trip.employee.telegramId,
          `✅ Руководитель направления (${user.name}) согласовал вашу командировку #${trip.id} в г. ${trip.destination}. Заявка передана в бухгалтерию для оформления документов.`,
          {
            parse_mode: 'Markdown',
            reply_markup: {
              inline_keyboard: [[{ text: '🏠 Заявка на проживание (по факту)', callback_data: `trip_accom_start_${trip.id}` }]],
            },
          }
        );
      }
    } else if (trip.employee.telegramId) {
      await sendTelegramMessage(
        trip.employee.telegramId,
        `❌ Ваша заявка на командировку #${trip.id} в г. ${trip.destination} отклонена руководителем направления (${user.name}).`,
        { parse_mode: 'Markdown' }
      );
    }

    return {
      replyText: isApprove ? `✅ Командировка #${trip.id} согласована и передана в бухгалтерию.` : `❌ Командировка #${trip.id} отклонена.`,
      keyboard: defaultUserKeyboard,
    };
  }

  // =========================================================================
  // 1.11 Director Trip Approvals / Rejections (trip_approve_ / trip_reject_)
  // =========================================================================
  const tripApproveMatch = cleanText.match(/^trip_approve_(\d+)$/);
  const tripRejectMatch = cleanText.match(/^trip_reject_(\d+)$/);

  if (tripApproveMatch || tripRejectMatch) {
    if (user.role !== 'ADMIN') {
      return { replyText: '', alertText: '⛔ Согласовывать командировку может только Директор.' };
    }
    if (messageId && chatId) {
      await editTelegramMessageReplyMarkup(chatId, messageId, {
        inline_keyboard: []
      }).catch(() => {});
    }

    const tripId = Number((tripApproveMatch || tripRejectMatch)![1]);
    const isApprove = Boolean(tripApproveMatch);

    const trip = await prisma.businessTrip.update({
      where: { id: tripId },
      data: {
        status: isApprove ? 'APPROVED_BY_DIRECTOR' : 'REJECTED',
        ...(isApprove
          ? {
              approvedAt: new Date(),
              directorApprovedAt: new Date(),
              directorName: formatDirectorSignature(user.name, (user as any).title),
              approvedById: user.id,
              approvedByName: formatDirectorSignature(user.name, (user as any).title),
            }
          : {}),
      },
      include: { employee: true, project: true }
    });
    await notifyOtherDirectorsDecision(user, `Командировка №${trip.id} (${trip.destination})`, isApprove ? 'утверждена' : 'отклонена');

    if (messageId && chatId) {
      const statusText = isApprove ? 'ОДОБРЕНА ✅' : 'ОТКЛОНЕНА ❌';
      await editTelegramMessageText(
        chatId,
        messageId,
        `✈️ *Командировка #${trip.id} ${statusText}*\n\n` +
        `• *Сотрудник:* ${trip.employee.name}\n` +
        `• *Город:* ${trip.destination}\n` +
        `• *Даты:* с ${formatDate(trip.startDate)} по ${formatDate(trip.endDate)}${formatCompletedStamp(user)}`
      );
    }

    // Notify Employee (БЕЗ финансовых сумм!)
    if (trip.employee.telegramId) {
      const empMsg = isApprove
        ? `🎉 *Ваша командировка в г. ${trip.destination} одобрена Директором!*\n\n• Даты: с ${formatDate(trip.startDate)} по ${formatDate(trip.endDate)}\n\n⏳ Передано в бухгалтерию для присвоения номера приказа и оформления документов.`
        : `❌ *Ваша заявка на командировку в г. ${trip.destination} была отклонена Директором.*`;
      await sendTelegramMessage(trip.employee.telegramId, empMsg, {
        parse_mode: 'Markdown',
        ...(isApprove
          ? {
              reply_markup: {
                inline_keyboard: [[{ text: '🏠 Заявка на проживание (по факту)', callback_data: `trip_accom_start_${trip.id}` }]],
              },
            }
          : {}),
      });
    }

    // Notify Accounting if approved
    if (isApprove) {
      const accUsers = await prisma.user.findMany({
        where: { role: { in: ['ACCOUNTANT', 'CHIEF_ACCOUNTANT'] }, telegramId: { not: null } }
      });
      const accMsg = `✅ *Директор одобрил командировку #${trip.id}*\n\n` +
        `• *Сотрудник:* ${trip.employee.name}\n` +
        `• *Город:* ${trip.destination}\n` +
        `• *Даты:* с ${formatDate(trip.startDate)} по ${formatDate(trip.endDate)}\n` +
        `• *Предрасчет суточных:* ${trip.dailyAllowanceTotal.toLocaleString('ru-RU')} ₸\n\n` +
        `👉 Проставьте номер приказа и удостоверения, проверьте суммы и нажмите «Принять в работу» в разделе «Командировки».`;
      for (const acc of accUsers) {
        if (acc.telegramId) await sendTelegramMessage(acc.telegramId, accMsg, { parse_mode: 'Markdown' });
      }
    }

    return {
      replyText: isApprove
        ? `✅ Командировка *#${trip.id}* (${trip.employee.name}, ${trip.destination}) успешно одобрена!`
        : `❌ Командировка *#${trip.id}* отклонена.`,
      keyboard: defaultUserKeyboard,
    };
  }

  // =========================================================================
  // 1.12 Tool Handover Acceptance / Rejection (tool_accept_ / tool_reject_)
  // =========================================================================
  const toolAcceptMatch = cleanText.match(/^tool_accept_(\d+)$/);
  const toolRejectMatch = cleanText.match(/^tool_reject_(\d+)$/);

  if (toolAcceptMatch || toolRejectMatch) {
    const logId = Number((toolAcceptMatch || toolRejectMatch)![1]);
    const isAccept = Boolean(toolAcceptMatch);

    const toolLog = await prisma.toolLog.findUnique({
      where: { id: logId },
      include: { tool: true, employee: true, project: true }
    });

    if (!toolLog) {
      return { replyText: '⚠️ Запись о выдаче инструмента не найдена.' };
    }

    if (isAccept) {
      // 1. Employee confirmed receipt
      await prisma.toolLog.update({
        where: { id: logId },
        data: {
          status: 'IN_USE',
          acceptedAt: new Date()
        }
      });

      await prisma.tool.update({
        where: { id: toolLog.toolId },
        data: { status: 'IN_USE', holderId: toolLog.employeeId }
      });

      if (messageId && chatId) {
        await editTelegramMessageText(
          chatId,
          messageId,
          `✅ *Вы подтвердили прием инструмента!*\n\n` +
          `• Инструмент: *${toolLog.tool.name}* (Инв. № ${toolLog.tool.serialNumber || 'б/н'})\n` +
          `• Проект: ${toolLog.project?.name || 'Основной'}\n` +
          `• Время подтверждения: ${new Date().toLocaleTimeString('ru-RU')}`
        );
      }

      // Notify Warehouse
      const warehouseUsers = await prisma.user.findMany({
        where: { role: { in: ['WAREHOUSE', 'ADMIN'] }, telegramId: { not: null } }
      });
      const whMsg = `👤 *Сотрудник подтвердил получение инструмента!*\n\n` +
        `• Сотрудник: *${toolLog.employee.name}*\n` +
        `• Инструмент: *${toolLog.tool.name}* (Инв. № ${toolLog.tool.serialNumber || 'б/н'})\n` +
        `• Проект: ${toolLog.project?.name || 'Цех/Склад'}\n` +
        `• Статус инструмента: *На руках (IN_USE)*`;

      for (const wh of warehouseUsers) {
        if (wh.telegramId) await sendTelegramMessage(wh.telegramId, whMsg, { parse_mode: 'Markdown' });
      }

      return {
        replyText: `✅ Прием инструмента *${toolLog.tool.name}* зафиксирован. Не забывайте о технике безопасности!`,
        keyboard: defaultUserKeyboard,
      };
    } else {
      // 2. Employee rejected receipt
      await prisma.toolLog.update({
        where: { id: logId },
        data: {
          status: 'REJECTED',
          actualReturnDate: new Date(),
          condition: 'Отклонено сотрудником в Telegram'
        }
      });

      await prisma.tool.update({
        where: { id: toolLog.toolId },
        data: { status: 'AVAILABLE', holderId: null }
      });

      if (messageId && chatId) {
        await editTelegramMessageText(
          chatId,
          messageId,
          `❌ *Вы отклонили получение инструмента:*\n\n` +
          `• Инструмент: *${toolLog.tool.name}*\n` +
          `Запись аннулирована, инструмент возвращен в статус «На складе».`
        );
      }

      // Notify Warehouse
      const warehouseUsers = await prisma.user.findMany({
        where: { role: { in: ['WAREHOUSE', 'ADMIN'] }, telegramId: { not: null } }
      });
      const whMsg = `⚠️ *Внимание! Отклонение выдачи инструмента*\n\n` +
        `• Сотрудник: *${toolLog.employee.name}* нажал *«Не брал»*\n` +
        `• Инструмент: *${toolLog.tool.name}* (Инв. № ${toolLog.tool.serialNumber || 'б/н'})\n` +
        `• Инструмент автоматически возвращен в статус *На складе (AVAILABLE)*. Проверьте журнал!`;

      for (const wh of warehouseUsers) {
        if (wh.telegramId) await sendTelegramMessage(wh.telegramId, whMsg, { parse_mode: 'Markdown' });
      }

      return {
        replyText: `❌ Вы отклонили получение инструмента *${toolLog.tool.name}*. Кладовщик уведомлен.`,
        keyboard: defaultUserKeyboard,
      };
    }
  }

  // =========================================================================
  // 1.13 Procurement & Logistics Callbacks (pur_approve_need_, pur_reject_, pur_intransit_, pur_delivered_, attach_invoice_, attach_poa_, pur_renegotiate_)
  // =========================================================================
  const purTakeMatch = cleanText.match(/^pur_take_(\d+)$/);
  const purDeptApproveMatch = cleanText.match(/^pur_dept_approve_(\d+)$/);
  const purDeptRejectMatch = cleanText.match(/^pur_dept_reject_(\d+)$/);
  const purApproveNeedMatch = cleanText.match(/^pur_approve_need_(\d+)$/);
  const purRejectMatch = cleanText.match(/^pur_reject_(\d+)$/);
  const purApproveInvMatch = cleanText.match(/^pur_approve_inv_(\d+)$/);
  const purPayInvMatch = cleanText.match(/^pur_pay_inv_(\d+)$/);
  const purInTransitMatch = cleanText.match(/^pur_intransit_(\d+)$/);
  const purDeliveredMatch = cleanText.match(/^pur_delivered_(\d+)$/);
  const purPartialDeliverMatch = cleanText.match(/^pur_partial_(\d+)$/);
  const purViewInvMatch = cleanText.match(/^pur_view_inv_(\d+)$/);
  const attachInvoiceMatch = cleanText.match(/^attach_invoice_(\d+)$/);
  const purRenegotiateMatch = cleanText.match(/^pur_renegotiate_(\d+)$/);
  const attachPoaMatch = cleanText.match(/^attach_poa_(\d+)$/);
  const purActMatch = cleanText.match(/^pur_act_(\d+)$/);
  const purActEdoMatch = cleanText.match(/^pur_act_edo_(\d+)$/);

  if (
    purTakeMatch ||
    purDeptApproveMatch ||
    purDeptRejectMatch ||
    purApproveNeedMatch || 
    purRejectMatch || 
    purApproveInvMatch || 
    purPayInvMatch || 
    purInTransitMatch || 
    purDeliveredMatch ||
    purPartialDeliverMatch ||
    purViewInvMatch ||
    attachInvoiceMatch ||
    purRenegotiateMatch ||
    attachPoaMatch ||
    purActMatch ||
    purActEdoMatch
  ) {
    // Защита от дублей: сразу убираем все inline-кнопки при нажатии
    if (
      messageId &&
      chatId &&
      (purTakeMatch ||
        purApproveNeedMatch ||
        purRejectMatch ||
        purApproveInvMatch ||
        purPayInvMatch ||
        purInTransitMatch ||
        purDeliveredMatch ||
        purPartialDeliverMatch ||
        purRenegotiateMatch)
    ) {
      await editTelegramMessageReplyMarkup(chatId, messageId, {
        inline_keyboard: []
      }).catch(() => {});
    }
    // 0-take. SUPPLY TAKES NEW PURCHASE INTO WORK (pur_take_)
    if (purTakeMatch) {
      const purId = Number(purTakeMatch[1]);
      const updated = await prisma.purchaseRequest.update({
        where: { id: purId },
        data: { status: 'IN_SUPPLY', supplyUserId: user.id, inWorkAt: new Date() },
        include: { project: true },
      });
      await createOrUpdateSupplyTask(updated.id);
      if (messageId && chatId) {
        await editTelegramMessageText(
          chatId,
          messageId,
          `⚙️ *Заявка #${updated.id} взята в работу снабжением*\n\n• Проект: ${updated.project?.name || 'Не указан'}\n• Позиция: ${updated.title}${formatCompletedStamp(user)}`
        );
      }
      return {
        replyText: `⚙️ Заявка *#${updated.id}* переведена в работу снабжения (\`IN_SUPPLY\`).`,
        keyboard: getMenuKeyboard(user.role),
      };
    }

    // 0. DEPARTMENT HEAD PURCHASE APPROVAL (KIPIA / ELECTRIC)
    if (purDeptApproveMatch || purDeptRejectMatch) {
      const purId = Number((purDeptApproveMatch || purDeptRejectMatch)![1]);
      const purBefore = await prisma.purchaseRequest.findUnique({ where: { id: purId } });
      if (!purBefore) return { replyText: '⚠️ Заявка не найдена.' };
      if (!canApproveTripDepartment(user, purBefore.department)) {
        return { replyText: '', alertText: '⛔ Согласовать может только руководитель направления или Директор.' };
      }

      if (messageId && chatId) {
        await editTelegramMessageReplyMarkup(chatId, messageId, {
          inline_keyboard: []
        }).catch(() => {});
      }

      const isApprove = Boolean(purDeptApproveMatch);
      const nextStatus = !isApprove
        ? 'REJECTED'
        : purBefore.isReimbursement
          ? 'PENDING_PAYMENT_APPROVAL'
          : 'IN_SUPPLY';

      const pur = await prisma.purchaseRequest.update({
        where: { id: purId },
        data: {
          status: nextStatus,
          ...(isApprove ? { deptHeadApprovedAt: new Date(), deptHeadName: user.name } : {}),
          ...(nextStatus === 'IN_SUPPLY' && !purBefore.inWorkAt ? { inWorkAt: new Date() } : {}),
        },
        include: { project: true, requester: true },
      });
      await prisma.task.updateMany({
        where: { description: { contains: `[PUR_DEPT_${pur.id}]` } },
        data: { status: 'DONE' },
      }).catch(() => {});

      if (messageId && chatId) {
        await editTelegramMessageText(
          chatId,
          messageId,
          `🛒 *Заявка #${pur.id} ${isApprove ? 'СОГЛАСОВАНА ✅' : 'ОТКЛОНЕНА ❌'}*\n\n` +
          `• *Проект:* ${pur.project?.name || 'Не указан'}\n` +
          `• *Позиция:* ${pur.title}${formatCompletedStamp(user)}`
        );
      }

      if (nextStatus === 'IN_SUPPLY') {
        await createOrUpdateSupplyTask(pur.id);
        const supplyUsers = await prisma.user.findMany({ where: { role: 'SUPPLY', telegramId: { not: null } } });
        for (const s of supplyUsers) {
          if (s.telegramId) {
            await sendTelegramMessage(
              s.telegramId,
              `📦 *Заявка #${pur.id} согласована руководителем (${user.name}) и передана в снабжение*\n\n• *Проект:* ${pur.project?.name}\n• *Потребность:* ${pur.title}`,
              { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [[{ text: '📎 Прикрепить счет поставщика', callback_data: `attach_invoice_${pur.id}` }]] } }
            );
          }
        }
      } else if (nextStatus === 'PENDING_PAYMENT_APPROVAL') {
        const directors = await prisma.user.findMany({ where: { role: 'ADMIN', telegramId: { not: null } } });
        for (const d of directors) {
          if (d.telegramId) {
            await sendTelegramMessage(
              d.telegramId,
              `💳 *Возмещение по чеку #${pur.id} согласовано (${user.name})*\n\n• *Проект:* ${pur.project?.name}\n• *Куплено:* ${pur.title}\n• *Сумма:* ${pur.amount.toLocaleString('ru-RU')} ₸` + (pur.receiptFileUrl ? `\n📎 [Открыть чек](${pur.receiptFileUrl})` : ''),
              { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [[{ text: '💳 Утвердить возмещение', callback_data: `pur_approve_inv_${pur.id}` }, { text: '❌ Отклонить', callback_data: `pur_reject_${pur.id}` }]] } }
            );
          }
        }
      }

      if (pur.requester?.telegramId) {
        await sendTelegramMessage(
          pur.requester.telegramId,
          isApprove
            ? `✅ Руководитель направления (${user.name}) согласовал вашу заявку #${pur.id} (${pur.title}).`
            : `❌ Руководитель направления (${user.name}) отклонил вашу заявку #${pur.id} (${pur.title}).`
        );
      }

      return {
        replyText: isApprove ? `✅ Заявка #${pur.id} согласована!` : `❌ Заявка #${pur.id} отклонена.`,
        keyboard: defaultUserKeyboard,
      };
    }

    // 0.1 ATTACH INVOICE (Supply starts invoice upload dialog)
    if (attachInvoiceMatch) {
      const purId = Number(attachInvoiceMatch[1]);
      const pur = await prisma.purchaseRequest.findUnique({
        where: { id: purId },
        include: { project: true }
      });
      if (!pur) return { replyText: '⚠️ Заявка не найдена.' };

      await prisma.auditLog.deleteMany({
        where: { userId: user.id, action: { in: ['SUPPLY_WIZ_AMOUNT', 'SUPPLY_WIZ_FILE', 'ACC_WIZ_POA_INFO', 'ACC_WIZ_POA_FILE'] } }
      }).catch(() => {});

      await prisma.auditLog.create({
        data: {
          userId: user.id,
          action: 'SUPPLY_WIZ_AMOUNT',
          details: JSON.stringify({ purchaseId: pur.id, purchaseTitle: pur.title, projectName: pur.project.name })
        }
      });

      return {
        replyText: `📝 *Внесение счета поставщика по заявке #${pur.id}*\n\n` +
          `• *Проект:* ${pur.project.name}\n` +
          `• *ТМЦ:* ${pur.title}\n\n` +
          `👉 *Шаг 1 из 2:* Введите итоговую сумму по выставленному счету в тенге (числом, например: \`185000\`):\n\n` +
          `_(Для отмены отправьте /cancel)_`
      };
    }

    // 0.2 DIRECTOR RENEGOTIATE (Returns invoice to Supply)
    if (purRenegotiateMatch) {
      if (!['ADMIN', 'MANAGER'].includes(user.role)) {
        return { replyText: '⚠️ У вас нет прав для возврата заявок.' };
      }
      const purId = Number(purRenegotiateMatch[1]);
      const pur = await prisma.purchaseRequest.update({
        where: { id: purId },
        data: { status: 'IN_PROCUREMENT' },
        include: { project: true, requester: true, supplyUser: true }
      });

      // Обновляем задачу снабжения в проекте
      await createOrUpdateSupplyTask(pur.id);

      if (messageId && chatId) {
        await editTelegramMessageText(
          chatId,
          messageId,
          `🔄 *Счет по заявке #${pur.id} возвращен на пересогласование*\n\n` +
          `• Проект: ${pur.project.name}\n` +
          `• ТМЦ: ${pur.title}\n` +
          `• Сумма: ${pur.amount.toLocaleString('ru-RU')} ₸`
        );
      }

      // Notify Supply
      const supplyRecipients = [
        pur.supplyUser?.telegramId,
        ...(await prisma.user.findMany({ where: { role: 'SUPPLY', telegramId: { not: null } } })).map(u => u.telegramId)
      ].filter((v, i, a) => v && a.indexOf(v) === i);

      const reMsg = `🔄 *Счет по заявке #${pur.id} возвращен Директором на пересогласование!*\n\n` +
        `*Проект:* ${pur.project.name}\n` +
        `*ТМЦ:* ${pur.title}\n` +
        `*Предыдущая сумма:* ${pur.amount.toLocaleString('ru-RU')} ₸\n\n` +
        `👉 Запросите лучшие условия / скидку у поставщика и прикрепите новый счет:`;

      const reKeyboard = {
        inline_keyboard: [
          [{ text: '📎 Прикрепить новый счет', callback_data: `attach_invoice_${pur.id}` }]
        ]
      };

      for (const sTgId of supplyRecipients) {
        if (sTgId) await sendTelegramMessage(sTgId, reMsg, { parse_mode: 'Markdown', reply_markup: reKeyboard });
      }

      return {
        replyText: `🔄 Счет по заявке *#${pur.id}* возвращен в снабжение на пересогласование цены.`,
        keyboard: defaultUserKeyboard,
      };
    }

    // 0.3 ATTACH POA (Accountant starts POA upload dialog)
    if (attachPoaMatch) {
      const purId = Number(attachPoaMatch[1]);
      const pur = await prisma.purchaseRequest.findUnique({
        where: { id: purId },
        include: { project: true }
      });
      if (!pur) return { replyText: '', alertText: '⚠️ Заявка не найдена.' };
      if (!['ACCOUNTANT', 'CHIEF_ACCOUNTANT'].includes(user.role) || user.id === pur.requesterId) {
        return {
          replyText: '',
          alertText: '⛔ Оформлять доверенность может только бухгалтер, но не инициатор заявки',
        };
      }
      if (pur.isService) {
        return { replyText: '', alertText: '⚠️ Для услуги доверенность Д-1 не оформляется.' };
      }

      await prisma.auditLog.deleteMany({
        where: { userId: user.id, action: { in: ['SUPPLY_WIZ_AMOUNT', 'SUPPLY_WIZ_FILE', 'ACC_WIZ_POA_INFO', 'ACC_WIZ_POA_FILE'] } }
      }).catch(() => {});

      await prisma.auditLog.create({
        data: {
          userId: user.id,
          action: 'ACC_WIZ_POA_INFO',
          details: JSON.stringify({ purchaseId: pur.id, purchaseTitle: pur.title, projectName: pur.project.name })
        }
      });

      return {
        replyText: `📜 *Оформление доверенности формы Д-1 по заявке #${pur.id}*\n\n` +
          `• *Проект:* ${pur.project.name}\n` +
          `• *ТМЦ:* ${pur.title}\n\n` +
          `👉 *Шаг 1 из 2:* Введите номер и дату доверенности, а также ФИО сотрудника (кому выдана).\n\n` +
          `_Пример:_ \`№ 14 от 02.11.2026, Иванов А.С.\` или \`14, 02.11.2026\`:\n\n` +
          `_(Для отмены отправьте /cancel)_`
      };
    }

    // 1. APPROVE NEED (Director / Admin)
    if (purApproveNeedMatch) {
      if (!['ADMIN', 'MANAGER'].includes(user.role)) {
        return { replyText: '⚠️ У вас нет прав для согласования потребности.' };
      }
      const purId = Number(purApproveNeedMatch[1]);
      const pur = await prisma.purchaseRequest.update({
        where: { id: purId },
        data: { status: 'IN_PROCUREMENT', inWorkAt: new Date() },
        include: { project: true, requester: true }
      });

      // Автоматически создаем производственную задачу снабженцу в проекте
      await createOrUpdateSupplyTask(pur.id);

      if (messageId && chatId) {
        await editTelegramMessageText(
          chatId,
          messageId,
          `✅ *Заявка #${pur.id} ОДОБРЕНА в снабжение*\n\n` +
          `• Проект: ${pur.project.name}\n` +
          `• ТМЦ: ${pur.title}\n` +
          `• Заявитель: ${pur.requester?.name}`
        );
      }

      const supplyUsers = await prisma.user.findMany({
        where: { role: 'SUPPLY', telegramId: { not: null } }
      });
      const sMsg = `📦 *Заявка #${pur.id} разрешена Директором в снабжение!*\n\n` +
        `*Проект:* ${pur.project.name}\n` +
        `*Потребность:* ${pur.title}\n` +
        `*Заявитель:* ${pur.requester?.name}\n\n` +
        `👉 Запросите счет у поставщика и прикрепите его:`;
      const sKeyboard = {
        inline_keyboard: [
          [{ text: '📎 Прикрепить счет поставщика', callback_data: `attach_invoice_${pur.id}` }]
        ]
      };
      for (const sUser of supplyUsers) {
        if (sUser.telegramId) await sendTelegramMessage(sUser.telegramId, sMsg, { parse_mode: 'Markdown', reply_markup: sKeyboard });
      }

      return {
        replyText: `✅ Заявка *#${pur.id}* одобрена и передана в отдел снабжения!`,
        keyboard: defaultUserKeyboard,
      };
    }

    // 2. REJECT (Director / Admin)
    if (purRejectMatch) {
      if (!['ADMIN', 'MANAGER'].includes(user.role)) {
        return { replyText: '⚠️ У вас нет прав для отклонения заявок.' };
      }
      const purId = Number(purRejectMatch[1]);
      const pur = await prisma.purchaseRequest.update({
        where: { id: purId },
        data: { status: 'REJECTED' },
        include: { project: true, requester: true }
      });

      // Отменяем/удаляем связанную задачу снабжения
      await cancelSupplyTask(pur.id);
      await notifyOtherDirectorsDecision(user, `Закупка №${pur.id} (${pur.title})`, 'отклонена');

      if (messageId && chatId) {
        await editTelegramMessageText(
          chatId,
          messageId,
          `❌ *Заявка #${pur.id} ОТКЛОНЕНА*\n\n• ТМЦ: ${pur.title}\n• Проект: ${pur.project.name}${formatCompletedStamp(user)}`
        );
      }

      if (pur.requester?.telegramId) {
        await sendTelegramMessage(pur.requester.telegramId, `❌ Ваша заявка *#${pur.id}* (${pur.title}) по проекту *${pur.project.name}* была отклонена руководством.`);
      }

      return { replyText: `❌ Заявка *#${pur.id}* отклонена.`, keyboard: defaultUserKeyboard };
    }

    // 3. APPROVE INVOICE (with PIN check for >= 500k KZT!)
    if (purApproveInvMatch) {
      if (!['ADMIN', 'MANAGER'].includes(user.role)) {
        return { replyText: '⚠️ У вас нет прав для утверждения счетов к оплате.' };
      }
      const purId = Number(purApproveInvMatch[1]);
      const pur = await prisma.purchaseRequest.findUnique({
        where: { id: purId },
        include: { project: true }
      });
      if (!pur) return { replyText: '⚠️ Заявка не найдена.' };

      if (pur.amount >= 500000) {
        if (!user.pinCode) {
          return {
            replyText: `⚠️ *Сумма счета ${pur.amount.toLocaleString('ru-RU')} ₸ превышает 500 000 ₸!*\n\n` +
              `Для подтверждения требуется личный ПИН-код, но он еще не установлен в вашем профиле.`
          };
        }

        await prisma.auditLog.create({
          data: {
            userId: user.id,
            action: 'PENDING_PIN_APPROVAL',
            details: String(pur.id)
          }
        });

        return {
          replyText: `🔒 *Подтверждение крупного платежа: ${pur.amount.toLocaleString('ru-RU')} ₸*\n\n` +
            `*Поставщик:* ${pur.supplierName || 'Поставщик'}\n` +
            `*Проект:* ${pur.project.name}\n` +
            `*ТМЦ:* ${pur.title}\n\n` +
            `👉 Введите ваш персональный 4-значный ПИН-код для подтверждения оплаты:`
        };
      }

      await prisma.purchaseRequest.update({
        where: { id: purId },
        data: {
          status: 'APPROVED_FOR_PAYMENT',
          approvedAt: new Date(),
          approvedById: user.id,
          approvedByName: formatDirectorSignature(user.name, (user as any).title),
        }
      });
      await generateAndSaveStampedInvoice(purId, 'main').catch(() => null);
      await notifyOtherDirectorsDecision(user, `Закупка №${pur.id} (${pur.title})`, 'утверждена');

      // Создаем персональную задачу на оплату для Главного бухгалтера
      await createOrUpdatePaymentTask(purId);

      if (messageId && chatId) {
        await editTelegramMessageText(
          chatId,
          messageId,
          `💳 *Счет по заявке #${pur.id} согласован к оплате!*\n\n` +
          `• Поставщик: ${pur.supplierName || 'Поставщик'}\n` +
          `• Сумма: ${pur.amount.toLocaleString('ru-RU')} ₸${formatCompletedStamp(user)}`
        );
      }

      const chiefAccountants = await prisma.user.findMany({
        where: {
          OR: [
            { role: 'CHIEF_ACCOUNTANT' },
            { role: 'ACCOUNTANT', title: { contains: 'главн', mode: 'insensitive' } },
          ],
          telegramId: { not: null }
        }
      });
      const targetAccountants = chiefAccountants.length > 0 || pur.isConfidential
        ? chiefAccountants 
        : await prisma.user.findMany({ where: { role: 'ACCOUNTANT', telegramId: { not: null } } });

      const accMsg = `💳 *Счет утвержден к оплате!*\n\n` +
        `*Проект:* ${pur.project?.name || 'Без проекта'}\n` +
        `*ТМЦ:* ${pur.title}\n` +
        `*Поставщик:* ${pur.supplierName || 'Не указан'}\n` +
        `*Сумма:* ${pur.amount.toLocaleString('ru-RU')} ₸\n` +
        `${formatPoaBadgeLine(pur)}\n\n` +
        (pur.invoiceFileUrl ? `📎 [Скачать счет](${pur.invoiceFileUrl})\n\n` : '') +
        `👉 Произведите оплату в клиент-банке:`;
      const accKeyboard = {
        inline_keyboard: [
          [{ text: '💳 Подтвердить оплату', callback_data: `pur_pay_inv_${pur.id}` }]
        ]
      };
      for (const acc of targetAccountants) {
        if (acc.telegramId) await sendTelegramMessage(acc.telegramId, accMsg, { parse_mode: 'Markdown', reply_markup: accKeyboard });
      }

      return {
        replyText: `✅ Счет по заявке *#${pur.id}* на сумму *${pur.amount.toLocaleString('ru-RU')} ₸* успешно утвержден и передан в бухгалтерию!`,
        keyboard: defaultUserKeyboard,
      };
    }

    // 4. PAY INVOICE (Chief Accountant)
    if (purPayInvMatch) {
      if (!isChiefAccountantUser(user)) {
        return { replyText: '⚠️ У вас нет полномочий Главного бухгалтера для подтверждения оплаты счетов. Право проведения платежей закреплено за Главным бухгалтером и Директором.' };
      }
      const purId = Number(purPayInvMatch[1]);
      const purBefore = await prisma.purchaseRequest.findUnique({ where: { id: purId } });
      if (!purBefore) return { replyText: '⚠️ Заявка не найдена.' };

      const nextStatus = purBefore.isConfidential
        ? 'COMPLETED'
        : purBefore.isReimbursement
          ? 'COMPLETED'
          : purBefore.isService
            ? 'AWAITING_ACT'
            : purBefore.readinessType === 'IN_PRODUCTION'
              ? 'IN_PRODUCTION'
              : purBefore.readinessType === 'ON_ORDER'
                ? 'ON_ORDER'
                : 'IN_TRANSIT';

      const pur = await prisma.purchaseRequest.update({
        where: { id: purId },
        data: {
          status: nextStatus,
          paidAt: new Date(),
          ...(nextStatus === 'COMPLETED' ? { deliveredAt: new Date() } : {}),
          ...(nextStatus === 'IN_TRANSIT' ? { inTransitAt: new Date() } : {}),
        },
        include: { project: true, requester: true, supplyUser: true, items: true }
      });

      // Завершаем персональную задачу на оплату счета (DONE)
      await completePaymentTask(pur.id);
      if (pur.invoiceFileUrl) {
        await generateAndSaveStampedInvoice(pur.id, 'main').catch(() => null);
      }

      if (pur.isConfidential && nextStatus === 'COMPLETED') {
        if (messageId && chatId) {
          await editTelegramMessageText(
            chatId,
            messageId,
            `🔒 *Оплата по категории «Работы» #${pur.id} ПРОВЕДЕНА*\n\n• Исполнитель: ${pur.supplierName || 'Не указан'}\n• Сумма: ${pur.amount.toLocaleString('ru-RU')} ₸${formatCompletedStamp(user)}`
          );
        }
        if (pur.requester?.telegramId && canAccessConfidentialWorks(pur.requester)) {
          await sendTelegramMessage(
            pur.requester.telegramId,
            `🔒 *Оплата по категории «Работы» №${pur.id} проведена!*\n\n• *Проект:* ${pur.project?.name || 'Без проекта'}\n• *Работы:* ${pur.title}\n• *Сумма:* ${pur.amount.toLocaleString('ru-RU')} ₸`,
            { parse_mode: 'Markdown' }
          );
        }
        return {
          replyText: `✅ Конфиденциальная оплата (Работы) по заявке *#${pur.id}* отмечена как проведённая.`,
          keyboard: defaultUserKeyboard,
        };
      }

      if (pur.isReimbursement && nextStatus === 'COMPLETED') {
        if (messageId && chatId) {
          await editTelegramMessageText(
            chatId,
            messageId,
            `✅ *Возмещение по заявке #${pur.id} ПЕРЕЧИСЛЕНО*\n\n• Сотрудник: ${pur.requester?.name || 'Сотрудник'}\n• Сумма: ${pur.amount.toLocaleString('ru-RU')} ₸${formatCompletedStamp(user)}`
          );
        }
        if (pur.requester?.telegramId) {
          await sendTelegramMessage(
            pur.requester.telegramId,
            `✅ *Возмещение по заявке №${pur.id} перечислено на ваш счет!*\n\n• *Проект:* ${pur.project?.name || 'Без проекта'}\n• *Позиция:* ${pur.title}\n• *Сумма:* ${pur.amount.toLocaleString('ru-RU')} ₸`,
            { parse_mode: 'Markdown' }
          );
        }
        return {
          replyText: `✅ Возмещение по заявке *#${pur.id}* отмечено как перечисленное сотруднику.`,
          keyboard: defaultUserKeyboard,
        };
      }

      const statusBadgeText = nextStatus === 'AWAITING_ACT'
        ? '⏳ Оплачено / Ожидает АВР'
        : nextStatus === 'IN_PRODUCTION'
          ? '🏭 Изготовление'
          : nextStatus === 'ON_ORDER'
            ? '⚙️ В работе (под заказ)'
            : '🚚 В пути (товар в наличии)';

      if (messageId && chatId) {
        await editTelegramMessageText(
          chatId,
          messageId,
          `✅ *Счет по заявке #${pur.id} ОПЛАЧЕН*\n\n` +
          `• Поставщик: ${pur.supplierName || 'Поставщик'}\n` +
          `• Сумма: ${pur.amount.toLocaleString('ru-RU')} ₸\n` +
          `• Статус: ${statusBadgeText}${formatCompletedStamp(user)}`
        );
      }

      if (nextStatus === 'AWAITING_ACT') {
        if (pur.requester?.telegramId) {
          const svcMsg =
            `✅ *Ваша заявка на услугу №${pur.id} оплачена.*\n\n` +
            `*Проект:* ${pur.project?.name || 'Без проекта'}\n` +
            `*Услуга:* ${pur.title}\n` +
            `*Сумма:* ${pur.amount.toLocaleString('ru-RU')} ₸\n\n` +
            `После выполнения работ прикрепите АВР и нажмите «Принять услугу»:`;
          await sendTelegramMessage(pur.requester.telegramId, svcMsg, {
            parse_mode: 'Markdown',
            reply_markup: {
              inline_keyboard: [[{ text: '📄 Принять услугу (Прикрепить АВР)', callback_data: `pur_act_${pur.id}` }]],
            },
          });
        }
        if (pur.supplyUser?.telegramId && pur.supplyUser.telegramId !== pur.requester?.telegramId) {
          await sendTelegramMessage(
            pur.supplyUser.telegramId,
            `✅ *Услуга #${pur.id} оплачена.*\n\nОжидается подписание АВР заявителем (${pur.requester?.name || 'сотрудником'}).`,
            { parse_mode: 'Markdown' }
          );
        }
        return {
          replyText: `✅ Услуга по заявке *#${pur.id}* оплачена (статус *«Оплачено / Ожидает АВР»*). Заявителю отправлено уведомление о прикреплении АВР.`,
          keyboard: defaultUserKeyboard,
        };
      }

      const notifyRecipients = [pur.requester?.telegramId, pur.supplyUser?.telegramId].filter(Boolean);
      const paidMsg = `✅ *Счет оплачен*\n\n` +
        `*Проект:* ${pur.project?.name || 'Без проекта'}\n` +
        `*ТМЦ / Услуга:* ${pur.title}\n` +
        `*Поставщик:* ${pur.supplierName || 'Поставщик'}\n` +
        `*Сумма:* ${pur.amount.toLocaleString('ru-RU')} ₸\n` +
        `*Статус:* ${statusBadgeText}\n` +
        (pur.isService ? '' : `${formatPoaBadgeLine(pur)}\n`);

      for (const tgId of notifyRecipients) {
        if (tgId) await sendTelegramMessage(tgId, paidMsg, { parse_mode: 'Markdown' });
      }

      if (nextStatus === 'IN_TRANSIT') {
        if (!pur.isService) {
          await createOrUpdateWarehouseTask(pur.id);
        }
        const warehouseUsers = await prisma.user.findMany({
          where: { role: 'WAREHOUSE', telegramId: { not: null } }
        });
        const poaAssignee = pur.poaEmployeeId
          ? await prisma.user.findUnique({ where: { id: pur.poaEmployeeId } })
          : null;
        const recipientIds = new Set<string>();
        for (const wh of warehouseUsers) {
          if (wh.telegramId) recipientIds.add(wh.telegramId);
        }
        if (poaAssignee?.telegramId) recipientIds.add(poaAssignee.telegramId);

        const itemsCount = (pur as any).items?.length || 0;
        const deliveryDateStr = pur.expectedDeliveryDate
          ? formatDate(pur.expectedDeliveryDate)
          : pur.plannedDeliveryDate
            ? formatDate(pur.plannedDeliveryDate)
            : 'уточняется';
        const whMsg = `🚚 *Груз в пути по заявке №${pur.id} (Проект: ${pur.project?.name || 'Складской запас'})*\n\n` +
          `• *ТМЦ:* ${pur.title}\n` +
          `• *Позиций:* ${itemsCount}\n` +
          `• *Поставщик:* ${pur.supplierName || 'Поставщик'}\n` +
          `• *Ожидаемая дата:* ${deliveryDateStr}\n\n` +
          `👉 Кладовщику: сверьте счет и примите товар на склад:`;
        const whKb = {
          inline_keyboard: [
            [
              ...(pur.invoiceFileUrl ? [{ text: '📄 Счет', callback_data: `pur_view_inv_${pur.id}` }] : []),
              { text: '📥 Принять на склад', callback_data: `pur_delivered_${pur.id}` }
            ],
            [{ text: '📦 Принято частично', callback_data: `pur_partial_${pur.id}` }]
          ]
        };
        for (const tgId of recipientIds) {
          await sendTelegramMessage(tgId, whMsg, { parse_mode: 'Markdown', reply_markup: whKb });
        }
      } else {
        // IN_PRODUCTION or ON_ORDER -> отправить кнопку «В пути» снабжению/руководителю
        const transitTargetRoles = pur.isDirectByManager ? ['MANAGER', 'ADMIN'] : ['SUPPLY', 'ADMIN'];
        const transitUsers = await prisma.user.findMany({
          where: { role: { in: transitTargetRoles }, telegramId: { not: null } }
        });
        const transitMsg = `🚚 *Заявка #${pur.id} оплачена (${statusBadgeText})!*\n\n` +
          `*Проект:* ${pur.project?.name || 'Без проекта'}\n` +
          `*ТМЦ:* ${pur.title}\n\n` +
          `👉 Когда поставщик отгрузит товар, нажмите кнопку и укажите дату доставки:`;
        const transitKb = {
          inline_keyboard: [[{ text: '🚚 В пути', callback_data: `pur_intransit_${pur.id}` }]]
        };
        for (const tu of transitUsers) {
          if (tu.telegramId) await sendTelegramMessage(tu.telegramId, transitMsg, { parse_mode: 'Markdown', reply_markup: transitKb });
        }
      }

      // Уведомляем бухгалтерию о необходимости Д-1 (исключая инициатора заявки!)
      const accountants = await prisma.user.findMany({
        where: {
          role: { in: ['ACCOUNTANT', 'CHIEF_ACCOUNTANT'] },
          telegramId: { not: null },
          ...(pur.requesterId ? { id: { not: pur.requesterId } } : {}),
        }
      });
      for (const acc of accountants) {
        if (acc.telegramId && acc.id !== user.id) {
          await sendTelegramMessage(
            acc.telegramId,
            `📜 *Требуется доверенность Д-1 по оплаченной заявке #${pur.id}*\n\n` +
              `*Проект:* ${pur.project?.name || 'Без проекта'}\n` +
              `*ТМЦ:* ${pur.title}\n` +
              `${formatPoaBadgeLine(pur)}`,
            {
              parse_mode: 'Markdown',
              reply_markup: { inline_keyboard: [[{ text: '📜 Прикрепить доверенность', callback_data: `attach_poa_${pur.id}` }]] },
            }
          );
        }
      }

      const canSelfAttachPoa = ['ACCOUNTANT', 'CHIEF_ACCOUNTANT'].includes(user.role) && user.id !== pur.requesterId;
      return {
        replyText: `✅ Оплата счета по заявке *#${pur.id}* подтверждена! (${statusBadgeText})\n${formatPoaBadgeLine(pur)}` +
          (canSelfAttachPoa ? `\n\nПри необходимости прикрепите доверенность Д-1:` : `\n\n⏳ Уведомление об оформлении Д-1 отправлено бухгалтерам.`),
        keyboard: canSelfAttachPoa
          ? { inline_keyboard: [[{ text: '📜 Прикрепить доверенность', callback_data: `attach_poa_${pur.id}` }]] }
          : defaultUserKeyboard,
      };
    }

    // 4.5 IN_TRANSIT (Запрос даты доставки -> перевод в статус В пути)
    if (purInTransitMatch) {
      const purId = Number(purInTransitMatch[1]);
      const pur = await prisma.purchaseRequest.findUnique({
        where: { id: purId },
        include: { project: true }
      });
      if (!pur) return { replyText: '⚠️ Заявка не найдена.' };

      if (pur.isDirectByManager && !['MANAGER', 'ADMIN'].includes(user.role)) {
        return { replyText: '⚠️ Для прямой заявки Руководителя кнопку «В пути» нажимает Руководитель или Директор.' };
      }
      if (!pur.isDirectByManager && !['SUPPLY', 'ADMIN'].includes(user.role)) {
        return { replyText: '⚠️ Кнопку «В пути» нажимает Снабженец или Директор.' };
      }

      await prisma.auditLog.deleteMany({
        where: { userId: user.id, action: 'IN_TRANSIT_WIZ_DATE' }
      }).catch(() => {});

      await prisma.auditLog.create({
        data: {
          userId: user.id,
          action: 'IN_TRANSIT_WIZ_DATE',
          details: JSON.stringify({ purchaseId: pur.id })
        }
      });

      return {
        replyText: `🚚 *Отправка в пути по заявке #${pur.id}*\n\n` +
          `• *Проект:* ${pur.project?.name || 'Без проекта'}\n` +
          `• *ТМЦ:* ${pur.title}\n\n` +
          `👉 Введите *предполагаемую дату доставки на склад* в формате \`ДД.ММ.ГГГГ\` (например: \`02.12.2026\`):`
      };
    }

    // 4.6 SERVICE AVR ACCEPTANCE (pur_act_ / pur_act_edo_)
    if (purActMatch) {
      const purId = Number(purActMatch[1]);
      const pur = await prisma.purchaseRequest.findUnique({
        where: { id: purId },
        include: { project: true },
      });
      if (!pur) return { replyText: '⚠️ Заявка не найдена.' };
      if (pur.requesterId !== user.id && user.role !== 'ADMIN') {
        return {
          replyText: '⛔ Приемку услуги по АВР может подтвердить только автор заявки или Директор.',
          keyboard: defaultUserKeyboard,
        };
      }

      await prisma.auditLog.deleteMany({
        where: { userId: user.id, action: 'SERVICE_ACT_FILE' },
      }).catch(() => {});

      await prisma.auditLog.create({
        data: {
          userId: user.id,
          action: 'SERVICE_ACT_FILE',
          details: JSON.stringify({ purchaseId: pur.id }),
        },
      });

      return {
        replyText:
          `📄 *Приемка услуги по АВР (Заявка #${pur.id})*\n\n` +
          `• *Проект:* ${pur.project?.name || 'Без проекта'}\n` +
          `• *Услуга:* ${pur.title}\n\n` +
          `👉 Отправьте *фото или PDF Акта выполненных работ (АВР)* (в подписи к фото можно указать номер АВР)\n` +
          `или нажмите кнопку ниже, если АВР подписан по ЭДО:`,
        keyboard: {
          inline_keyboard: [[{ text: '📡 АВР подписан по ЭДО', callback_data: `pur_act_edo_${pur.id}` }]],
        },
      };
    }

    if (purActEdoMatch) {
      const purId = Number(purActEdoMatch[1]);
      const pur = await prisma.purchaseRequest.findUnique({
        where: { id: purId },
        include: { project: true, requester: true },
      });
      if (!pur) return { replyText: '⚠️ Заявка не найдена.' };
      if (pur.requesterId !== user.id && user.role !== 'ADMIN') {
        return {
          replyText: '⛔ Приемку услуги по АВР может подтвердить только автор заявки или Директор.',
          keyboard: defaultUserKeyboard,
        };
      }

      const now = new Date();
      const updated = await prisma.purchaseRequest.update({
        where: { id: purId },
        data: {
          status: 'COMPLETED',
          actIsEdo: true,
          actAcceptedAt: now,
          deliveredAt: now,
        },
        include: { project: true, requester: true },
      });
      await completeSupplyTask(updated.id);
      await prisma.auditLog.deleteMany({
        where: { userId: user.id, action: 'SERVICE_ACT_FILE' },
      }).catch(() => {});

      const recipients = await prisma.user.findMany({
        where: { role: { in: ['ACCOUNTANT', 'CHIEF_ACCOUNTANT', 'SUPPLY', 'ADMIN'] }, telegramId: { not: null } },
      });
      const msg =
        `✅ *Услуга по заявке #${updated.id} принята по АВР (ЭДО)!*\n\n` +
        `*Проект:* ${updated.project?.name || 'Без проекта'}\n` +
        `*Услуга:* ${updated.title}\n` +
        `*Заявитель:* ${updated.requester?.name || user.name}\n` +
        `*Документ:* 📡 Подписан по ЭДО`;
      for (const r of recipients) {
        if (r.telegramId && r.id !== user.id) {
          await sendTelegramMessage(r.telegramId, msg, { parse_mode: 'Markdown' });
        }
      }

      return {
        replyText: `✅ Услуга по заявке *#${updated.id}* принята по АВР (ЭДО) и переведена в статус *«Принято по АВР»*!`,
        keyboard: defaultUserKeyboard,
      };
    }

    // 4.9 VIEW SUPPLIER INVOICE (pur_view_inv_)
    if (purViewInvMatch) {
      const purId = Number(purViewInvMatch[1]);
      const pur = await prisma.purchaseRequest.findUnique({
        where: { id: purId },
        include: { project: true, items: true },
      });
      if (!pur) return { replyText: '⚠️ Заявка не найдена.' };
      const invUrl = getInvoicePublicUrl(pur);
      if (!invUrl) {
        return { replyText: `⚠️ К заявке *#${pur.id}* не прикреплён файл счета поставщика.`, keyboard: getMenuKeyboard(user.role) };
      }
      const itemsText = (pur.items && pur.items.length > 0)
        ? `\n\n*Позиции:*\n` + pur.items.map((it: any, idx: number) => `${idx + 1}. ${it.name} — ${it.quantity} ${it.unit}`).join('\n')
        : '';
      return {
        replyText:
          `📄 *Счет поставщика по заявке #${pur.id}*\n\n` +
          `• *Проект:* ${pur.project?.name || 'Складской запас'}\n` +
          `• *Поставщик:* ${pur.supplierName || 'Не указан'}\n` +
          `• *ТМЦ:* ${pur.title}` +
          itemsText +
          `\n\n📎 [Открыть счет поставщика](${invUrl})`,
        keyboard: getMenuKeyboard(user.role),
      };
    }

    // 5. DELIVERED (Кладовщик или сотрудник из доверенности принял полностью -> проверка ЭДО/бумажной Д-1)
    if (purDeliveredMatch) {
      const purId = Number(purDeliveredMatch[1]);
      const purExisting = await prisma.purchaseRequest.findUnique({
        where: { id: purId },
        include: { items: true, project: true }
      });
      if (!purExisting) return { replyText: '⚠️ Заявка не найдена.' };
      const isPoaAssignee = Boolean(purExisting.poaEmployeeId && user.id === purExisting.poaEmployeeId);
      if (!['WAREHOUSE', 'SUPPLY', 'ADMIN'].includes(user.role) && !isPoaAssignee) {
        return { replyText: '⚠️ У вас нет прав для приёмки товара на склад.' };
      }

      const invUrl = getInvoicePublicUrl(purExisting);
      const invLine = invUrl ? `📄 *Счет поставщика:* [Открыть файл счета](${invUrl})\n` : '';
      const itemsListText = (purExisting.items && purExisting.items.length > 0)
        ? `*Позиции к приемке:*\n` + purExisting.items.map((it: any, idx: number) => `${idx + 1}. ${it.name} — ${it.quantity} ${it.unit}`).join('\n') + `\n\n`
        : '';

      const isEdoPoa = Boolean(purExisting.poaIsEdo || purExisting.poaDeliveryMethod === 'EDO');
      if (!isEdoPoa) {
        await prisma.auditLog.deleteMany({
          where: { userId: user.id, action: 'WH_WAYBILL_FILE' }
        }).catch(() => {});
        await prisma.auditLog.create({
          data: {
            userId: user.id,
            action: 'WH_WAYBILL_FILE',
            details: JSON.stringify({ purchaseId: purExisting.id, completeOnUpload: true })
          }
        });

        return {
          replyText:
            `📋 *Приемка по заявке #${purExisting.id}* (${purExisting.project?.name || 'Склад'})\n` +
            invLine +
            `\n` +
            itemsListText +
            `⚠️ *Выбрана бумажная доверенность Д-1 — фото накладной обязательно!*\n` +
            `📎 Отправьте *фото или PDF-скан накладной* в этот чат (в подписи можно указать номер накладной), чтобы завершить приемку на склад.`,
          keyboard: getMenuKeyboard(user.role),
        };
      }

      if (purExisting.items && purExisting.items.length > 0) {
        for (const it of purExisting.items) {
          if ((Number(it.deliveredQty) || 0) < (Number(it.quantity) || 0)) {
            await prisma.purchaseItem.update({
              where: { id: it.id },
              data: { deliveredQty: Number(it.quantity) || 0 }
            });
          }
        }
      }

      const pur = await prisma.purchaseRequest.update({
        where: { id: purId },
        data: { status: 'DELIVERED', deliveredAt: new Date(), receivedByUserId: user.id },
        include: { project: true, requester: true, supplyUser: true }
      });

      await completeSupplyTask(pur.id);
      await completeWarehouseTask(pur.id);

      if (messageId && chatId) {
        await editTelegramMessageText(
          chatId,
          messageId,
          `📦 *Заявка #${pur.id} ПРИНЯТА НА СКЛАД*\n\n` +
          `• Проект: ${pur.project?.name || 'Складской запас'}\n` +
          `• ТМЦ: ${pur.title}\n` +
          `• Принял: ${user.name}${formatCompletedStamp(user)}`
        );
      }

      if (pur.requester?.telegramId) {
        await sendTelegramMessage(pur.requester.telegramId, `🎉 *Материалы поступили!*\n\nПо вашей заявке *#${pur.id}* (${pur.title}) для проекта *${pur.project?.name || 'Склад'}* заказ доставлен и принят на склад.`);
      }
      if (pur.supplyUser?.telegramId && pur.supplyUser.telegramId !== user.telegramId) {
        await sendTelegramMessage(pur.supplyUser.telegramId, `📦 ТМЦ по заявке *#${pur.id}* (${pur.title}) успешно приняты на склад.`);
      }

      await prisma.auditLog.deleteMany({
        where: { userId: user.id, action: 'WH_WAYBILL_FILE' }
      }).catch(() => {});
      await prisma.auditLog.create({
        data: { userId: user.id, action: 'WH_WAYBILL_FILE', details: JSON.stringify({ purchaseId: pur.id }) }
      });

      return {
        replyText:
          `📦 Приёмка зафиксирована! Заявка *#${pur.id}* закрыта (ЭДО).\n` +
          invLine +
          `\n📎 При желании можете отправить *фото или PDF-скан накладной* в этот чат:`,
        keyboard: getMenuKeyboard(user.role),
      };
    }

    // 5.1 PARTIAL DELIVERY (Кладовщик или сотрудник из доверенности принял частично)
    if (purPartialDeliverMatch) {
      const purId = Number(purPartialDeliverMatch[1]);
      const pur = await prisma.purchaseRequest.findUnique({
        where: { id: purId },
        include: { items: true, project: true }
      });
      if (!pur) return { replyText: '⚠️ Заявка не найдена.' };
      const isPoaAssignee = Boolean(pur.poaEmployeeId && user.id === pur.poaEmployeeId);
      if (!['WAREHOUSE', 'SUPPLY', 'ADMIN'].includes(user.role) && !isPoaAssignee) {
        return { replyText: '⚠️ У вас нет прав для приёмки товара на склад.' };
      }

      await prisma.auditLog.deleteMany({
        where: { userId: user.id, action: { in: ['WH_PARTIAL_QTY', 'WH_WAYBILL_FILE'] } }
      }).catch(() => {});
      await prisma.auditLog.create({
        data: { userId: user.id, action: 'WH_PARTIAL_QTY', details: JSON.stringify({ purchaseId: pur.id }) }
      });

      const invUrl = getInvoicePublicUrl(pur);
      const invLine = invUrl ? `📄 *Счет поставщика:* [Открыть файл счета](${invUrl})\n\n` : '';
      const itemsHint = (pur.items && pur.items.length > 0)
        ? pur.items.map((it: any, idx: number) => `${idx + 1}. ${it.name} — заказано ${it.quantity} ${it.unit}, принято ${it.deliveredQty || 0}`).join('\n')
        : 'Укажите принятое количество числом.';

      return {
        replyText: `📦 *Частичная приёмка по заявке #${pur.id}*\n\n${invLine}${itemsHint}\n\n👉 Введите принятое количество в этой партии через запятую в порядке позиций (например: \`5, 10\`):`
      };
    }
  }

  // =========================================================================
  // 2. Task Status Transitions (task_inprogress_, task_otk_, task_blocked_, task_done_)
  // =========================================================================
  const taskInProgressMatch = cleanText.match(/^task_inprogress_(\d+)$/);
  const taskOtkMatch = cleanText.match(/^task_otk_(\d+)$/);
  const taskBlockedMatch = cleanText.match(/^task_blocked_(\d+)$/);
  const taskDoneMatch = cleanText.match(/^task_done_(\d+)$/);

  if (taskInProgressMatch || taskOtkMatch || taskBlockedMatch || taskDoneMatch) {
    let taskId = 0;
    let newStatus = '';
    let alertText = '';

    if (taskInProgressMatch) {
      taskId = Number(taskInProgressMatch[1]);
      newStatus = 'IN_PROGRESS';
    } else if (taskOtkMatch) {
      taskId = Number(taskOtkMatch[1]);
      newStatus = 'OTK';
    } else if (taskBlockedMatch) {
      taskId = Number(taskBlockedMatch[1]);
      newStatus = 'BLOCKED';
      alertText = 'Ручная блокировка через Telegram-бот';
    } else if (taskDoneMatch) {
      taskId = Number(taskDoneMatch[1]);
      newStatus = 'DONE';
    }

    const task = await prisma.task.findUnique({
      where: { id: taskId },
      include: {
        project: {
          include: { manager: true },
        },
        assignees: true,
      },
    });

    const isAssigned = task?.assignees.some((a: any) => a.id === user.id);
    const isPrivileged = user.role === 'ADMIN' || user.role === 'MANAGER';

    if (!task || (!isAssigned && !isPrivileged)) {
      return {
        replyText: '⚠️ Ошибка: Задача не найдена или назначена другому исполнителю.',
      };
    }

    const updatedTask = await prisma.task.update({
      where: { id: taskId },
      data: { status: newStatus },
    });

    let createdAlert = null;
    if (newStatus === 'BLOCKED') {
      createdAlert = await prisma.alert.create({
        data: {
          taskId,
          text: alertText,
          status: 'ACTIVE',
        },
      });
      await notifyManagersAboutBlocker(task.project, task, user, alertText);
    } else if (newStatus === 'DONE' || newStatus === 'IN_PROGRESS') {
      await prisma.alert.updateMany({
        where: { taskId, status: 'ACTIVE' },
        data: { status: 'RESOLVED' },
      });
    }

    const statusLabels: Record<string, string> = {
      IN_PROGRESS: '▶️ В работе',
      OTK: '🔍 На проверке (ОТК)',
      BLOCKED: '⚠️ Заблокировано (БЛОК)',
      DONE: '✅ Завершено',
    };

    return {
      replyText: `Статус задачи *«${task.name}»* изменен на:\n*${statusLabels[newStatus] || newStatus}*`,
      updatedTask,
      createdAlert,
      keyboard: defaultUserKeyboard,
    };
  }

  // =========================================================================
  // 3. User Tools View: "🛠 Мой инструмент" or /tools
  // =========================================================================
  if (cleanText === '/tools' || cleanText === '🛠 Мой инструмент' || cleanText.toLowerCase() === 'инструмент') {
    const userTools = await prisma.tool.findMany({
      where: {
        holderId: user.id,
        isArchived: false,
      },
      include: {
        logs: {
          where: { employeeId: user.id },
          orderBy: { issueDate: 'desc' },
          take: 1,
          include: { project: true }
        }
      }
    });

    if (userTools.length === 0) {
      return {
        replyText: 'На вас в данный момент не числится выданного инструмента со склада.',
        keyboard: defaultUserKeyboard,
      };
    }

    let msg = '🛠 *Инструмент, закрепленный за вами:*\n\n';
    userTools.forEach((tool, idx) => {
      const lastLog = tool.logs[0];
      const statusIcon = tool.status === 'PENDING_ACCEPTANCE' ? '⏳ Ожидает вашего подтверждения' : '✅ На руках';
      msg += `${idx + 1}. *${tool.name}* (Инв. № ${tool.serialNumber || 'б/н'})\n`;
      msg += `   • Категория: ${tool.category}\n`;
      msg += `   • Статус: *${statusIcon}*\n`;
      if (lastLog?.project?.name) {
        msg += `   • Проект: _${lastLog.project.name}_\n`;
      }
      msg += '\n';
    });

    return {
      replyText: msg,
      keyboard: defaultUserKeyboard,
    };
  }

  // =========================================================================
  // 3.9 Warehouse Reception Queue: "📦 К приемке на склад" or /warehouse
  // =========================================================================
  if (cleanText === '📦 К приемке на склад' || cleanText === '/warehouse') {
    if (!['WAREHOUSE', 'SUPPLY', 'ADMIN'].includes(user.role)) {
      return {
        replyText: '⛔ Раздел «К приемке на склад» доступен только для Кладовщика, Снабжения и Директора.',
        keyboard: getMenuKeyboard(user.role),
      };
    }

    const pendingDeliveries = await prisma.purchaseRequest.findMany({
      where: {
        isService: false,
        status: { in: ['IN_TRANSIT', 'PARTIALLY_DELIVERED'] },
      },
      include: { project: true, items: true },
      orderBy: { updatedAt: 'desc' },
    });

    if (pendingDeliveries.length === 0) {
      return {
        replyText: '✅ На данный момент нет заявок в статусе «В пути» или ожидающих приемки на склад.',
        keyboard: getMenuKeyboard(user.role),
      };
    }

    const grouped = new Map<string, typeof pendingDeliveries>();
    for (const p of pendingDeliveries) {
      const projName = p.project?.name || 'Складской запас';
      if (!grouped.has(projName)) grouped.set(projName, []);
      grouped.get(projName)!.push(p);
    }

    let textOut = `📦 *Ожидают приемки на склад (${pendingDeliveries.length}):*\n`;
    const inlineRows: any[] = [];
    for (const [projName, list] of grouped.entries()) {
      textOut += `\n🏗 *${projName}*\n`;
      for (const p of list) {
        const dtStr = p.expectedDeliveryDate
          ? formatDate(p.expectedDeliveryDate)
          : p.plannedDeliveryDate
            ? formatDate(p.plannedDeliveryDate)
            : 'уточняется';
        const statusTag = p.status === 'PARTIALLY_DELIVERED' ? ' (частично)' : '';
        textOut += `• *№${p.id}* — ${p.title}${statusTag} | Позиций: ${p.items?.length || 0} | Дата: ${dtStr}\n`;
        const row: any[] = [];
        if (p.invoiceFileUrl) {
          row.push({ text: `📄 Счет №${p.id}`, callback_data: `pur_view_inv_${p.id}` });
        }
        row.push({ text: `📥 Принять №${p.id}`, callback_data: `pur_delivered_${p.id}` });
        inlineRows.push(row);
      }
    }

    return {
      replyText: textOut,
      keyboard: { inline_keyboard: inlineRows },
    };
  }

  // =========================================================================
  // 3.95 My Purchases & My Trips (с кнопкой отмены и удаления)
  // =========================================================================
  if (cleanText === '📋 Мои заявки' || cleanText === '/my_purchases') {
    const myPurchases = await prisma.purchaseRequest.findMany({
      where: { requesterId: user.id },
      include: { project: true, invoices: { select: { status: true, paidAt: true } } },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });
    if (myPurchases.length === 0) {
      return { replyText: 'У вас пока нет созданных заявок на закупки.', keyboard: getMenuKeyboard(user.role) };
    }
    const deletableStatuses = [
      'NEW',
      'PENDING_DEPARTMENT_HEAD',
      'PENDING_APPROVAL',
      'PENDING',
      'IN_SUPPLY',
      'IN_PROCUREMENT',
      'PENDING_PAYMENT_APPROVAL',
      'REJECTED',
    ];
    let textOut = `📋 *Ваши последние заявки на закупки (${myPurchases.length}):*\n\n`;
    const inlineRows: any[] = [];
    for (const p of myPurchases) {
      textOut += `• *№${p.id}* — ${p.title} (${p.project?.name || 'Без проекта'}) • Статус: \`${p.status}\`\n`;
      const hasPaidInv = (p.invoices || []).some((inv) => inv.status === 'PAID' || inv.paidAt !== null);
      if (deletableStatuses.includes(p.status) && !hasPaidInv && !p.paidAt) {
        inlineRows.push([{ text: `🗑️ Отменить и удалить №${p.id}`, callback_data: `pur_del_${p.id}` }]);
      }
    }
    return {
      replyText: textOut,
      keyboard: inlineRows.length > 0 ? { inline_keyboard: inlineRows } : getMenuKeyboard(user.role),
    };
  }

  if (cleanText === '✈️ Мои командировки') {
    const myTrips = await prisma.businessTrip.findMany({
      where: { OR: [{ employeeId: user.id }, { participants: { some: { employeeId: user.id } } }] },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });
    if (myTrips.length === 0) {
      return { replyText: 'У вас пока нет командировок.', keyboard: getMenuKeyboard(user.role) };
    }
    const deletableTripStatuses = [
      'PENDING_DEPARTMENT_HEAD',
      'PENDING_APPROVAL',
      'PENDING',
      'PENDING_BUDGET',
      'APPROVED_BY_DIRECTOR',
      'REJECTED',
    ];
    let textOut = `✈️ *Ваши последние командировки (${myTrips.length}):*\n\n`;
    const inlineRows: any[] = [];
    for (const tr of myTrips) {
      textOut += `• *№${tr.id}* — ${tr.destination} (${formatDate(tr.startDate)}–${formatDate(tr.endDate)}) • Статус: \`${tr.status}\`\n`;
      const row: any[] = [];
      if (!['REJECTED', 'DOCS_SUBMITTED'].includes(tr.status)) {
        row.push({ text: `🏠 Проживание №${tr.id}`, callback_data: `trip_accom_start_${tr.id}` });
      }
      if (tr.employeeId === user.id && deletableTripStatuses.includes(tr.status) && !tr.orderNumber) {
        row.push({ text: `🗑️ Отменить и удалить №${tr.id}`, callback_data: `trip_del_${tr.id}` });
      }
      if (row.length > 0) inlineRows.push(row);
    }
    return {
      replyText: textOut,
      keyboard: inlineRows.length > 0 ? { inline_keyboard: inlineRows } : getMenuKeyboard(user.role),
    };
  }

  // =========================================================================
  // 4. Command "/start", "Привет" & "/help" / "📖 Инструкция и установка"
  // =========================================================================
  if (
    cleanText === '/help' ||
    cleanText === '📖 Инструкция' ||
    cleanText === '📖 Инструкция и установка' ||
    cleanText.toLowerCase() === 'инструкция' ||
    cleanText.toLowerCase() === 'помощь'
  ) {
    return {
      replyText: START_PWA_BLOCK,
      keyboard: OPEN_APP_INLINE_KEYBOARD,
      extraMessages: [
        {
          text: getRoleGuideText(user.role, user.department),
          keyboard: getMenuKeyboard(user.role),
        },
      ],
    };
  }

  if (
    cleanText === '/start' || 
    cleanText === '🔄 Главное меню (/start)' || 
    cleanText === '🔄 Главное меню' || 
    cleanText === 'Главное меню' || 
    cleanText.toLowerCase() === 'меню' || 
    cleanText.toLowerCase() === 'привет'
  ) {
    return {
      replyText:
        `👋 Здравствуйте, *${user.name}*!\n\n` +
        `Вы авторизованы в системе как *${user.role}* (${user.title || 'Сотрудник'}).\n\n` +
        `📌 *Доступные действия:*\n` +
        (user.role === 'WAREHOUSE' ? `• *«📦 К приемке на склад»* — актуальные машины в пути и быстрая приемка ТМЦ;\n` : '') +
        `• *«📝 Подать заявку на закупку»* — пошаговый мастер заказа ТМЦ или услуги;\n` +
        `• *«✈️ Заявка на командировку»* — оформление служебной поездки на объект;\n` +
        `• *«📋 Мои задачи»* — просмотр и отметка статусов назначенных работ;\n` +
        `• *«🛠 Мой инструмент»* — список выданного оборудования со склада;\n` +
        `• *«📖 Инструкция и установка»* — персональная инструкция для вашей роли и установка на телефон.`,
      keyboard: getMenuKeyboard(user.role),
      extraMessages: [
        {
          text: START_PWA_BLOCK,
          keyboard: OPEN_APP_INLINE_KEYBOARD,
        },
      ],
    };
  }

  // =========================================================================
  // 5. Tasks List: /tasks or "📋 Мои задачи"
  // =========================================================================
  if (cleanText === '/tasks' || cleanText === '📋 Мои задачи' || cleanText.toLowerCase() === 'задачи') {
    const activeTasks = await prisma.task.findMany({
      where: {
        assignees: {
          some: { id: user.id },
        },
        status: { not: 'DONE' },
      },
      include: { project: true },
    });

    if (activeTasks.length === 0) {
      return {
        replyText: 'У вас нет активных (незавершенных) задач на данный момент. Все разделы закрыты! 🎉',
        keyboard: defaultUserKeyboard,
      };
    }

    let replyText = '📋 *Ваши активные задачи и разделы:*\n\n';
    const inlineKeyboard: any[] = [];

    activeTasks.forEach((task, idx) => {
      const statusIcons: Record<string, string> = {
        PENDING: '⏳ Ожидает',
        IN_PROGRESS: '▶️ В работе',
        OTK: '🔍 ОТК',
        BLOCKED: '⚠️ БЛОКЕР',
      };

      replyText += `${idx + 1}. *${task.name}* (Объект: _${task.project.name}_)\n`;
      replyText += `   Статус: *${statusIcons[task.status] || task.status}*\n`;
      if (task.description) replyText += `   Инфо: ${task.description}\n`;
      replyText += '\n';

      const buttonsRow = [];
      if (task.status !== 'IN_PROGRESS') {
        buttonsRow.push({ text: '▶️ В работу', callback_data: `task_inprogress_${task.id}` });
      }
      if (task.status !== 'OTK') {
        buttonsRow.push({ text: '🔍 В ОТК', callback_data: `task_otk_${task.id}` });
      }
      if (task.status !== 'BLOCKED') {
        buttonsRow.push({ text: '⚠️ Блок', callback_data: `task_blocked_${task.id}` });
      }
      if (task.status !== 'DONE') {
        buttonsRow.push({ text: '✅ Готово', callback_data: `task_done_${task.id}` });
      }
      inlineKeyboard.push(buttonsRow);
    });

    return {
      replyText,
      keyboard: { inline_keyboard: inlineKeyboard },
    };
  }

  // =========================================================================
  // 6. Free Text / AI Agent Dispatcher Layer (Gemini Function Calling)
  // =========================================================================
  const { processAiMessage } = await import('@/lib/ai/agentDispatcher');
  const activeTask = await prisma.task.findFirst({
    where: {
      assignees: { some: { id: user.id } },
      status: { not: 'DONE' },
    },
    include: { project: true },
  });

  const aiResult = await processAiMessage({
    text: cleanText,
    user,
    activeProjectId: activeTask?.projectId,
  });

  return {
    replyText: aiResult.replyText,
    keyboard: defaultUserKeyboard,
  };
}
