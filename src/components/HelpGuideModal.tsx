'use client';

import React from 'react';

interface HelpGuideModalProps {
  isOpen: boolean;
  onClose: () => void;
  role?: string;
  userName?: string;
}

const ROLE_LABELS: Record<string, string> = {
  ADMIN: 'Директор',
  MANAGER: 'Руководитель',
  CHIEF_ACCOUNTANT: 'Главный бухгалтер',
  ACCOUNTANT: 'Бухгалтер',
  SUPPLY: 'Снабжение',
  WAREHOUSE: 'Кладовщик',
  ENGINEER: 'Инженер',
  ASSEMBLER: 'Сборщик',
};

export function HelpGuideModal({ isOpen, onClose, role, userName }: HelpGuideModalProps) {
  if (!isOpen) return null;

  const r = role || 'ENGINEER';
  const roleLabel = ROLE_LABELS[r] || 'Сотрудник';
  const isTech = r === 'ENGINEER' || r === 'ASSEMBLER';
  const isSupplyOrWarehouse = r === 'SUPPLY' || r === 'WAREHOUSE';
  const isAccounting = r === 'ACCOUNTANT' || r === 'CHIEF_ACCOUNTANT';
  const isDirectorOrManager = r === 'ADMIN' || r === 'MANAGER';
  const canCreateTripInWeb = ['ADMIN', 'MANAGER', 'ACCOUNTANT', 'CHIEF_ACCOUNTANT'].includes(r);
  const hasDashboard = ['ADMIN', 'CHIEF_ACCOUNTANT', 'ACCOUNTANT', 'MANAGER', 'SUPPLY'].includes(r);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Инструкция по системе"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9998,
        background: 'rgba(2, 6, 23, 0.72)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: '820px',
          maxHeight: '88vh',
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--bg-card)',
          color: 'var(--text-primary)',
          border: '1px solid var(--border-color)',
          borderRadius: '14px',
          boxShadow: '0 24px 60px rgba(0,0,0,0.45)',
          overflow: 'hidden',
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            padding: '16px 20px',
            borderBottom: '1px solid var(--border-color)',
            background: 'var(--bg-input)',
          }}
        >
          <div>
            <h2 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700 }}>
              ❓ Инструкция по работе в AE Project Manager
            </h2>
            <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '3px' }}>
              Адаптировано для роли: <strong>{roleLabel}</strong>
              {userName ? ` (${userName})` : ''}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{
              background: 'rgba(239, 68, 68, 0.14)',
              color: '#f87171',
              border: '1px solid rgba(239, 68, 68, 0.35)',
              borderRadius: '8px',
              padding: '6px 12px',
              fontSize: '0.82rem',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            ✕ Закрыть
          </button>
        </div>

        {/* Scrollable body */}
        <div
          style={{
            padding: '18px 22px',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: '16px',
            fontSize: '0.88rem',
            lineHeight: 1.55,
          }}
        >
          {/* Block 1: Quick Start & Telegram */}
          <section
            style={{
              padding: '14px 16px',
              borderRadius: '10px',
              border: '1px solid var(--border-color)',
              background: 'var(--bg-input)',
            }}
          >
            <h3 style={{ margin: '0 0 8px', fontSize: '0.98rem', color: '#38bdf8' }}>
              1. Быстрый старт и привязка Telegram
            </h3>
            <ul style={{ margin: 0, paddingLeft: '18px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <li>
                <strong>Веб-приложение:</strong> открывайте по ссылке{' '}
                <code>https://ae-project-manager-nu.vercel.app</code>. На компьютере система{' '}
                <strong>обновляется сама</strong> после выхода обновлений (если открыта форма — перезагрузка подождет, пока вы закончите).
              </li>
              <li>
                <strong>Привязка Telegram-бота:</strong> откройте корпоративного бота и нажмите{' '}
                <strong>/start</strong> (или кнопку <strong>🔄 Главное меню (/start)</strong>). Это включит уведомления об одобрении заявок, доверенностях Д-1 и оплатах.
              </li>
              <li>
                <strong>Шпаргалка всегда под рукой в боте:</strong> нажмите кнопку{' '}
                <strong>📖 Инструкция</strong> или отправьте команду <strong>/help</strong>.
              </li>
            </ul>
          </section>

          {/* Block 2: Purchases */}
          <section
            style={{
              padding: '14px 16px',
              borderRadius: '10px',
              border: '1px solid var(--border-color)',
              background: 'var(--bg-input)',
            }}
          >
            <h3 style={{ margin: '0 0 8px', fontSize: '0.98rem', color: '#a78bfa' }}>
              2. Закупки ТМЦ и Услуг (вкладка «🛒 Закупки ТМЦ» и Telegram)
            </h3>
            <ul style={{ margin: 0, paddingLeft: '18px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
              {(isTech || isDirectorOrManager || isSupplyOrWarehouse) && (
                <li>
                  <strong>Подача заявки:</strong> выберите проект, укажите характер заявки —{' '}
                  <strong>📦 ТМЦ (Товар)</strong> или <strong>🛠️ Услуга</strong>, и добавьте позиции кнопкой{' '}
                  <strong>➕ Добавить позицию</strong> (либо загрузите Excel/PDF/фото и нажмите{' '}
                  <strong>✨ Заполнить список из файла</strong>). В Telegram нажмите{' '}
                  <strong>📝 Подать заявку на закупку</strong>.
                </li>
              )}
              <li>
                <strong>Доверенность Д-1 и ЭДО:</strong> для <strong>📦 ТМЦ (Товар)</strong> указывается ФИО сотрудника, который забирает груз, и способ передачи (<strong>Общепринятый вариант</strong> или <strong>По ЭДО</strong>). Для{' '}
                <strong>🛠️ Услуги</strong> доверенность Д-1 <strong>не оформляется</strong> — после оплаты заявка закрывается статусом <strong>✅ УСЛУГА ОПЛАЧЕНА / ВЫПОЛНЕНА</strong>.
              </li>
              <li>
                <strong>Цепочка статусов:</strong>{' '}
                <code>1. НОВАЯ ЗАЯВКА</code> → <code>2. В РАБОТЕ (СНАБЖЕНИЕ)</code> →{' '}
                <code>3. СЧЕТ ГОТОВ (ЖДЕТ ДИРЕКТОРА)</code> → <code>4. НА ОПЛАТЕ</code> →{' '}
                <code>5. ОПЛАЧЕНО</code> / <code>5. ДОВЕРЕННОСТЬ Д-1 ВЫДАНА</code> →{' '}
                <code>6. В ПУТИ</code> → <code>6. ЧАСТИЧНО НА СКЛАДЕ</code> →{' '}
                <code>7. ПРИНЯТО НА СКЛАД</code>.
              </li>
              <li>
                <strong>Приемка товара по доверенности Д-1:</strong> если в заявке вы указаны получателем по доверенности Д-1 (или вы кладовщик / снабженец), после получения груза нажмите{' '}
                <strong>📥 Принять на склад</strong> в приложении или{' '}
                <strong>📥 Принять на склад (+ фото накладной)</strong> в Telegram. Можно принять{' '}
                <strong>полностью</strong> или <strong>частично</strong> (если привезли в несколько партий) с фото накладной.
              </li>
              {isAccounting && (
                <li>
                  <strong>Для бухгалтерии:</strong> во вкладке <strong>📊 Бухгалтерия</strong> отображаются заявки на оплате и таблица доверенностей формы Д-1 (включая статус <code>4. НА ОПЛАТЕ</code>).
                </li>
              )}
            </ul>
          </section>

          {/* Block 3: Business Trips */}
          <section
            style={{
              padding: '14px 16px',
              borderRadius: '10px',
              border: '1px solid var(--border-color)',
              background: 'var(--bg-input)',
            }}
          >
            <h3 style={{ margin: '0 0 8px', fontSize: '0.98rem', color: '#34d399' }}>
              3. Командировки (вкладка «✈️ Командировки» и Telegram)
            </h3>
            <ul style={{ margin: 0, paddingLeft: '18px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
              {!canCreateTripInWeb ? (
                <li>
                  <strong>Подача заявки — только через Telegram-бот:</strong> у инженеров и сборщиков кнопка создания в веб-приложении скрыта. Откройте бота → нажмите{' '}
                  <strong>✈️ Заявка на командировку</strong> → ответьте на 5 вопросов (проект, город, даты выезда и возвращения, цель, транспорт).
                </li>
              ) : (
                <li>
                  <strong>Подача и оформление:</strong> вы можете создавать командировки как в веб-приложении, так и через бота (<strong>✈️ Заявка на командировку</strong>), а также редактировать данные/документы при ошибке и управлять нормами суточных.
                </li>
              )}
              <li>
                <strong>Этапы и документы:</strong> <code>1. ОЖИДАЕТ ДИРЕКТОРА</code> →{' '}
                <code>2. ОДОБРЕНО (ЖДЕТ БУХГАЛТЕРИЮ)</code> →{' '}
                <code>3. ДОКУМЕНТЫ ГОТОВЫ (К ОПЛАТЕ)</code> (здесь можно скачать{' '}
                <strong>Приказ о командировании (PDF)</strong> и{' '}
                <strong>Командировочное удостоверение (PDF)</strong>) → <code>4. ОПЛАЧЕНО</code>.
              </li>
              <li>
                <strong>Закрытие после возвращения:</strong> обязательно поставьте печати о прибытии и выбытии на объекте в Командировочном удостоверении и сдайте его в бухгалтерию (вместе с билетами и документами на проживание, если они были отмечены бухгалтером при оформлении). Итоговый статус:{' '}
                <code>5. ДОКУМЕНТЫ СДАНЫ</code>.
              </li>
            </ul>
          </section>

          {/* Block 4: Tasks, Projects, Tools */}
          <section
            style={{
              padding: '14px 16px',
              borderRadius: '10px',
              border: '1px solid var(--border-color)',
              background: 'var(--bg-input)',
            }}
          >
            <h3 style={{ margin: '0 0 8px', fontSize: '0.98rem', color: '#fbbf24' }}>
              4. Задачи, Проекты и Инструмент
            </h3>
            <ul style={{ margin: 0, paddingLeft: '18px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <li>
                <strong>📋 Мои задачи:</strong> список всех назначенных вам разделов и задач (доступен как в верхнем меню сайта, так и по кнопке <strong>📋 Мои задачи</strong> в Telegram-боте).
              </li>
              <li>
                <strong>📦 Инструменты:</strong> учет выданного оборудования и приборов (в боте — кнопка{' '}
                <strong>🛠 Мой инструмент</strong>).
              </li>
              {hasDashboard && (
                <li>
                  <strong>📊 Дашборд проектов:</strong> карточки проектов можно сворачивать и разворачивать кнопкой{' '}
                  <strong>+ Развернуть все</strong> / <strong>− Свернуть все</strong> или кликом по карточке.
                </li>
              )}
            </ul>
          </section>

          {/* Block 5: FAQ */}
          <section
            style={{
              padding: '14px 16px',
              borderRadius: '10px',
              border: '1px solid rgba(245, 158, 11, 0.35)',
              background: 'rgba(245, 158, 11, 0.08)',
            }}
          >
            <h3 style={{ margin: '0 0 8px', fontSize: '0.98rem', color: '#fb923c' }}>
              5. Важные правила и частые вопросы (FAQ)
            </h3>
            <ul style={{ margin: 0, paddingLeft: '18px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <li>
                <strong>Не нажимайте кнопки дважды:</strong> после клика подождите 1–2 секунды, пока система сохранит данные и отправит уведомления (на кнопке появится индикатор <code>⏳...</code>).
              </li>
              <li>
                <strong>Ошиблись в заявке?</strong> Пока заявка в статусе <code>1. НОВАЯ ЗАЯВКА</code>, сообщите руководителю или снабженцу для правки. В командировке после одобрения ошибки исправляет бухгалтер.
              </li>
              <li>
                <strong>Не приходят уведомления в Telegram?</strong> Нажмите <strong>🔄 Главное меню (/start)</strong> в боте. Если не помогло — обратитесь к администратору для проверки привязки Telegram ID.
              </li>
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}
