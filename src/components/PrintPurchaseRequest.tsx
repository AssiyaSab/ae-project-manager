import React, { forwardRef } from 'react';
import { formatMoney, formatDirectorSignature } from '@/lib/formatters';

interface PrintPurchaseRequestProps {
  purchase: any;
}

const PrintPurchaseRequest = forwardRef<HTMLDivElement, PrintPurchaseRequestProps>(({ purchase }, ref) => {
  if (!purchase) return null;

  const creationDate = new Date(purchase.createdAt);
  const day = String(creationDate.getDate()).padStart(2, '0');
  const monthStr = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'][creationDate.getMonth()];
  const year = creationDate.getFullYear();

  const isApproved =
    Boolean(purchase.approvedAt) ||
    [
      'APPROVED_FOR_PAYMENT',
      'PAID_AND_ORDERED',
      'IN_PRODUCTION',
      'ON_ORDER',
      'POA_ISSUED',
      'IN_TRANSIT',
      'PARTIALLY_DELIVERED',
      'DELIVERED',
      'AWAITING_ACT',
      'COMPLETED',
      'APPROVED',
      'PAID',
      'PAID_EXPENSE',
    ].includes(purchase.status);

  const directorSign = purchase.approvedByName
    ? formatDirectorSignature(purchase.approvedByName)
    : 'Директор Быкаев Канат';

  const approvalDateStr = new Date(
    purchase.approvedAt || purchase.inWorkAt || purchase.paidAt || purchase.updatedAt || purchase.createdAt
  ).toLocaleDateString('ru-RU');

  return (
    <div ref={ref} style={{ padding: '15px 25px', fontFamily: '"Times New Roman", Times, serif', color: '#000', backgroundColor: '#fff', width: '100%', maxWidth: '185mm', margin: '0 auto', boxSizing: 'border-box' }}>
      <style>{`@media print { @page { size: A4; margin: 12mm; } }`}</style>
      
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '30px' }}>
        <div style={{ width: '320px', textAlign: 'right' }}>
          <div style={{ fontWeight: 'bold' }}>Директору</div>
          <div style={{ fontWeight: 'bold' }}>ТОО «АзияЭнергоАвтоматика»</div>
          <div style={{ fontWeight: 'bold' }}>Быкаеву Канату Женисовичу</div>
          <div style={{ marginTop: '10px' }}>от <span style={{ textDecoration: 'underline' }}>{purchase.requester?.name || 'Руководитель проекта (Администрация)'}</span></div>
          <div style={{ fontSize: '10px', textAlign: 'center', marginTop: '2px', marginRight: '50px' }}>(ФИО)</div>
          <div style={{ marginTop: '5px' }}><span style={{ textDecoration: 'underline' }}>{purchase.requester?.title || (purchase.requester?.role ? ({ ADMIN: 'Директор', MANAGER: 'Руководитель', CHIEF_ACCOUNTANT: 'Главный бухгалтер', ACCOUNTANT: 'Бухгалтер', SUPPLY: 'Снабженец', WAREHOUSE: 'Кладовщик', ENGINEER: 'Инженер', ASSEMBLER: 'Сборщик' }[purchase.requester.role as string] || purchase.requester.role) : 'ГИП / Администрация ТОО')}</span></div>
          <div style={{ fontSize: '10px', textAlign: 'center', marginTop: '2px', marginRight: '50px' }}>(должность)</div>
          <div style={{ marginTop: '10px' }}>« {day} » {monthStr} {year} г.</div>
        </div>
      </div>

      <div style={{ textAlign: 'center', fontWeight: 'bold', fontSize: '18px', marginBottom: '25px' }}>
        ЗАЯВКА<br/>
        {purchase.type === 'EXPENSE' ? 'на подотчетные расходы (чек)' : 'на закупку ТМЦ (счет на оплату)'}
      </div>

      <div style={{ marginBottom: '15px', lineHeight: '1.5' }}>
        В связи с: <span style={{ textDecoration: 'underline' }}>{purchase.title} {purchase.project ? `(Проект: ${purchase.project.name})` : ''}</span>
        {purchase.discipline === 'KIP' && <span style={{ marginLeft: '8px', fontWeight: 'bold' }}>[Направление: КИПиА]</span>}
        {purchase.discipline === 'ELECTRO' && <span style={{ marginLeft: '8px', fontWeight: 'bold' }}>[Направление: Электрика]</span>}
      </div>

      {purchase.supplierName && (
        <div style={{ marginBottom: '15px', padding: '10px', background: '#f8fafc', border: '1px solid #cbd5e1', fontSize: '13px' }}>
          <div><strong>Поставщик:</strong> {purchase.supplierName}</div>
          {purchase.invoiceNumber && <div><strong>Счет на оплату:</strong> № {purchase.invoiceNumber} {purchase.invoiceDate ? `от ${new Date(purchase.invoiceDate).toLocaleDateString('ru-RU')}` : ''}</div>}
          {purchase.plannedDeliveryDate && <div><strong>Срок поставки:</strong> до {new Date(purchase.plannedDeliveryDate).toLocaleDateString('ru-RU')}</div>}
          {purchase.supplyComment && <div><strong>Условия снабжения:</strong> {purchase.supplyComment}</div>}
        </div>
      )}

      <div style={{ marginBottom: '10px' }}>
        Прошу оплатить следующие расходы:
      </div>

      <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '20px', border: '1px solid #000' }}>
        {purchase.items && purchase.items.length > 0 ? (
          <>
            <thead>
              <tr style={{ backgroundColor: '#f1f5f9', fontSize: '12px' }}>
                <th style={{ border: '1px solid #000', padding: '6px', width: '35px', textAlign: 'center' }}>№</th>
                <th style={{ border: '1px solid #000', padding: '6px', textAlign: 'left' }}>Наименование и характеристики ТМЦ</th>
                <th style={{ border: '1px solid #000', padding: '6px', width: '70px', textAlign: 'center' }}>Кол-во</th>
                <th style={{ border: '1px solid #000', padding: '6px', width: '55px', textAlign: 'center' }}>Ед.</th>
                <th style={{ border: '1px solid #000', padding: '6px', width: '90px', textAlign: 'right' }}>Цена (₸)</th>
                <th style={{ border: '1px solid #000', padding: '6px', width: '105px', textAlign: 'right' }}>Сумма (₸)</th>
              </tr>
            </thead>
            <tbody style={{ fontSize: '12px' }}>
              {purchase.items.map((item: any, idx: number) => {
                const itemTotal = item.total > 0 ? item.total : (item.price > 0 ? item.price * item.quantity : 0);
                return (
                  <tr key={item.id || idx}>
                    <td style={{ border: '1px solid #000', padding: '6px', textAlign: 'center' }}>{idx + 1}</td>
                    <td style={{ border: '1px solid #000', padding: '6px' }}>{item.name}</td>
                    <td style={{ border: '1px solid #000', padding: '6px', textAlign: 'center' }}>{item.quantity}</td>
                    <td style={{ border: '1px solid #000', padding: '6px', textAlign: 'center' }}>{item.unit || 'шт'}</td>
                    <td style={{ border: '1px solid #000', padding: '6px', textAlign: 'right' }}>
                      {item.price > 0 ? formatMoney(item.price, false) : '—'}
                    </td>
                    <td style={{ border: '1px solid #000', padding: '6px', textAlign: 'right' }}>
                      {itemTotal > 0 ? formatMoney(itemTotal, false) : '—'}
                    </td>
                  </tr>
                );
              })}
              <tr>
                <td colSpan={5} style={{ border: '1px solid #000', padding: '6px', textAlign: 'right', fontWeight: 'bold' }}>
                  Итого по заявке:
                </td>
                <td style={{ border: '1px solid #000', padding: '6px', textAlign: 'right', fontWeight: 'bold' }}>
                  {formatMoney(purchase.amount || 0)}
                </td>
              </tr>
            </tbody>
          </>
        ) : (
          <>
            <thead>
              <tr>
                <th style={{ border: '1px solid #000', padding: '8px', width: '50px' }}>№ п/п</th>
                <th style={{ border: '1px solid #000', padding: '8px' }}>Наименование / Расходы</th>
                <th style={{ border: '1px solid #000', padding: '8px', width: '150px' }}>Сумма (KZT)</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td style={{ border: '1px solid #000', padding: '8px', textAlign: 'center' }}>1</td>
                <td style={{ border: '1px solid #000', padding: '8px' }}>
                  {purchase.title}
                  {purchase.supplierName ? ` (Поставщик: ${purchase.supplierName})` : ''}
                </td>
                <td style={{ border: '1px solid #000', padding: '8px', textAlign: 'right', fontWeight: 'bold' }}>
                  {formatMoney(purchase.amount || 0, false)}
                </td>
              </tr>
              <tr>
                <td colSpan={2} style={{ border: '1px solid #000', padding: '8px', textAlign: 'right', fontWeight: 'bold' }}>Общая сумма:</td>
                <td style={{ border: '1px solid #000', padding: '8px', textAlign: 'right', fontWeight: 'bold' }}>
                  {formatMoney(purchase.amount || 0)}
                </td>
              </tr>
            </tbody>
          </>
        )}
      </table>

      {/* Приложение / Ссылка на спецификацию/Google Диск */}
      {purchase.fileUrl && (
        <div style={{ marginTop: '15px', marginBottom: '25px', padding: '8px 12px', background: '#f8fafc', border: '1px dashed #94a3b8', fontSize: '11px', color: '#334155' }}>
          <strong>Приложение:</strong> Спецификация / Каталог ТМЦ:
          <div style={{ marginTop: '4px', wordBreak: 'break-all', color: '#1d4ed8' }}>
            {purchase.fileUrl}
          </div>
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '28px', marginTop: '36px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '16px' }}>
          <div>
            Согласовано: __________________ / {directorSign} /
          </div>
          {isApproved && (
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
                ✅ ОДОБРЕНО ДИРЕКТОРОМ
              </div>
              <div style={{ fontWeight: 700, fontSize: '12px', marginTop: '2px' }}>
                {directorSign}
              </div>
              <div style={{ fontSize: '10px', marginTop: '2px' }}>
                Дата: {approvalDateStr}
              </div>
            </div>
          )}
        </div>
        <div>
          Выдано / Оплачено: &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; __________________ / __________________ /
        </div>
      </div>

    </div>
  );
});

PrintPurchaseRequest.displayName = 'PrintPurchaseRequest';
export default PrintPurchaseRequest;
