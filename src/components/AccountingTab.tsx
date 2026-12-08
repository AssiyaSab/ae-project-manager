'use client';

import React, { useState, useEffect } from 'react';
import { formatDate, formatMoney } from '@/lib/formatters';
import jsPDF from 'jspdf';
import { useReactToPrint } from 'react-to-print';
import { PRINT_PAGE_STYLE } from '@/lib/printStyles';
import { useRef } from 'react';
import PrintTripOrder from './PrintTripOrder';
import PrintPurchaseRequest from './PrintPurchaseRequest';
import autoTable from 'jspdf-autotable';
import * as XLSX from 'xlsx';
import FilePreviewModal, { formatTelegramOrFileUrl } from './FilePreviewModal';
import DbLoadingIndicator from './DbLoadingIndicator';

export default function AccountingTab({ currentUser, projects, users }: any) {
  const [isLoading, setIsLoading] = useState(true);
  const [previewFile, setPreviewFile] = useState<{ url: string; title: string } | null>(null);
  const [purchases, setPurchases] = useState<any[]>([]);
  const [trips, setTrips] = useState<any[]>([]);
  const [tools, setTools] = useState<any[]>([]);
  const [sales, setSales] = useState<any[]>([]);
  const [accountingTasks, setAccountingTasks] = useState<any[]>([]);

  // Task creation state for Chief Accountant
  const [isTaskModalOpen, setIsTaskModalOpen] = useState(false);
  const [taskName, setTaskName] = useState('');
  const [taskDescription, setTaskDescription] = useState('');
  const [taskProjectId, setTaskProjectId] = useState<number | string>('');
  const [taskAssigneeId, setTaskAssigneeId] = useState<number | string>('');
  const [taskCost, setTaskCost] = useState('');
  const [isCreatingTask, setIsCreatingTask] = useState(false);

  // Modal State for Issuing POA
  const [selectedPurchaseForPoa, setSelectedPurchaseForPoa] = useState<any>(null);
  const [poaNumber, setPoaNumber] = useState('');
  const [poaDate, setPoaDate] = useState(new Date().toISOString().split('T')[0]);
  const [poaIssuedTo, setPoaIssuedTo] = useState('');
  const [poaFileUrl, setPoaFileUrl] = useState('');
  const [isSubmittingPoa, setIsSubmittingPoa] = useState(false);

  const openPoaModal = (purchase: any) => {
    setSelectedPurchaseForPoa(purchase);
    setPoaNumber(purchase.poaNumber || `№ ${purchase.id}-Д`);
    setPoaDate(purchase.poaDate ? new Date(purchase.poaDate).toISOString().split('T')[0] : new Date().toISOString().split('T')[0]);
    setPoaIssuedTo(purchase.poaIssuedTo || purchase.poaEmployeeName || purchase.supplyUser?.name || '');
    setPoaFileUrl(purchase.poaFileUrl || '');
  };

  const handleSavePoa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!poaNumber.trim() || !poaDate || !poaIssuedTo.trim()) {
      alert('Пожалуйста, укажите номер доверенности, дату и сотрудника, кому она выдана');
      return;
    }
    setIsSubmittingPoa(true);
    try {
      const headers = {
        'Content-Type': 'application/json',
        'x-auth-password': pass || '',
        'x-admin-password': pass || '',
        'x-auth-login': typeof window !== 'undefined' ? localStorage.getItem('ae_auth_login') || '' : ''
      };

      const res = await fetch('/api/purchases', {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          id: selectedPurchaseForPoa.id,
          status: 'POA_ISSUED',
          poaNumber: poaNumber.trim(),
          poaDate: poaDate,
          poaIssuedTo: poaIssuedTo.trim(),
          poaFileUrl: poaFileUrl.trim() || null
        })
      });

      if (res.ok) {
        alert(`Доверенность ${poaNumber} успешно зарегистрирована! Снабженец уведомлен в Telegram о возможности забрать товар у поставщика.`);
        setSelectedPurchaseForPoa(null);
        fetchData();
      } else {
        const err = await res.json();
        alert(err.error || 'Ошибка при сохранении доверенности');
      }
    } catch (err) {
      console.error(err);
      alert('Ошибка соединения с сервером');
    } finally {
      setIsSubmittingPoa(false);
    }
  };

  const isChiefAccountant = currentUser?.role === 'ADMIN' || currentUser?.role === 'CHIEF_ACCOUNTANT' || (currentUser?.role === 'ACCOUNTANT' && /главн/i.test(currentUser?.title || ''));
  const accountants = users?.filter((u: any) => u.role === 'ACCOUNTANT' || u.role === 'CHIEF_ACCOUNTANT') || [];

  const quickTemplates = [
    '📜 Выписать доверенность формы Д-1',
    '⚖️ Составить акт сверки с контрагентом',
    '📊 Подготовить отчет / декларацию (ф. 300.00)',
    '💳 Провести банковские платежи в банк-клиенте',
    '🧾 Проверить авансовые отчеты и чеки',
    '📥 Разнести банковскую выписку в 1С',
    '📁 Запросить оригиналы накладных у поставщика'
  ];

  const handleCreateAccountingTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!taskName.trim() || !taskProjectId) {
      alert('Пожалуйста, выберите проект и укажите название задачи');
      return;
    }
    setIsCreatingTask(true);
    try {
      const headers = {
        'Content-Type': 'application/json',
        'x-auth-password': pass || '',
        'x-admin-password': pass || '',
        'x-auth-login': typeof window !== 'undefined' ? localStorage.getItem('ae_auth_login') || '' : ''
      };

      const res = await fetch('/api/tasks', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          projectId: Number(taskProjectId),
          name: taskName.trim(),
          description: taskDescription.trim() || null,
          status: 'PENDING',
          cost: taskCost ? parseFloat(taskCost) : null,
          assigneeIds: taskAssigneeId ? [Number(taskAssigneeId)] : []
        })
      });

      if (res.ok) {
        alert('Поручение успешно создано! Исполнителю направлено уведомление в Telegram.');
        setIsTaskModalOpen(false);
        setTaskName('');
        setTaskDescription('');
        setTaskCost('');
        fetchData();
      } else {
        const err = await res.json();
        alert(err.error || 'Ошибка при создании задачи');
      }
    } catch (err) {
      console.error(err);
      alert('Ошибка соединения с сервером');
    } finally {
      setIsCreatingTask(false);
    }
  };

  const handleUpdateTaskStatus = async (taskId: number, newStatus: string) => {
    try {
      const res = await fetch('/api/tasks', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-password': pass || '',
          'x-auth-password': pass || '',
          'x-auth-login': typeof window !== 'undefined' ? localStorage.getItem('ae_auth_login') || '' : ''
        },
        body: JSON.stringify({ taskId, status: newStatus })
      });
      if (res.ok) {
        fetchData();
      }
    } catch (err) {
      console.error(err);
    }
  };

  const handleDeleteTask = async (taskId: number) => {
    if (!window.confirm('Вы уверены, что хотите удалить эту задачу?')) return;
    try {
      const res = await fetch(`/api/tasks?taskId=${taskId}`, {
        method: 'DELETE',
        headers: {
          'x-admin-password': pass || '',
          'x-auth-password': pass || '',
          'x-auth-login': typeof window !== 'undefined' ? localStorage.getItem('ae_auth_login') || '' : ''
        }
      });
      if (res.ok) {
        fetchData();
      }
    } catch (err) {
      console.error(err);
    }
  };

  const pass = typeof window !== 'undefined' ? localStorage.getItem('ae_admin_password') : '';

  const fetchData = async () => {
    if (!pass) { setIsLoading(false); return; }
    setIsLoading(true);
    try {
      const headers = { 
        'x-auth-password': pass,
        'x-admin-password': pass,
        'x-auth-login': typeof window !== 'undefined' ? localStorage.getItem('ae_auth_login') || '' : ''
      };
      const [pRes, tRes, tlRes, sRes, tasksRes] = await Promise.all([
        fetch('/api/purchases?limit=500', { headers }).then(r => r.json()),
        fetch('/api/trips?limit=500', { headers }).then(r => r.json()),
        fetch('/api/tools', { headers }).then(r => r.json()),
        fetch('/api/sales', { headers }).then(r => r.json()).catch(() => []),
        fetch('/api/tasks?department=accounting', { headers }).then(r => r.json()).catch(() => [])
      ]);
      const pList = Array.isArray(pRes) ? pRes : (Array.isArray(pRes?.items) ? pRes.items : null);
      const tList = Array.isArray(tRes) ? tRes : (Array.isArray(tRes?.items) ? tRes.items : null);
      if (pList) setPurchases(pList);
      if (tList) setTrips(tList);
      if (Array.isArray(tlRes)) setTools(tlRes);
      if (Array.isArray(sRes)) setSales(sRes);
      if (Array.isArray(tasksRes)) setAccountingTasks(tasksRes);
    } catch (e) {
      console.error(e);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, [pass]);

  // Экспорт реестра расходов в Excel (для 1С)
  const exportToExcel = () => {
    try {
      const data = purchases.map(p => ({
        'Дата': formatDate(p.createdAt),
        'ID заявки': p.id,
        'Тип': p.type === 'EXPENSE' ? 'Подотчет / Чек' : 'Счет на ТОО',
        'Направление': p.discipline === 'KIP' ? 'КИПиА' : p.discipline === 'ELECTRO' ? 'Электрика' : 'Общее',
        'ФИО сотрудника': p.requester?.name || 'Неизвестно',
        'Назначение платежа': p.title,
        'Поставщик': p.supplierName || '-',
        'Номер счета': p.invoiceNumber || '-',
        'Сумма (KZT)': p.amount,
        'Срок поставки': p.plannedDeliveryDate ? formatDate(p.plannedDeliveryDate) : '-',
        'Проект': p.project?.name || '-',
        'Номер доверенности Д-1': p.poaNumber || '-',
        'Дата доверенности': p.poaDate ? formatDate(p.poaDate) : '-',
        'Доверенность выдана на': p.poaIssuedTo || '-',
        'Статус': p.status
      }));

      const ws = XLSX.utils.json_to_sheet(data);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Реестр расходов");
      
      const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
      const blob = new Blob([wbout], { type: 'application/octet-stream' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'Reestr_Rashodov_1C.xlsx';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
      
      alert("Реестр расходов успешно выгружен в Excel!");
    } catch (e) {
      console.error(e);
      alert("Произошла ошибка при выгрузке в Excel. Проверьте, установлена ли библиотека xlsx.");
    }
  };

  // Экспорт реестра закрытых продаж оборудования (ONKA / WEG) для проведения накладных в 1С
  const exportSalesToExcel = () => {
    try {
      const closedSales = sales.filter(s => s.status === 'SHIPPED' || s.status === 'PAID');
      const salesToExport = closedSales.length > 0 ? closedSales : sales;

      const data = salesToExport.map(s => ({
        'Номер счета': s.orderNumber,
        'Дата счета': formatDate(s.invoiceDate || s.createdAt),
        'Покупатель': s.customerName,
        'БИН': s.customerBin || '-',
        'Телефон': s.customerPhone || '-',
        'Адрес': s.customerAddress || '-',
        'Бренд': s.brand || 'ONKA',
        'Кол-во позиций': s.items?.length || 0,
        'Сумма без НДС (KZT)': Math.round(((s.totalAmount || 0) - (s.vatAmount || 0)) * 100) / 100,
        'НДС 16% (KZT)': s.vatAmount || 0,
        'Всего с НДС (KZT)': s.totalAmount || 0,
        'Статус оплаты': s.paidAt ? `Оплачено (${formatDate(s.paidAt)})` : (s.status === 'PAID' ? 'Оплачено' : 'Ожидает оплаты'),
        'Статус отгрузки': s.status === 'SHIPPED' ? 'Отгружен (Закрыт)' : s.status,
        'Дата фактической отгрузки': s.shippedAt ? formatDate(s.shippedAt) : '-',
        'Номер доверенности': s.powerOfAttorneyNumber || '-',
        'Дата доверенности': s.powerOfAttorneyDate ? formatDate(s.powerOfAttorneyDate) : '-',
        'ФИО получателя по доверенности': s.issuedToName || '-',
        'Скан доверенности (URL)': s.powerOfAttorneyFileUrl || '-',
        'Кладовщик (отпустил товар)': s.warehouseUser?.name || 'Склад',
      }));

      const ws = XLSX.utils.json_to_sheet(data);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Продажи и доверенности 1С");
      
      const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
      const blob = new Blob([wbout], { type: 'application/octet-stream' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'Reestr_Prodazh_ONKA_WEG_1C.xlsx';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
      
      alert("Реестр закрытых продаж и доверенностей для 1С успешно выгружен в Excel!");
    } catch (e) {
      console.error(e);
      alert("Ошибка при выгрузке реестра продаж в Excel.");
    }
  };

  const handleDeleteTrip = async (id: number) => {
    if (!window.confirm('Вы уверены, что хотите удалить эту командировку?')) return;
    try {
      await fetch('/api/trips?id=' + id, {
        method: 'DELETE',
        headers: { 'x-admin-password': pass || '', 'x-auth-password': pass || '', 'x-auth-login': localStorage.getItem('ae_auth_login') || '' }
      });
      fetchData();
    } catch (e) {
      console.error(e);
    } finally {
      setIsLoading(false);
    }
  };

  const handleDeletePurchase = async (id: number) => {
    if (!window.confirm('Вы уверены, что хотите удалить эту заявку?')) return;
    try {
      await fetch('/api/purchases?id=' + id, {
        method: 'DELETE',
        headers: { 'x-admin-password': pass || '', 'x-auth-password': pass || '', 'x-auth-login': localStorage.getItem('ae_auth_login') || '' }
      });
      fetchData();
    } catch (e) {
      console.error(e);
    } finally {
      setIsLoading(false);
    }
  };

  const handleCancelToolAct = async (id: number) => {
    if (!window.confirm('Вы уверены, что хотите удалить этот акт? Инструмент будет возвращен на склад.')) return;
    try {
      await fetch('/api/tools', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'x-admin-password': pass || '', 'x-auth-password': pass || '', 'x-auth-login': localStorage.getItem('ae_auth_login') || '' },
        body: JSON.stringify({ id, status: 'AVAILABLE' })
      });
      fetchData();
    } catch (e) {
      console.error(e);
    } finally {
      setIsLoading(false);
    }
  };
  // Генерация PDF: Командировочное удостоверение
  const tripPrintRef = useRef(null);
  const [activeTripForPrint, setActiveTripForPrint] = useState<any>(null);
  const handlePrintTrip = useReactToPrint({
    contentRef: tripPrintRef,
    documentTitle: 'Prikaz_O_Komandirovanii',
    pageStyle: PRINT_PAGE_STYLE,
  });

  const purchasePrintRef = useRef(null);
  const [activePurchaseForPrint, setActivePurchaseForPrint] = useState<any>(null);
  const handlePrintPurchase = useReactToPrint({
    contentRef: purchasePrintRef,
    documentTitle: 'Zayavka_Na_Rashody',
    pageStyle: PRINT_PAGE_STYLE,
  });

  const generateTripPDF = (trip: any) => {
    setActiveTripForPrint(trip);
    setTimeout(() => {
      handlePrintTrip();
    }, 100);
  };

  const generatePurchasePDF = (purchase: any) => {
    setActivePurchaseForPrint(purchase);
    setTimeout(() => {
      handlePrintPurchase();
    }, 100);
  };

  const generateToolLogPDF = (tool: any) => {
    const log = tool.logs[0];
    if (!log) return;
    const doc = new jsPDF();
    doc.setFontSize(18);
    doc.text("Akt priema-peredachi TMC", 14, 20);
    
    doc.setFontSize(12);
    doc.text(`Instrument: ${tool.name} (Inv. nomer: ${tool.serialNumber || 'N/A'})`, 14, 40);
    doc.text(`Kategoriya: ${tool.category}`, 14, 50);
    doc.text(`Vydan sotrudniku: ${log.employee?.name || ''}`, 14, 60);
    doc.text(`Proekt/Obekt: ${log.project?.name || '-'}`, 14, 70);
    doc.text(`Data vydachi: ${formatDate(log.issueDate)}`, 14, 80);

    doc.text("Vydal (Sklad): ___________________", 14, 110);
    doc.text("Prijal (Sotrudnik): ___________________", 14, 130);
    
    doc.save(`Akt_Peredachi_TMC_${tool.id}.pdf`);
  };

  if (currentUser?.role !== 'ADMIN' && currentUser?.role !== 'ACCOUNTANT' && currentUser?.role !== 'CHIEF_ACCOUNTANT') {
    return <div style={{ color: 'var(--text-muted)' }}>Доступ к разделу Бухгалтерии есть только у Директора и Бухгалтера.</div>;
  }

  const shippedSalesCount = sales.filter(s => s.status === 'SHIPPED').length;
  const totalSalesRevenue = sales.reduce((sum, s) => sum + (s.totalAmount || 0), 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '30px' }}>
      {isLoading && purchases.length === 0 && trips.length === 0 && <DbLoadingIndicator />}
      
      {/* 1. Модуль интеграции с 1С (Выгрузка расходов и закрытых продаж) */}
      <div className="card">
        <h2 className="card-title" style={{ marginBottom: '15px' }}>📊 Сводные реестры для 1С:Предприятие</h2>
        
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '20px' }}>
          
          {/* Расходы и закупки */}
          <div style={{ background: 'rgba(255,255,255,0.03)', padding: '16px', borderRadius: '8px', border: '1px solid var(--border-color)', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
            <div>
              <div style={{ fontWeight: 700, fontSize: '1rem', color: '#38bdf8', marginBottom: '6px' }}>🛒 Реестр расходов и закупок ТМЦ</div>
              <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem', margin: '0 0 14px 0' }}>
                Включает все безналичные счета поставщиков и подотчетные чеки сотрудников с привязкой к проектам.
              </p>
            </div>
            <button onClick={exportToExcel} className="btn-submit" style={{ margin: 0, padding: '10px 16px', background: '#10b981', color: '#fff', fontWeight: 600 }}>
              📥 Скачать реестр расходов (Excel)
            </button>
          </div>

          {/* Продажи оборудования и доверенности */}
          <div style={{ background: 'rgba(255,255,255,0.03)', padding: '16px', borderRadius: '8px', border: '1px solid var(--border-color)', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
            <div>
              <div style={{ fontWeight: 700, fontSize: '1rem', color: '#a78bfa', marginBottom: '6px' }}>💼 Продажи и доверенности (1С)</div>
              <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem', margin: '0 0 8px 0' }}>
                Закрытые продажи со всеми реквизитами покупателей, номерами и датами доверенностей для проведения расходных накладных в 1С.
              </p>
              <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '14px' }}>
                Всего закрыто отгрузок: <strong style={{ color: '#34d399' }}>{shippedSalesCount}</strong> | Общий оборот: <strong>{totalSalesRevenue.toLocaleString('ru-RU')} ₸</strong>
              </div>
            </div>
            <button onClick={exportSalesToExcel} className="btn-submit" style={{ margin: 0, padding: '10px 16px', background: '#8b5cf6', color: '#fff', fontWeight: 600 }}>
              📥 Скачать продажи и доверенности 1С (Excel)
            </button>
          </div>

        </div>
      </div>

      {/* 2. Поручения и операционные задачи бухгалтерии */}
      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '15px', flexWrap: 'wrap', gap: '10px' }}>
          <div>
            <h2 className="card-title" style={{ margin: 0 }}>📋 Поручения и операционные задачи бухгалтерии</h2>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem', margin: '4px 0 0 0' }}>
              Контроль задач бухгалтеров: сверки, первичка, доверенности, платежи и отчетность
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span style={{ 
              padding: '4px 12px', 
              borderRadius: '12px', 
              background: accountingTasks.filter(t => t.status !== 'DONE').length > 0 ? '#3b82f620' : '#10b98120', 
              color: accountingTasks.filter(t => t.status !== 'DONE').length > 0 ? '#60a5fa' : '#34d399',
              fontSize: '0.85rem',
              fontWeight: 600,
              border: '1px solid currentColor'
            }}>
              {accountingTasks.filter(t => t.status !== 'DONE').length} в работе
            </span>
            {isChiefAccountant && (
              <button
                onClick={() => {
                  setTaskProjectId(projects[0]?.id || '');
                  setTaskAssigneeId(accountants.find((a: any) => a.role === 'ACCOUNTANT')?.id || accountants[0]?.id || '');
                  setIsTaskModalOpen(true);
                }}
                className="btn-submit"
                style={{
                  margin: 0,
                  padding: '8px 16px',
                  background: '#3b82f6',
                  color: '#fff',
                  fontWeight: 600,
                  fontSize: '0.85rem',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  border: 'none',
                  borderRadius: '6px',
                  cursor: 'pointer'
                }}
              >
                ➕ Поручить задачу бухгалтеру
              </button>
            )}
          </div>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.85rem' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border-color)', color: 'var(--text-muted)' }}>
                <th style={{ padding: '10px' }}>Задача / Детали</th>
                <th style={{ padding: '10px' }}>Проект</th>
                <th style={{ padding: '10px' }}>Исполнитель</th>
                <th style={{ padding: '10px', textAlign: 'center' }}>Статус</th>
                <th style={{ padding: '10px', textAlign: 'right' }}>Действия</th>
              </tr>
            </thead>
            <tbody>
              {accountingTasks.map(task => (
                <tr key={task.id} style={{ borderBottom: '1px solid var(--border-color)' }}>
                  <td style={{ padding: '10px' }}>
                    <div style={{ fontWeight: 600, color: 'var(--text-main)' }}>{task.name}</div>
                    {task.description && (
                      <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '2px' }}>
                        {task.description}
                      </div>
                    )}
                  </td>
                  <td style={{ padding: '10px' }}>
                    <span style={{ fontSize: '0.8rem', color: '#38bdf8' }}>{task.project?.name || 'Общий'}</span>
                  </td>
                  <td style={{ padding: '10px' }}>
                    {task.assignees && task.assignees.length > 0 ? (
                      <div>
                        {task.assignees.map((a: any) => (
                          <div key={a.id} style={{ fontWeight: 500 }}>
                            👤 {a.name} <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>({a.title || (a.role === 'CHIEF_ACCOUNTANT' ? 'Главбух' : 'Бухгалтер')})</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>Не назначен</span>
                    )}
                  </td>
                  <td style={{ padding: '10px', textAlign: 'center' }}>
                    {task.status === 'PENDING' && (
                      <span style={{ padding: '3px 8px', borderRadius: '4px', fontSize: '11px', background: '#f59e0b20', color: '#fbbf24', border: '1px solid #f59e0b40' }}>
                        Ожидает
                      </span>
                    )}
                    {task.status === 'IN_PROGRESS' && (
                      <span style={{ padding: '3px 8px', borderRadius: '4px', fontSize: '11px', background: '#3b82f620', color: '#60a5fa', border: '1px solid #3b82f640' }}>
                        В работе
                      </span>
                    )}
                    {task.status === 'DONE' && (
                      <span style={{ padding: '3px 8px', borderRadius: '4px', fontSize: '11px', background: '#10b98120', color: '#34d399', border: '1px solid #10b98140' }}>
                        Выполнено ✅
                      </span>
                    )}
                    {task.status === 'BLOCKED' && (
                      <span style={{ padding: '3px 8px', borderRadius: '4px', fontSize: '11px', background: '#ef444420', color: '#f87171', border: '1px solid #ef444440' }}>
                        Блок ⚠️
                      </span>
                    )}
                  </td>
                  <td style={{ padding: '10px', textAlign: 'right' }}>
                    <div style={{ display: 'flex', gap: '6px', justifyContent: 'flex-end', alignItems: 'center' }}>
                      {task.status !== 'IN_PROGRESS' && task.status !== 'DONE' && (
                        <button
                          onClick={() => handleUpdateTaskStatus(task.id, 'IN_PROGRESS')}
                          className="inline-btn"
                          style={{ padding: '4px 8px', fontSize: '0.75rem', background: '#3b82f620', color: '#60a5fa' }}
                          title="Взять задачу в работу"
                        >
                          ▶️ В работу
                        </button>
                      )}
                      {task.status !== 'DONE' && (
                        <button
                          onClick={() => handleUpdateTaskStatus(task.id, 'DONE')}
                          className="inline-btn"
                          style={{ padding: '4px 8px', fontSize: '0.75rem', background: '#10b98120', color: '#34d399', fontWeight: 600 }}
                          title="Отметить выполненной"
                        >
                          ✅ Готово
                        </button>
                      )}
                      {isChiefAccountant && (
                        <button
                          onClick={() => handleDeleteTask(task.id)}
                          className="inline-btn"
                          style={{ padding: '4px 8px', fontSize: '0.75rem', background: 'rgba(239, 68, 68, 0.1)', color: '#ef4444' }}
                          title="Удалить задачу"
                        >
                          🗑️
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {accountingTasks.length === 0 && (
                <tr>
                  <td colSpan={5} style={{ padding: '20px', textAlign: 'center', color: 'var(--text-muted)' }}>
                    Нет активных поручений для бухгалтерии. Главный бухгалтер может создать задачу с помощью кнопки выше.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 3. Оформление доверенностей формы Д-1 на получение ТМЦ */}
      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '15px' }}>
          <div>
            <h2 className="card-title" style={{ margin: 0 }}>📜 Доверенности формы Д-1 на получение ТМЦ</h2>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem', margin: '4px 0 0 0' }}>
              После оплаты счетов поставщиков бухгалтер оформляет официальную доверенность для снабженца/экспедитора
            </p>
          </div>
          <span className="inline-flex items-center px-3 py-1 rounded-full text-xs font-semibold border border-slate-300 dark:border-slate-600 bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white">
            {purchases.filter(p => p.status === 'PAID_AND_ORDERED').length} ждут доверенности
          </span>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.85rem' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border-color)', color: 'var(--text-muted)' }}>
                <th style={{ padding: '10px' }}>ID / Дата оплаты</th>
                <th style={{ padding: '10px' }}>Проект / ТМЦ</th>
                <th style={{ padding: '10px' }}>Поставщик / Счет</th>
                <th style={{ padding: '10px', textAlign: 'right' }}>Сумма</th>
                <th style={{ padding: '10px', textAlign: 'center' }}>Статус</th>
                <th style={{ padding: '10px' }}>Доверенность (Д-1)</th>
                <th style={{ padding: '10px', textAlign: 'right' }}>Действие</th>
              </tr>
            </thead>
            <tbody>
              {purchases.filter(p => !p.isService && ['APPROVED_FOR_PAYMENT', 'PAID_AND_ORDERED', 'PAID', 'IN_PRODUCTION', 'ON_ORDER', 'POA_ISSUED', 'IN_TRANSIT', 'PARTIALLY_DELIVERED', 'DELIVERED'].includes(p.status)).map(p => (
                <tr key={p.id} style={{ borderBottom: '1px solid var(--border-color)' }}>
                  <td style={{ padding: '10px' }}>
                    <div style={{ fontWeight: 'bold' }}>#{p.id}</div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{p.paidAt ? formatDate(p.paidAt) : formatDate(p.createdAt)}</div>
                  </td>
                  <td style={{ padding: '10px' }}>
                    <div style={{ fontWeight: 600 }}>{p.title}</div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{p.project?.name || 'Без проекта'}</div>
                  </td>
                  <td style={{ padding: '10px' }}>
                    <div>{p.supplierName || 'Поставщик не указан'}</div>
                    {p.invoiceNumber && <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Счет №{p.invoiceNumber}</div>}
                  </td>
                  <td style={{ padding: '10px', textAlign: 'right', fontWeight: 'bold' }}>
                    {formatMoney(p.amount)}
                  </td>
                  <td style={{ padding: '10px', textAlign: 'center' }}>
                    {p.status === 'APPROVED_FOR_PAYMENT' && <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-amber-100 dark:bg-amber-950/60 text-amber-950 dark:text-amber-200 border border-amber-300 dark:border-amber-700">На оплате (ожидает оплаты)</span>}
                    {p.status === 'PAID_AND_ORDERED' && <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-600">Оплачен (Нужна Д-1)</span>}
                    {p.status === 'PAID' && <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-600">Оплачен (Нужна Д-1)</span>}
                    {p.status === 'POA_ISSUED' && <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-600">Доверенность выдана</span>}
                    {p.status === 'IN_TRANSIT' && <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-600">В пути</span>}
                    {p.status === 'PARTIALLY_DELIVERED' && <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-amber-100 dark:bg-amber-950/60 text-amber-950 dark:text-amber-200 border border-amber-300 dark:border-amber-700">Частично на складе</span>}
                    {p.status === 'DELIVERED' && <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-emerald-100 dark:bg-emerald-950/60 text-emerald-950 dark:text-emerald-200 border border-emerald-300 dark:border-emerald-700">Принято на склад</span>}
                  </td>
                  <td style={{ padding: '10px' }}>
                    {Boolean(p.poaEmployeeName || p.poaDeliveryMethod) && (
                      <div style={{
                        marginBottom: '6px',
                        padding: '6px 9px',
                        background: '#3b0764',
                        border: '1px solid #a855f7',
                        borderRadius: '6px',
                        fontSize: '0.74rem',
                        color: '#f3e8ff',
                        fontWeight: 600,
                      }}>
                        🟣 {p.poaEmployeeName ? `Доверенность на: ${p.poaEmployeeName}` : 'Доверенность Д-1'} |{' '}
                        {p.poaDeliveryMethod === 'EDO'
                          ? `По ЭДО (${p.supplierEdoAddress || 'адрес ЭДО не указан'})`
                          : 'Общепринятый вариант (бумажный)'}
                      </div>
                    )}
                    {p.poaNumber ? (
                      <div>
                        <div style={{ fontWeight: 600, color: '#a78bfa' }}>{p.poaNumber} {p.poaDate ? `от ${formatDate(p.poaDate)}` : ''}</div>
                        <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Выдана: {p.poaIssuedTo}</div>
                        {p.poaFileUrl && (
                          <button
                            type="button"
                            onClick={() => setPreviewFile({ url: formatTelegramOrFileUrl(p.poaFileUrl), title: `📑 Доверенность Д-1 (Заявка #${p.id})` })}
                            className="inline-btn"
                            style={{ fontSize: '0.73rem', padding: '2px 7px', background: 'rgba(56, 189, 248, 0.14)', color: '#38bdf8' }}
                          >
                            📑 Скан Д-1
                          </button>
                        )}
                      </div>
                    ) : (
                      <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>Не оформлена</span>
                    )}
                  </td>
                  <td style={{ padding: '10px', textAlign: 'right' }}>
                    {(() => {
                      const canIssuePoa =
                        !p.isService &&
                        !p.poaNumber &&
                        ['ACCOUNTANT', 'CHIEF_ACCOUNTANT'].includes(currentUser?.role) &&
                        currentUser?.id !== p.requesterId;
                      const canEditPoa =
                        !p.isService &&
                        Boolean(p.poaNumber) &&
                        ['ACCOUNTANT', 'CHIEF_ACCOUNTANT'].includes(currentUser?.role) &&
                        currentUser?.id !== p.requesterId;

                      if (canIssuePoa) {
                        return (
                          <button
                            onClick={() => openPoaModal(p)}
                            className="inline-btn"
                            style={{ background: '#8b5cf6', color: '#fff', fontWeight: 600, padding: '6px 12px' }}
                          >
                            📜 Выдать доверенность
                          </button>
                        );
                      }
                      if (canEditPoa) {
                        return (
                          <button
                            onClick={() => openPoaModal(p)}
                            className="inline-btn"
                            style={{ background: 'rgba(255,255,255,0.05)', color: 'var(--text-muted)', padding: '4px 8px', fontSize: '0.75rem' }}
                            title="Редактировать данные доверенности"
                          >
                            Редакт. Д-1
                          </button>
                        );
                      }
                      return (
                        <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                          {p.poaNumber ? 'Оформлена' : 'Только бухгалтер (не автор)'}
                        </span>
                      );
                    })()}
                  </td>
                </tr>
              ))}
              {purchases.filter(p => !p.isService && ['APPROVED_FOR_PAYMENT', 'PAID_AND_ORDERED', 'PAID', 'IN_PRODUCTION', 'ON_ORDER', 'POA_ISSUED', 'IN_TRANSIT', 'PARTIALLY_DELIVERED', 'DELIVERED'].includes(p.status)).length === 0 && (
                <tr>
                  <td colSpan={7} style={{ padding: '20px', textAlign: 'center', color: 'var(--text-muted)' }}>
                    Нет оплаченных счетов, требующих оформления доверенности.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <h2 className="card-title">🖨 Печатные формы (PDF)</h2>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          
          <div>
            <h3 style={{ fontSize: '1rem', marginBottom: '10px' }}>Командировочные удостоверения</h3>
            <div style={{ display: 'flex', gap: '10px', overflowX: 'auto', paddingBottom: '10px' }}>
              {trips.filter(t => t.status === 'APPROVED' || t.status === 'COMPLETED').map(t => (
                <div key={t.id} style={{ padding: '15px', background: 'rgba(255,255,255,0.05)', borderRadius: '8px', minWidth: '250px' }}>
                  <div style={{ fontWeight: 'bold' }}>{t.employee?.name}</div>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '10px' }}>{t.destination} ({formatDate(t.startDate)})</div>
                  <div style={{ display: 'flex', gap: '5px' }}>
                    <button onClick={() => generateTripPDF(t)} className="inline-btn" style={{ background: '#3b82f6', color: '#fff', flex: 1 }}>Скачать PDF</button>
                    <button onClick={() => handleDeleteTrip(t.id)} className="inline-btn" style={{ background: 'rgba(239, 68, 68, 0.1)', color: '#ef4444' }}>🗑️</button>
                  </div>
                </div>
              ))}
              {trips.filter(t => t.status === 'APPROVED' || t.status === 'COMPLETED').length === 0 && <div style={{ color: 'var(--text-muted)' }}>Нет согласованных командировок</div>}
            </div>
          </div>

          <hr style={{ border: 'none', borderTop: '1px solid var(--border-color)' }} />

          <div>
            <h3 style={{ fontSize: '1rem', marginBottom: '10px' }}>Авансовые отчеты (Расходы)</h3>
            <div style={{ display: 'flex', gap: '10px', overflowX: 'auto', paddingBottom: '10px' }}>
              {purchases.filter(p => p.status === 'APPROVED' || p.status === 'PAID').map(p => (
                <div key={p.id} style={{ padding: '15px', background: 'rgba(255,255,255,0.05)', borderRadius: '8px', minWidth: '250px' }}>
                  <div style={{ fontWeight: 'bold' }}>{p.title}</div>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '10px' }}><span className="tabular-nums">{formatMoney(p.amount)}</span> ({p.project?.name})</div>
                  <div style={{ display: 'flex', gap: '5px' }}>
                    <button onClick={() => generatePurchasePDF(p)} className="inline-btn" style={{ background: '#3b82f6', color: '#fff', flex: 1 }}>Скачать PDF</button>
                    <button onClick={() => handleDeletePurchase(p.id)} className="inline-btn" style={{ background: 'rgba(239, 68, 68, 0.1)', color: '#ef4444' }}>🗑️</button>
                  </div>
                </div>
              ))}
              {purchases.filter(p => p.status === 'APPROVED' || p.status === 'PAID').length === 0 && <div style={{ color: 'var(--text-muted)' }}>Нет согласованных закупок</div>}
            </div>
          </div>

          <hr style={{ border: 'none', borderTop: '1px solid var(--border-color)' }} />

          <div>
            <h3 style={{ fontSize: '1rem', marginBottom: '10px' }}>Акты приема-передачи (Инструмент)</h3>
            <div style={{ display: 'flex', gap: '10px', overflowX: 'auto', paddingBottom: '10px' }}>
              {tools.filter(t => t.status === 'IN_USE').map(t => (
                <div key={t.id} style={{ padding: '15px', background: 'rgba(255,255,255,0.05)', borderRadius: '8px', minWidth: '250px' }}>
                  <div style={{ fontWeight: 'bold' }}>{t.name}</div>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '10px' }}>На руках: {t.holder?.name}</div>
                  <div style={{ display: 'flex', gap: '5px' }}>
                    <button onClick={() => generateToolLogPDF(t)} className="inline-btn" style={{ background: '#3b82f6', color: '#fff', flex: 1 }}>Скачать PDF</button>
                    <button onClick={() => handleCancelToolAct(t.id)} className="inline-btn" style={{ background: 'rgba(239, 68, 68, 0.1)', color: '#ef4444' }}>🗑️</button>
                  </div>
                </div>
              ))}
              {tools.filter(t => t.status === 'IN_USE').length === 0 && <div style={{ color: 'var(--text-muted)' }}>Нет выданных инструментов</div>}
            </div>
          </div>        </div>
      </div>
      
      {/* Invisible Print Components */}
      <div style={{ display: 'none' }}>
        <PrintTripOrder ref={tripPrintRef} trip={activeTripForPrint} />
        <PrintPurchaseRequest ref={purchasePrintRef} purchase={activePurchaseForPrint} />
      </div>

      {/* MODAL: ВЫДАЧА ДОВЕРЕННОСТИ ФОРМЫ Д-1 */}
      {selectedPurchaseForPoa && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.85)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000, padding: '20px' }}>
          <div className="card" style={{ maxWidth: '540px', width: '100%', background: 'var(--bg-secondary)', border: '1px solid var(--border-color)', padding: '24px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '15px' }}>
              <h3 style={{ margin: 0, fontSize: '1.2rem', fontWeight: 700, color: 'var(--text-main)' }}>
                📜 Оформление доверенности (форма Д-1)
              </h3>
              <button onClick={() => setSelectedPurchaseForPoa(null)} className="inline-btn" style={{ padding: '4px 10px' }}>✕</button>
            </div>

            <div style={{ background: 'rgba(139, 92, 246, 0.1)', padding: '12px', borderRadius: '8px', border: '1px solid rgba(139, 92, 246, 0.3)', marginBottom: '18px', fontSize: '0.85rem' }}>
              <div>По закупке: <strong>#{selectedPurchaseForPoa.id} — {selectedPurchaseForPoa.title}</strong></div>
              <div>Поставщик: <strong>{selectedPurchaseForPoa.supplierName || 'Поставщик'}</strong> (Счет №{selectedPurchaseForPoa.invoiceNumber || 'б/н'})</div>
              <div>Сумма: <strong className="tabular-nums">{formatMoney(selectedPurchaseForPoa.amount)}</strong></div>
              {Boolean(selectedPurchaseForPoa.poaEmployeeName || selectedPurchaseForPoa.poaDeliveryMethod) && (
                <div style={{ marginTop: '4px', padding: '6px 9px', borderRadius: '6px', background: '#3b0764', border: '1px solid #a855f7', color: '#f3e8ff', fontWeight: 600 }}>
                  🟣 {selectedPurchaseForPoa.poaEmployeeName ? `Доверенность на: ${selectedPurchaseForPoa.poaEmployeeName}` : 'Доверенность Д-1'} |{' '}
                  {selectedPurchaseForPoa.poaDeliveryMethod === 'EDO'
                    ? `По ЭДО (${selectedPurchaseForPoa.supplierEdoAddress || 'адрес ЭДО не указан'})`
                    : 'Общепринятый вариант (бумажный)'}
                </div>
              )}
            </div>

            <form onSubmit={handleSavePoa} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label" style={{ fontSize: '0.8rem' }}>Номер доверенности *</label>
                <input
                  type="text"
                  className="form-input"
                  placeholder="№ 24-Д"
                  value={poaNumber}
                  onChange={e => setPoaNumber(e.target.value)}
                  required
                />
              </div>

              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label" style={{ fontSize: '0.8rem' }}>Дата выдачи доверенности *</label>
                <input
                  type="date"
                  className="form-input"
                  value={poaDate}
                  onChange={e => setPoaDate(e.target.value)}
                  required
                />
              </div>

              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label" style={{ fontSize: '0.8rem' }}>Кому выдана доверенность (ФИО экспедитора / снабженца) *</label>
                <input
                  type="text"
                  className="form-input"
                  placeholder="Иванов Иван Иванович (по удостоверению)"
                  value={poaIssuedTo}
                  onChange={e => setPoaIssuedTo(e.target.value)}
                  required
                  list="employees-list"
                />
                <datalist id="employees-list">
                  {users?.map((u: any) => (
                    <option key={u.id} value={u.name} />
                  ))}
                </datalist>
              </div>

              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label" style={{ fontSize: '0.8rem' }}>Скан / Фото доверенности (ссылка или URL)</label>
                <input
                  type="text"
                  className="form-input"
                  placeholder="https://... или ссылка из Telegram"
                  value={poaFileUrl}
                  onChange={e => setPoaFileUrl(e.target.value)}
                />
                <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '2px', display: 'block' }}>
                  Прикрепите ссылку на подписанный скан документа для снабженца.
                </span>
              </div>

              <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end', marginTop: '10px' }}>
                <button
                  type="button"
                  onClick={() => setSelectedPurchaseForPoa(null)}
                  className="inline-btn"
                  style={{ padding: '8px 16px' }}
                >
                  Отмена
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingPoa}
                  className="btn-submit"
                  style={{ padding: '8px 22px', background: '#8b5cf6', color: '#fff', fontWeight: 700, margin: 0 }}
                >
                  {isSubmittingPoa ? 'Сохранение...' : 'Зарегистрировать доверенность'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: ПОСТАНОВКА ЗАДАЧИ ГЛАВНЫМ БУХГАЛТЕРОМ */}
      {isTaskModalOpen && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.85)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000, padding: '20px' }}>
          <div className="card" style={{ maxWidth: '580px', width: '100%', background: 'var(--bg-secondary)', border: '1px solid var(--border-color)', padding: '24px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '15px' }}>
              <h3 style={{ margin: 0, fontSize: '1.2rem', fontWeight: 700, color: 'var(--text-main)' }}>
                📋 Новое поручение бухгалтеру
              </h3>
              <button onClick={() => setIsTaskModalOpen(false)} className="inline-btn" style={{ padding: '4px 10px' }}>✕</button>
            </div>

            <form onSubmit={handleCreateAccountingTask} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              {/* Проект */}
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label" style={{ fontSize: '0.8rem' }}>Проект / Направление *</label>
                <select
                  className="form-select"
                  value={taskProjectId}
                  onChange={e => setTaskProjectId(e.target.value)}
                  required
                >
                  <option value="">-- Выберите проект --</option>
                  {projects?.map((p: any) => (
                    <option key={p.id} value={p.id}>{p.name} ({p.status})</option>
                  ))}
                </select>
              </div>

              {/* Назначить бухгалтера */}
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label" style={{ fontSize: '0.8rem' }}>Кому поручить (Бухгалтер-исполнитель) *</label>
                <select
                  className="form-select"
                  value={taskAssigneeId}
                  onChange={e => setTaskAssigneeId(e.target.value)}
                  required
                >
                  <option value="">-- Выберите бухгалтера --</option>
                  {accountants.map((u: any) => (
                    <option key={u.id} value={u.id}>
                      {u.name} — {u.title || (u.role === 'CHIEF_ACCOUNTANT' ? 'Главный бухгалтер' : 'Бухгалтер')} {u.telegramId ? '📱 (Telegram)' : ''}
                    </option>
                  ))}
                </select>
              </div>

              {/* Название задачи */}
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label" style={{ fontSize: '0.8rem' }}>Название поручения / задачи *</label>
                <input
                  type="text"
                  className="form-input"
                  placeholder="Например: Сформировать акт сверки с ТОО «Электрокомплект»"
                  value={taskName}
                  onChange={e => setTaskName(e.target.value)}
                  required
                />
                
                {/* Быстрые шаблоны */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '8px' }}>
                  {quickTemplates.map((tpl, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => setTaskName(tpl.replace(/^[^\s]+\s/, ''))}
                      className="inline-btn"
                      style={{ fontSize: '0.72rem', padding: '3px 8px', background: 'rgba(59, 130, 246, 0.1)', color: '#93c5fd', border: '1px solid rgba(59, 130, 246, 0.2)' }}
                    >
                      {tpl}
                    </button>
                  ))}
                </div>
              </div>

              {/* Детали / Описание */}
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label" style={{ fontSize: '0.8rem' }}>Детали поручения, дедлайн, примечания</label>
                <textarea
                  className="form-textarea"
                  rows={3}
                  placeholder="Укажите сроки, ссылки на накладные, контактное лицо контрагента..."
                  value={taskDescription}
                  onChange={e => setTaskDescription(e.target.value)}
                />
              </div>

              {/* Кнопки */}
              <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end', marginTop: '10px' }}>
                <button
                  type="button"
                  onClick={() => setIsTaskModalOpen(false)}
                  className="inline-btn"
                  style={{ padding: '8px 16px' }}
                >
                  Отмена
                </button>
                <button
                  type="submit"
                  disabled={isCreatingTask}
                  className="btn-submit"
                  style={{ padding: '8px 22px', background: '#3b82f6', color: '#fff', fontWeight: 700, margin: 0 }}
                >
                  {isCreatingTask ? 'Назначение...' : 'Поручить задачу'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      <FilePreviewModal file={previewFile} onClose={() => setPreviewFile(null)} />
    </div>
  );
}












