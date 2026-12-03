'use client';

import React from 'react';
import { formatDirectorSignature } from '@/lib/formatters';

interface GmailPaginationBarProps {
  projects?: any[];
  users?: any[];
  hideEmployeeFilter?: boolean;
  projectId?: string;
  onProjectChange?: (val: string) => void;
  employeeId?: string;
  onEmployeeChange?: (val: string) => void;
  showApprovedByFilter?: boolean;
  approvedById?: string;
  onApprovedByChange?: (val: string) => void;
  currentUserRole?: string;
  hasActiveFilters?: boolean;
  onResetFilters?: () => void;
  page: number;
  limit: number;
  totalCount: number;
  totalPages: number;
  onLimitChange: (nextLimit: number) => void;
  onPageChange: (nextPage: number) => void;
  showFilters?: boolean;
}

export default function GmailPaginationBar({
  projects = [],
  users = [],
  hideEmployeeFilter = false,
  projectId = 'ALL',
  onProjectChange,
  employeeId = 'ALL',
  onEmployeeChange,
  showApprovedByFilter = false,
  approvedById = 'ALL',
  onApprovedByChange,
  currentUserRole,
  hasActiveFilters = false,
  onResetFilters,
  page,
  limit,
  totalCount,
  totalPages,
  onLimitChange,
  onPageChange,
  showFilters = true,
}: GmailPaginationBarProps) {
  const startItem = totalCount === 0 ? 0 : (page - 1) * limit + 1;
  const endItem = totalCount === 0 ? 0 : Math.min(page * limit, totalCount);
  const rangeText = totalCount === 0 ? '0 из 0' : `${startItem}–${endItem} из ${totalCount}`;

  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '10px',
        padding: '10px 12px',
        background: 'rgba(255,255,255,0.03)',
        border: '1px solid var(--border-color)',
        borderRadius: '8px',
        marginBottom: showFilters ? '12px' : 0,
        marginTop: showFilters ? 0 : '12px',
      }}
    >
      {showFilters ? (
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', flex: '1 1 320px' }}>
          {onProjectChange && (
            <select
              className="form-select"
              value={projectId}
              onChange={(e) => onProjectChange(e.target.value)}
              style={{ flex: '1 1 160px', maxWidth: '240px', fontSize: '0.8rem', padding: '5px 8px', height: '32px' }}
              title="Фильтр по проекту"
            >
              <option value="ALL">📁 Все проекты</option>
              {projects.map((p: any) => (
                <option key={p.id} value={String(p.id)}>
                  📁 {p.name}
                </option>
              ))}
            </select>
          )}

          {!hideEmployeeFilter && onEmployeeChange && (
            <select
              className="form-select"
              value={employeeId}
              onChange={(e) => onEmployeeChange(e.target.value)}
              style={{ flex: '1 1 160px', maxWidth: '240px', fontSize: '0.8rem', padding: '5px 8px', height: '32px' }}
              title="Фильтр по сотруднику"
            >
              <option value="ALL">👤 Все сотрудники</option>
              {users.map((u: any) => (
                <option key={u.id} value={String(u.id)}>
                  👤 {u.name}
                </option>
              ))}
            </select>
          )}

          {showApprovedByFilter && onApprovedByChange && (
            <select
              className="form-select"
              value={approvedById}
              onChange={(e) => onApprovedByChange(e.target.value)}
              style={{ flex: '1 1 170px', maxWidth: '250px', fontSize: '0.8rem', padding: '5px 8px', height: '32px' }}
              title="Фильтр: кто утвердил заявку"
            >
              <option value="ALL">✍️ Утвердил: Все</option>
              {currentUserRole === 'ADMIN' && <option value="ME">✍️ Утвердил я</option>}
              {users
                .filter((u: any) => u.role === 'ADMIN' && (u.name?.includes('Канат') || u.name?.includes('Жанат')))
                .map((d: any) => (
                  <option key={d.id} value={String(d.id)}>
                    ✍️ {formatDirectorSignature(d.name, d.title)}
                  </option>
                ))}
            </select>
          )}

          {hasActiveFilters && onResetFilters && (
            <button
              type="button"
              onClick={onResetFilters}
              className="inline-btn"
              style={{
                background: 'rgba(239, 68, 68, 0.16)',
                color: '#fca5a5',
                border: '1px solid rgba(239, 68, 68, 0.35)',
                fontSize: '0.78rem',
                padding: '5px 10px',
                height: '32px',
              }}
            >
              ✕ Сбросить
            </button>
          )}
        </div>
      ) : (
        <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
          Страница {page} из {Math.max(1, totalPages)}
        </div>
      )}

      <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap', marginLeft: 'auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
          <span>Показывать:</span>
          <select
            className="form-select"
            value={String(limit)}
            onChange={(e) => onLimitChange(Number(e.target.value))}
            style={{ width: '72px', fontSize: '0.78rem', padding: '3px 6px', height: '30px' }}
          >
            <option value="15">15</option>
            <option value="25">25</option>
            <option value="50">50</option>
            <option value="100">100</option>
          </select>
        </div>

        <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-primary)', minWidth: '80px', textAlign: 'center' }}>
          {rangeText}
        </span>

        <div style={{ display: 'flex', gap: '4px' }}>
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => onPageChange(Math.max(1, page - 1))}
            className="inline-btn"
            style={{
              padding: '4px 10px',
              height: '30px',
              background: 'rgba(255,255,255,0.08)',
              color: page <= 1 ? 'rgba(255,255,255,0.28)' : '#fff',
              cursor: page <= 1 ? 'not-allowed' : 'pointer',
              fontWeight: 700,
            }}
            title="Предыдущая страница"
          >
            &lt;
          </button>
          <button
            type="button"
            disabled={page >= totalPages || totalCount === 0}
            onClick={() => onPageChange(Math.min(totalPages, page + 1))}
            className="inline-btn"
            style={{
              padding: '4px 10px',
              height: '30px',
              background: 'rgba(255,255,255,0.08)',
              color: page >= totalPages || totalCount === 0 ? 'rgba(255,255,255,0.28)' : '#fff',
              cursor: page >= totalPages || totalCount === 0 ? 'not-allowed' : 'pointer',
              fontWeight: 700,
            }}
            title="Следующая страница"
          >
            &gt;
          </button>
        </div>
      </div>
    </div>
  );
}
