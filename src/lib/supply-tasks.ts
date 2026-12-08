import { prisma } from './db';

/**
 * Creates or updates a Project Task for SUPPLY role when a PurchaseRequest enters IN_PROCUREMENT
 */
export async function createOrUpdateSupplyTask(purchaseId: number) {
  try {
    const purchase = await prisma.purchaseRequest.findUnique({
      where: { id: purchaseId },
      include: { project: true, requester: true, supplyUser: true }
    });
    if (!purchase) return null;

    // Find all users with SUPPLY role (fallback to ADMIN if none found)
    let supplyUsers = await prisma.user.findMany({
      where: { role: 'SUPPLY' }
    });
    if (supplyUsers.length === 0) {
      supplyUsers = await prisma.user.findMany({
        where: { role: 'ADMIN' }
      });
    }

    // Determine assignees (if specific supply user assigned, prioritize them)
    const targetAssignees = purchase.supplyUserId 
      ? [{ id: purchase.supplyUserId }] 
      : supplyUsers.map(u => ({ id: u.id }));

    const taskName = `📦 Закупка ТМЦ: ${purchase.title}`;
    const taskDesc = `Заявка на закупку ТМЦ #${purchase.id} для проекта «${purchase.project?.name || 'Без проекта'}».\n` +
      `Инициатор: ${purchase.requester?.name || 'Сотрудник'}.\n` +
      `Ориентировочная сумма: ${purchase.amount > 0 ? purchase.amount.toLocaleString('ru-RU') + ' ₸' : 'Уточняется'}.\n` +
      `Статус ТМЦ: В снабжении. Требуется запросить счет у поставщика.`;

    if (!purchase.projectId) return null;

    if (purchase.taskId) {
      const existingTask = await prisma.task.findUnique({ where: { id: purchase.taskId } });
      if (existingTask) {
        return await prisma.task.update({
          where: { id: purchase.taskId },
          data: {
            name: taskName,
            description: taskDesc,
            status: 'IN_PROGRESS',
            assignees: {
              set: targetAssignees
            }
          }
        });
      }
    }

    // Create new Task in project
    const newTask = await prisma.task.create({
      data: {
        projectId: purchase.projectId,
        name: taskName,
        description: taskDesc,
        status: 'IN_PROGRESS',
        assignees: {
          connect: targetAssignees
        }
      }
    });

    // Link task to purchase request
    await prisma.purchaseRequest.update({
      where: { id: purchase.id },
      data: { taskId: newTask.id }
    });

    return newTask;
  } catch (error) {
    console.error('Error creating/updating supply task for purchase #' + purchaseId, error);
    return null;
  }
}

/**
 * Marks the supply task as DONE when ТМЦ is delivered to the warehouse
 */
export async function completeSupplyTask(purchaseId: number) {
  try {
    const purchase = await prisma.purchaseRequest.findUnique({
      where: { id: purchaseId }
    });
    if (purchase?.taskId) {
      await prisma.task.update({
        where: { id: purchase.taskId },
        data: { status: 'DONE' }
      }).catch(() => {});
    }
  } catch (error) {
    console.error('Error completing supply task for purchase #' + purchaseId, error);
  }
}

/**
 * Deletes or cancels the supply task if the purchase request was rejected
 */
export async function cancelSupplyTask(purchaseId: number) {
  try {
    const purchase = await prisma.purchaseRequest.findUnique({
      where: { id: purchaseId }
    });
    if (purchase?.taskId) {
      await prisma.task.delete({
        where: { id: purchase.taskId }
      }).catch(() => {});
    }
    if (purchase?.paymentTaskId) {
      await prisma.task.delete({
        where: { id: purchase.paymentTaskId }
      }).catch(() => {});
    }
  } catch (error) {
    console.error('Error canceling supply task for purchase #' + purchaseId, error);
  }
}

/**
 * Creates or updates a Warehouse reception task when ТМЦ enters IN_TRANSIT
 */
export async function createOrUpdateWarehouseTask(purchaseId: number) {
  try {
    const purchase = await prisma.purchaseRequest.findUnique({
      where: { id: purchaseId },
      include: { project: true, items: true },
    });
    if (!purchase || purchase.isService || !purchase.projectId) return null;

    let warehouseUsers = await prisma.user.findMany({ where: { role: 'WAREHOUSE' } });
    if (warehouseUsers.length === 0) {
      warehouseUsers = await prisma.user.findMany({ where: { role: 'ADMIN' } });
    }
    if (warehouseUsers.length === 0) return null;

    const tag = `[WH_PURCHASE_${purchase.id}]`;
    const itemsCount = purchase.items?.length || 0;
    const expectedDateStr = purchase.expectedDeliveryDate
      ? new Date(purchase.expectedDeliveryDate).toLocaleDateString('ru-RU')
      : purchase.plannedDeliveryDate
        ? new Date(purchase.plannedDeliveryDate).toLocaleDateString('ru-RU')
        : 'уточняется';
    const taskName = `📥 Приемка на склад №${purchase.id}: ${purchase.title}`;
    const taskDesc =
      `Груз в пути по заявке №${purchase.id} (Проект: ${purchase.project?.name || 'Склад'}).\n` +
      `Позиций: ${itemsCount}. Ожидаемая дата: ${expectedDateStr}.\n` +
      `Поставщик: ${purchase.supplierName || 'Не указан'}.\n` +
      `${tag}`;

    const targetAssignees = warehouseUsers.map((u) => ({ id: u.id }));
    const existing = await prisma.task.findFirst({
      where: {
        projectId: purchase.projectId,
        description: { contains: tag },
      },
    });

    if (existing) {
      return await prisma.task.update({
        where: { id: existing.id },
        data: {
          name: taskName,
          description: taskDesc,
          status: 'IN_PROGRESS',
          assignees: { set: targetAssignees },
        },
      });
    }

    return await prisma.task.create({
      data: {
        projectId: purchase.projectId,
        name: taskName,
        description: taskDesc,
        status: 'IN_PROGRESS',
        assignees: { connect: targetAssignees },
      },
    });
  } catch (error) {
    console.error('Error creating/updating warehouse task for purchase #' + purchaseId, error);
    return null;
  }
}

/**
 * Marks the warehouse reception task as DONE when ТМЦ is fully delivered
 */
export async function completeWarehouseTask(purchaseId: number) {
  try {
    const tag = `[WH_PURCHASE_${purchaseId}]`;
    await prisma.task.updateMany({
      where: { description: { contains: tag } },
      data: { status: 'DONE' },
    });
  } catch (error) {
    console.error('Error completing warehouse task for purchase #' + purchaseId, error);
  }
}

/**
 * Creates or updates a Project Task for CHIEF_ACCOUNTANT when an invoice is APPROVED_FOR_PAYMENT
 */
export async function createOrUpdatePaymentTask(purchaseId: number) {
  // Отключено: задачи бухгалтерии на оплату теперь формируются динамически из PurchaseRequest/BusinessTrip без дублирования в таблице Task.
  void purchaseId;
  return null;
}

async function _legacyCreateOrUpdatePaymentTaskUnused(purchaseId: number) {
  try {
    const purchase = await prisma.purchaseRequest.findUnique({
      where: { id: purchaseId },
      include: { project: true, requester: true }
    });
    if (!purchase) return null;

    // Find Chief Accountants (role CHIEF_ACCOUNTANT or title contains "главн", fallback to ADMIN or any ACCOUNTANT)
    let chiefAccountants = await prisma.user.findMany({
      where: {
        OR: [
          { role: 'CHIEF_ACCOUNTANT' },
          { role: 'ACCOUNTANT', title: { contains: 'главн', mode: 'insensitive' } }
        ]
      }
    });

    if (chiefAccountants.length === 0) {
      chiefAccountants = await prisma.user.findMany({
        where: { role: { in: ['CHIEF_ACCOUNTANT', 'ACCOUNTANT', 'ADMIN'] } }
      });
    }

    const targetAssignees = chiefAccountants.map(u => ({ id: u.id }));
    const publicBaseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://ae-project-manager-nu.vercel.app';
    const taskInvoiceLink = purchase.invoiceFileUrl
      ? (purchase.invoiceFileUrl.startsWith('data:') ? `${publicBaseUrl}/api/purchases/invoice-file?id=${purchase.id}` : purchase.invoiceFileUrl)
      : '';

    const taskName = `💳 Оплата счета: ${purchase.title} (${purchase.amount.toLocaleString('ru-RU')} ₸)`;
    const taskDesc = `Счет на оплату по заявке #${purchase.id} утвержден Директором к оплате.\n` +
      `Проект: «${purchase.project?.name || 'Общекорпоративные нужды'}».\n` +
      `Поставщик: ${purchase.supplierName || 'Поставщик'}.\n` +
      `Счет: №${purchase.invoiceNumber || 'б/н'}.\n` +
      `Сумма к оплате: ${purchase.amount.toLocaleString('ru-RU')} ₸.\n` +
      (taskInvoiceLink ? `📎 Ссылка на счет: ${taskInvoiceLink}\n` : '') +
      `👉 Задача Главного бухгалтера: провести платеж в клиент-банке и подтвердить оплату.`;

    let targetProjectId: number | null = purchase.projectId;
    if (!targetProjectId) {
      const fallbackProject = await prisma.project.findFirst({ select: { id: true } });
      targetProjectId = fallbackProject?.id || null;
    }
    if (!targetProjectId) return null;

    if (purchase.paymentTaskId) {
      const existingTask = await prisma.task.findUnique({ where: { id: purchase.paymentTaskId } });
      if (existingTask) {
        return await prisma.task.update({
          where: { id: purchase.paymentTaskId },
          data: {
            name: taskName,
            description: taskDesc,
            status: 'IN_PROGRESS',
            assignees: {
              set: targetAssignees
            }
          }
        });
      }
    }

    // Create new Task in project
    const newTask = await prisma.task.create({
      data: {
        projectId: targetProjectId,
        name: taskName,
        description: taskDesc,
        status: 'IN_PROGRESS',
        assignees: {
          connect: targetAssignees
        }
      }
    });

    // Link payment task to purchase request
    await prisma.purchaseRequest.update({
      where: { id: purchase.id },
      data: { paymentTaskId: newTask.id }
    });

    return newTask;
  } catch (error) {
    console.error('Error creating/updating payment task for purchase #' + purchaseId, error);
    return null;
  }
}

/**
 * Marks the payment task as DONE when payment is recorded by Chief Accountant
 */
export async function completePaymentTask(purchaseId: number) {
  try {
    const purchase = await prisma.purchaseRequest.findUnique({
      where: { id: purchaseId }
    });
    if (purchase?.paymentTaskId) {
      await prisma.task.update({
        where: { id: purchase.paymentTaskId },
        data: { status: 'DONE' }
      }).catch(() => {});
    }
  } catch (error) {
    console.error('Error completing payment task for purchase #' + purchaseId, error);
  }
}

export async function closeLinkedTripTasks(tripId: number) {
  try {
    await prisma.task.updateMany({
      where: {
        status: { not: 'DONE' },
        OR: [
          { description: { contains: `[TRIP_DEPT_${tripId}]` } },
          { name: { contains: `командировку #${tripId}` } },
          { description: { contains: `Командировка #${tripId}` } },
          { name: { startsWith: `💳 Оплатить командировочные:` }, description: { contains: `#${tripId}` } },
        ],
      },
      data: { status: 'DONE' },
    });
  } catch (error) {
    console.error('Error closing linked trip tasks for #' + tripId, error);
  }
}

export async function deleteLinkedTripTasks(tripId: number, paymentTaskId?: number | null) {
  try {
    if (paymentTaskId) {
      await prisma.task.delete({ where: { id: paymentTaskId } }).catch(() => {});
    }
    await prisma.task.deleteMany({
      where: {
        OR: [
          { description: { contains: `[TRIP_DEPT_${tripId}]` } },
          { name: { contains: `командировку #${tripId}` } },
          { description: { contains: `Командировка #${tripId}` } },
          { name: { startsWith: `💳 Оплатить командировочные:` }, description: { contains: `#${tripId}` } },
        ],
      },
    });
  } catch (error) {
    console.error('Error deleting linked trip tasks for #' + tripId, error);
  }
}

export async function closeLinkedPurchaseDeptTasks(purchaseId: number) {
  try {
    await prisma.task.updateMany({
      where: {
        status: { not: 'DONE' },
        OR: [
          { description: { contains: `[PUR_DEPT_${purchaseId}]` } },
          { name: { contains: `заявку #${purchaseId}` } },
          { name: { contains: `возмещение #${purchaseId}` } },
        ],
      },
      data: { status: 'DONE' },
    });
  } catch (error) {
    console.error('Error closing linked purchase dept tasks for #' + purchaseId, error);
  }
}

export async function deleteLinkedPurchaseTasks(purchase: {
  id: number;
  supplyTaskId?: number | null;
  paymentTaskId?: number | null;
}) {
  try {
    if (purchase.supplyTaskId) {
      await prisma.task.delete({ where: { id: purchase.supplyTaskId } }).catch(() => {});
    }
    if (purchase.paymentTaskId) {
      await prisma.task.delete({ where: { id: purchase.paymentTaskId } }).catch(() => {});
    }
    await prisma.task.deleteMany({
      where: {
        OR: [
          { description: { contains: `[PUR_DEPT_${purchase.id}]` } },
          { description: { contains: `[WH_PURCHASE_${purchase.id}]` } },
          { description: { contains: `заявке #${purchase.id}` } },
          { name: { contains: `заявку #${purchase.id}` } },
          { name: { contains: `возмещение #${purchase.id}` } },
        ],
      },
    });
  } catch (error) {
    console.error('Error deleting linked purchase tasks for #' + purchase.id, error);
  }
}
