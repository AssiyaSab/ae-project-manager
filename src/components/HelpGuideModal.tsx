'use client';

import React from 'react';

interface HelpGuideModalProps {
  isOpen: boolean;
  onClose: () => void;
  role?: string;
  department?: string | null;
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

export function HelpGuideModal({ isOpen, onClose, role, department, userName }: HelpGuideModalProps) {
  if (!isOpen) return null;

  const r = role || 'ENGINEER';
  const deptSuffix =
    r === 'MANAGER'
      ? department === 'KIPIA'
        ? ' • КИПиА'
        : department === 'ELECTRIC'
          ? ' • Электрика'
          : department === 'GENERAL'
            ? ' • Общие'
            : ''
      : '';
  const roleLabel = `${ROLE_LABELS[r] || 'Сотрудник'}${deptSuffix}`;
  const isTech = r === 'ENGINEER' || r === 'ASSEMBLER';
  const isManager = r === 'MANAGER';
  const isSupply = r === 'SUPPLY';
  const isWarehouse = r === 'WAREHOUSE';
  const isAccounting = r === 'ACCOUNTANT' || r === 'CHIEF_ACCOUNTANT';
  const isChiefAccountant = r === 'CHIEF_ACCOUNTANT';
  const isAdmin = r === 'ADMIN';
  const canCreateTripInWeb = ['ADMIN', 'MANAGER', 'ACCOUNTANT', 'CHIEF_ACCOUNTANT', 'ENGINEER'].includes(r);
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
          {/* Block 1: Quick Start, Security & PWA */}
          <section
            style={{
              padding: '14px 16px',
              borderRadius: '10px',
              border: '1px solid var(--border-color)',
              background: 'var(--bg-input)',
            }}
          >
            <h3 style={{ margin: '0 0 8px', fontSize: '0.98rem', color: '#38bdf8' }}>
              1. Быстрый старт, безопасность и установка на телефон
            </h3>
            <ul style={{ margin: 0, paddingLeft: '18px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <li>
                <strong>Безопасность:</strong> это защищённый корпоративный веб-сайт (PWA) в вашем браузере — он{' '}
                <strong>не имеет доступа</strong> к личным файлам телефона, контактам, фотогалерее или банковским приложениям. На компьютере система обновляется сама после выхода новых версий.
              </li>
              <li>
                <strong>Установка на телефон:</strong> на <strong>Android (Chrome)</strong> — <code>⋮</code> →{' '}
                <em>«Добавить на гл. экран» / «Установить приложение»</em>; на <strong>iPhone (Safari)</strong> —{' '}
                <em>«Поделиться»</em> → <em>«На экран „Домой“»</em> → <em>«Добавить»</em>.
              </li>
              <li>
                <strong>Telegram-бот:</strong> нажмите <strong>/start</strong> для привязки уведомлений, а кнопку{' '}
                <strong>📖 Инструкция и установка</strong> (или <strong>/help</strong>) — для получения памятки по вашей роли.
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
              {(isTech || isManager || isSupply || isAdmin) && (
                <li>
                  <strong>Подача заявки и возмещение по чеку:</strong> выберите раздел (<strong>🔧 КИПиА / ⚡ Электрика / 🏢 Общие</strong>) и режим: <strong>🛒 Обычная заявка на закупку</strong> (<code>📦 ТМЦ</code> или <code>🛠️ Услуга</code>) либо <strong>💳 Куплено за свой счет в командировке</strong> (с обязательным фото/PDF чека). Инженеры могут подавать на сайте и в боте; сборщики — через Telegram-бот.
                </li>
              )}
              {isManager && (
                <li>
                  <strong>Для руководителей КИПиА и Электрики:</strong> заявки без счета автоматически уходят сразу в работу отделу снабжения (<code>2. В РАБОТЕ (СНАБЖЕНИЕ)</code>). Заявки с готовым счетом (<strong>⚡ Прикрепить счет сразу</strong>) идут напрямую Директору, а после оплаты вы сами переводите их в статус <strong>🚚 В пути</strong> с указанием даты доставки.
                </li>
              )}
              {isSupply && (
                <li>
                  <strong>Для снабжения:</strong> берите заявки кнопкой <strong>⚙️ Взять в работу</strong> (заявки руководителей КИПиА/Электрики и ваши заявки без счета поступают сразу в <code>IN_SUPPLY</code>). Также вы можете сами заводить заявки напрямую с прикрепленным счетом, поставщиком, сроком поставки, наличием и сотрудником на Д-1 — они сразу уходят Директору (<code>PENDING_PAYMENT_APPROVAL</code>).
                </li>
              )}
              {isAdmin && (
                <li>
                  <strong>Для Директора (Быкаев Канат) и Технического директора (Быкаев Жанат):</strong> оба руководителя имеют полные права утверждения <code>ADMIN</code>; на штампах и в списке заявок фиксируется персональная подпись с должностью (например, <em>«✅ Утверждено: Технический директор Быкаев Жанат»</em>), а в панели фильтров доступен фильтр <strong>✍️ Утвердил</strong>. Вы можете сами создавать заявки на <strong>📦 ТМЦ</strong> и <strong>🛠️ Услуги</strong> с прикреплением счета (<strong>⚡ Прикрепить счет сразу</strong>), выбором поставщика, срока поставки, наличия, комментария и доверенности Д-1 (для ТМЦ) — такие заявки сразу получают статус <code>APPROVED_FOR_PAYMENT</code> (<strong>«4. Утверждено к оплате»</strong>) со штампом одобрения и уходят Главбуху. Заявки без счета уходят сразу в снабжение (<code>IN_SUPPLY</code>).
                </li>
              )}
              {isWarehouse && (
                <li>
                  <strong>Складской режим и приёмка на склад:</strong> заявки сгруппированы по проектам без финансового шума во вкладках{' '}
                  <strong>🚚 Ожидаются к приемке</strong> и <strong>📦 Принято на склад</strong>. В окне приёмки (и в Telegram-боте) можно открыть{' '}
                  <strong>📄 Открыть счёт поставщика</strong> для сверки, указать фактическое количество (при частичной поставке статус станет{' '}
                  <strong>6. ЧАСТИЧНО НА СКЛАДЕ</strong>, а каждая накладная добавится в историю без перезаписи) и прикрепить файл в{' '}
                  <strong>📎 Прикрепить фото / скан накладной</strong> (при бумажной Д-1 файл строго обязателен, при ЭДО поле открыто опционально).
                </li>
              )}
              <li>
                <strong>Услуги (приемка по АВР):</strong> после оплаты (<code>5. ОПЛАЧЕНО / ОЖИДАЕТ АВР</code>){' '}
                <strong>строго сам заявитель</strong> (или <code>ADMIN</code>) нажимает{' '}
                <strong>📄 Принять услугу (Прикрепить АВР)</strong>, загружает скан АВР или отмечает{' '}
                <strong>📡 АВР подписан по ЭДО</strong> → статус <code>✅ ПРИНЯТО ПО АВР</code>.
              </li>
              <li>
                <strong>ТМЦ (Доверенность Д-1 и приемка):</strong> сотрудник, на которого выписана доверенность Д-1 (а также кладовщик и снабженец), при получении груза нажимает{' '}
                <strong>📥 Принять на склад</strong> (полностью или частично) и загружает фото накладной.
              </li>
              {isAccounting && (
                <li>
                  <strong>Для бухгалтерии:</strong> во вкладке <strong>📊 Бухгалтерия</strong> и на счетах отображаются фиолетовые бейджи/штампы Д-1 (включая <code>4. НА ОПЛАТЕ</code>).
                  {isChiefAccountant && ' При наличии счетов/командировок на оплату в верхней панели загорается зеленый индикатор 🔔 Оплата: N.'}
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
                  <strong>Строго через Telegram-бот:</strong> кнопка создания командировки в вебе скрыта. Нажмите{' '}
                  <strong>✈️ Заявка на командировку</strong> в боте, выберите проект, <strong>направление (🔧 КИПиА / ⚡ Электрика / 🏢 Общие)</strong>, город, даты и транспорт.
                </li>
              ) : (
                <li>
                  <strong>Маршрут согласования:</strong> выезды по <strong>🔧 КИПиА</strong> утверждает <em>Канабеков Ерлик</em>, по <strong>⚡ Электрике</strong> — <em>Ан Александр</em>, и они сразу передаются в бухгалтерию (минуя Директора). Направление <strong>🏢 Общие</strong> утверждает <em>Директор</em>.
                </li>
              )}
              <li>
                <strong>Оформление и печать:</strong> после одобрения Директором (зеленый штамп <code>✅ ОДОБРЕНО ДИРЕКТОРОМ</code>) бухгалтерия через <strong>⚙️ Принять в работу</strong> вводит номера Приказа/Удостоверения, отмечает чек-лист закрывающих документов и формирует PDF-бланки (<code>3. ДОКУМЕНТЫ ГОТОВЫ</code>). При ошибке доступна кнопка <strong>✏️ Редактировать документы / данные</strong>.
              </li>
              <li>
                <strong>Оплата и закрытие:</strong> Главный бухгалтер подтверждает оплату (<code>4. ОПЛАЧЕНО</code>). После поездки сотрудник сдает <strong>Командировочное удостоверение с печатями</strong> (и билеты/проживание, если отмечены), а бухгалтер закрывает <strong>📄 Авансовый отчет</strong> (<code>5. ДОКУМЕНТЫ СДАНЫ</code>).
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
                <strong>📋 Мои задачи:</strong> назначенные вам разделы и задачи (на сайте и по кнопке <strong>📋 Мои задачи</strong> в Telegram-боте).
              </li>
              <li>
                <strong>📦 Инструменты:</strong> учет выданного оборудования (в боте — <strong>🛠 Мой инструмент</strong>).
              </li>
              {hasDashboard && (
                <li>
                  <strong>📊 Дашборд проектов:</strong> карточки проектов сворачиваются и разворачиваются кнопками{' '}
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
                <strong>Не нажимайте кнопки дважды:</strong> после клика дождитесь индикатора <code>⏳...</code> и ответа системы (1–2 сек).
              </li>
              <li>
                <strong>Если диалог в боте застрял:</strong> нажмите <strong>🔄 Главное меню (/start)</strong> или отправьте <code>/cancel</code>.
              </li>
              <li>
                <strong>Суточные конфиденциальны:</strong> суммы суточных видны только Директору и Бухгалтерии.
              </li>
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}
