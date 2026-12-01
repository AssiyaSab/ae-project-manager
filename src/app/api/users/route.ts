import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';

export const dynamic = 'force-dynamic';

import { validateAuth, validateAdmin, createAuditLog } from '@/lib/auth';

export async function GET(request: Request) {
  if (!(await validateAuth(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const users = await prisma.user.findMany({
      orderBy: { name: 'asc' },
    });
    return NextResponse.json(users);
  } catch (error) {
    console.error('GET /api/users error:', error);
    return NextResponse.json({ error: 'Failed to fetch users' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  if (!(await validateAdmin(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const body = await request.json();
    const { name, phone, role, department, title, login, password, pinCode } = body;
    if (!name || !role) {
      return NextResponse.json({ error: 'Name and role are required' }, { status: 400 });
    }
    const normalizedDept =
      role === 'MANAGER' && ['KIPIA', 'ELECTRIC', 'GENERAL'].includes(department)
        ? department
        : role === 'MANAGER'
          ? 'GENERAL'
          : null;
    const user = await prisma.user.create({
      data: {
        name,
        phone: phone || null,
        role,
        department: normalizedDept,
        title: title || null,
        login: login || null,
        password: password || null,
        pinCode: pinCode || null,
      },
    });
    const currentUser = await validateAuth(request); 
    await createAuditLog(currentUser?.id || null, 'CREATE_USER', `Добавлен сотрудник: ${user.name}`); 
    return NextResponse.json(user);
  } catch (error) {
    console.error('POST /api/users error:', error);
    return NextResponse.json({ error: 'Failed to create user' }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  if (!(await validateAdmin(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const body = await request.json();
    const { userId, name, phone, role, department, title, isActive, login, password, pinCode } = body;
    if (!userId) {
      return NextResponse.json({ error: 'userId is required' }, { status: 400 });
    }
    const normalizedDept =
      role === 'MANAGER'
        ? (['KIPIA', 'ELECTRIC', 'GENERAL'].includes(department) ? department : 'GENERAL')
        : (role !== undefined ? null : undefined);
    const user = await prisma.user.update({
      where: { id: Number(userId) },
      data: {
        ...(name !== undefined && { name }),
        ...(phone !== undefined && { phone: phone || null }),
        ...(role !== undefined && { role }),
        ...(normalizedDept !== undefined && { department: normalizedDept }),
        ...(title !== undefined && { title: title || null }),
        ...(isActive !== undefined && { isActive: Boolean(isActive) }),
        ...(login !== undefined && { login: login || null }),
        ...(password !== undefined && password !== '' && { password }), // Only update password if provided
        ...(pinCode !== undefined && { pinCode: pinCode || null }),
      },
    });
    return NextResponse.json(user);
  } catch (error) {
    console.error('PATCH /api/users error:', error);
    return NextResponse.json({ error: 'Failed to update user' }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  if (!(await validateAdmin(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const { searchParams } = new URL(request.url);
    const userId = searchParams.get('userId');
    if (!userId) {
      return NextResponse.json({ error: 'userId is required' }, { status: 400 });
    }
    const uId = Number(userId);
    // Disconnect user from any projects they manage to avoid FK errors
    await prisma.project.updateMany({
      where: { managerId: uId },
      data: { managerId: null }
    });
    await prisma.user.delete({
      where: { id: uId },
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/users error:', error);
    return NextResponse.json({ error: 'Failed to delete user' }, { status: 500 });
  }
}
