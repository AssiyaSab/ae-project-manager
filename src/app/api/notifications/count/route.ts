import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { validateAuth, isChiefAccountantUser, canAccessConfidentialWorks } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const user = await validateAuth(request);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const notAutoPayment = [
      { NOT: { name: { startsWith: '💳 Оплата счета:' } } },
      { NOT: { name: { startsWith: '💳 Оплатить командировочные:' } } },
    ];
    const taskWhere: any =
      user.role === 'ADMIN'
        ? { status: { not: 'DONE' }, AND: notAutoPayment }
        : {
            status: { not: 'DONE' },
            assignees: { some: { id: user.id } },
            AND: notAutoPayment,
          };

    const activeTasksCount = await prisma.task.count({ where: taskWhere });
    let pendingItemsCount = 0;

    if (isChiefAccountantUser(user) || user.role === 'ADMIN') {
      const canSeeConf = canAccessConfidentialWorks(user);
      const [purCount, invCount, tripCount] = await Promise.all([
        prisma.purchaseRequest.count({
          where: {
            status: { in: ['APPROVED_FOR_PAYMENT', 'APPROVED_EXPENSE'] },
            ...(!canSeeConf ? { isConfidential: false } : {}),
          },
        }),
        prisma.purchaseInvoice.count({
          where: {
            status: 'APPROVED_FOR_PAYMENT',
            ...(!canSeeConf ? { purchase: { isConfidential: false } } : {}),
          },
        }),
        prisma.businessTrip.count({
          where: { status: 'DOCS_READY' },
        }),
      ]);
      pendingItemsCount = purCount + invCount + tripCount;
    } else if (user.role === 'WAREHOUSE') {
      pendingItemsCount = await prisma.purchaseRequest.count({
        where: {
          isConfidential: false,
          isService: false,
          status: { in: ['IN_TRANSIT', 'PARTIALLY_DELIVERED'] },
        },
      });
    } else if (user.role === 'MANAGER') {
      const userDept = (user as any).department;
      const deptFilter =
        userDept === 'KIPIA' || userDept === 'ELECTRIC' ? { department: userDept } : {};
      const [purCount, tripCount] = await Promise.all([
        prisma.purchaseRequest.count({
          where: { isConfidential: false, status: 'PENDING_DEPARTMENT_HEAD', deptHeadApprovedAt: null, ...deptFilter },
        }),
        prisma.businessTrip.count({
          where: { status: 'PENDING_DEPARTMENT_HEAD', deptHeadApprovedAt: null, ...deptFilter },
        }),
      ]);
      pendingItemsCount = purCount + tripCount;
    } else if (user.role === 'SUPPLY') {
      pendingItemsCount = await prisma.purchaseRequest.count({
        where: {
          isConfidential: false,
          status: {
            in: [
              'NEW',
              'IN_SUPPLY',
              'IN_PROCUREMENT',
              'PENDING_PAYMENT_APPROVAL',
              'APPROVED_FOR_PAYMENT',
              'PAID',
              'PAID_AND_ORDERED',
              'PARTIALLY_DELIVERED',
            ],
          },
        },
      });
    }

    return NextResponse.json({
      activeTasksCount,
      pendingItemsCount,
      totalCount: Math.max(activeTasksCount, pendingItemsCount),
    });
  } catch (err) {
    console.error('GET /api/notifications/count error:', err);
    return NextResponse.json({ error: 'Failed to count notifications' }, { status: 500 });
  }
}
