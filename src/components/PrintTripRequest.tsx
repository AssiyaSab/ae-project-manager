import React, { forwardRef } from 'react';
import { formatMoney } from '@/lib/formatters';

interface PrintTripRequestProps {
  trip: any;
  canSeeFinance?: boolean;
}

const ROLE_LABELS: Record<string, string> = {
  ADMIN: 'Директор',
  MANAGER: 'Руководитель',
  CHIEF_ACCOUNTANT: 'Главный бухгалтер',
  ACCOUNTANT: 'Бухгалтер',
  SUPPLY: 'Снабженец',
  WAREHOUSE: 'Кладовщик',
  ENGINEER: 'Инженер',
  ASSEMBLER: 'Сборщик',
};

const PrintTripRequest = forwardRef<HTMLDivElement, PrintTripRequestProps>(({ trip, canSeeFinance = false }, ref) => {
  if (!trip) return null;

  const creationDate = new Date(trip.createdAt);
  const day = String(creationDate.getDate()).padStart(2, '0');
  const monthStr = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'][creationDate.getMonth()];
  const year = creationDate.getFullYear();

  const startStr = new Date(trip.startDate).toLocaleDateString('ru-RU');
  const endStr = new Date(trip.endDate).toLocaleDateString('ru-RU');
  const daysCount = trip.daysCount || 1;

  const isApproved = [
    'APPROVED_BY_DIRECTOR',
    'DOCS_READY',
    'APPROVED_FOR_PAYMENT',
    'APPROVED',
    'PAID',
    'DOCS_SUBMITTED',
    'COMPLETED',
  ].includes(trip.status);

  const fmtDateTime = (d: any) => {
    const dt = new Date(d);
    if (isNaN(dt.getTime())) return '';
    return `${dt.toLocaleDateString('ru-RU')} ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
  };

  const approvalDateStr = fmtDateTime(
    trip.directorApprovedAt || trip.approvedAt || trip.updatedAt || trip.createdAt
  );
  const deptApprovalDateStr = fmtDateTime(
    trip.deptHeadApprovedAt || trip.approvedAt || trip.updatedAt || trip.createdAt
  );
  const isDeptRouted = trip.department === 'KIPIA' || trip.department === 'ELECTRIC';
  const defaultDeptHeadName = trip.department === 'KIPIA' ? 'Канабеков Ерлик' : 'Ан Александр';
  const deptLabel =
    trip.department === 'KIPIA' ? 'КИПиА' : trip.department === 'ELECTRIC' ? 'Электрика' : 'Общие';

  const employeeTitle =
    trip.employee?.title ||
    (trip.employee?.role ? ROLE_LABELS[trip.employee.role] || trip.employee.role : 'Сотрудник ТОО');

  const participantsFormatted =
    Array.isArray(trip.participants) && trip.participants.length > 0
      ? trip.participants
          .map((pt: any) => {
            const emp = pt.employee;
            if (!emp?.name) return null;
            const pos = emp.title || ROLE_LABELS[emp.role] || '';
            return pos ? `${emp.name} (${pos})` : emp.name;
          })
          .filter(Boolean)
          .join(', ')
      : `${trip.employee?.name || 'Сотрудник'}${employeeTitle ? ` (${employeeTitle})` : ''}`;

  const dailyTotal = Number(trip.dailyAllowanceTotal) || 0;
  const accomCost = Number(trip.accommodationCost) || 0;
  const transCost = Number(trip.transportCost) || 0;
  const grandTotal = Number(trip.totalBudget) > 0 ? Number(trip.totalBudget) : Number(trip.budget) || 0;

  return (
    <div
      ref={ref}
      style={{
        padding: '15px 25px',
        fontFamily: '"Times New Roman", Times, serif',
        color: '#000',
        backgroundColor: '#fff',
        width: '100%',
        maxWidth: '185mm',
        margin: '0 auto',
        boxSizing: 'border-box',
      }}
    >
      <style>{`@media print { @page { size: A4; margin: 12mm; } }`}</style>

      {/* Шапка справа (единый стандарт с Заявкой ТМЦ) */}
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '30px' }}>
        <div style={{ width: '320px', textAlign: 'right' }}>
          <div style={{ fontWeight: 'bold' }}>Директору</div>
          <div style={{ fontWeight: 'bold' }}>ТОО «АзияЭнергоАвтоматика»</div>
          <div style={{ fontWeight: 'bold' }}>Быкаеву Канату Женисовичу</div>
          <div style={{ marginTop: '10px' }}>
            от <span style={{ textDecoration: 'underline' }}>{participantsFormatted}</span>
          </div>
          <div style={{ fontSize: '10px', textAlign: 'center', marginTop: '2px', marginRight: '50px' }}>(ФИО / должность)</div>
          <div style={{ marginTop: '10px' }}>« {day} » {monthStr} {year} г.</div>
        </div>
      </div>

      {/* Заголовок */}
      <div style={{ textAlign: 'center', fontWeight: 'bold', fontSize: '18px', marginBottom: '25px' }}>
        ЗАЯВКА<br />
        на командирование #{trip.id}
      </div>

      {/* Тело документа */}
      <div style={{ marginBottom: '20px', lineHeight: '1.7', fontSize: '14px' }}>
        <div>
          <strong>Проект / объект:</strong>{' '}
          <span style={{ textDecoration: 'underline' }}>{trip.project?.name || 'Общие работы / Вне проекта'}</span>
        </div>
        <div>
          <strong>Направление:</strong>{' '}
          <span style={{ textDecoration: 'underline' }}>{deptLabel}</span>
        </div>
        <div>
          <strong>Город / страна назначения:</strong>{' '}
          <span style={{ textDecoration: 'underline' }}>{trip.destination}</span>
        </div>
        <div>
          <strong>Сроки командировки:</strong>{' '}
          <span style={{ textDecoration: 'underline' }}>с {startStr} по {endStr} ({daysCount} дн.)</span>
        </div>
        <div>
          <strong>Цель поездки и транспорт:</strong>{' '}
          <span style={{ textDecoration: 'underline' }}>{trip.purpose}</span>
        </div>
        {trip.orderNumber && (
          <div>
            <strong>Приказ / Удостоверение:</strong>{' '}
            <span>Приказ №{trip.orderNumber}{trip.certificateNumber ? `, Командировочное удостоверение №${trip.certificateNumber}` : ''}</span>
          </div>
        )}
      </div>

      {/* Таблица расходов — СТРОГО ТОЛЬКО для Директора и Бухгалтерии */}
      {canSeeFinance && (
        <>
          <div style={{ marginBottom: '8px', fontWeight: 'bold', fontSize: '13px' }}>
            Расчет командировочных расходов:
          </div>
          {Array.isArray(trip.participants) && trip.participants.length >= 2 ? (() => {
            const parts = trip.participants;
            const pCount = parts.length;
            const hasStored = parts.some(
              (pt: any) =>
                (Number(pt.dailyAllowanceTotal) || 0) > 0 ||
                (Number(pt.transportCost) || 0) > 0 ||
                (Number(pt.accommodationCost) || 0) > 0
            );
            const evenD = Math.round((dailyTotal / pCount) * 100) / 100;
            const evenT = Math.round((transCost / pCount) * 100) / 100;
            const evenA = Math.round((accomCost / pCount) * 100) / 100;
            const rows = parts.map((pt: any, idx: number) => {
              const d = hasStored
                ? Number(pt.dailyAllowanceTotal) || 0
                : idx === pCount - 1
                  ? Math.max(0, Math.round((dailyTotal - evenD * (pCount - 1)) * 100) / 100)
                  : evenD;
              const tr = hasStored
                ? Number(pt.transportCost) || 0
                : idx === pCount - 1
                  ? Math.max(0, Math.round((transCost - evenT * (pCount - 1)) * 100) / 100)
                  : evenT;
              const ac = hasStored
                ? Number(pt.accommodationCost) || 0
                : idx === pCount - 1
                  ? Math.max(0, Math.round((accomCost - evenA * (pCount - 1)) * 100) / 100)
                  : evenA;
              const emp = pt.employee;
              const pos = emp?.title || (emp?.role ? ROLE_LABELS[emp.role] || '' : '');
              return {
                name: `${emp?.name || 'Сотрудник'}${pos ? ` (${pos})` : ''}`,
                daily: d,
                trans: tr,
                accom: ac,
                total: Math.round((d + tr + ac) * 100) / 100,
              };
            });
            const sumDaily = rows.reduce((s: number, r: any) => s + r.daily, 0);
            const sumTrans = rows.reduce((s: number, r: any) => s + r.trans, 0);
            const sumAccom = rows.reduce((s: number, r: any) => s + r.accom, 0);
            const sumAll = rows.reduce((s: number, r: any) => s + r.total, 0);
            return (
              <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '24px', border: '1px solid #000' }}>
                <thead>
                  <tr style={{ backgroundColor: '#f1f5f9', fontSize: '11.5px' }}>
                    <th style={{ border: '1px solid #000', padding: '6px', width: '32px', textAlign: 'center' }}>№</th>
                    <th style={{ border: '1px solid #000', padding: '6px', textAlign: 'left' }}>Сотрудник (ФИО / должность)</th>
                    <th style={{ border: '1px solid #000', padding: '6px', textAlign: 'right' }}>
                      {trip.allowanceMode === 'WEEKLY'
                        ? `Суточные (${Math.min(7, daysCount)}/${daysCount} дн.)`
                        : `Суточные (${daysCount} дн.)`}
                    </th>
                    <th style={{ border: '1px solid #000', padding: '6px', textAlign: 'right' }}>Билеты / проезд</th>
                    <th style={{ border: '1px solid #000', padding: '6px', textAlign: 'right' }}>Проживание</th>
                    <th style={{ border: '1px solid #000', padding: '6px', textAlign: 'right' }}>Итого (₸)</th>
                  </tr>
                </thead>
                <tbody style={{ fontSize: '12px' }}>
                  {rows.map((r: any, idx: number) => (
                    <tr key={idx}>
                      <td style={{ border: '1px solid #000', padding: '6px', textAlign: 'center' }}>{idx + 1}</td>
                      <td style={{ border: '1px solid #000', padding: '6px' }}>{r.name}</td>
                      <td className="tabular-nums" style={{ border: '1px solid #000', padding: '6px', textAlign: 'right' }}>{formatMoney(r.daily)}</td>
                      <td className="tabular-nums" style={{ border: '1px solid #000', padding: '6px', textAlign: 'right' }}>{formatMoney(r.trans)}</td>
                      <td className="tabular-nums" style={{ border: '1px solid #000', padding: '6px', textAlign: 'right' }}>{formatMoney(r.accom)}</td>
                      <td className="tabular-nums" style={{ border: '1px solid #000', padding: '6px', textAlign: 'right', fontWeight: 'bold' }}>{formatMoney(r.total)}</td>
                    </tr>
                  ))}
                  <tr style={{ backgroundColor: '#f8fafc', fontWeight: 'bold' }}>
                    <td colSpan={2} style={{ border: '1px solid #000', padding: '6px', textAlign: 'right' }}>Итого по заявке:</td>
                    <td className="tabular-nums" style={{ border: '1px solid #000', padding: '6px', textAlign: 'right' }}>{formatMoney(sumDaily)}</td>
                    <td className="tabular-nums" style={{ border: '1px solid #000', padding: '6px', textAlign: 'right' }}>{formatMoney(sumTrans)}</td>
                    <td className="tabular-nums" style={{ border: '1px solid #000', padding: '6px', textAlign: 'right' }}>{formatMoney(sumAccom)}</td>
                    <td className="tabular-nums" style={{ border: '1px solid #000', padding: '6px', textAlign: 'right' }}>{formatMoney(sumAll)}</td>
                  </tr>
                </tbody>
              </table>
            );
          })() : (
          <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '24px', border: '1px solid #000' }}>
            <thead>
              <tr style={{ backgroundColor: '#f1f5f9', fontSize: '12px' }}>
                <th style={{ border: '1px solid #000', padding: '7px', width: '45px', textAlign: 'center' }}>№</th>
                <th style={{ border: '1px solid #000', padding: '7px', textAlign: 'left' }}>Статья расходов</th>
                <th style={{ border: '1px solid #000', padding: '7px', width: '150px', textAlign: 'right' }}>Сумма (₸)</th>
              </tr>
            </thead>
            <tbody style={{ fontSize: '13px' }}>
              <tr>
                <td style={{ border: '1px solid #000', padding: '7px', textAlign: 'center' }}>1</td>
                <td style={{ border: '1px solid #000', padding: '7px' }}>
                  {trip.allowanceMode === 'WEEKLY'
                    ? `Суточные — 1-я неделя (${Math.min(7, daysCount)} дн. из ${daysCount} дн.)`
                    : `Суточные (${daysCount} дн.)`}
                </td>
                <td className="tabular-nums" style={{ border: '1px solid #000', padding: '7px', textAlign: 'right' }}>{formatMoney(dailyTotal)}</td>
              </tr>
              <tr>
                <td style={{ border: '1px solid #000', padding: '7px', textAlign: 'center' }}>2</td>
                <td style={{ border: '1px solid #000', padding: '7px' }}>Проживание / гостиница</td>
                <td className="tabular-nums" style={{ border: '1px solid #000', padding: '7px', textAlign: 'right' }}>{formatMoney(accomCost)}</td>
              </tr>
              <tr>
                <td style={{ border: '1px solid #000', padding: '7px', textAlign: 'center' }}>3</td>
                <td style={{ border: '1px solid #000', padding: '7px' }}>Проезд / билеты</td>
                <td className="tabular-nums" style={{ border: '1px solid #000', padding: '7px', textAlign: 'right' }}>{formatMoney(transCost)}</td>
              </tr>
              <tr>
                <td colSpan={2} style={{ border: '1px solid #000', padding: '7px', textAlign: 'right', fontWeight: 'bold' }}>
                  Итого по заявке:
                </td>
                <td style={{ border: '1px solid #000', padding: '7px', textAlign: 'right', fontWeight: 'bold' }}>
                  {formatMoney(grandTotal)}
                </td>
              </tr>
            </tbody>
          </table>
          )}

          {Array.isArray(trip.weeklyTranches) && trip.weeklyTranches.length > 0 && (
            <>
              <div style={{ marginBottom: '8px', fontWeight: 'bold', fontSize: '13px' }}>
                Дополнительные недельные транши (суточные / проживание):
              </div>
              <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '20px', border: '1px solid #000' }}>
                <thead>
                  <tr style={{ backgroundColor: '#f1f5f9', fontSize: '11.5px' }}>
                    <th style={{ border: '1px solid #000', padding: '6px', textAlign: 'left' }}>Период</th>
                    <th style={{ border: '1px solid #000', padding: '6px', textAlign: 'right' }}>Суточные</th>
                    <th style={{ border: '1px solid #000', padding: '6px', textAlign: 'right' }}>Проживание</th>
                    <th style={{ border: '1px solid #000', padding: '6px', textAlign: 'right' }}>Итого (₸)</th>
                    <th style={{ border: '1px solid #000', padding: '6px', textAlign: 'left' }}>Статус / Утверждение</th>
                  </tr>
                </thead>
                <tbody style={{ fontSize: '12px' }}>
                  {trip.weeklyTranches.map((tr: any) => (
                    <tr key={tr.id}>
                      <td style={{ border: '1px solid #000', padding: '6px' }}>{tr.weekLabel} ({tr.daysCount} дн.)</td>
                      <td className="tabular-nums" style={{ border: '1px solid #000', padding: '6px', textAlign: 'right' }}>{formatMoney(tr.dailyAllowance || 0)}</td>
                      <td className="tabular-nums" style={{ border: '1px solid #000', padding: '6px', textAlign: 'right' }}>{formatMoney((tr.accommodationCost || 0) + (tr.otherExpenses || 0))}</td>
                      <td className="tabular-nums" style={{ border: '1px solid #000', padding: '6px', textAlign: 'right', fontWeight: 'bold' }}>{formatMoney(tr.totalAmount || 0)}</td>
                      <td style={{ border: '1px solid #000', padding: '6px' }}>
                        {tr.approvedByName ? (
                          <span style={{ color: '#15803d', fontWeight: 'bold' }}>
                            ✅ ОДОБРЕНО: {tr.approvedByName}{tr.directorApprovedAt ? ` (${fmtDateTime(tr.directorApprovedAt)})` : ''}
                          </span>
                        ) : (
                          <span>{tr.status === 'REJECTED' ? 'Отклонён' : 'Ожидает директора'}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </>
      )}

      {/* Блок согласования (без факсимиле, с зеленым штампом после одобрения) */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '20px', marginTop: '30px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '16px' }}>
          <div>
            {isDeptRouted
              ? `Согласовано (${deptLabel}): __________________ / ${trip.deptHeadName || defaultDeptHeadName} /`
              : `Согласовано: __________________ / ${trip.approvedByName || trip.directorName || 'Директор Быкаев Канат'} /`}
          </div>
          {(isDeptRouted ? (isApproved || Boolean(trip.deptHeadApprovedAt)) : isApproved) && (
            <div
              style={{
                border: '2px solid #16a34a',
                color: '#15803d',
                backgroundColor: '#f0fdf4',
                borderRadius: '6px',
                padding: '8px 14px',
                textAlign: 'center',
                fontFamily: 'Arial, sans-serif',
                lineHeight: 1.35,
              }}
            >
              <div style={{ fontWeight: 800, fontSize: '12px', letterSpacing: '0.6px' }}>
                {isDeptRouted
                  ? `✅ СОГЛАСОВАНО РУКОВОДИТЕЛЕМ НАПРАВЛЕНИЯ (${deptLabel})`
                  : '✅ ОДОБРЕНО ДИРЕКТОРОМ'}
              </div>
              <div style={{ fontWeight: 700, fontSize: '12px', marginTop: '2px' }}>
                {isDeptRouted
                  ? (trip.deptHeadName || defaultDeptHeadName)
                  : (trip.approvedByName || trip.directorName || 'Директор Быкаев Канат')}
              </div>
              <div style={{ fontSize: '10px', marginTop: '2px' }}>
                Дата: {isDeptRouted ? deptApprovalDateStr : approvalDateStr}
              </div>
            </div>
          )}
        </div>
        <div>
          Заявитель / Участники: <span style={{ textDecoration: 'underline' }}>{participantsFormatted}</span>
        </div>
      </div>
    </div>
  );
});

PrintTripRequest.displayName = 'PrintTripRequest';
export default PrintTripRequest;
