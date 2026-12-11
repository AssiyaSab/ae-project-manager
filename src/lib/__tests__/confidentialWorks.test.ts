import { describe, it, expect } from 'vitest';
import { canAccessConfidentialWorks, isEligibleForPoa } from '../tripRules';

describe('canAccessConfidentialWorks', () => {
  it('grants access strictly to Directors, Chief Accountant, and Admin Asiya', () => {
    expect(canAccessConfidentialWorks({ id: 1, role: 'ADMIN', login: 'k.bykayev', name: 'Быкаев Канат' })).toBe(true);
    expect(canAccessConfidentialWorks({ id: 2, role: 'ADMIN', login: 'zh.bykayev', name: 'Быкаев Жанат' })).toBe(true);
    expect(canAccessConfidentialWorks({ id: 17, role: 'ADMIN', login: 'as.bykayeva', name: 'Быкаева Асия' })).toBe(true);
    expect(canAccessConfidentialWorks({ id: 5, role: 'CHIEF_ACCOUNTANT', name: 'Главный бухгалтер' })).toBe(true);
    expect(canAccessConfidentialWorks({ id: 6, role: 'ACCOUNTANT', title: 'Главный бухгалтер' })).toBe(true);
  });

  it('denies access to regular accountant, supply, warehouse, managers, engineers, assemblers, and null', () => {
    expect(canAccessConfidentialWorks(null)).toBe(false);
    expect(canAccessConfidentialWorks(undefined)).toBe(false);
    expect(canAccessConfidentialWorks({ id: 10, role: 'ACCOUNTANT', title: 'Бухгалтер' })).toBe(false);
    expect(canAccessConfidentialWorks({ id: 11, role: 'SUPPLY', title: 'Менеджер по снабжению' })).toBe(false);
    expect(canAccessConfidentialWorks({ id: 12, role: 'WAREHOUSE', title: 'Заведующий складом' })).toBe(false);
    expect(canAccessConfidentialWorks({ id: 13, role: 'MANAGER', department: 'KIPIA', name: 'Канабеков Рахим' })).toBe(false);
    expect(canAccessConfidentialWorks({ id: 14, role: 'ENGINEER', name: 'Дуйсенов Болат' })).toBe(false);
    expect(canAccessConfidentialWorks({ id: 15, role: 'ASSEMBLER', name: 'Сборщик' })).toBe(false);
  });
});

describe('isEligibleForPoa', () => {
  it('excludes confidential works from D-1 POA generation', () => {
    expect(
      isEligibleForPoa({
        type: 'INVOICE',
        isService: false,
        isReimbursement: false,
        isConfidential: true,
        title: 'Монтажные работы',
        invoiceFileUrl: 'https://example.com/inv.pdf',
      })
    ).toBe(false);
  });

  it('allows standard goods invoice for D-1 POA', () => {
    expect(
      isEligibleForPoa({
        type: 'INVOICE',
        isService: false,
        isReimbursement: false,
        isConfidential: false,
        title: 'Кабель ВВГнг',
        invoiceFileUrl: 'https://example.com/inv.pdf',
      })
    ).toBe(true);
  });
});
