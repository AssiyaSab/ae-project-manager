import React, { forwardRef } from 'react';
import { formatDate } from '@/lib/formatters';

interface PrintTripCertificateProps {
  trip: any;
}

const PrintTripCertificate = forwardRef<HTMLDivElement, PrintTripCertificateProps>(({ trip }, ref) => {
  if (!trip) return null;

  const start = new Date(trip.startDate);
  const end = new Date(trip.endDate);
  const diffTime = Math.abs(end.getTime() - start.getTime());
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1;
  const daysWord =
    diffDays % 10 === 1 && diffDays % 100 !== 11
      ? 'день'
      : diffDays % 10 >= 2 && diffDays % 10 <= 4 && (diffDays % 100 < 10 || diffDays % 100 >= 20)
      ? 'дня'
      : 'дней';

  const orderDate = formatDate(trip.approvedAt || trip.createdAt);
  const orderNumber = trip.orderNumber?.trim() || '______________';
  const certNumber = trip.certificateNumber?.trim() || '______________';
  const docYear = start.getFullYear() || new Date().getFullYear();

  const isApproved = ['APPROVED_BY_DIRECTOR', 'DOCS_READY', 'PAID', 'DOCS_SUBMITTED', 'APPROVED_FOR_PAYMENT', 'APPROVED', 'COMPLETED'].includes(trip.status);
  const mintBg = '#d9ebe5';

  return (
    <div
      ref={ref}
      className="trip-certificate-page"
      style={{
        padding: '2mm 0',
        fontFamily: '"Times New Roman", Times, serif',
        color: '#000',
        backgroundColor: '#fff',
        width: '100%',
        maxWidth: '190mm',
        minHeight: '274mm',
        margin: '0 auto',
        boxSizing: 'border-box',
        fontSize: '13px',
        lineHeight: 1.36,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        pageBreakInside: 'avoid',
        breakInside: 'avoid',
        WebkitPrintColorAdjust: 'exact',
        printColorAdjust: 'exact',
      }}
    >
      <style>{`
        @media print {
          @page { size: A4 portrait; margin: 8mm 10mm; }
          html, body { background: #ffffff !important; background-color: #ffffff !important; margin: 0 !important; padding: 0 !important; }
          .trip-certificate-page {
            width: 100% !important;
            max-width: 190mm !important;
            min-height: 274mm !important;
            margin: 0 auto !important;
            padding: 0 !important;
            page-break-inside: avoid !important;
            break-inside: avoid !important;
          }
          * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
        }
      `}</style>

      {/* ВЕРХНИЙ БЛОК (Светло-зелёный фон 1С + белые поля) */}
      <div
        style={{
          display: 'flex',
          alignItems: 'stretch',
          backgroundColor: mintBg,
          padding: '14px 16px',
          borderBottom: '1px solid #000',
          marginBottom: '14px',
        }}
      >
        {/* Левая колонка: Штамп, дата, М.П. */}
        <div
          style={{
            width: '30%',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            paddingTop: '82px',
            paddingBottom: '26px',
            paddingRight: '14px',
            textAlign: 'center',
            boxSizing: 'border-box',
          }}
        >
          <div style={{ fontSize: '12px', lineHeight: 1.3 }}>
            Штамп учреждения
            <br />
            (организации)
          </div>

          <div style={{ fontSize: '12.5px', marginTop: '34px', display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '4px' }}>
            <span>от</span>
            <span style={{ backgroundColor: '#fff', padding: '2px 7px', minWidth: '22px', display: 'inline-block' }}>&nbsp;</span>
            <span style={{ backgroundColor: '#fff', padding: '2px 12px', minWidth: '60px', display: 'inline-block' }}>&nbsp;</span>
            <span style={{ backgroundColor: '#fff', padding: '2px 6px', fontWeight: 500 }}>{docYear}</span>
          </div>

          <div style={{ fontSize: '13px', fontWeight: 'bold', marginTop: '48px' }}>
            М.П.
          </div>
        </div>

        {/* Правая колонка с левой вертикальной чертой */}
        <div
          style={{
            width: '70%',
            borderLeft: '1px solid #000',
            paddingLeft: '16px',
            display: 'flex',
            flexDirection: 'column',
            gap: '7px',
            boxSizing: 'border-box',
          }}
        >
          {/* Шапка организации + Штамп ОДОБРЕНО */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
            <div style={{ flex: 1 }}>
              <div style={{ borderBottom: '1px solid #000', paddingBottom: '4px', marginBottom: '3px' }}>
                <div style={{ fontWeight: 'bold', fontSize: '15px', letterSpacing: '0.3px' }}>
                  ТОО &quot;АЗИЯЭНЕРГОАВТОМАТИКА&quot;
                </div>
              </div>
              <div style={{ fontSize: '12px', lineHeight: 1.3 }}>
                г. Алматы, ул. Бокейханова, 53а
                <br />
                тел.: 3862991, 2243162 факс: 3862994
              </div>
            </div>
            {isApproved && (
              <div style={{ border: '1.5px solid #047857', borderRadius: '5px', padding: '5px 9px', color: '#047857', fontSize: '10px', lineHeight: 1.3, textAlign: 'center', fontFamily: 'Arial, sans-serif', backgroundColor: '#fff', flexShrink: 0 }}>
                <div style={{ fontWeight: 'bold', fontSize: '11px', letterSpacing: '0.5px' }}>ОДОБРЕНО</div>
                <div>Быкаев К.Ж. (ЭЦП/система)</div>
                <div>Дата: {orderDate}</div>
              </div>
            )}
          </div>

          {/* Заголовок */}
          <div style={{ fontWeight: 'bold', fontSize: '15px', marginTop: '6px', marginBottom: '4px' }}>
            КОМАНДИРОВОЧНОЕ УДОСТОВЕРЕНИЕ &nbsp; № {certNumber}
          </div>

          {/* Выдано */}
          <div>
            <div style={{ fontSize: '12px', marginBottom: '3px' }}>Выдано</div>
            <div style={{ backgroundColor: '#fff', padding: '5px 8px', fontWeight: 500, fontSize: '13.5px' }}>
              {trip.employee?.name || '________________________'}, {trip.employee?.title || 'специалист'}
            </div>
          </div>

          {/* Командированному в */}
          <div>
            <div style={{ fontSize: '12px', marginBottom: '3px' }}>командированному(й) в</div>
            <div style={{ backgroundColor: '#fff', padding: '5px 8px', fontWeight: 500, fontSize: '13.5px' }}>
              {trip.destination}
            </div>
          </div>

          {/* Срок командировки */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginTop: '3px' }}>
            <span style={{ fontSize: '12px' }}>Срок командировки</span>
            <span style={{ backgroundColor: '#fff', padding: '3px 14px', fontWeight: 500 }}>
              {diffDays} {daysWord}
            </span>
            <span style={{ fontSize: '12px' }}>с</span>
            <span style={{ backgroundColor: '#fff', padding: '3px 12px', fontWeight: 500 }}>
              {formatDate(trip.startDate)}
            </span>
            <span style={{ fontSize: '12px' }}>по</span>
            <span style={{ backgroundColor: '#fff', padding: '3px 12px', fontWeight: 500 }}>
              {formatDate(trip.endDate)}
            </span>
          </div>

          {/* Направляется для */}
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', marginTop: '3px' }}>
            <span style={{ whiteSpace: 'nowrap', fontSize: '12px', paddingTop: '5px' }}>Направляется для</span>
            <span style={{ backgroundColor: '#fff', flex: 1, padding: '5px 8px', minHeight: '28px' }}>
              {trip.purpose || 'решения производственных вопросов'}
            </span>
          </div>

          {/* Разделитель перед Основанием */}
          <div style={{ borderTop: '1px solid #000', marginTop: '6px', paddingTop: '7px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <span style={{ whiteSpace: 'nowrap', fontSize: '12px' }}>Основание: Приказ (распоряжение)</span>
              <span style={{ backgroundColor: '#fff', flex: 1, textAlign: 'center', fontWeight: 500, padding: '3px 8px' }}>
                О командировании
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '10px', marginTop: '5px' }}>
              <span style={{ fontSize: '12px' }}>от</span>
              <span style={{ backgroundColor: '#fff', padding: '3px 12px', minWidth: '88px', textAlign: 'center' }}>{orderDate}</span>
              <span style={{ fontSize: '12px' }}>№</span>
              <span style={{ backgroundColor: '#fff', padding: '3px 12px', minWidth: '72px', textAlign: 'center', fontWeight: 500 }}>{orderNumber}</span>
            </div>
          </div>

          {/* Действительно по предъявлению паспорта */}
          <div style={{ marginTop: '6px', fontSize: '12.5px', fontWeight: 'bold', textAlign: 'center' }}>
            Действительно по предъявлению паспорта
          </div>

          {/* Чистая строка подписи директора (без факсимиле) */}
          <div style={{ marginTop: '14px', paddingBottom: '4px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '13.5px', fontWeight: 'bold' }}>
              <span>Директор ___________________</span>
              <div style={{ flex: 1, backgroundColor: '#fff', padding: '4px 12px', textAlign: 'right' }}>
                К.Ж. Быкаев
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* НИЖНИЙ БЛОК: Светло-зелёная подложка + 8 белых рамочек */}
      <div
        style={{
          backgroundColor: mintBg,
          padding: '14px 16px',
          flex: '1 1 auto',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
        }}
      >
        <div style={{ fontSize: '13px', fontWeight: 'bold', textAlign: 'center', marginBottom: '10px' }}>
          Отметка о выбытии в командировку, прибытии в пункты назначения и выбытии из них:
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', flex: '1 1 auto', justifyContent: 'space-between' }}>
          {[0, 1, 2, 3].map((rowIdx) => (
            <div key={rowIdx} style={{ display: 'flex', gap: '16px' }}>
              {/* Левая рамка: Выбыл из */}
              <div style={{ flex: 1, border: '1px solid #000', backgroundColor: '#fff', padding: '8px 10px', fontSize: '12px', boxSizing: 'border-box' }}>
                <div>Выбыл из ___________________________________</div>
                <div style={{ marginTop: '10px' }}>
                  Подпись __________ &nbsp; &quot;____&quot; _________ {docYear} г.
                </div>
                <div style={{ marginTop: '5px', paddingLeft: '16px', fontSize: '10.5px' }}>
                  печать
                </div>
              </div>

              {/* Правая рамка: Прибыл в */}
              <div style={{ flex: 1, border: '1px solid #000', backgroundColor: '#fff', padding: '8px 10px', fontSize: '12px', boxSizing: 'border-box' }}>
                <div>Прибыл в ___________________________________</div>
                <div style={{ marginTop: '10px' }}>
                  Подпись __________ &nbsp; &quot;____&quot; _________ {docYear} г.
                </div>
                <div style={{ marginTop: '5px', paddingLeft: '16px', fontSize: '10.5px' }}>
                  печать
                </div>
              </div>
            </div>
          ))}
        </div>

        {/* Примечание */}
        <div style={{ marginTop: '12px', fontSize: '11px' }}>
          <strong>Примечание:</strong> &nbsp; при выезде в несколько пунктов отметки о прибытии и выбытии делаются отдельно в каждом из них.
        </div>
      </div>
    </div>
  );
});

PrintTripCertificate.displayName = 'PrintTripCertificate';
export default PrintTripCertificate;
