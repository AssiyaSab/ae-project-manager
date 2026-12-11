import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { isAccountingRole, isChiefAccountingRole, canAccessConfidentialWorks } from '@/lib/tripRules';
export { canAccessConfidentialWorks };

export async function validateAuth(request: Request) {
  const rawLogin = request.headers.get('x-auth-login');
  const rawPassword = request.headers.get('x-auth-password') || request.headers.get('x-admin-password');
  const login = rawLogin ? rawLogin.trim() : null;
  const password = rawPassword ? rawPassword.trim() : null;

  const expectedAdmin = process.env.ADMIN_PASSWORD || 'AE_ADMIN_2026';
  if ((login?.toLowerCase() === 'admin' || !login) && password === expectedAdmin) return { id: 0, role: 'ADMIN' };

  if (login && password) {
    const user = await prisma.user.findFirst({
      where: {
        login: { equals: login, mode: 'insensitive' },
        password,
        isActive: true
      }
    });
    if (user) return user;
  }
  
  // Backward compatibility with generic employee password
  const expectedMember = process.env.MEMBER_PASSWORD || 'AE_EMPLOYEE_2026';
  if (password === expectedMember) return { id: 999, role: 'ENGINEER' };

  return null;
}

export async function validateAdmin(request: Request) {
  const user = await validateAuth(request);
  if (user && user.role === 'ADMIN') return user;
  return null;
}

export async function validateManager(request: Request) {
  const user = await validateAuth(request);
  if (user && (user.role === 'ADMIN' || user.role === 'MANAGER' || isChiefAccountantUser(user))) return user;
  return null;
}

export function isChiefAccountantUser(user: any) {
  return isChiefAccountingRole(user);
}

export function isAccountantUser(user: any) {
  return isAccountingRole(user);
}

export async function validateChiefAccountant(request: Request) {
  const user = await validateAuth(request);
  if (user && isChiefAccountantUser(user)) return user;
  return null;
}

export async function validateApprover(request: Request) {
  const user = await validateAuth(request);
  if (user && (user.role === 'ADMIN' || user.role === 'MANAGER' || isAccountantUser(user))) return user;
  return null;
}

export async function validateWarehouse(request: Request) {
  const user = await validateAuth(request);
  if (user && (user.role === 'ADMIN' || user.role === 'MANAGER' || user.role === 'WAREHOUSE')) return user;
  return null;
}

export async function validateSupply(request: Request) {
  const user = await validateAuth(request);
  if (user && (user.role === 'ADMIN' || user.role === 'MANAGER' || user.role === 'SUPPLY')) return user;
  return null;
}

export async function createAuditLog(userId: number | null, action: string, details: string) {
  if (userId === 0) userId = null; // Admin master password -> null
  try {
    await prisma.auditLog.create({
      data: {
        userId,
        action,
        details
      }
    });
  } catch (error) {
    console.error('Failed to create audit log:', error);
  }
}
