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
import DbLoadingIndicator, { InlineClockSpinner } from './DbLoadingIndicator';
import { computeTripFinancials, isAccountingRole, isChiefAccountingRole, isEligibleForPoa } from '@/lib/tripRules';
import { useToast } from './ToastProvider';

export default function AccountingTab({
  currentUser,
  projects,
  users,
  onNavigateToPurchase,
  onNavigateToTrip,
}: any) {
  const { showToast } = useToast();
  const [isLoading, setIsLoading] = useState(true);
  const [accountingSubTab, setAccountingSubTab] = useState<'TASKS' | 'ARCHIVE'>('TASKS');
  const [exportPeriod, setExportPeriod] = useState<'current_month' | 'prev_month' | 'all'>('current_month');
  const [isExporting1c, setIsExporting1c] = useState(false);
  const [actionLoadingKey, setActionLoadingKey] = useState<string | null>(null);

  // Archive filters
  const [archiveSearch, setArchiveSearch] = useState('');
  const [archivePeriod, setArchivePeriod] = useState<'all' | 'current_month' | 'prev_month'>('all');
  const [archiveType, setArchiveType] = useState<'ALL' | 'PURCHASE' | 'TRIP'>('ALL');
  const [archiveClosing, setArchiveClosing] = useState<'ALL' | 'EDO' | 'PAPER'>('ALL');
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

  const isChiefAccountant = isChiefAccountingRole(currentUser);
  const hasAccountingAccess = isAccountingRole(currentUser);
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

  const getAuthHeaders = () => ({
    'Content-Type': 'application/json',
    'x-auth-password': pass || '',
    'x-admin-password': pass || '',
    'x-auth-login': typeof window !== 'undefined' ? localStorage.getItem('ae_auth_login') || '' : '',
  });

  // Серверная выгрузка сводного реестра 1С (3 листа: Закупки, Командировочные, Доверенности)
  const handleExport1cExcel = async () => {
    if (isExporting1c) return;
    setIsExporting1c(true);
    try {
      const res = await fetch(`/api/accounting/export-1c?period=${exportPeriod}`, {
        headers: {
          'x-auth-password': pass || '',
          'x-admin-password': pass || '',
          'x-auth-login': typeof window !== 'undefined' ? localStorage.getItem('ae_auth_login') || '' : '',
        },
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        showToast(err.error || 'Ошибка выгрузки реестра 1С', 'error');
        return;
      }
      const blob = await res.blob();
      const dateStr = new Date().toISOString().slice(0, 10);
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Reestr_1C_${exportPeriod}_${dateStr}.xlsx`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
      showToast('📊 Сводный реестр для 1С скачан', 'success');
    } catch (e) {
      console.error(e);
      showToast('Ошибка сети при выгрузке реестра 1С', 'error');
    } finally {
      setIsExporting1c(false);
    }
  };

  const runQuickAction = async (key: string, url: string, body: any, successMsg: string) => {
    if (actionLoadingKey) return;
    setActionLoadingKey(key);
    try {
      const res = await fetch(url, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || 'Не удалось выполнить действие', 'error');
        return;
      }
      showToast(successMsg, 'success');
      fetchData();
    } catch (err) {
      console.error(err);
      showToast('Ошибка соединения с сервером', 'error');
    } finally {
      setActionLoadingKey(null);
    }
  };

  // Экспорт реестра расходов в Excel (для 1С)
  const exportToExcel = () => {
    try {
      const data = purchases.map(p => ({
        'Дата': formatDate(p.createdAt),
        'ID заявки': p.id,
        'Тип': p.type === 'NO_RECEIPT_TRANSFER' ? 'На счёт (без чеков)' : p.type === 'EXPENSE' ? 'Подотчет / Чек' : 'Счет на ТОО',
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

  if (!hasAccountingAccess) {
    return <div style={{ color: 'var(--text-muted)' }}>Доступ к разделу Бухгалтерии есть только у Директора и Бухгалтера.</div>;
  }

  const shippedSalesCount = sales.filter(s => s.status === 'SHIPPED').length;
  const totalSalesRevenue = sales.reduce((sum, s) => sum + (s.totalAmount || 0), 0);

  // Динамические задачи бухгалтерии из реальных заявок (без дублей в Task)
  const paymentPurchases = purchases.filter((p) => ['APPROVED_FOR_PAYMENT', 'APPROVED_EXPENSE'].includes(p.status));
  const closingPurchases = purchases.filter((p) => p.status === 'RECEIVED_PENDING_DOCS');
  const paymentTrips = trips.filter((t) => ['DOCS_READY', 'APPROVED_FOR_PAYMENT', 'APPROVED'].includes(t.status));
  const closingTrips = trips.filter((t) => t.status === 'PAID');
  const paymentTranches = trips.flatMap((t) =>
    (t.weeklyTranches || [])
      .filter((tr: any) => tr.status === 'APPROVED_BY_DIRECTOR')
      .map((tr: any) => ({ ...tr, trip: t }))
  );
  const paymentAccommodations = trips.flatMap((t) =>
    (t.accommodationRequests || [])
      .filter((acc: any) => acc.status === 'APPROVED_BY_DIRECTOR')
      .map((acc: any) => ({ ...acc, trip: t }))
  );
  const manualAccountingTasks = accountingTasks.filter(
    (t) =>
      t.status !== 'DONE' &&
      !String(t.name || '').startsWith('💳 Оплата счета:') &&
      !String(t.name || '').startsWith('💳 Оплатить командировочные:')
  );

  const totalDynamicTasksCount =
    paymentPurchases.length +
    paymentTrips.length +
    paymentTranches.length +
    paymentAccommodations.length +
    closingPurchases.length +
    closingTrips.length +
    manualAccountingTasks.length;

  // Единый финансовый архив (оплаченные и завершённые закупки и командировки)
  const archivePaidPurchaseStatuses = new Set([
    'PAID',
    'PAID_AND_ORDERED',
    'POA_ISSUED',
    'IN_TRANSIT',
    'PARTIALLY_DELIVERED',
    'RECEIVED_PENDING_DOCS',
    'DELIVERED',
    'AWAITING_ACT',
    'COMPLETED',
    'PAID_EXPENSE',
  ]);
  const archivePaidTripStatuses = new Set(['PAID', 'DOCS_SUBMITTED', 'COMPLETED']);

  const nowDate = new Date();
  const curMonthStart = new Date(nowDate.getFullYear(), nowDate.getMonth(), 1);
  const prevMonthStart = new Date(nowDate.getFullYear(), nowDate.getMonth() - 1, 1);

  const matchesArchivePeriod = (rawDate: any) => {
    if (archivePeriod === 'all') return true;
    const d = new Date(rawDate);
    if (isNaN(d.getTime())) return false;
    if (archivePeriod === 'current_month') return d >= curMonthStart;
    if (archivePeriod === 'prev_month') return d >= prevMonthStart && d < curMonthStart;
    return true;
  };

  const normalizedArchiveSearch = archiveSearch.trim().toLowerCase();
  const archiveEntries = [
    ...purchases
      .filter((p) => archivePaidPurchaseStatuses.has(p.status))
      .map((p) => ({
        kind: 'PURCHASE' as const,
        id: p.id,
        sortDate: new Date(p.paidAt || p.deliveredAt || p.createdAt).getTime(),
        displayDate: p.paidAt || p.createdAt,
        title: p.title,
        project: p.project?.name || 'Без проекта',
        counterparty: p.supplierName || p.requester?.name || '-',
        invoiceNumber: p.invoiceNumber || '',
        employee: p.requester?.name || '',
        amount: Number(p.amount) || 0,
        status: p.status,
        closingType: p.closingDocType === 'EDO' ? 'EDO' : p.closingDocType === 'PAPER_FROM_WAREHOUSE' ? 'PAPER' : 'OTHER',
        raw: p,
      })),
    ...trips
      .filter((t) => archivePaidTripStatuses.has(t.status))
      .map((t) => ({
        kind: 'TRIP' as const,
        id: t.id,
        sortDate: new Date(t.startDate || t.createdAt).getTime(),
        displayDate: t.startDate || t.createdAt,
        title: `${t.destination} — ${t.purpose || 'Командировка'}`,
        project: t.project?.name || 'Без проекта',
        counterparty: t.employee?.name || '-',
        invoiceNumber: t.orderNumber || '',
        employee: t.employee?.name || '',
        amount: computeTripFinancials(t).grandTotal,
        status: t.status,
        closingType: t.status === 'DOCS_SUBMITTED' || t.status === 'COMPLETED' ? 'PAPER' : 'OTHER',
        raw: t,
      })),
  ]
    .filter((entry) => {
      if (archiveType !== 'ALL' && entry.kind !== archiveType) return false;
      if (!matchesArchivePeriod(entry.displayDate)) return false;
      if (archiveClosing === 'EDO' && entry.closingType !== 'EDO') return false;
      if (archiveClosing === 'PAPER' && entry.closingType !== 'PAPER') return false;
      if (!normalizedArchiveSearch) return true;
      const hay = [
        `#${entry.id}`,
        String(entry.id),
        entry.title,
        entry.project,
        entry.counterparty,
        entry.invoiceNumber,
        entry.employee,
        String(entry.amount),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(normalizedArchiveSearch);
    })
    .sort((a, b) => b.sortDate - a.sortDate);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
      {isLoading && purchases.length === 0 && trips.length === 0 && <DbLoadingIndicator />}
      
      {/* 1. Модуль интеграции с 1С (Выгрузка расходов и закрытых продаж) */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl p-5 shadow-xs">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white m-0">
              📊 Сводные реестры для 1С:Предприятие
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 mb-0">
              Единая книга Excel: Лист 1 «Закупки ТМЦ», Лист 2 «Командировочные», Лист 3 «Доверенности и отгрузки»
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <select
              value={exportPeriod}
              onChange={(e) => setExportPeriod(e.target.value as any)}
              className="min-h-[40px] px-3 py-2 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 text-xs font-semibold cursor-pointer"
            >
              <option value="current_month">Текущий месяц</option>
              <option value="prev_month">Прошлый месяц</option>
              <option value="all">Весь архив</option>
            </select>
            <button
              type="button"
              disabled={isExporting1c}
              onClick={handleExport1cExcel}
              className="inline-flex items-center justify-center gap-2 min-h-[40px] px-4 py-2 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-semibold cursor-pointer disabled:opacity-60"
            >
              {isExporting1c ? (
                <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Формируем .xlsx...</span>
              ) : (
                '📊 Скачать сводный реестр для 1С (.xlsx)'
              )}
            </button>
            {sales.length > 0 && (
              <button
                type="button"
                onClick={exportSalesToExcel}
                className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-200 border border-slate-300 dark:border-slate-600 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold cursor-pointer"
                title={`Закрыто отгрузок: ${shippedSalesCount}, оборот: ${totalSalesRevenue.toLocaleString('ru-RU')} ₸`}
              >
                💼 Продажи 1С ({shippedSalesCount})
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 2. Переключатель вкладок Бухгалтерии */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setAccountingSubTab('TASKS')}
            className={`inline-flex items-center justify-center min-h-[40px] px-4 py-2 rounded-xl text-xs font-semibold border cursor-pointer transition-colors ${
              accountingSubTab === 'TASKS'
                ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 border-slate-900 dark:border-white shadow-sm'
                : 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-200 border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
            }`}
          >
            💳 Задачи бухгалтерии: Оплата и первичные документы ({totalDynamicTasksCount})
          </button>
          <button
            type="button"
            onClick={() => setAccountingSubTab('ARCHIVE')}
            className={`inline-flex items-center justify-center min-h-[40px] px-4 py-2 rounded-xl text-xs font-semibold border cursor-pointer transition-colors ${
              accountingSubTab === 'ARCHIVE'
                ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 border-slate-900 dark:border-white shadow-sm'
                : 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-200 border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
            }`}
          >
            📚 Финансовый архив (Оплачено и закрыто) ({archiveEntries.length})
          </button>
        </div>

        {isChiefAccountant && accountingSubTab === 'TASKS' && (
          <button
            type="button"
            onClick={() => {
              setTaskProjectId(projects[0]?.id || '');
              setTaskAssigneeId(accountants.find((a: any) => a.role === 'ACCOUNTANT')?.id || accountants[0]?.id || '');
              setIsTaskModalOpen(true);
            }}
            className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-xl bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-semibold cursor-pointer"
          >
            ➕ Поручить задачу бухгалтеру
          </button>
        )}
      </div>

      {/* ВКЛАДКА 1: ДИНАМИЧЕСКИЕ ЗАДАЧИ БУХГАЛТЕРИИ */}
      {accountingSubTab === 'TASKS' && (
        <div className="flex flex-col gap-5">
          {/* Блок А: На оплату */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl p-4 shadow-xs">
            <div className="flex items-center justify-between gap-2 mb-3">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white m-0">
                1. На оплату (утверждено директором)
              </h3>
              <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600">
                {paymentPurchases.length + paymentTrips.length + paymentTranches.length + paymentAccommodations.length}
              </span>
            </div>

            {paymentPurchases.length + paymentTrips.length + paymentTranches.length + paymentAccommodations.length === 0 ? (
              <div className="py-4 text-center text-xs text-slate-500 dark:text-slate-400">
                Все утверждённые счета и командировки оплачены.
              </div>
            ) : (
              <div className="flex flex-col gap-2.5">
                {paymentPurchases.map((p) => {
                  const pdfUrl = p.stampedFileUrl || p.invoiceFileUrl || p.fileUrl;
                  const k = `acc_pay_pur_${p.id}`;
                  return (
                    <div
                      key={k}
                      onClick={() => onNavigateToPurchase?.(p.id)}
                      className="flex flex-col md:flex-row md:items-center justify-between gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 hover:border-slate-400 dark:hover:border-slate-500 cursor-pointer transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-slate-900 dark:text-white">
                          <span>🛒 Закупка #{p.id}: {p.title}</span>
                          <span className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 text-[11px] font-semibold">
                            {p.type === 'NO_RECEIPT_TRANSFER'
                              ? '💸 На счёт (без чеков)'
                              : p.isReimbursement
                                ? 'Возмещение по чеку'
                                : 'Счёт на оплату'}
                          </span>
                        </div>
                        <div className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                          {p.project?.name || 'Без проекта'} · {p.supplierName || 'Поставщик не указан'}
                          {p.invoiceNumber ? ` · Счёт №${p.invoiceNumber}` : ''} ·{' '}
                          <strong className="text-slate-900 dark:text-white tabular-nums">{formatMoney(p.amount)}</strong>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0" onClick={(e) => e.stopPropagation()}>
                        {pdfUrl && (
                          <button
                            type="button"
                            onClick={() => setPreviewFile({ url: formatTelegramOrFileUrl(pdfUrl), title: `📄 Счёт #${p.id}` })}
                            className="inline-flex items-center justify-center min-h-[40px] px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
                          >
                            📄 PDF
                          </button>
                        )}
                        {isChiefAccountant && (
                          <button
                            type="button"
                            disabled={actionLoadingKey === k}
                            onClick={() =>
                              runQuickAction(
                                k,
                                '/api/purchases',
                                { id: p.id, status: p.status === 'APPROVED_EXPENSE' ? 'PAID_EXPENSE' : 'PAID_AND_ORDERED' },
                                `💳 Закупка #${p.id} отмечена как оплаченная`
                              )
                            }
                            className="inline-flex items-center justify-center min-h-[40px] px-3.5 py-1.5 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 border border-slate-900 dark:border-white text-xs font-semibold hover:opacity-90 cursor-pointer disabled:opacity-60"
                          >
                            {actionLoadingKey === k ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : '💳 Подтвердить оплату'}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}

                {paymentTrips.map((t) => {
                  const k = `acc_pay_trip_${t.id}`;
                  const sum = computeTripFinancials(t).baseTotal;
                  return (
                    <div
                      key={k}
                      onClick={() => onNavigateToTrip?.(t.id)}
                      className="flex flex-col md:flex-row md:items-center justify-between gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 hover:border-slate-400 dark:hover:border-slate-500 cursor-pointer transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-slate-900 dark:text-white">
                          <span>✈️ Командировка #{t.id}: {t.employee?.name || 'Сотрудник'} ({t.destination})</span>
                          <span className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 text-[11px] font-semibold">
                            Документы готовы
                          </span>
                        </div>
                        <div className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                          {t.project?.name || 'Без проекта'} · {formatDate(t.startDate)} – {formatDate(t.endDate)} ·{' '}
                          <strong className="text-slate-900 dark:text-white tabular-nums">{formatMoney(sum)}</strong>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0" onClick={(e) => e.stopPropagation()}>
                        {t.requestPdfUrl && (
                          <button
                            type="button"
                            onClick={() => setPreviewFile({ url: formatTelegramOrFileUrl(t.requestPdfUrl), title: `📄 Командировка #${t.id}` })}
                            className="inline-flex items-center justify-center min-h-[40px] px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
                          >
                            📄 PDF
                          </button>
                        )}
                        {isChiefAccountant && (
                          <button
                            type="button"
                            disabled={actionLoadingKey === k}
                            onClick={() =>
                              runQuickAction(
                                k,
                                '/api/trips',
                                { id: t.id, status: 'PAID' },
                                `💳 Командировка #${t.id} отмечена как оплаченная`
                              )
                            }
                            className="inline-flex items-center justify-center min-h-[40px] px-3.5 py-1.5 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 border border-slate-900 dark:border-white text-xs font-semibold hover:opacity-90 cursor-pointer disabled:opacity-60"
                          >
                            {actionLoadingKey === k ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : '💳 Подтвердить оплату'}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}

                {paymentTranches.map((tr) => {
                  const k = `acc_pay_tranche_${tr.id}`;
                  return (
                    <div
                      key={k}
                      onClick={() => onNavigateToTrip?.(tr.trip.id)}
                      className="flex flex-col md:flex-row md:items-center justify-between gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 hover:border-slate-400 dark:hover:border-slate-500 cursor-pointer transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-slate-900 dark:text-white">
                          <span>
                            💵 Доплата к командировке #{tr.id}
                            {tr.targetSummary ? ` (${tr.targetSummary})` : ''} · Командировка #{tr.trip.id}: {tr.trip.destination}
                          </span>
                        </div>
                        <div className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                          {tr.weekLabel} · Инициатор: {tr.requester?.name || tr.trip.employee?.name || ''} ·{' '}
                          <strong className="text-slate-900 dark:text-white tabular-nums">{formatMoney(tr.totalAmount)}</strong>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0" onClick={(e) => e.stopPropagation()}>
                        {tr.pdfUrl && (
                          <button
                            type="button"
                            onClick={() => setPreviewFile({ url: formatTelegramOrFileUrl(tr.pdfUrl), title: `📄 Транш #${tr.id}` })}
                            className="inline-flex items-center justify-center min-h-[40px] px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
                          >
                            📄 PDF
                          </button>
                        )}
                        {isChiefAccountant && (
                          <button
                            type="button"
                            disabled={actionLoadingKey === k}
                            onClick={() =>
                              runQuickAction(
                                k,
                                '/api/trips/tranche',
                                { id: tr.id, action: 'PAY' },
                                `💳 Доплата #${tr.id} оплачена`
                              )
                            }
                            className="inline-flex items-center justify-center min-h-[40px] px-3.5 py-1.5 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 border border-slate-900 dark:border-white text-xs font-semibold hover:opacity-90 cursor-pointer disabled:opacity-60"
                          >
                            {actionLoadingKey === k ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : '💳 Оплатить доплату'}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}

                {paymentAccommodations.map((acc) => {
                  const k = `acc_pay_accom_${acc.id}`;
                  return (
                    <div
                      key={k}
                      onClick={() => onNavigateToTrip?.(acc.trip.id)}
                      className="flex flex-col md:flex-row md:items-center justify-between gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 hover:border-slate-400 dark:hover:border-slate-500 cursor-pointer transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-slate-900 dark:text-white">
                          <span>🏨 Проживание по факту #{acc.id} (Командировка #{acc.trip.id}: {acc.trip.destination})</span>
                        </div>
                        <div className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                          {acc.employee?.name || acc.trip.employee?.name || ''} ·{' '}
                          <strong className="text-slate-900 dark:text-white tabular-nums">{formatMoney(acc.amount)}</strong>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0" onClick={(e) => e.stopPropagation()}>
                        {(acc.receiptFileUrl || acc.closingReceiptUrl) && (
                          <button
                            type="button"
                            onClick={() => setPreviewFile({ url: formatTelegramOrFileUrl(acc.receiptFileUrl || acc.closingReceiptUrl), title: `📄 Проживание #${acc.id}` })}
                            className="inline-flex items-center justify-center min-h-[40px] px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
                          >
                            📄 PDF
                          </button>
                        )}
                        {isChiefAccountant && (
                          <button
                            type="button"
                            disabled={actionLoadingKey === k}
                            onClick={() =>
                              runQuickAction(
                                k,
                                '/api/trips/accommodation',
                                { id: acc.id, action: 'PAY' },
                                `💳 Проживание #${acc.id} оплачено`
                              )
                            }
                            className="inline-flex items-center justify-center min-h-[40px] px-3.5 py-1.5 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 border border-slate-900 dark:border-white text-xs font-semibold hover:opacity-90 cursor-pointer disabled:opacity-60"
                          >
                            {actionLoadingKey === k ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : '💳 Оплатить проживание'}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Блок Б: На закрытие первичных документов */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl p-4 shadow-xs">
            <div className="flex items-center justify-between gap-2 mb-3">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white m-0">
                2. На закрытие первичных документов (ЭДО / Бумага / Авансовые отчёты)
              </h3>
              <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600">
                {closingPurchases.length + closingTrips.length}
              </span>
            </div>

            {closingPurchases.length + closingTrips.length === 0 ? (
              <div className="py-4 text-center text-xs text-slate-500 dark:text-slate-400">
                Нет заявок, ожидающих закрытия первичных документов.
              </div>
            ) : (
              <div className="flex flex-col gap-2.5">
                {closingPurchases.map((p) => {
                  const pdfUrl = p.deliveryNoteUrl || p.stampedFileUrl || p.invoiceFileUrl || p.fileUrl;
                  const kEdo = `acc_close_edo_${p.id}`;
                  const kPaper = `acc_close_paper_${p.id}`;
                  return (
                    <div
                      key={`close_pur_${p.id}`}
                      onClick={() => onNavigateToPurchase?.(p.id)}
                      className="flex flex-col md:flex-row md:items-center justify-between gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 hover:border-slate-400 dark:hover:border-slate-500 cursor-pointer transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-slate-900 dark:text-white">
                          <span>📦 Закупка #{p.id}: {p.title}</span>
                          <span className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 text-[11px] font-semibold">
                            Товар на складе — ждёт ЭДО / Бумагу
                          </span>
                        </div>
                        <div className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                          {p.project?.name || 'Без проекта'} · {p.supplierName || 'Поставщик'} ·{' '}
                          <strong className="text-slate-900 dark:text-white tabular-nums">{formatMoney(p.amount)}</strong>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0" onClick={(e) => e.stopPropagation()}>
                        {pdfUrl && (
                          <button
                            type="button"
                            onClick={() => setPreviewFile({ url: formatTelegramOrFileUrl(pdfUrl), title: `📄 Документ #${p.id}` })}
                            className="inline-flex items-center justify-center min-h-[40px] px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
                          >
                            📄 PDF
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={actionLoadingKey === kEdo}
                          onClick={() =>
                            runQuickAction(
                              kEdo,
                              '/api/purchases',
                              { id: p.id, action: 'CONFIRM_CLOSING_DOCS', closingDocType: 'EDO' },
                              `💻 Закупка #${p.id} закрыта по ЭДО`
                            )
                          }
                          className="inline-flex items-center justify-center min-h-[40px] px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 border border-slate-900 dark:border-white text-xs font-semibold hover:opacity-90 cursor-pointer disabled:opacity-60"
                        >
                          {actionLoadingKey === kEdo ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : '💻 По ЭДО'}
                        </button>
                        <button
                          type="button"
                          disabled={actionLoadingKey === kPaper}
                          onClick={() =>
                            runQuickAction(
                              kPaper,
                              '/api/purchases',
                              { id: p.id, action: 'CONFIRM_CLOSING_DOCS', closingDocType: 'PAPER_FROM_WAREHOUSE' },
                              `📄 Закупка #${p.id}: бумажный оригинал подтверждён`
                            )
                          }
                          className="inline-flex items-center justify-center min-h-[40px] px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer disabled:opacity-60"
                        >
                          {actionLoadingKey === kPaper ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : '📄 Бумага получена'}
                        </button>
                      </div>
                    </div>
                  );
                })}

                {closingTrips.map((t) => {
                  const k = `acc_close_trip_${t.id}`;
                  const sum = computeTripFinancials(t).grandTotal;
                  return (
                    <div
                      key={k}
                      onClick={() => onNavigateToTrip?.(t.id)}
                      className="flex flex-col md:flex-row md:items-center justify-between gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 hover:border-slate-400 dark:hover:border-slate-500 cursor-pointer transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-slate-900 dark:text-white">
                          <span>✈️ Командировка #{t.id}: {t.employee?.name || 'Сотрудник'} ({t.destination})</span>
                          <span className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 text-[11px] font-semibold">
                            Оплачено — ждёт авансовый отчёт
                          </span>
                        </div>
                        <div className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                          {t.project?.name || 'Без проекта'} · {formatDate(t.startDate)} – {formatDate(t.endDate)} ·{' '}
                          <strong className="text-slate-900 dark:text-white tabular-nums">{formatMoney(sum)}</strong>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0" onClick={(e) => e.stopPropagation()}>
                        {(t.advanceReportFileUrl || t.requestPdfUrl) && (
                          <button
                            type="button"
                            onClick={() => setPreviewFile({ url: formatTelegramOrFileUrl(t.advanceReportFileUrl || t.requestPdfUrl), title: `📄 Командировка #${t.id}` })}
                            className="inline-flex items-center justify-center min-h-[40px] px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
                          >
                            📄 PDF
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={actionLoadingKey === k}
                          onClick={() =>
                            runQuickAction(
                              k,
                              '/api/trips',
                              { id: t.id, status: 'DOCS_SUBMITTED' },
                              `📁 Командировка #${t.id}: авансовый отчёт закрыт`
                            )
                          }
                          className="inline-flex items-center justify-center min-h-[40px] px-3.5 py-1.5 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 border border-slate-900 dark:border-white text-xs font-semibold hover:opacity-90 cursor-pointer disabled:opacity-60"
                        >
                          {actionLoadingKey === k ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : '📁 Документы сданы'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Блок В: Ручные поручения бухгалтерии */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl p-4 shadow-xs">
            <div className="flex items-center justify-between gap-2 mb-3">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white m-0">
                3. Ручные поручения бухгалтерии
              </h3>
              <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600">
                {manualAccountingTasks.length}
              </span>
            </div>

            {manualAccountingTasks.length === 0 ? (
              <div className="py-4 text-center text-xs text-slate-500 dark:text-slate-400">
                Нет активных ручных поручений.
              </div>
            ) : (
              <div className="flex flex-col gap-2.5">
                {manualAccountingTasks.map((task) => (
                  <div
                    key={task.id}
                    className="flex flex-col md:flex-row md:items-center justify-between gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900 dark:text-white">{task.name}</div>
                      {task.description && (
                        <div className="text-xs text-slate-600 dark:text-slate-300 mt-1">{task.description}</div>
                      )}
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                        Проект: {task.project?.name || 'Общий'} · Исполнитель:{' '}
                        {task.assignees?.map((a: any) => a.name).join(', ') || 'Не назначен'}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {task.status !== 'IN_PROGRESS' && (
                        <button
                          type="button"
                          onClick={() => handleUpdateTaskStatus(task.id, 'IN_PROGRESS')}
                          className="inline-flex items-center justify-center min-h-[40px] px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
                        >
                          ▶️ В работу
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleUpdateTaskStatus(task.id, 'DONE')}
                        className="inline-flex items-center justify-center min-h-[40px] px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 border border-slate-900 dark:border-white text-xs font-semibold hover:opacity-90 cursor-pointer"
                      >
                        ✅ Готово
                      </button>
                      {isChiefAccountant && (
                        <button
                          type="button"
                          onClick={() => handleDeleteTask(task.id)}
                          className="inline-flex items-center justify-center min-h-[40px] px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 text-red-600 dark:text-red-400 border border-slate-300 dark:border-slate-600 text-xs font-semibold hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                        >
                          🗑️
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ВКЛАДКА 2: ФИНАНСОВЫЙ АРХИВ (ОПЛАЧЕНО И ЗАКРЫТО) */}
      {accountingSubTab === 'ARCHIVE' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl p-4 shadow-xs flex flex-col gap-4">
          <div className="flex flex-col md:flex-row gap-2.5">
            <input
              type="text"
              value={archiveSearch}
              onChange={(e) => setArchiveSearch(e.target.value)}
              placeholder="🔍 Поиск: поставщик, № счёта, проект, ФИО сотрудника, сумма, #ID..."
              className="flex-1 min-h-[40px] px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 text-xs"
            />
            <select
              value={archivePeriod}
              onChange={(e) => setArchivePeriod(e.target.value as any)}
              className="min-h-[40px] px-3 py-2 rounded-xl bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 text-xs font-semibold"
            >
              <option value="all">Период: Весь период</option>
              <option value="current_month">Период: Текущий месяц</option>
              <option value="prev_month">Период: Прошлый месяц</option>
            </select>
            <select
              value={archiveType}
              onChange={(e) => setArchiveType(e.target.value as any)}
              className="min-h-[40px] px-3 py-2 rounded-xl bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 text-xs font-semibold"
            >
              <option value="ALL">Тип: Все</option>
              <option value="PURCHASE">Закупки ТМЦ</option>
              <option value="TRIP">Командировки</option>
            </select>
            <select
              value={archiveClosing}
              onChange={(e) => setArchiveClosing(e.target.value as any)}
              className="min-h-[40px] px-3 py-2 rounded-xl bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 text-xs font-semibold"
            >
              <option value="ALL">Первичка: Все</option>
              <option value="EDO">ЭДО</option>
              <option value="PAPER">Бумажный оригинал</option>
            </select>
          </div>

          {archiveEntries.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
              Записей по заданным фильтрам не найдено.
            </div>
          ) : (
            <div className="flex flex-col gap-2.5">
              {archiveEntries.map((entry) => {
                const isPurchase = entry.kind === 'PURCHASE';
                const docButtons: { label: string; url: string }[] = [];
                if (isPurchase) {
                  const p = entry.raw;
                  if (p.stampedFileUrl || p.invoiceFileUrl) docButtons.push({ label: 'Счёт', url: p.stampedFileUrl || p.invoiceFileUrl });
                  if (p.fileUrl) docButtons.push({ label: 'Заявка', url: p.fileUrl });
                  if (p.deliveryNoteUrl || p.poaFileUrl) docButtons.push({ label: 'Накладная / Д-1', url: p.deliveryNoteUrl || p.poaFileUrl });
                } else {
                  const t = entry.raw;
                  if (t.requestPdfUrl) docButtons.push({ label: 'Заявка / Приказ', url: t.requestPdfUrl });
                  if (t.advanceReportFileUrl) docButtons.push({ label: 'Авансовый отчёт', url: t.advanceReportFileUrl });
                }

                return (
                  <div
                    key={`${entry.kind}_${entry.id}`}
                    onClick={() => (isPurchase ? onNavigateToPurchase?.(entry.id) : onNavigateToTrip?.(entry.id))}
                    className="flex flex-col md:flex-row md:items-center justify-between gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 hover:border-slate-400 dark:hover:border-slate-500 cursor-pointer transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-slate-900 dark:text-white">
                        <span>{isPurchase ? `🛒 Закупка #${entry.id}` : `✈️ Командировка #${entry.id}`}: {entry.title}</span>
                        <span className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 text-[11px] font-semibold">
                          {entry.closingType === 'EDO' ? '💻 ЭДО' : entry.closingType === 'PAPER' ? '📄 Бумага' : entry.status}
                        </span>
                      </div>
                      <div className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                        {formatDate(entry.displayDate)} · {entry.project} · {entry.counterparty}
                        {entry.invoiceNumber ? ` · №${entry.invoiceNumber}` : ''} ·{' '}
                        <strong className="text-slate-900 dark:text-white tabular-nums">{formatMoney(entry.amount)}</strong>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                      {docButtons.map((btn, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => setPreviewFile({ url: formatTelegramOrFileUrl(btn.url), title: `📄 ${btn.label} (#${entry.id})` })}
                          className="inline-flex items-center justify-center min-h-[36px] px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
                        >
                          📄 {btn.label}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 3. Оформление доверенностей формы Д-1 на получение ТМЦ */}
      {(() => {
        const poaEligiblePurchases = purchases.filter(
          (p) =>
            isEligibleForPoa(p) &&
            ['APPROVED_FOR_PAYMENT', 'PAID_AND_ORDERED', 'PAID', 'IN_PRODUCTION', 'ON_ORDER', 'POA_ISSUED', 'IN_TRANSIT', 'PARTIALLY_DELIVERED', 'RECEIVED_PENDING_DOCS', 'DELIVERED'].includes(p.status)
        );
        const awaitingPoaCount = poaEligiblePurchases.filter(
          (p) => !p.poaNumber && ['PAID_AND_ORDERED', 'PAID'].includes(p.status)
        ).length;

        return (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl p-4 sm:p-5 shadow-xs">
            <div className="flex flex-wrap justify-between items-center gap-3 mb-4">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white m-0">
                  📜 Доверенности формы Д-1 на получение ТМЦ
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 mb-0">
                  Только безналичные закупки ТМЦ по счёту поставщика (услуги и подотчёт автоматически исключены)
                </p>
              </div>
              <span className="inline-flex items-center px-3 py-1 rounded-full text-xs font-semibold border border-slate-300 dark:border-slate-600 bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white whitespace-nowrap">
                {awaitingPoaCount} ждут доверенности
              </span>
            </div>

            <div className="overflow-x-auto -mx-2 px-2">
              <table className="w-full border-collapse text-left text-xs min-w-[760px]">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400">
                    <th className="py-2.5 px-2.5 font-semibold whitespace-nowrap">ID / Дата</th>
                    <th className="py-2.5 px-2.5 font-semibold">Проект / ТМЦ</th>
                    <th className="py-2.5 px-2.5 font-semibold">Поставщик / Счёт</th>
                    <th className="py-2.5 px-2.5 font-semibold text-right whitespace-nowrap">Сумма</th>
                    <th className="py-2.5 px-2.5 font-semibold text-center whitespace-nowrap">Статус</th>
                    <th className="py-2.5 px-2.5 font-semibold">Доверенность (Д-1)</th>
                    <th className="py-2.5 px-2.5 font-semibold text-right whitespace-nowrap">Действие</th>
                  </tr>
                </thead>
                <tbody>
                  {poaEligiblePurchases.map((p) => {
                    const canManagePoa =
                      hasAccountingAccess &&
                      (currentUser?.role === 'ADMIN' || currentUser?.id !== p.requesterId);

                    return (
                      <tr key={p.id} className="border-b border-slate-200/80 dark:border-slate-800 hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="py-2.5 px-2.5 whitespace-nowrap align-top">
                          <div className="font-bold text-slate-900 dark:text-white">#{p.id}</div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {p.paidAt ? formatDate(p.paidAt) : formatDate(p.createdAt)}
                          </div>
                        </td>
                        <td className="py-2.5 px-2.5 align-top max-w-[220px]">
                          <div className="font-semibold text-slate-900 dark:text-white leading-snug">{p.title}</div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{p.project?.name || 'Без проекта'}</div>
                        </td>
                        <td className="py-2.5 px-2.5 align-top max-w-[180px]">
                          <div className="text-slate-800 dark:text-slate-200">{p.supplierName || 'Поставщик не указан'}</div>
                          {p.invoiceNumber && (
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Счёт №{p.invoiceNumber}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-2.5 text-right font-bold text-slate-900 dark:text-white whitespace-nowrap tabular-nums align-top">
                          {formatMoney(p.amount)}
                        </td>
                        <td className="py-2.5 px-2.5 text-center whitespace-nowrap align-top">
                          {p.status === 'APPROVED_FOR_PAYMENT' && <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-amber-100 dark:bg-amber-950/60 text-amber-950 dark:text-amber-200 border border-amber-300 dark:border-amber-700">На оплате</span>}
                          {(p.status === 'PAID_AND_ORDERED' || p.status === 'PAID') && <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-600">Оплачен (Нужна Д-1)</span>}
                          {p.status === 'POA_ISSUED' && <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-600">Д-1 выдана</span>}
                          {p.status === 'IN_TRANSIT' && <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-600">В пути</span>}
                          {p.status === 'PARTIALLY_DELIVERED' && <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-amber-100 dark:bg-amber-950/60 text-amber-950 dark:text-amber-200 border border-amber-300 dark:border-amber-700">Частично на складе</span>}
                          {(p.status === 'DELIVERED' || p.status === 'RECEIVED_PENDING_DOCS') && <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-emerald-100 dark:bg-emerald-950/60 text-emerald-950 dark:text-emerald-200 border border-emerald-300 dark:border-emerald-700">На складе</span>}
                        </td>
                        <td className="py-2.5 px-2.5 align-top min-w-[200px]">
                          {p.poaNumber ? (
                            <div className="p-2 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 flex flex-col gap-1">
                              <div className="font-bold text-slate-900 dark:text-white">
                                {p.poaNumber} {p.poaDate ? `от ${formatDate(p.poaDate)}` : ''}
                              </div>
                              {p.poaIssuedTo && (
                                <div className="text-[11px] text-slate-700 dark:text-slate-300">
                                  Выдана: {p.poaIssuedTo}
                                </div>
                              )}
                              {Boolean(p.poaDeliveryMethod) && (
                                <div className="text-[11px] text-slate-600 dark:text-slate-400">
                                  {p.poaDeliveryMethod === 'EDO'
                                    ? `По ЭДО (${p.supplierEdoAddress || 'адрес не указан'})`
                                    : 'Бумажный вариант'}
                                </div>
                              )}
                              {p.poaFileUrl && (
                                <div>
                                  <button
                                    type="button"
                                    onClick={() => setPreviewFile({ url: formatTelegramOrFileUrl(p.poaFileUrl), title: `📄 Доверенность Д-1 (Заявка #${p.id})` })}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-white dark:bg-slate-900 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 text-[11px] font-semibold hover:bg-slate-50 dark:hover:bg-slate-700 cursor-pointer"
                                  >
                                    📄 Скан Д-1
                                  </button>
                                </div>
                              )}
                            </div>
                          ) : (
                            <div className="text-xs font-medium text-slate-800 dark:text-slate-200">
                              ● Не оформлена ({p.poaDeliveryMethod === 'EDO' ? 'ЭДО' : 'бумажный вариант / ЭДО'})
                              {p.poaEmployeeName && (
                                <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                                  На сотрудника: {p.poaEmployeeName}
                                </div>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-2.5 text-right whitespace-nowrap align-top">
                          {canManagePoa && !p.poaNumber && (
                            <button
                              type="button"
                              onClick={() => openPoaModal(p)}
                              className="inline-flex items-center justify-center min-h-[36px] px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 border border-slate-900 dark:border-white text-xs font-semibold hover:opacity-90 cursor-pointer whitespace-nowrap"
                            >
                              📜 Выдать Д-1
                            </button>
                          )}
                          {canManagePoa && Boolean(p.poaNumber) && (
                            <button
                              type="button"
                              onClick={() => openPoaModal(p)}
                              className="inline-flex items-center justify-center min-h-[36px] px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer whitespace-nowrap"
                              title="Редактировать данные доверенности"
                            >
                              ✏️ Редакт. Д-1
                            </button>
                          )}
                          {!canManagePoa && (
                            <span className="text-[11px] text-slate-600 dark:text-slate-400 font-medium">
                              {p.poaNumber ? 'Оформлена' : 'Только бухгалтер'}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {poaEligiblePurchases.length === 0 && (
                    <tr>
                      <td colSpan={7} className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                        Нет безналичных закупок ТМЦ, требующих оформления доверенности Д-1.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}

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
                <div className="mt-1.5 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-900 dark:text-white font-semibold text-xs">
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
                  className="px-4 py-2 rounded-xl bg-slate-100 text-slate-900 border border-slate-300 hover:bg-slate-200 dark:bg-slate-800 dark:text-white dark:border-slate-600 dark:hover:bg-slate-700 text-xs font-medium cursor-pointer"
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
                  className="px-4 py-2 rounded-xl bg-slate-100 text-slate-900 border border-slate-300 hover:bg-slate-200 dark:bg-slate-800 dark:text-white dark:border-slate-600 dark:hover:bg-slate-700 text-xs font-medium cursor-pointer"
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












