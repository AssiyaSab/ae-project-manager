import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { validateAuth, createAuditLog } from '@/lib/auth';
import { reconcileProjectEstimate } from '@/lib/estimateReconcile';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const authUser = await validateAuth(request);
  if (!authUser || authUser.role !== 'ADMIN') {
    return NextResponse.json({ error: 'Доступно только для роли ADMIN' }, { status: 403 });
  }

  try {
    const body = await request.json().catch(() => ({}));
    const sourceProjectId = Number(body?.sourceProjectId);
    const targetProjectId = Number(body?.targetProjectId);

    if (!sourceProjectId || !targetProjectId || Number.isNaN(sourceProjectId) || Number.isNaN(targetProjectId)) {
      return NextResponse.json({ error: 'Необходимо указать sourceProjectId и targetProjectId' }, { status: 400 });
    }
    if (sourceProjectId === targetProjectId) {
      return NextResponse.json({ error: 'Нельзя объединить проект сам с собой' }, { status: 400 });
    }

    const [sourceProject, targetProject] = await Promise.all([
      prisma.project.findUnique({ where: { id: sourceProjectId }, select: { id: true, name: true } }),
      prisma.project.findUnique({ where: { id: targetProjectId }, select: { id: true, name: true } }),
    ]);

    if (!sourceProject) {
      return NextResponse.json({ error: 'Исходный проект-дубликат не найден' }, { status: 404 });
    }
    if (!targetProject) {
      return NextResponse.json({ error: 'Целевой основной проект не найден' }, { status: 404 });
    }

    const moved = await prisma.$transaction(async (tx) => {
      const purchasesRes = await tx.purchaseRequest.updateMany({
        where: { projectId: sourceProjectId },
        data: { projectId: targetProjectId },
      });
      const tripsRes = await tx.businessTrip.updateMany({
        where: { projectId: sourceProjectId },
        data: { projectId: targetProjectId },
      });
      const tasksRes = await tx.task.updateMany({
        where: { projectId: sourceProjectId },
        data: { projectId: targetProjectId },
      });
      const estimateRes = await tx.projectEstimateItem.updateMany({
        where: { projectId: sourceProjectId },
        data: { projectId: targetProjectId },
      });
      const toolLogsRes = await tx.toolLog.updateMany({
        where: { projectId: sourceProjectId },
        data: { projectId: targetProjectId },
      });

      await tx.project.delete({
        where: { id: sourceProjectId },
      });

      return {
        purchasesCount: purchasesRes.count,
        tripsCount: tripsRes.count,
        tasksCount: tasksRes.count,
        estimateItemsCount: estimateRes.count,
        toolLogsCount: toolLogsRes.count,
      };
    });

    await reconcileProjectEstimate(targetProjectId).catch(() => {});

    await createAuditLog(
      authUser.id || null,
      'MERGE_PROJECTS',
      `Объединены проекты: «${sourceProject.name}» (#${sourceProjectId}) → «${targetProject.name}» (#${targetProjectId}). Перенесено: закупок ${moved.purchasesCount}, командировок ${moved.tripsCount}, задач ${moved.tasksCount}, сметных позиций ${moved.estimateItemsCount}, логов инструмента ${moved.toolLogsCount}`
    );

    return NextResponse.json({
      success: true,
      sourceProjectId,
      targetProjectId,
      sourceName: sourceProject.name,
      targetName: targetProject.name,
      moved,
    });
  } catch (error) {
    console.error('POST /api/projects/merge error:', error);
    return NextResponse.json({ error: 'Ошибка при объединении проектов' }, { status: 500 });
  }
}
