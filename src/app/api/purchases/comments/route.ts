import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { validateAuth, createAuditLog, canAccessConfidentialWorks } from '@/lib/auth';
import { sendTelegramMessage } from '@/lib/telegram';

export const dynamic = 'force-dynamic';

const ROLE_LABELS: Record<string, string> = {
  ADMIN: 'Директор / Админ',
  MANAGER: 'Руководитель',
  CHIEF_ACCOUNTANT: 'Главный бухгалтер',
  ACCOUNTANT: 'Бухгалтер',
  SUPPLY: 'Снабжение',
  WAREHOUSE: 'Склад',
  ENGINEER: 'Инженер',
  ASSEMBLER: 'Сборщик',
};

export async function GET(request: Request) {
  const user = await validateAuth(request);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const { searchParams } = new URL(request.url);
  const purchaseId = Number(searchParams.get('purchaseId'));
  if (!purchaseId || Number.isNaN(purchaseId)) {
    return NextResponse.json({ error: 'purchaseId is required' }, { status: 400 });
  }

  const targetPurchase = await prisma.purchaseRequest.findUnique({
    where: { id: purchaseId },
    select: { isConfidential: true },
  });
  if (targetPurchase?.isConfidential && !canAccessConfidentialWorks(user)) {
    return NextResponse.json({ error: 'Доступ запрещён' }, { status: 403 });
  }

  const comments = await prisma.purchaseComment.findMany({
    where: { purchaseId },
    include: {
      user: { select: { id: true, name: true, role: true, title: true } },
    },
    orderBy: { createdAt: 'asc' },
  });

  return NextResponse.json(comments);
}

export async function POST(request: Request) {
  const user = await validateAuth(request);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await request.json();
    const { purchaseId, text } = body;

    if (!purchaseId || !text || !String(text).trim()) {
      return NextResponse.json({ error: 'Укажите заявку и текст комментария' }, { status: 400 });
    }

    const purchase = await prisma.purchaseRequest.findUnique({
      where: { id: Number(purchaseId) },
      include: {
        project: { select: { id: true, name: true } },
        requester: { select: { id: true, name: true, role: true, title: true, login: true, telegramId: true } },
        supplyUser: { select: { id: true, name: true, role: true, title: true, login: true, telegramId: true } },
      },
    });

    if (!purchase) {
      return NextResponse.json({ error: 'Заявка не найдена' }, { status: 404 });
    }
    if (purchase.isConfidential && !canAccessConfidentialWorks(user)) {
      return NextResponse.json({ error: 'Доступ запрещён' }, { status: 403 });
    }

    const cleanText = String(text).trim();
    const authorId = user.id && user.id > 0 && user.id !== 999 ? user.id : null;
    const authorName = (user as any).name || 'Сотрудник';
    const authorRole = (user as any).title || ROLE_LABELS[user.role] || user.role;

    const created = await prisma.purchaseComment.create({
      data: {
        purchaseId: purchase.id,
        userId: authorId,
        authorName,
        authorRole,
        text: cleanText,
      },
      include: {
        user: { select: { id: true, name: true, role: true, title: true } },
      },
    });

    try {
      const recipients = new Set<string>();
      const addRecipient = (tgId?: string | null, uId?: number | null) => {
        if (!tgId) return;
        if (authorId && uId && uId === authorId) return;
        recipients.add(String(tgId));
      };

      if (!purchase.isConfidential || canAccessConfidentialWorks(purchase.requester)) {
        addRecipient(purchase.requester?.telegramId, purchase.requester?.id);
      }
      if (!purchase.isConfidential || canAccessConfidentialWorks(purchase.supplyUser)) {
        addRecipient(purchase.supplyUser?.telegramId, purchase.supplyUser?.id);
      }

      const stakeholders = await prisma.user.findMany({
        where: {
          isActive: true,
          telegramId: { not: null },
          OR: purchase.isConfidential
            ? [{ role: 'CHIEF_ACCOUNTANT' }, { role: 'ADMIN' }]
            : [
                { role: 'CHIEF_ACCOUNTANT' },
                { role: 'SUPPLY' },
                ...(purchase.department === 'KIPIA' || purchase.department === 'ELECTRIC'
                  ? [{ role: 'MANAGER', department: purchase.department }]
                  : []),
              ],
        },
        select: { id: true, telegramId: true },
      });
      for (const s of stakeholders) {
        addRecipient(s.telegramId, s.id);
      }

      if (recipients.size > 0) {
        const msg =
          `💬 *Новый комментарий по заявке #${purchase.id}*\n\n` +
          (purchase.project?.name ? `• *Проект:* ${purchase.project.name}\n` : '') +
          `• *Позиция:* ${purchase.title}\n` +
          `• *Автор:* ${authorName} (${authorRole})\n` +
          `• *Комментарий:* ${cleanText}`;
        await Promise.allSettled(
          Array.from(recipients).map((tgId) =>
            sendTelegramMessage(tgId, msg, { parse_mode: 'Markdown' })
          )
        );
      }
    } catch (tgErr) {
      console.error('TG notify purchase comment error:', tgErr);
    }

    await createAuditLog(
      authorId,
      'ADD_PURCHASE_COMMENT',
      `Комментарий к заявке #${purchase.id}: ${cleanText.slice(0, 120)}`
    );

    return NextResponse.json(created);
  } catch (error) {
    console.error('POST /api/purchases/comments error:', error);
    return NextResponse.json({ error: 'Ошибка при добавлении комментария' }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const user = await validateAuth(request);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await request.json();
    const id = Number(body.id);
    const cleanText = String(body.text || '').trim();
    if (!id || !cleanText) {
      return NextResponse.json({ error: 'Укажите id и текст комментария' }, { status: 400 });
    }

    const existing = await prisma.purchaseComment.findUnique({
      where: { id },
      include: { purchase: { select: { isConfidential: true } } },
    });
    if (!existing) {
      return NextResponse.json({ error: 'Комментарий не найден' }, { status: 404 });
    }
    if (existing.purchase?.isConfidential && !canAccessConfidentialWorks(user)) {
      return NextResponse.json({ error: 'Доступ запрещён' }, { status: 403 });
    }

    const isOwner = Boolean(existing.userId && user.id && existing.userId === user.id);
    if (!isOwner && user.role !== 'ADMIN') {
      return NextResponse.json({ error: 'Можно редактировать только свои комментарии' }, { status: 403 });
    }

    const updated = await prisma.purchaseComment.update({
      where: { id },
      data: { text: cleanText },
      include: {
        user: { select: { id: true, name: true, role: true, title: true } },
      },
    });

    return NextResponse.json(updated);
  } catch (error) {
    console.error('PATCH /api/purchases/comments error:', error);
    return NextResponse.json({ error: 'Ошибка редактирования комментария' }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const user = await validateAuth(request);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const id = Number(searchParams.get('id'));
    if (!id || Number.isNaN(id)) {
      return NextResponse.json({ error: 'id is required' }, { status: 400 });
    }

    const existing = await prisma.purchaseComment.findUnique({
      where: { id },
      include: { purchase: { select: { isConfidential: true } } },
    });
    if (!existing) {
      return NextResponse.json({ error: 'Комментарий не найден' }, { status: 404 });
    }
    if (existing.purchase?.isConfidential && !canAccessConfidentialWorks(user)) {
      return NextResponse.json({ error: 'Доступ запрещён' }, { status: 403 });
    }

    const isOwner = Boolean(existing.userId && user.id && existing.userId === user.id);
    if (!isOwner && user.role !== 'ADMIN') {
      return NextResponse.json({ error: 'Можно удалять только свои комментарии' }, { status: 403 });
    }

    await prisma.purchaseComment.delete({ where: { id } });
    return NextResponse.json({ success: true, id });
  } catch (error) {
    console.error('DELETE /api/purchases/comments error:', error);
    return NextResponse.json({ error: 'Ошибка удаления комментария' }, { status: 500 });
  }
}
