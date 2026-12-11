import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';

export const dynamic = 'force-dynamic';

import { validateAuth, validateAdmin, validateManager, canAccessConfidentialWorks } from '@/lib/auth';
import { deleteBlobsIfUnused } from '@/lib/blobCleanup';

export async function GET(request: Request) {
  const authUser = await validateAuth(request);
  if (!authUser) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const isAdmin = await validateAdmin(request);
  const canSeeConf = canAccessConfidentialWorks(authUser);

  try {
    const projects = await prisma.project.findMany({
      select: {
        id: true,
        name: true,
        description: true,
        status: true,
        budget: true,
        managerId: true,
        createdAt: true,
        updatedAt: true,
        manager: {
          select: { id: true, name: true, role: true, title: true },
        },
        tasks: {
          where: {
            AND: [
              { NOT: { name: { startsWith: '💳 Оплата счета:' } } },
              { NOT: { name: { startsWith: '💳 Оплатить командировочные:' } } },
            ],
          },
          select: {
            id: true,
            projectId: true,
            name: true,
            description: true,
            status: true,
            department: true,
            cost: true,
            assignees: {
              select: { id: true, name: true, role: true, title: true },
            },
            alerts: {
              select: { id: true, text: true, status: true, createdAt: true },
            },
          },
        },
        _count: {
          select: {
            purchaseRequests: canSeeConf ? true : { where: { isConfidential: false } },
            businessTrips: true,
            tasks: true,
            estimateItems: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!isAdmin) {
      const filteredProjects = projects.map(p => ({
        ...p,
        budget: null, // Скрываем бюджет от сотрудников
        tasks: p.tasks.map(t => ({
          ...t,
          cost: null // Скрываем стоимость задач от сотрудников
        }))
      }));
      return NextResponse.json(filteredProjects);
    }

    return NextResponse.json(projects);
  } catch (error) {
    console.error('GET /api/projects error:', error);
    return NextResponse.json({ error: 'Failed to fetch projects' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const authUser = await validateAuth(request);
  if (!authUser || !['ADMIN', 'MANAGER', 'CHIEF_ACCOUNTANT', 'SUPPLY'].includes(authUser.role)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const body = await request.json();
    const { name, description, status, budget, managerId } = body;
    if (!name) {
      return NextResponse.json({ error: 'Name is required' }, { status: 400 });
    }
    const project = await prisma.project.create({
      data: {
        name,
        description,
        status: status || 'DESIGN',
        budget: budget ? parseFloat(budget) : null,
        managerId: managerId ? Number(managerId) : null,
      },
    });
    return NextResponse.json(project);
  } catch (error) {
    console.error('POST /api/projects error:', error);
    return NextResponse.json({ error: 'Failed to create project' }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  if (!(await validateManager(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const body = await request.json();
    const { projectId, name, description, status, budget, managerId } = body;
    if (!projectId) {
      return NextResponse.json({ error: 'projectId is required' }, { status: 400 });
    }
    const project = await prisma.project.update({
      where: { id: Number(projectId) },
      data: {
        ...(name !== undefined && { name }),
        ...(description !== undefined && { description }),
        ...(status !== undefined && { status }),
        ...(budget !== undefined && { budget: budget ? parseFloat(budget) : null }),
        ...(managerId !== undefined && { managerId: managerId ? Number(managerId) : null }),
      },
    });
    return NextResponse.json(project);
  } catch (error) {
    console.error('PATCH /api/projects error:', error);
    return NextResponse.json({ error: 'Failed to update project' }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  if (!(await validateManager(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const { searchParams } = new URL(request.url);
    const projectId = searchParams.get('projectId');
    if (!projectId) {
      return NextResponse.json({ error: 'projectId is required' }, { status: 400 });
    }
    const pid = Number(projectId);
    const [projPurchases, projWaybills, projSubInvoices] = await Promise.all([
      prisma.purchaseRequest.findMany({
        where: { projectId: pid },
        select: {
          fileUrl: true,
          invoiceFileUrl: true,
          stampedFileUrl: true,
          paymentReceiptUrl: true,
          poaFileUrl: true,
          receiptFileUrl: true,
          actFileUrl: true,
          deliveryNoteUrl: true,
        },
      }),
      prisma.purchaseWaybill.findMany({
        where: { purchase: { projectId: pid } },
        select: { fileUrl: true },
      }),
      prisma.purchaseInvoice.findMany({
        where: { purchase: { projectId: pid } },
        select: { fileUrl: true, stampedFileUrl: true },
      }),
    ]);

    const urlsToCleanup: Array<string | null | undefined> = [
      ...projPurchases.flatMap((p) => [
        p.fileUrl,
        p.invoiceFileUrl,
        p.stampedFileUrl,
        p.paymentReceiptUrl,
        p.poaFileUrl,
        p.receiptFileUrl,
        p.actFileUrl,
        p.deliveryNoteUrl,
      ]),
      ...projWaybills.map((w) => w.fileUrl),
      ...projSubInvoices.flatMap((i) => [i.fileUrl, i.stampedFileUrl]),
    ];

    await prisma.project.delete({
      where: { id: pid },
    });
    await deleteBlobsIfUnused(urlsToCleanup);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/projects error:', error);
    return NextResponse.json({ error: 'Failed to delete project' }, { status: 500 });
  }
}
