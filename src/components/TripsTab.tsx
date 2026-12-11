import React, { useState, useEffect, useRef } from 'react';
import DatePicker from 'react-datepicker';
import 'react-datepicker/dist/react-datepicker.css';
import { ru } from 'date-fns/locale';
import { formatDate, formatMoney, parseMoney, formatShortDateTime, formatDirectorSignature } from '@/lib/formatters';
import { useReactToPrint } from 'react-to-print';
import PrintTripOrder from './PrintTripOrder';
import PrintTripCertificate from './PrintTripCertificate';
import PrintTripRequest from './PrintTripRequest';
import FilePreviewModal, { formatTelegramOrFileUrl, PreviewFileData } from './FilePreviewModal';
import GmailPaginationBar from './GmailPaginationBar';
import { uploadFileCompressed } from '@/lib/imageCompression';
import { PRINT_PAGE_STYLE } from '@/lib/printStyles';
import {
  DEFAULT_TRIP_RATES,
  DEFAULT_TIER_3MRP_EMPLOYEES,
  DEFAULT_TIER_SENIOR_EMPLOYEES,
  TripRates,
  calculateTripBudget,
  canApproveTripDepartment,
  canFinancialApprove,
  computeTripFinancials,
  isAccountingRole,
  isChiefAccountingRole,
  getWeeklyInitialPeriod,
  getNextMondayTranchePeriod,
} from '@/lib/tripRules';
import { useToast } from './ToastProvider';
import DbLoadingIndicator, { InlineClockSpinner } from './DbLoadingIndicator';

export default function TripsTab({ currentUser, projects, users, highlightTripId }: any) {
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const { showToast } = useToast();
  const [trips, setTrips] = useState<any[]>([]);
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const [confirmedKey, setConfirmedKey] = useState<string | null>(null);
  const [activeHighlightTripId, setActiveHighlightTripId] = useState<number | null>(null);

  // Нормы суточных компании
  const [rates, setRates] = useState<TripRates>(DEFAULT_TRIP_RATES);
  const [showRatesModal, setShowRatesModal] = useState(false);
  const [editTier3MrpRate, setEditTier3MrpRate] = useState<string>(String(DEFAULT_TRIP_RATES.tier3MrpRate));
  const [editTierSeniorRate, setEditTierSeniorRate] = useState<string>(String(DEFAULT_TRIP_RATES.tierSeniorRate));
  const [editStandardRate, setEditStandardRate] = useState<string>(String(DEFAULT_TRIP_RATES.standardRate));
  const [editTier3Employees, setEditTier3Employees] = useState<string[]>(DEFAULT_TIER_3MRP_EMPLOYEES);
  const [editTierSeniorEmployees, setEditTierSeniorEmployees] = useState<string[]>(DEFAULT_TIER_SENIOR_EMPLOYEES);
  const [newTier3Emp, setNewTier3Emp] = useState('');
  const [newTierSeniorEmp, setNewTierSeniorEmp] = useState('');

  // Поля создания командировки
  const [tripEmployee, setTripEmployee] = useState('');
  const [tripEmployeeIds, setTripEmployeeIds] = useState<number[]>([]);
  const [tripDest, setTripDest] = useState('');
  const [tripPurpose, setTripPurpose] = useState('');
  const [tripStart, setTripStart] = useState('');
  const [tripEnd, setTripEnd] = useState('');
  const [tripTransportMode, setTripTransportMode] = useState<'TRAIN' | 'PLANE' | 'TAXI' | 'BUS'>('TRAIN');
  const [tripTicketAmount, setTripTicketAmount] = useState('');
  const [tripTicketFileUrls, setTripTicketFileUrls] = useState<string[]>([]);
  const [tripTransitAmount, setTripTransitAmount] = useState('');
  const [isUploadingTickets, setIsUploadingTickets] = useState(false);
  const getDefaultDepartment = (u: any): 'KIPIA' | 'ELECTRIC' | 'GENERAL' => {
    if (!u || u.role !== 'MANAGER') return 'GENERAL';
    if (u.department === 'KIPIA' || u.department === 'ELECTRIC') return u.department;
    const nameLower = String(u.name || '').toLowerCase();
    if (nameLower.includes('канабеков')) return 'KIPIA';
    if (nameLower.includes('ан александр')) return 'ELECTRIC';
    return 'GENERAL';
  };

  const [tripDepartment, setTripDepartment] = useState<'KIPIA' | 'ELECTRIC' | 'GENERAL'>(() =>
    getDefaultDepartment(currentUser)
  );
  const [tripNeedsHousing, setTripNeedsHousing] = useState(false);
  const [tripProject, setTripProject] = useState('');
  const [showCreateTripModal, setShowCreateTripModal] = useState(false);
  const [showFullArchive, setShowFullArchive] = useState(false);
  const [isSubmittingTrip, setIsSubmittingTrip] = useState(false);
  const isSubmittingTripRef = useRef(false);
  const lastFocusFetchRef = useRef<number>(0);

  useEffect(() => {
    if (!showCreateTripModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowCreateTripModal(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showCreateTripModal]);

  // Модальное окно «🏠 Заявка на проживание (по факту)»
  const [accomModalTrip, setAccomModalTrip] = useState<any>(null);
  const [accomAmount, setAccomAmount] = useState('');
  const [accomDays, setAccomDays] = useState('');
  const [accomComment, setAccomComment] = useState('');
  const [accomReceiptUrl, setAccomReceiptUrl] = useState('');
  const [accomPaymentMode, setAccomPaymentMode] = useState<'ADVANCE' | 'REIMBURSEMENT'>('ADVANCE');
  const [accomVerifyError, setAccomVerifyError] = useState('');
  const [isUploadingAccom, setIsUploadingAccom] = useState(false);
  const [uploadingClosingAccomId, setUploadingClosingAccomId] = useState<number | null>(null);

  const [editingTrip, setEditingTrip] = useState<any>(null);
  const [allowanceMode, setAllowanceMode] = useState<'FULL' | 'WEEKLY'>('FULL');
  const [tripComment, setTripComment] = useState('');
  const [createBreakdown, setCreateBreakdown] = useState<Record<number, { daily: string; trans: string; accom: string }>>({});

  const getCreateBreakdownRow = (empId: number) => {
    const existing = createBreakdown[empId];
    const empObj = users.find((u: any) => Number(u.id) === Number(empId));
    let defaultDaily = 0;
    if (tripStart && tripEnd) {
      const calc = calculateTripBudget({
        startDate: tripStart,
        endDate: tripEnd,
        employeeName: empObj?.name,
        rates,
        transportCost: 0,
        accommodationCost: 0,
      });
      const paidDays = allowanceMode === 'WEEKLY' ? getWeeklyInitialPeriod(tripStart, tripEnd).initialDays : calc.daysCount;
      defaultDaily = calc.dailyAllowanceRate * paidDays;
    }
    const isTicket = tripTransportMode === 'TRAIN' || tripTransportMode === 'PLANE';
    const totalTransInput = isTicket ? (Number(tripTicketAmount) || 0) : (Number(tripTransitAmount) || 0);
    const pCount = Math.max(1, tripEmployeeIds.length);
    const defaultTrans = Math.round((totalTransInput / pCount) * 100) / 100;
    return {
      daily: existing?.daily !== undefined ? existing.daily : String(defaultDaily),
      trans: existing?.trans !== undefined ? existing.trans : String(defaultTrans),
      accom: existing?.accom !== undefined ? existing.accom : '0',
    };
  };

  // Модальное окно комментариев к командировке
  const [commentsModalTrip, setCommentsModalTrip] = useState<any>(null);
  const [newCommentText, setNewCommentText] = useState('');
  const [isSubmittingComment, setIsSubmittingComment] = useState(false);

  // Модальное окно «➕ Запросить доплату к командировке»
  const [trancheModalTrip, setTrancheModalTrip] = useState<any>(null);
  const [editingTrancheId, setEditingTrancheId] = useState<number | null>(null);
  const [trancheWeekLabel, setTrancheWeekLabel] = useState('');
  const [trancheNewEndDate, setTrancheNewEndDate] = useState('');
  const [trancheDays, setTrancheDays] = useState('0');
  const [trancheDailyAllowance, setTrancheDailyAllowance] = useState('0');
  const [trancheAccomCost, setTrancheAccomCost] = useState('');
  const [trancheOtherCost, setTrancheOtherCost] = useState('');
  const [trancheTicketFileUrl, setTrancheTicketFileUrl] = useState('');
  const [trancheAccomFileUrl, setTrancheAccomFileUrl] = useState('');
  const [isUploadingTrancheFile, setIsUploadingTrancheFile] = useState(false);
  const [trancheComment, setTrancheComment] = useState('');
  const [isSubmittingTranche, setIsSubmittingTranche] = useState(false);
  const [trancheTargetScope, setTrancheTargetScope] = useState<'GROUP' | 'SINGLE' | 'CUSTOM'>('GROUP');
  const [trancheSelectedParticipantIds, setTrancheSelectedParticipantIds] = useState<number[]>([]);
  const [tranchePerPersonMode, setTranchePerPersonMode] = useState<boolean>(false);
  const [expandedGroupDocsTripIds, setExpandedGroupDocsTripIds] = useState<Record<number, boolean>>({});

  // Модальное окно «Принять в работу» (Бухгалтерия: номера приказа/удостоверения + корректировка суточных/бюджета)
  const [inWorkTrip, setInWorkTrip] = useState<any>(null);
  const [inWorkParticipant, setInWorkParticipant] = useState<any>(null);
  const [inWorkOrderNumber, setInWorkOrderNumber] = useState('');
  const [inWorkCertificateNumber, setInWorkCertificateNumber] = useState('');
  const [inWorkDailyAllowance, setInWorkDailyAllowance] = useState('');
  const [inWorkTransportCost, setInWorkTransportCost] = useState('');
  const [inWorkAccommodationCost, setInWorkAccommodationCost] = useState('');
  const [inWorkBudget, setInWorkBudget] = useState('');
  const [inWorkRequireTickets, setInWorkRequireTickets] = useState(false);
  const [inWorkRequireAccommodation, setInWorkRequireAccommodation] = useState(false);

  const openInWorkModalForParticipant = (t: any, participant: any | null, idx: number = 0) => {
    const pCount = Math.max(1, Array.isArray(t.participants) && t.participants.length > 0 ? t.participants.length : 1);
    const paidDays = t.allowanceMode === 'WEEKLY' ? getWeeklyInitialPeriod(t.startDate, t.endDate).initialDays : (Number(t.daysCount) || 1);
    const rate = Number(t.dailyAllowanceRate) || 10000;
    const defaultDaily = participant?.dailyAllowanceTotal > 0 ? participant.dailyAllowanceTotal : rate * paidDays;
    const defaultTrans =
      participant?.transportCost > 0
        ? participant.transportCost
        : Math.round(((Number(t.transportCost) || 0) / pCount) * 100) / 100;
    const defaultAccom =
      participant?.accommodationCost > 0
        ? participant.accommodationCost
        : Math.round(((Number(t.accommodationCost) || 0) / pCount) * 100) / 100;
    const defaultTotal =
      participant?.totalBudget > 0
        ? participant.totalBudget
        : defaultDaily + defaultTrans + defaultAccom;

    setInWorkTrip(t);
    setInWorkParticipant(participant);
    setInWorkOrderNumber(participant?.orderNumber || t.orderNumber || '');
    setInWorkCertificateNumber(participant?.certificateNumber || t.certificateNumber || '');
    setInWorkDailyAllowance(String(defaultDaily));
    setInWorkTransportCost(String(defaultTrans));
    setInWorkAccommodationCost(String(defaultAccom));
    setInWorkBudget(String(defaultTotal));
    setInWorkRequireTickets(
      participant?.requireTickets !== undefined ? Boolean(participant.requireTickets) : Boolean(t.requireTickets)
    );
    setInWorkRequireAccommodation(
      participant?.requireAccommodation !== undefined
        ? Boolean(participant.requireAccommodation)
        : Boolean(t.requireAccommodation)
    );
  };

  // Модальное окно «Авансовый отчет / Закрывающие документы»
  const [advanceReportTrip, setAdvanceReportTrip] = useState<any>(null);
  const [advSubCert, setAdvSubCert] = useState(false);
  const [advSubTickets, setAdvSubTickets] = useState(false);
  const [advSubAccom, setAdvSubAccom] = useState(false);
  const [advFileUrl, setAdvFileUrl] = useState('');
  const [previewFile, setPreviewFile] = useState<PreviewFileData | null>(null);

  // Модальное окно объединения командировок в группу
  const [mergeModalOpen, setMergeModalOpen] = useState(false);
  const [mergePrimaryId, setMergePrimaryId] = useState<number | null>(null);
  const [mergeSelectedIds, setMergeSelectedIds] = useState<number[]>([]);
  const [isMergingTrips, setIsMergingTrips] = useState(false);

  const openMergeTripsModal = (initialPrimaryTrip?: any) => {
    const activeCandidates = trips.filter((tr: any) => !['DOCS_SUBMITTED', 'COMPLETED', 'REJECTED'].includes(tr.status));
    const primary = initialPrimaryTrip || activeCandidates[0] || null;
    setMergePrimaryId(primary ? Number(primary.id) : null);
    setMergeSelectedIds([]);
    setMergeModalOpen(true);
  };

  const handleMergeTripsSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mergePrimaryId || mergeSelectedIds.length === 0 || isMergingTrips) return;
    setIsMergingTrips(true);
    try {
      const res = await fetch('/api/trips/merge', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-auth-password': pass || '',
          'x-auth-login': typeof window !== 'undefined' ? (localStorage.getItem('ae_auth_login') || currentUser?.login || '') : '',
        },
        body: JSON.stringify({
          primaryTripId: mergePrimaryId,
          sourceTripIds: mergeSelectedIds,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || 'Не удалось объединить командировки', 'error');
        return;
      }
      setMergeModalOpen(false);
      setMergePrimaryId(null);
      setMergeSelectedIds([]);
      if (data.trip?.id) {
        setExpandedGroupDocsTripIds((prev) => ({ ...prev, [data.trip.id]: true }));
      }
      showToast(`🔗 Объединено в групповую командировку #${mergePrimaryId}`, 'success');
      await fetchData();
    } catch {
      showToast('Ошибка сети при объединении командировок', 'error');
    } finally {
      setIsMergingTrips(false);
    }
  };

  const printPageStyle = `
    @page { size: A4 portrait; margin: 8mm 10mm; }
    html, body {
      background: #ffffff !important;
      background-color: #ffffff !important;
      background-image: none !important;
      color: #000000 !important;
      color-scheme: light !important;
      margin: 0 !important;
      padding: 0 !important;
    }
  `;

  const tripPrintRef = useRef(null);
  const [activeTripForPrint, setActiveTripForPrint] = useState<any>(null);
  const handlePrintTrip = useReactToPrint({
    contentRef: tripPrintRef,
    documentTitle: 'Prikaz_O_Komandirovanii',
    pageStyle: printPageStyle,
  });

  const generateTripPDF = (trip: any) => {
    setActiveTripForPrint(trip);
    setTimeout(() => {
      handlePrintTrip();
    }, 100);
  };

  const tripCertPrintRef = useRef(null);
  const [activeTripForCertPrint, setActiveTripForCertPrint] = useState<any>(null);
  const handlePrintTripCert = useReactToPrint({
    contentRef: tripCertPrintRef,
    documentTitle: `Komandirovochnoe_Udostoverenie_${activeTripForCertPrint?.id || ''}`,
    pageStyle: printPageStyle,
  });

  const generateTripCertificatePDF = (trip: any) => {
    setActiveTripForCertPrint(trip);
    setTimeout(() => {
      handlePrintTripCert();
    }, 100);
  };

  const tripRequestPrintRef = useRef(null);
  const [activeTripForReqPrint, setActiveTripForReqPrint] = useState<any>(null);
  const handlePrintTripReq = useReactToPrint({
    contentRef: tripRequestPrintRef,
    documentTitle: `Zayavka_Na_Komandirovanie_${activeTripForReqPrint?.id || ''}`,
    pageStyle: printPageStyle,
  });

  const generateTripRequestPDF = (trip: any) => {
    setActiveTripForReqPrint(trip);
    setTimeout(() => {
      handlePrintTripReq();
    }, 100);
  };

  const tripGroupPackPrintRef = useRef(null);
  const [activeGroupPackTrips, setActiveGroupPackTrips] = useState<any[]>([]);
  const handlePrintGroupPack = useReactToPrint({
    contentRef: tripGroupPackPrintRef,
    documentTitle: `Paket_Dokumentov_Komandirovka_${activeGroupPackTrips[0]?.id || ''}`,
    pageStyle: printPageStyle,
  });

  const generateGroupPackPDF = (partTrips: any[]) => {
    if (!partTrips || partTrips.length === 0) return;
    setActiveGroupPackTrips(partTrips);
    setTimeout(() => {
      handlePrintGroupPack();
    }, 150);
  };

  const pass = typeof window !== 'undefined' ? localStorage.getItem('ae_admin_password') : '';
  const getAuthHeaders = () => ({
    'Content-Type': 'application/json',
    'x-admin-password': pass || '',
    'x-auth-password': pass || '',
    'x-auth-login': (typeof window !== 'undefined' ? localStorage.getItem('ae_auth_login') : '') || currentUser?.login || '',
  });

  const isChiefAccountantOrAdmin = isChiefAccountingRole(currentUser);
  const isAccountingOrAdmin = isAccountingRole(currentUser);
  const canCreateTripInWeb = isAccountingOrAdmin || ['MANAGER', 'ENGINEER'].includes(currentUser?.role);
  const canManageTrips = isAccountingOrAdmin || currentUser?.role === 'MANAGER';
  const canGroupSelect = isAccountingOrAdmin || ['ADMIN', 'MANAGER'].includes(currentUser?.role || '');

  const isCurrentUserTripParticipant = (t: any): boolean => {
    if (!currentUser || !t) return false;
    if (currentUser.id && currentUser.id !== 999 && t.employeeId === currentUser.id) return true;
    if (
      currentUser.id &&
      currentUser.id !== 999 &&
      Array.isArray(t.participants) &&
      t.participants.some((pt: any) => pt.employeeId === currentUser.id)
    ) {
      return true;
    }
    const myName = String(currentUser.name || '').trim().toLowerCase();
    if (!myName) return false;
    if (String(t.employee?.name || '').trim().toLowerCase() === myName) return true;
    return (
      Array.isArray(t.participants) &&
      t.participants.some((pt: any) => String(pt.employee?.name || '').trim().toLowerCase() === myName)
    );
  };

  const [page, setPage] = useState<number>(1);
  const [limit, setLimit] = useState<number>(() => {
    if (typeof window !== 'undefined') {
      const saved = Number(localStorage.getItem('ae_trips_limit'));
      if ([15, 25, 50, 100].includes(saved)) return saved;
      return window.innerWidth < 768 ? 15 : 25;
    }
    return 25;
  });
  const [totalCount, setTotalCount] = useState<number>(0);
  const [totalPages, setTotalPages] = useState<number>(1);
  const [filterProjectId, setFilterProjectId] = useState<string>('ALL');
  const [filterEmployeeId, setFilterEmployeeId] = useState<string>('ALL');
  const [filterApprovedById, setFilterApprovedById] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');

  useEffect(() => {
    if (highlightTripId) {
      setStatusFilter('ALL');
      setFilterProjectId('ALL');
      setFilterEmployeeId('ALL');
      setFilterApprovedById('ALL');
      setSearchQuery('');
      setActiveHighlightTripId(highlightTripId);
      const scrollTimer = setTimeout(() => {
        const el = document.getElementById(`trip-row-${highlightTripId}`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }, 250);
      const clearTimer = setTimeout(() => {
        setActiveHighlightTripId((prev) => (prev === highlightTripId ? null : prev));
      }, 2250);
      return () => {
        clearTimeout(scrollTimer);
        clearTimeout(clearTimer);
      };
    }
  }, [highlightTripId, trips.length]);
  const [statusCounts, setStatusCounts] = useState<Record<string, number>>({});
  const [showMobileExtraFilters, setShowMobileExtraFilters] = useState<boolean>(false);
  const tripsListRef = useRef<HTMLDivElement>(null);

  const scrollToTripsOnMobile = () => {
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      setTimeout(() => {
        tripsListRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    }
  };

  const fetchData = async (silent = false) => {
    if (!pass && currentUser?.role !== 'ENGINEER' && currentUser?.role !== 'ASSEMBLER') { setIsLoading(false); return; }
    if (!silent) setIsLoading(true);
    try {
      const headers = getAuthHeaders();
      const params = new URLSearchParams();
      params.set('page', String(page));
      params.set('limit', String(limit));
      if (filterProjectId !== 'ALL') params.set('projectId', filterProjectId);
      if (filterEmployeeId !== 'ALL') params.set('employeeId', filterEmployeeId);
      if (['ADMIN', 'CHIEF_ACCOUNTANT'].includes(currentUser?.role) && filterApprovedById !== 'ALL') {
        params.set('approvedById', filterApprovedById);
      }
      if (statusFilter && statusFilter !== 'ALL') {
        params.set('status', statusFilter);
      }
      if (searchQuery.trim()) {
        params.set('search', searchQuery.trim());
      }
      if (showFullArchive) params.set('includeArchive', '1');
      const [tripsRes, settingsRes] = await Promise.all([
        fetch(`/api/trips?${params.toString()}`, { headers }),
        isAccountingOrAdmin ? fetch('/api/trips/settings', { headers }) : Promise.resolve(null),
      ]);
      const tRes = await tripsRes.json();
      if (Array.isArray(tRes)) {
        setTrips(tRes);
        setTotalCount(tRes.length);
        setTotalPages(1);
      } else if (tRes && Array.isArray(tRes.items)) {
        setTrips(tRes.items);
        setTotalCount(Number(tRes.totalCount) || 0);
        setTotalPages(Number(tRes.totalPages) || 1);
        if (tRes.statusCounts && typeof tRes.statusCounts === 'object') {
          setStatusCounts(tRes.statusCounts);
        }
      }

      if (settingsRes && settingsRes.ok) {
        const sData = await settingsRes.json();
        const nextRates: TripRates = {
          tier3MrpRate: Number(sData.tier3MrpRate) || DEFAULT_TRIP_RATES.tier3MrpRate,
          tierSeniorRate: Number(sData.tierSeniorRate) || DEFAULT_TRIP_RATES.tierSeniorRate,
          standardRate: Number(sData.standardRate) || DEFAULT_TRIP_RATES.standardRate,
          tier3MrpEmployees: Array.isArray(sData.tier3MrpEmployees) ? sData.tier3MrpEmployees : DEFAULT_TIER_3MRP_EMPLOYEES,
          tierSeniorEmployees: Array.isArray(sData.tierSeniorEmployees) ? sData.tierSeniorEmployees : DEFAULT_TIER_SENIOR_EMPLOYEES,
        };
        setRates(nextRates);
        setEditTier3MrpRate(String(nextRates.tier3MrpRate));
        setEditTierSeniorRate(String(nextRates.tierSeniorRate));
        setEditStandardRate(String(nextRates.standardRate));
        setEditTier3Employees(nextRates.tier3MrpEmployees || DEFAULT_TIER_3MRP_EMPLOYEES);
        setEditTierSeniorEmployees(nextRates.tierSeniorEmployees || DEFAULT_TIER_SENIOR_EMPLOYEES);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setIsLoading(false);
      isSubmittingTripRef.current = false;
      setIsSubmittingTrip(false);
    }
  };

  useEffect(() => {
    fetchData();
    const onFocus = () => {
      if (document.hidden) return;
      const now = Date.now();
      if (now - lastFocusFetchRef.current < 60000) return;
      lastFocusFetchRef.current = now;
      fetchData(true);
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', onFocus);
      return () => window.removeEventListener('focus', onFocus);
    }
  }, [pass, currentUser?.id, currentUser?.login, page, limit, filterProjectId, filterEmployeeId, filterApprovedById, statusFilter, searchQuery, showFullArchive]);

  useEffect(() => {
    if (currentUser?.id && currentUser.id > 0 && currentUser.id !== 999 && !tripEmployee) {
      setTripEmployee(String(currentUser.id));
    }
    setTripDepartment(getDefaultDepartment(currentUser));
  }, [currentUser]);

  useEffect(() => {
    if (tripStart && tripEnd) {
      const s = new Date(tripStart).getTime();
      const e = new Date(tripEnd).getTime();
      if (!isNaN(s) && !isNaN(e) && e >= s) {
        const diffDays = Math.floor((e - s) / 86400000) + 1;
        setAllowanceMode(diffDays > 7 ? 'WEEKLY' : 'FULL');
      }
    }
  }, [tripStart, tripEnd]);

  const handleTripSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingTripRef.current) return;
    isSubmittingTripRef.current = true;
    setIsSubmittingTrip(true);
    try {
      const targetIds = canGroupSelect
        ? tripEmployeeIds
        : [Number(currentUser?.role === 'ENGINEER' ? currentUser.id : (tripEmployee || currentUser?.id))];
      if (canGroupSelect && targetIds.length === 0) {
        showToast('Выберите хотя бы одного сотрудника для командировки', 'error');
        return;
      }
      const transportLabels: Record<string, string> = {
        TRAIN: 'Поезд',
        PLANE: 'Самолет',
        TAXI: 'Такси',
        BUS: 'Автобус',
      };
      const logisticsNote = `${transportLabels[tripTransportMode] || tripTransportMode}${tripNeedsHousing ? ', требуется жилье' : ', без жилья'}`;
      const fullPurpose = `${tripPurpose.trim()} (${logisticsNote})`;
      const isTicket = tripTransportMode === 'TRAIN' || tripTransportMode === 'PLANE';
      const res = await fetch('/api/trips', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          employeeId: targetIds[0],
          employeeIds: targetIds,
          destination: tripDest,
          purpose: fullPurpose,
          startDate: tripStart,
          endDate: tripEnd,
          transportType: tripTransportMode,
          ticketAmount: isTicket ? (Number(tripTicketAmount) || 0) : 0,
          ticketFileUrls: isTicket ? tripTicketFileUrls : [],
          transitAmount: !isTicket ? (Number(tripTransitAmount) || 0) : 0,
          transportCost: isTicket ? (Number(tripTicketAmount) || 0) : (Number(tripTransitAmount) || 0),
          accommodationCost: 0,
          projectId: tripProject || null,
          department: tripDepartment,
          allowanceMode,
          comment: tripComment.trim() || undefined,
          ...(canGroupSelect && targetIds.length >= 2
            ? {
                participantsBreakdown: targetIds.map((empId) => {
                  const row = getCreateBreakdownRow(empId);
                  return {
                    employeeId: empId,
                    dailyAllowanceTotal: Number(row.daily) || 0,
                    transportCost: Number(row.trans) || 0,
                    accommodationCost: Number(row.accom) || 0,
                  };
                }),
              }
            : {}),
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        showToast(err.error || 'Не удалось создать командировку', 'error');
        return;
      }
      const created = await res.json().catch(() => ({}));
      showToast(
        created.status === 'APPROVED_BY_DIRECTOR'
          ? '✅ Заявка согласована и передана в бухгалтерию'
          : created.status === 'PENDING_DEPARTMENT_HEAD'
            ? '✅ Заявка отправлена руководителю направления'
            : '✅ Заявка на командировку отправлена Директору',
        'success'
      );
      setTripEmployee(currentUser?.id && currentUser.id > 0 && currentUser.id !== 999 ? String(currentUser.id) : '');
      setTripEmployeeIds([]);
      setTripDest('');
      setTripPurpose('');
      setTripStart('');
      setTripEnd('');
      setTripTransportMode('TRAIN');
      setTripTicketAmount('');
      setTripTicketFileUrls([]);
      setTripTransitAmount('');
      setTripNeedsHousing(false);
      setTripProject('');
      setAllowanceMode('FULL');
      setTripComment('');
      setCreateBreakdown({});
      setTripDepartment(
        currentUser?.role === 'MANAGER' && ['KIPIA', 'ELECTRIC'].includes(currentUser?.department || '')
          ? (currentUser.department as 'KIPIA' | 'ELECTRIC')
          : 'GENERAL'
      );
      setShowCreateTripModal(false);
      fetchData();
    } catch (e) {
      console.error(e);
    } finally {
      isSubmittingTripRef.current = false;
      setIsSubmittingTrip(false);
    }
  };

  const handleAccommodationSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accomModalTrip) return;
    if (!accomAmount || Number(accomAmount) <= 0) {
      showToast('Укажите сумму за проживание', 'error');
      return;
    }
    if (accomPaymentMode === 'REIMBURSEMENT' && !accomReceiptUrl.trim()) {
      showToast('Для возмещения по чеку обязательно прикрепите проверенное фото или PDF чека/АВР', 'error');
      return;
    }
    const k = `accom_create_${accomModalTrip.id}`;
    if (loadingKey === k) return;
    setLoadingKey(k);
    try {
      const res = await fetch('/api/trips/accommodation', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          tripId: accomModalTrip.id,
          amount: Number(accomAmount),
          days: accomDays ? Number(accomDays) : null,
          comment: accomComment.trim() || null,
          paymentMode: accomPaymentMode,
          receiptFileUrl: accomReceiptUrl.trim() || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || 'Ошибка создания заявки на проживание', 'error');
        return;
      }
      showToast('✅ Заявка на проживание отправлена Директору', 'success');
      setAccomModalTrip(null);
      setAccomAmount('');
      setAccomDays('');
      setAccomComment('');
      setAccomReceiptUrl('');
      setAccomPaymentMode('ADVANCE');
      setAccomVerifyError('');
      fetchData();
    } catch (err) {
      console.error(err);
      showToast('Ошибка сети при отправке заявки на проживание', 'error');
    } finally {
      setLoadingKey(null);
    }
  };

  const handleUploadClosingReceipt = async (accomId: number, file: File) => {
    setUploadingClosingAccomId(accomId);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const authHeaders = getAuthHeaders();
      const verifyRes = await fetch('/api/receipts/verify', {
        method: 'POST',
        headers: {
          'x-auth-password': authHeaders['x-auth-password'] || '',
          'x-auth-login': authHeaders['x-auth-login'] || '',
        },
        body: fd,
      });
      const verifyData = await verifyRes.json().catch(() => ({}));
      if (!verifyRes.ok || !verifyData.isValidReceipt) {
        const reason = verifyData.rejectionReason || verifyData.error || 'Файл не распознан как читаемый чек или АВР';
        showToast(`❌ Файл отклонен: ${reason}`, 'error');
        return;
      }
      const url = await uploadFileCompressed(file, 'trip-accom', getAuthHeaders());
      const res = await fetch('/api/trips/accommodation', {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ id: accomId, action: 'UPLOAD_CLOSING_RECEIPT', closingReceiptUrl: url }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || 'Не удалось сохранить закрывающий чек', 'error');
        return;
      }
      showToast('✅ Закрывающий чек/АВР подтвержден ИИ и сохранен', 'success');
      fetchData();
    } catch (err) {
      console.error(err);
      showToast('Ошибка при проверке или загрузке чека', 'error');
    } finally {
      setUploadingClosingAccomId(null);
    }
  };

  const getTripParticipantsList = (t: any): Array<{ employeeId: number; name: string }> => {
    if (Array.isArray(t?.participants) && t.participants.length > 0) {
      return t.participants.map((pt: any) => ({
        employeeId: pt.employeeId,
        name: pt.employee?.name || users.find((u: any) => u.id === pt.employeeId)?.name || `ID ${pt.employeeId}`,
      }));
    }
    return [{
      employeeId: t.employeeId,
      name: t.employee?.name || users.find((u: any) => u.id === t.employeeId)?.name || `ID ${t.employeeId}`,
    }];
  };

  const openTrancheModal = (t: any, existingTranche?: any) => {
    setTrancheModalTrip(t);
    setEditingTrancheId(existingTranche?.id || null);
    setTrancheNewEndDate('');
    setTrancheTicketFileUrl('');
    setTrancheAccomFileUrl('');
    setTranchePerPersonMode(false);

    const allParts = getTripParticipantsList(t);
    const allIds = allParts.map((p) => p.employeeId);
    const myName = String(currentUser?.name || '').trim().toLowerCase();
    const selfPart =
      allParts.find((p) => currentUser?.id && p.employeeId === currentUser.id) ||
      (myName ? allParts.find((p) => String(p.name || '').trim().toLowerCase() === myName) : undefined);
    const isRegularParticipant =
      !['ADMIN', 'MANAGER', 'CHIEF_ACCOUNTANT', 'ACCOUNTANT', 'DIRECTOR'].includes(currentUser?.role || '') &&
      Boolean(selfPart);

    if (existingTranche) {
      const savedIds =
        Array.isArray(existingTranche.targetParticipantIds) && existingTranche.targetParticipantIds.length > 0
          ? existingTranche.targetParticipantIds
          : allIds;
      const savedScope =
        existingTranche.targetScope === 'SINGLE' || existingTranche.targetScope === 'CUSTOM' || existingTranche.targetScope === 'GROUP'
          ? existingTranche.targetScope
          : savedIds.length >= allIds.length
            ? 'GROUP'
            : savedIds.length === 1
              ? 'SINGLE'
              : 'CUSTOM';
      setTrancheTargetScope(savedScope);
      setTrancheSelectedParticipantIds(savedIds);
      setTrancheDays(String(existingTranche.daysCount ?? 0));
      setTrancheDailyAllowance(String(existingTranche.dailyAllowance ?? 0));
      setTrancheAccomCost(existingTranche.accommodationCost > 0 ? String(existingTranche.accommodationCost) : '');
      setTrancheOtherCost(existingTranche.otherExpenses > 0 ? String(existingTranche.otherExpenses) : '');
      setTrancheComment(
        String(existingTranche.comment || '')
          .split('\n')
          .filter((line) => !/^Билет:\s*\S+$/i.test(line.trim()) && !/^Счёт проживания:\s*\S+$/i.test(line.trim()))
          .join('\n')
          .trim()
      );
      const tMatch = String(existingTranche.comment || '').match(/^Билет:\s*(\S+)/im);
      const aMatch = String(existingTranche.comment || '').match(/^Счёт проживания:\s*(\S+)/im);
      if (tMatch?.[1]) setTrancheTicketFileUrl(tMatch[1]);
      if (aMatch?.[1]) setTrancheAccomFileUrl(aMatch[1]);
      setTrancheWeekLabel(existingTranche.weekLabel || 'Доплата к командировке');
    } else {
      if (allParts.length > 1 && isRegularParticipant && selfPart) {
        setTrancheTargetScope('SINGLE');
        setTrancheSelectedParticipantIds([selfPart.employeeId]);
      } else {
        setTrancheTargetScope('GROUP');
        setTrancheSelectedParticipantIds(allIds);
      }
      setTrancheDays('0');
      setTrancheDailyAllowance('0');
      setTrancheAccomCost('');
      setTrancheOtherCost('');
      setTrancheComment('');
      setTrancheWeekLabel('');
    }
  };

  const handleTrancheSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!trancheModalTrip || isSubmittingTranche || isUploadingTrancheFile) return;

    const allParts = getTripParticipantsList(trancheModalTrip);
    const selectedIds = trancheSelectedParticipantIds.length > 0
      ? trancheSelectedParticipantIds
      : allParts.map((p) => p.employeeId);
    const selectedCount = Math.max(1, selectedIds.length);
    const mult = tranchePerPersonMode ? selectedCount : 1;

    const numDays = Math.max(0, Number(trancheDays) || 0);
    const numDaily = Math.max(0, Number(trancheDailyAllowance) || 0);
    const numAccom = Math.round(Math.max(0, Number(trancheAccomCost) || 0) * mult * 100) / 100;
    const numOther = Math.round(Math.max(0, Number(trancheOtherCost) || 0) * mult * 100) / 100;
    if (numDaily + numAccom + numOther <= 0) {
      showToast('Укажите сумму хотя бы по одному пункту доплаты', 'error');
      return;
    }

    const parts: string[] = [];
    if (numOther > 0) parts.push('Обратный билет / проезд');
    if (numDays > 0 || numDaily > 0) {
      parts.push(
        trancheNewEndDate
          ? `Продление до ${formatDate(trancheNewEndDate)} (+${numDays} дн.)`
          : `Продление (+${numDays} дн.)`
      );
    }
    if (numAccom > 0) parts.push('Проживание (по факту)');
    const autoLabel = trancheWeekLabel.trim() || parts.join(' + ') || 'Доплата к командировке';

    let targetSummary = '';
    if (allParts.length <= 1) {
      targetSummary = allParts[0]?.name || 'Сотрудник';
    } else if (trancheTargetScope === 'GROUP' || selectedIds.length >= allParts.length) {
      targetSummary = `Вся группа · ${allParts.length} чел.`;
    } else {
      const selectedNames = allParts
        .filter((p) => selectedIds.includes(p.employeeId))
        .map((p) => p.name);
      targetSummary = selectedNames.length <= 2
        ? selectedNames.join(', ')
        : `${selectedNames.slice(0, 2).join(', ')} и ещё ${selectedNames.length - 2}`;
    }

    const fileNotes = [
      trancheTicketFileUrl ? `Билет: ${trancheTicketFileUrl}` : '',
      trancheAccomFileUrl ? `Счёт проживания: ${trancheAccomFileUrl}` : '',
    ].filter(Boolean);
    const combinedComment = [trancheComment.trim(), ...fileNotes].filter(Boolean).join('\n');

    setIsSubmittingTranche(true);
    try {
      const isEdit = Boolean(editingTrancheId);
      const res = await fetch('/api/trips/tranche', {
        method: isEdit ? 'PATCH' : 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          ...(isEdit ? { id: editingTrancheId, action: 'EDIT' } : { tripId: trancheModalTrip.id }),
          weekLabel: autoLabel,
          daysCount: numDays,
          dailyAllowance: numDaily,
          accommodationCost: numAccom,
          otherExpenses: numOther,
          comment: combinedComment || null,
          targetScope: trancheTargetScope,
          targetParticipantIds: selectedIds,
          targetSummary,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || 'Не удалось сохранить доплату', 'error');
        return;
      }
      if (isEdit) {
        showToast('✅ Доплата к командировке обновлена', 'success');
      } else if (canFinancialApprove(currentUser)) {
        showToast('✅ Доплата утверждена и передана бухгалтерии на оплату', 'success');
      } else {
        showToast('✅ Запрос доплаты отправлен Директору', 'success');
      }
      setTrancheModalTrip(null);
      setEditingTrancheId(null);
      fetchData();
    } catch {
      showToast('Ошибка сети при сохранении доплаты', 'error');
    } finally {
      setIsSubmittingTranche(false);
    }
  };

  const handleAddTripComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commentsModalTrip || !newCommentText.trim() || isSubmittingComment) return;
    setIsSubmittingComment(true);
    try {
      const res = await fetch('/api/trips/comments', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          tripId: commentsModalTrip.id,
          text: newCommentText.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || 'Не удалось добавить комментарий', 'error');
        return;
      }
      setCommentsModalTrip((prev: any) =>
        prev ? { ...prev, comments: [...(prev.comments || []), data] } : prev
      );
      setTrips((prev: any[]) =>
        prev.map((item: any) =>
          item.id === commentsModalTrip.id
            ? { ...item, comments: [...(item.comments || []), data] }
            : item
        )
      );
      setNewCommentText('');
      showToast('💬 Комментарий добавлен', 'success');
    } catch {
      showToast('Ошибка сети при добавлении комментария', 'error');
    } finally {
      setIsSubmittingComment(false);
    }
  };

  const handleTrancheAction = async (
    trancheId: number,
    action: 'APPROVE' | 'PAY' | 'REJECT',
    amount: number,
    opts?: { skipConfirm?: boolean }
  ): Promise<boolean> => {
    const label =
      action === 'APPROVE'
        ? `одобрить доплату к командировке на ${formatMoney(amount)}`
        : action === 'PAY'
          ? `подтвердить выплату доплаты ${formatMoney(amount)}`
          : 'отклонить доплату к командировке';
    if (!opts?.skipConfirm && !window.confirm(`Подтвердите действие: ${label}?`)) return false;
    const k = `tranche_${trancheId}_${action}`;
    if (loadingKey === k) return false;
    setLoadingKey(k);
    try {
      const res = await fetch('/api/trips/tranche', {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ id: trancheId, action }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || 'Ошибка обновления доплаты', 'error');
        return false;
      }
      setTrips((prev) =>
        prev.map((trp) => ({
          ...trp,
          weeklyTranches: Array.isArray(trp.weeklyTranches)
            ? trp.weeklyTranches.map((tr: any) => (tr.id === trancheId ? { ...tr, ...data } : tr))
            : trp.weeklyTranches,
        }))
      );
      showToast(
        action === 'PAY'
          ? '💳 Доплата выплачена и добавлена в бюджет командировки'
          : action === 'APPROVE'
            ? '✅ Доплата одобрена и передана в бухгалтерию'
            : '✅ Доплата отклонена',
        'success'
      );
      fetchData(true);
      return true;
    } catch {
      showToast('Ошибка сети', 'error');
      return false;
    } finally {
      setLoadingKey(null);
    }
  };

  const handleAccommodationAction = async (
    accomId: number,
    action: 'APPROVE' | 'PAY' | 'REJECT',
    amount: number,
    opts?: { skipConfirm?: boolean }
  ): Promise<boolean> => {
    const label =
      action === 'APPROVE'
        ? `одобрить проживание на ${amount.toLocaleString('ru-RU')} ₸`
        : action === 'PAY'
          ? `подтвердить оплату проживания ${amount.toLocaleString('ru-RU')} ₸ на счет сотрудника`
          : 'отклонить заявку на проживание';
    if (!opts?.skipConfirm && !window.confirm(`Подтвердите действие: ${label}?`)) return false;
    const k = `accom_${accomId}_${action}`;
    if (loadingKey === k) return false;
    setLoadingKey(k);
    try {
      const res = await fetch('/api/trips/accommodation', {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ id: accomId, action }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || 'Ошибка обновления заявки на проживание', 'error');
        return false;
      }
      setTrips((prev) =>
        prev.map((trp) => ({
          ...trp,
          accommodationRequests: Array.isArray(trp.accommodationRequests)
            ? trp.accommodationRequests.map((a: any) => (a.id === accomId ? { ...a, ...data } : a))
            : trp.accommodationRequests,
        }))
      );
      showToast(
        action === 'PAY'
          ? '💳 Оплачено, сумма добавлена в командировку'
          : action === 'APPROVE'
            ? '✅ Проживание одобрено и передано в бухгалтерию'
            : '✅ Статус проживания обновлен',
        'success'
      );
      fetchData(true);
      return true;
    } catch (err) {
      console.error(err);
      return false;
    } finally {
      setLoadingKey(null);
    }
  };

  const handleSaveRates = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await fetch('/api/trips/settings', {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          tier3MrpRate: Number(editTier3MrpRate),
          tierSeniorRate: Number(editTierSeniorRate),
          standardRate: Number(editStandardRate),
          tier3MrpEmployees: editTier3Employees,
          tierSeniorEmployees: editTierSeniorEmployees,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        alert(data.error || 'Ошибка сохранения норм суточных');
        return;
      }
      setRates(data);
      setShowRatesModal(false);
      showToast('✅ Нормы суточных обновлены', 'success');
      fetchData();
    } catch (e) {
      console.error(e);
    } finally {
      isSubmittingTripRef.current = false;
      setIsSubmittingTrip(false);
    }
  };

  const updateTripStatus = async (
    id: number,
    status: string,
    actionKey?: string,
    opts?: { skipConfirm?: boolean }
  ): Promise<boolean> => {
    if (!['ADMIN', 'MANAGER', 'ACCOUNTANT', 'CHIEF_ACCOUNTANT'].includes(currentUser?.role)) return false;
    const key = actionKey || `trip_${id}_${status}`;
    if (loadingKey === key) return false;

    const tripStatusLabels: Record<string, string> = {
      PENDING_APPROVAL: 'передать командировку на одобрение Директору',
      APPROVED_BY_DIRECTOR: 'согласовать / одобрить командировку',
      DOCS_READY: 'принять командировку в работу и оформить документы',
      PAID: 'подтвердить оплату командировочных',
      DOCS_SUBMITTED: 'закрыть авансовый отчет по командировке',
      REJECTED: 'отклонить командировку',
    };
    const actionLabel = tripStatusLabels[status] || `перевести командировку в статус ${status}`;
    if (!opts?.skipConfirm && !window.confirm(`Подтвердите действие: ${actionLabel} (Командировка #${id})?`)) {
      return false;
    }

    setLoadingKey(key);
    try {
      const res = await fetch('/api/trips', {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ id, status }),
      });
      const updatedTrip = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(updatedTrip.error || 'Ошибка обновления статуса командировки', 'error');
        return false;
      }
      if (updatedTrip && updatedTrip.id) {
        setTrips((prev) => prev.map((trp) => (trp.id === id ? { ...trp, ...updatedTrip } : trp)));
      }
      setConfirmedKey(key);
      showToast(
        status === 'APPROVED_BY_DIRECTOR'
          ? '✅ Командировка одобрена и передана в бухгалтерию'
          : '✅ Статус командировки обновлен',
        'success'
      );
      setTimeout(() => setConfirmedKey((prev) => (prev === key ? null : prev)), 1800);
      fetchData(true);
      return true;
    } catch (e) {
      console.error(e);
      showToast('Ошибка сети при обновлении командировки', 'error');
      return false;
    } finally {
      setLoadingKey(null);
    }
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTrip) return;
    try {
      const res = await fetch('/api/trips', {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          id: editingTrip.id,
          employeeId: Array.isArray(editingTrip.employeeIds) && editingTrip.employeeIds.length > 0 ? editingTrip.employeeIds[0] : editingTrip.employeeId,
          ...(Array.isArray(editingTrip.employeeIds) && editingTrip.employeeIds.length > 0 ? { employeeIds: editingTrip.employeeIds } : {}),
          destination: editingTrip.destination,
          purpose: editingTrip.purpose,
          startDate: editingTrip.startDate,
          endDate: editingTrip.endDate,
          projectId: editingTrip.projectId || null,
          allowanceMode: editingTrip.allowanceMode || 'FULL',
          ...(editingTrip.transportType ? { transportType: editingTrip.transportType } : {}),
          ...(editingTrip.ticketAmount !== undefined ? { ticketAmount: Number(editingTrip.ticketAmount) || 0 } : {}),
          ...(editingTrip.requireAccommodation !== undefined ? { requireAccommodation: Boolean(editingTrip.requireAccommodation) } : {}),
          ...(isAccountingOrAdmin
            ? {
                orderNumber: editingTrip.orderNumber ?? null,
                certificateNumber: editingTrip.certificateNumber ?? null,
                dailyAllowanceTotal: Number(editingTrip.dailyAllowanceTotal) || 0,
                transportCost: Number(editingTrip.transportCost) || 0,
                accommodationCost: Number(editingTrip.accommodationCost) || 0,
                ...(editingTrip.manualOverrideBudget !== undefined
                  ? { totalBudget: Number(editingTrip.manualOverrideBudget) }
                  : {}),
              }
            : {}),
          ...(Array.isArray(editingTrip.participantsBreakdown) && editingTrip.participantsBreakdown.length > 0
            ? {
                participantsBreakdown: editingTrip.participantsBreakdown.map((r: any) => ({
                  employeeId: Number(r.employeeId),
                  dailyAllowanceTotal: Number(r.dailyAllowanceTotal) || 0,
                  transportCost: Number(r.transportCost) || 0,
                  accommodationCost: Number(r.accommodationCost) || 0,
                })),
              }
            : {}),
          ...(currentUser?.role === 'ADMIN' ? { status: editingTrip.status, manualStatusOverride: true } : {}),
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        showToast(err.error || 'Не удалось сохранить изменения', 'error');
        return;
      }
      showToast('✅ Данные и документы обновлены, PDF переформированы', 'success');
      setEditingTrip(null);
      fetchData();
    } catch (e) {
      console.error(e);
    } finally {
      isSubmittingTripRef.current = false;
      setIsSubmittingTrip(false);
    }
  };

  const handleDeleteTrip = async (id: number) => {
    if (!window.confirm(`Удалить ошибочную заявку №${id}? Связанные PDF-файлы также будут удалены.`)) return;
    try {
      const res = await fetch('/api/trips?id=' + id, {
        method: 'DELETE',
        headers: getAuthHeaders(),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        showToast(err.error || 'Не удалось удалить командировку', 'error');
        return;
      }
      showToast(`🗑️ Командировка №${id} удалена`, 'success');
      fetchData();
    } catch (e) {
      console.error(e);
      showToast('Ошибка сети при удалении командировки', 'error');
    }
  };

  const handleDeleteTranche = async (trancheId: number) => {
    if (!window.confirm('Удалить ошибочный недельный транш? Связанные PDF-файлы также будут удалены.')) return;
    try {
      const res = await fetch('/api/trips/tranche?id=' + trancheId, {
        method: 'DELETE',
        headers: getAuthHeaders(),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        showToast(err.error || 'Не удалось удалить недельный транш', 'error');
        return;
      }
      showToast('🗑️ Недельный транш удалён', 'success');
      setTrips((prev) =>
        prev.map((trip) =>
          Array.isArray(trip.weeklyTranches)
            ? { ...trip, weeklyTranches: trip.weeklyTranches.filter((item: any) => item.id !== trancheId) }
            : trip
        )
      );
      fetchData();
    } catch (e) {
      console.error(e);
      showToast('Ошибка сети при удалении недельного транша', 'error');
    }
  };

  const handleDeleteAccommodation = async (accomId: number) => {
    if (!window.confirm('Удалить ошибочную заявку на проживание? Связанные файлы также будут удалены.')) return;
    try {
      const res = await fetch('/api/trips/accommodation?id=' + accomId, {
        method: 'DELETE',
        headers: getAuthHeaders(),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        showToast(err.error || 'Не удалось удалить заявку на проживание', 'error');
        return;
      }
      showToast('🗑️ Заявка на проживание удалена', 'success');
      setTrips((prev) =>
        prev.map((trip) =>
          Array.isArray(trip.accommodationRequests)
            ? { ...trip, accommodationRequests: trip.accommodationRequests.filter((item: any) => item.id !== accomId) }
            : trip
        )
      );
      fetchData();
    } catch (e) {
      console.error(e);
      showToast('Ошибка сети при удалении заявки на проживание', 'error');
    }
  };

  const formatBreakdown = (t: any, fin = computeTripFinancials(t)) => {
    const days = t.daysCount || 1;
    const dailyTotal = fin.baseDaily;
    const tr = fin.baseTransport;
    const acc = fin.baseAccommodation;
    if (dailyTotal === 0 && tr === 0 && acc === 0) return 'По тарифу / архив';
    const parts: string[] = [`Суточные ${days} дн. (${formatMoney(dailyTotal)})`];
    if (tr > 0) parts.push(`проезд ${formatMoney(tr)}`);
    if (acc > 0) parts.push(`прожив. ${formatMoney(acc)}`);
    return parts.join(' + ');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '10px' }}>
          <h2 className="card-title" style={{ margin: 0 }}>✈️ Командировки</h2>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
            {canCreateTripInWeb && (
              <button
                type="button"
                onClick={() => setShowCreateTripModal(true)}
                style={{
                  padding: '9px 18px',
                  borderRadius: '12px',
                  border: 'none',
                  cursor: 'pointer',
                  fontWeight: 700,
                  fontSize: '0.85rem',
                  background: '#111827',
                  color: '#ffffff',
                  boxShadow: '0 2px 8px rgba(15, 23, 42, 0.16)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                ➕ Создать заявку на командировку
              </button>
            )}
            {isAccountingOrAdmin && (
              <button
                type="button"
                onClick={() => openMergeTripsModal()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-semibold cursor-pointer"
                title="Объединить несколько отдельных командировок в одну групповую"
              >
                🔗 Объединить в группу
              </button>
            )}
            <button
              type="button"
              onClick={() => fetchData()}
              className="inline-btn"
              style={{ fontSize: '0.8rem', padding: '6px 12px', background: 'var(--bg-input)', color: 'var(--text-primary)', border: '1px solid var(--border-color)', borderRadius: '10px', fontWeight: 600 }}
              title="Обновить список командировок"
            >
              🔄 Обновить
            </button>
            {isAccountingOrAdmin && (
              <button
                type="button"
                onClick={() => setShowRatesModal(true)}
                className="inline-btn"
                style={{ fontSize: '0.8rem', padding: '6px 12px', background: 'var(--bg-input)', color: 'var(--text-primary)', border: '1px solid var(--border-color)', borderRadius: '10px', fontWeight: 600 }}
              >
                ⚙️ Нормы суточных ({rates.tier3MrpRate.toLocaleString('ru-RU')} / {rates.tierSeniorRate.toLocaleString('ru-RU')} / {rates.standardRate.toLocaleString('ru-RU')} ₸)
              </button>
            )}
          </div>
        </div>

        {!canCreateTripInWeb ? (
          <div style={{ marginBottom: '12px', padding: '10px 14px', borderRadius: '10px', background: 'var(--bg-input)', border: '1px solid var(--border-color)', color: 'var(--text-secondary)', fontSize: '0.83rem' }}>
            ℹ️ Подача заявки на командировку для сборщиков выполняется через <strong>Telegram-бот</strong>. Здесь вы можете отслеживать статус своих поездок и скачивать оформленные документы.
          </div>
        ) : showCreateTripModal ? (
        <div
          onClick={(e) => { if (e.target === e.currentTarget) setShowCreateTripModal(false); }}
          className="fixed inset-0 z-[1000] bg-black/60 backdrop-blur-xs flex items-end md:items-center justify-center p-0 md:p-4"
        >
          <div
            className="form-card bottom-sheet-modal w-full md:max-w-3xl max-h-[92dvh] rounded-t-3xl md:rounded-2xl flex flex-col overflow-hidden !p-0"
            style={{
              background: 'var(--bg-card)',
              border: '1px solid var(--border-color)',
            }}
          >
            <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-200 dark:border-slate-800 shrink-0">
              <h3 className="m-0 text-base md:text-lg font-bold">✈️ Новая заявка на командировку</h3>
              <button
                type="button"
                onClick={() => setShowCreateTripModal(false)}
                className="px-3 py-1.5 rounded-xl bg-slate-100 text-slate-900 border border-slate-300 hover:bg-slate-200 dark:bg-slate-800 dark:text-white dark:border-slate-600 dark:hover:bg-slate-700 text-xs font-medium cursor-pointer"
              >
                ✕ Закрыть
              </button>
            </div>
            <form
              onSubmit={handleTripSubmit}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && isSubmittingTripRef.current) e.preventDefault();
              }}
              className="flex flex-col flex-1 min-h-0"
            >
              <div className="flex-1 overflow-y-auto px-5 py-4 pb-6 flex flex-col gap-3">
          {/* Строка 1: Сотрудник (или мультивыбор для руководителей КИПиА/Электрики и ADMIN), Цель, Проект, Направление */}
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
            {canGroupSelect ? (
              <div className="w-full md:flex-1 rounded-xl border border-slate-300 dark:border-slate-700 p-2.5 bg-slate-50 dark:bg-slate-800/70">
                <div className="flex justify-between items-center mb-1.5 gap-2">
                  <span className="text-xs text-slate-900 dark:text-white font-bold">
                    👥 Сотрудники (Выбрано: {tripEmployeeIds.length} чел.)
                  </span>
                  <button
                    type="button"
                    className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 text-[11px] font-semibold cursor-pointer"
                    onClick={() => {
                      if (tripEmployeeIds.length === users.length) {
                        setTripEmployeeIds([]);
                      } else {
                        setTripEmployeeIds(users.map((u: any) => Number(u.id)));
                      }
                    }}
                  >
                    {tripEmployeeIds.length === users.length ? 'Снять всех' : 'Выбрать всех'}
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5 max-h-[120px] overflow-y-auto">
                  {users.map((u: any) => {
                    const checked = tripEmployeeIds.includes(Number(u.id));
                    return (
                      <label
                        key={u.id}
                        className={`flex items-center gap-1.5 text-xs px-2 py-1 rounded-lg border cursor-pointer ${
                          checked
                            ? 'bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900 dark:border-white font-semibold'
                            : 'bg-white text-slate-800 border-slate-200 dark:bg-slate-900 dark:text-slate-200 dark:border-slate-700'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            const uid = Number(u.id);
                            setTripEmployeeIds((prev) =>
                              e.target.checked ? [...prev, uid] : prev.filter((id) => id !== uid)
                            );
                          }}
                        />
                        {u.name}
                      </label>
                    );
                  })}
                </div>
              </div>
            ) : (
              <select
                className="form-select"
                value={currentUser?.role === 'ENGINEER' ? String(currentUser.id) : tripEmployee}
                onChange={(e) => setTripEmployee(e.target.value)}
                disabled={currentUser?.role === 'ENGINEER'}
                required
                style={{ flex: '1 1 170px' }}
              >
                <option value="">-- Сотрудник --</option>
                {users.map((u: any) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
            )}

            <input
              className="form-input"
              placeholder="Пункт назначения / Город / Объект *"
              value={tripDest}
              onChange={(e) => setTripDest(e.target.value)}
              required
              style={{ flex: '1 1 200px' }}
            />

            <input
              className="form-input"
              placeholder="Цель поездки *"
              value={tripPurpose}
              onChange={(e) => setTripPurpose(e.target.value)}
              required
              style={{ flex: '1 1 200px' }}
            />

            <select className="form-select" value={tripProject} onChange={(e) => setTripProject(e.target.value)} style={{ flex: '1 1 170px' }}>
              <option value="">-- Проект (опционально) --</option>
              {projects.map((p: any) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>

            <select
              className="form-select"
              value={tripDepartment}
              onChange={(e) => setTripDepartment(e.target.value as any)}
              required
              style={{ flex: '1 1 160px' }}
              title="Направление согласования"
            >
              <option value="GENERAL">🏢 Общие</option>
              <option value="KIPIA">🔧 КИПиА</option>
              <option value="ELECTRIC">⚡ Электрика</option>
            </select>
          </div>

          {/* Строка 2: Даты, Вид транспорта, Потребность в жилье (без отображения сумм и МРП сотруднику) */}
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div>
              <label style={{ display: 'block', fontSize: '0.75rem', color: 'var(--text-muted)', marginBottom: '4px' }}>Даты выезда и возвращения *</label>
              <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                <DatePicker
                  selected={tripStart ? new Date(tripStart) : null}
                  onChange={(date: Date | null) => setTripStart(date ? date.toISOString().split('T')[0] : '')}
                  dateFormat="dd/MM/yyyy"
                  locale={ru}
                  className="form-input"
                  placeholderText="Дата выезда"
                  required
                  wrapperClassName="date-picker-wrapper"
                />
                <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>по</span>
                <DatePicker
                  selected={tripEnd ? new Date(tripEnd) : null}
                  onChange={(date: Date | null) => setTripEnd(date ? date.toISOString().split('T')[0] : '')}
                  dateFormat="dd/MM/yyyy"
                  locale={ru}
                  className="form-input"
                  placeholderText="Дата возврата"
                  required
                  wrapperClassName="date-picker-wrapper"
                />
              </div>
            </div>

            <div style={{ flex: '1 1 180px' }}>
              <label style={{ display: 'block', fontSize: '0.75rem', color: 'var(--text-muted)', marginBottom: '4px' }}>
                Вид транспорта
              </label>
              <select
                className="form-select"
                value={tripTransportMode}
                onChange={(e) => setTripTransportMode(e.target.value as any)}
              >
                <option value="TRAIN">🚆 Поезд</option>
                <option value="PLANE">✈️ Самолет</option>
                <option value="TAXI">🚕 Такси</option>
                <option value="BUS">🚌 Автобус</option>
              </select>
            </div>

            <div style={{ flex: '1 1 250px' }}>
              <label style={{ display: 'block', fontSize: '0.75rem', color: 'var(--text-muted)', marginBottom: '4px' }}>
                Расчет суточных
              </label>
              <select
                className="form-select"
                value={allowanceMode}
                onChange={(e) => setAllowanceMode(e.target.value as 'FULL' | 'WEEKLY')}
              >
                <option value="FULL">Весь срок сразу</option>
                <option value="WEEKLY">Еженедельно (по 7 дней — для длительных)</option>
              </select>
            </div>

            {(tripTransportMode === 'TRAIN' || tripTransportMode === 'PLANE') && (
              <>
                <div style={{ flex: '1 1 150px' }}>
                  <label style={{ display: 'block', fontSize: '0.75rem', color: 'var(--text-muted)', marginBottom: '4px' }}>
                    Сумма билетов (₸)
                  </label>
                  <input
                    className="form-input"
                    type="number"
                    step="0.01"
                    min="0"
                    placeholder="Напр.: 45000"
                    value={tripTicketAmount}
                    onChange={(e) => setTripTicketAmount(e.target.value)}
                  />
                </div>
                <div style={{ flex: '1 1 220px' }}>
                  <label style={{ display: 'block', fontSize: '0.75rem', color: 'var(--text-muted)', marginBottom: '4px' }}>
                    📎 Подгрузить билеты (PDF / фото)
                  </label>
                  <input
                    type="file"
                    accept=".pdf,image/*"
                    multiple
                    disabled={isUploadingTickets}
                    onChange={async (e) => {
                      const files = Array.from(e.target.files || []);
                      if (files.length === 0) return;
                      setIsUploadingTickets(true);
                      try {
                        const uploaded: string[] = [];
                        for (const f of files) {
                          const url = await uploadFileCompressed(f, 'trip-tickets', getAuthHeaders());
                          if (url) uploaded.push(url);
                        }
                        setTripTicketFileUrls((prev) => [...prev, ...uploaded]);
                        showToast(`📎 Загружено билетов: ${uploaded.length}`, 'info');
                      } catch (err) {
                        console.error(err);
                        showToast('Ошибка загрузки билетов', 'error');
                      } finally {
                        setIsUploadingTickets(false);
                      }
                    }}
                  />
                  {tripTicketFileUrls.length > 0 && (
                    <div style={{ fontSize: '0.72rem', color: '#10b981', marginTop: '3px' }}>
                      ✅ Прикреплено файлов: {tripTicketFileUrls.length}{' '}
                      <button
                        type="button"
                        onClick={() => setTripTicketFileUrls([])}
                        style={{ background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer', fontSize: '0.72rem' }}
                      >
                        (очистить)
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}

            {(tripTransportMode === 'TAXI' || tripTransportMode === 'BUS') && (
              <div style={{ flex: '1 1 160px' }}>
                <label style={{ display: 'block', fontSize: '0.75rem', color: 'var(--text-muted)', marginBottom: '4px' }}>
                  Сумма на проезд (₸)
                </label>
                <input
                  className="form-input"
                  type="number"
                  step="0.01"
                  min="0"
                  placeholder="Напр.: 12000"
                  value={tripTransitAmount}
                  onChange={(e) => setTripTransitAmount(e.target.value)}
                />
              </div>
            )}

            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.84rem', padding: '8px 12px', borderRadius: '8px', background: 'rgba(255,255,255,0.04)', border: '1px solid var(--border-color)', cursor: 'pointer', height: '38px' }}>
              <input
                type="checkbox"
                checked={tripNeedsHousing}
                onChange={(e) => setTripNeedsHousing(e.target.checked)}
              />
              🏨 Требуется жилье / гостиница
            </label>
          </div>

          {canGroupSelect && tripEmployeeIds.length >= 2 && (
            <div className="w-full p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-300 dark:border-slate-700 overflow-x-auto">
              <div className="text-xs font-bold text-slate-900 dark:text-white mb-2">
                📊 Индивидуальный расчёт по каждому участнику ({tripEmployeeIds.length} чел.)
              </div>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.12)', color: 'var(--text-muted)', textAlign: 'left' }}>
                    <th style={{ padding: '5px 6px' }}>Сотрудник (ФИО)</th>
                    <th style={{ padding: '5px 6px' }}>Суточные (₸)</th>
                    <th style={{ padding: '5px 6px' }}>Билеты / проезд (₸)</th>
                    <th style={{ padding: '5px 6px' }}>Проживание (₸)</th>
                    <th style={{ padding: '5px 6px', textAlign: 'right' }}>Итого (₸)</th>
                  </tr>
                </thead>
                <tbody>
                  {tripEmployeeIds.map((empId) => {
                    const empObj = users.find((u: any) => Number(u.id) === Number(empId));
                    const row = getCreateBreakdownRow(empId);
                    const rowTotal = (Number(row.daily) || 0) + (Number(row.trans) || 0) + (Number(row.accom) || 0);
                    return (
                      <tr key={empId} style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                        <td style={{ padding: '5px 6px', fontWeight: 600 }}>{empObj?.name || `ID ${empId}`}</td>
                        <td style={{ padding: '4px 6px' }}>
                          <input
                            className="form-input"
                            type="number"
                            min="0"
                            style={{ padding: '4px 6px', fontSize: '0.78rem', width: '105px' }}
                            value={row.daily}
                            onChange={(e) => setCreateBreakdown((prev) => ({ ...prev, [empId]: { ...row, daily: e.target.value } }))}
                          />
                        </td>
                        <td style={{ padding: '4px 6px' }}>
                          <input
                            className="form-input"
                            type="number"
                            min="0"
                            style={{ padding: '4px 6px', fontSize: '0.78rem', width: '105px' }}
                            value={row.trans}
                            onChange={(e) => setCreateBreakdown((prev) => ({ ...prev, [empId]: { ...row, trans: e.target.value } }))}
                          />
                        </td>
                        <td style={{ padding: '4px 6px' }}>
                          <input
                            className="form-input"
                            type="number"
                            min="0"
                            style={{ padding: '4px 6px', fontSize: '0.78rem', width: '105px' }}
                            value={row.accom}
                            onChange={(e) => setCreateBreakdown((prev) => ({ ...prev, [empId]: { ...row, accom: e.target.value } }))}
                          />
                        </td>
                        <td style={{ padding: '5px 6px', textAlign: 'right', fontWeight: 700, color: '#34d399' }}>
                          {formatMoney(rowTotal)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={4} style={{ padding: '6px', textAlign: 'right', fontWeight: 700, color: '#fbbf24' }}>
                      Итого по заявке:
                    </td>
                    <td style={{ padding: '6px', textAlign: 'right', fontWeight: 700, color: '#fbbf24' }}>
                      {formatMoney(
                        tripEmployeeIds.reduce((sum, empId) => {
                          const r = getCreateBreakdownRow(empId);
                          return sum + (Number(r.daily) || 0) + (Number(r.trans) || 0) + (Number(r.accom) || 0);
                        }, 0)
                      )}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}

          <div style={{ width: '100%' }}>
            <label style={{ display: 'block', fontSize: '0.75rem', color: 'var(--text-muted)', marginBottom: '4px' }}>
              💬 Комментарий / примечание (опционально)
            </label>
            <textarea
              className="form-input"
              rows={2}
              placeholder="Детали поездки, пожелания по билетам, жилью или обоснование..."
              value={tripComment}
              onChange={(e) => setTripComment(e.target.value)}
              style={{ width: '100%', resize: 'vertical' }}
            />
          </div>

              </div>
              <div
                className="shrink-0 w-full border-t border-slate-200 dark:border-slate-800 px-5 py-3 z-20 flex items-center justify-end gap-2"
                style={{ background: 'var(--bg-card)' }}
              >
                <button
                  type="button"
                  onClick={() => setShowCreateTripModal(false)}
                  className="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-sm font-semibold border border-slate-200 dark:border-slate-700"
                >
                  Отмена
                </button>
                <button
                  className="btn-submit !w-auto px-6 rounded-xl"
                  type="submit"
                  disabled={isSubmittingTrip}
                  style={{
                    margin: 0,
                    height: '42px',
                    background: isSubmittingTrip ? '#94a3b8' : '#111827',
                    color: '#fff',
                    fontWeight: 700,
                    cursor: isSubmittingTrip ? 'not-allowed' : 'pointer',
                  }}
                >
                  {isSubmittingTrip ? '⏳ Создаём заявку...' : '🚀 + Подать заявку на командировку'}
                </button>
              </div>
            </form>
          </div>
        </div>
        ) : null}

        {/* ПОИСК И БЫСТРЫЕ ФИЛЬТРЫ ПО ЭТАПАМ */}
        <div className="flex flex-col gap-2 mb-3">
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none text-sm">
              🔍
            </span>
            <input
              type="text"
              className="form-input !pl-9 !pr-8 !h-9 !text-sm w-full"
              placeholder="Поиск командировки: ФИО сотрудника, город, проект, #ID..."
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setPage(1);
                scrollToTripsOnMobile();
              }}
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => { setSearchQuery(''); setPage(1); }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 text-sm cursor-pointer bg-transparent border-0"
                title="Очистить поиск"
              >
                ✕
              </button>
            )}
          </div>

          {(() => {
            const hasCounts = Object.keys(statusCounts).length > 0;
            const cAll = hasCounts ? (statusCounts.ALL ?? 0) : trips.length;
            const cPendingDir = hasCounts ? (statusCounts.PENDING_DIRECTOR ?? 0) : 0;
            const cAccounting = hasCounts ? (statusCounts.ACCOUNTING ?? 0) : 0;
            const cToPay = hasCounts ? (statusCounts.TO_PAY ?? 0) : 0;
            const cPaid = hasCounts ? (statusCounts.PAID ?? 0) : 0;
            const cArchive = hasCounts ? (statusCounts.ARCHIVE ?? 0) : 0;

            const selectStatus = (next: string) => {
              setStatusFilter(next);
              if (next === 'ARCHIVE') {
                setShowFullArchive(true);
              } else if (showFullArchive) {
                setShowFullArchive(false);
              }
              setPage(1);
              scrollToTripsOnMobile();
            };

            const pillCls = (isActive: boolean) =>
              `shrink-0 whitespace-nowrap px-3 py-1.5 rounded-xl text-xs font-semibold border cursor-pointer transition ${
                isActive
                  ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 border-slate-900 dark:border-white'
                  : 'bg-white hover:bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 border-slate-200 dark:border-slate-700'
              }`;

            return (
              <div className="flex overflow-x-auto no-scrollbar gap-2 py-1 md:flex-wrap items-center">
                <button type="button" onClick={() => selectStatus('ALL')} className={pillCls(statusFilter === 'ALL')}>
                  Все ({cAll})
                </button>
                <button type="button" onClick={() => selectStatus('PENDING_DIRECTOR')} className={pillCls(statusFilter === 'PENDING_DIRECTOR')}>
                  ⏳ Ждут Директора ({cPendingDir})
                </button>
                <button type="button" onClick={() => selectStatus('ACCOUNTING')} className={pillCls(statusFilter === 'ACCOUNTING')}>
                  📋 Ждут бухгалтерию ({cAccounting})
                </button>
                <button type="button" onClick={() => selectStatus('TO_PAY')} className={pillCls(statusFilter === 'TO_PAY')}>
                  💳 К оплате ({cToPay})
                </button>
                <button type="button" onClick={() => selectStatus('PAID')} className={pillCls(statusFilter === 'PAID')}>
                  ✈️ Оплачено / В работе ({cPaid})
                </button>
                <button type="button" onClick={() => selectStatus('ARCHIVE')} className={pillCls(statusFilter === 'ARCHIVE')}>
                  📦 Весь архив ({cArchive})
                </button>
              </div>
            );
          })()}

          <div className="md:hidden flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowMobileExtraFilters((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
            >
              <span>⚙️ Ещё фильтры</span>
              {(filterProjectId !== 'ALL' || filterEmployeeId !== 'ALL' || filterApprovedById !== 'ALL') && (
                <span className="w-2 h-2 rounded-full bg-slate-900 dark:bg-white inline-block" />
              )}
              <span className="text-[10px] opacity-70">{showMobileExtraFilters ? '▲' : '▼'}</span>
            </button>
            <span className="text-xs text-slate-500">Найдено: {totalCount}</span>
          </div>
        </div>

        {/* GMAIL PAGINATION & PROJECT/EMPLOYEE FILTERS (TOP) */}
        <div className={showMobileExtraFilters ? 'block' : 'hidden md:block'}>
        <GmailPaginationBar
          projects={projects}
          users={users}
          hideEmployeeFilter={['ENGINEER', 'ASSEMBLER'].includes(currentUser?.role)}
          projectId={filterProjectId}
          onProjectChange={(val) => {
            setFilterProjectId(val);
            setPage(1);
          }}
          employeeId={filterEmployeeId}
          onEmployeeChange={(val) => {
            setFilterEmployeeId(val);
            setPage(1);
          }}
          showApprovedByFilter={['ADMIN', 'CHIEF_ACCOUNTANT'].includes(currentUser?.role)}
          approvedById={filterApprovedById}
          onApprovedByChange={(val) => {
            setFilterApprovedById(val);
            setPage(1);
          }}
          currentUserRole={currentUser?.role}
          hasActiveFilters={filterProjectId !== 'ALL' || filterEmployeeId !== 'ALL' || filterApprovedById !== 'ALL' || statusFilter !== 'ALL' || searchQuery.trim() !== ''}
          onResetFilters={() => {
            setFilterProjectId('ALL');
            setFilterEmployeeId('ALL');
            setFilterApprovedById('ALL');
            setStatusFilter('ALL');
            setSearchQuery('');
            setShowFullArchive(false);
            setPage(1);
          }}
          page={page}
          limit={limit}
          totalCount={totalCount}
          totalPages={totalPages}
          onLimitChange={(nextLim) => {
            setLimit(nextLim);
            setPage(1);
            if (typeof window !== 'undefined') localStorage.setItem('ae_trips_limit', String(nextLim));
          }}
          onPageChange={(nextPage) => setPage(nextPage)}
          showFilters={true}
        />
        </div>

        {isLoading && <DbLoadingIndicator compact={trips.length > 0} />}

        {/* УНИФИЦИРОВАННЫЕ КАРТОЧКИ КОМАНДИРОВОК (как в разделе Закупки ТМЦ) */}
        <div ref={tripsListRef} className="scroll-mt-4" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {trips.map((t) => {
            const fin = computeTripFinancials(t);
            const breakdown = formatBreakdown(t, fin);
            const deptLabel = t.department === 'KIPIA' ? 'КИПиА' : t.department === 'ELECTRIC' ? 'Электрика' : 'Общие';
            const badgeMap: Record<string, { label: string; dot: string }> = {
              PENDING_DEPARTMENT_HEAD: { label: `1. Ожидает рук. (${deptLabel})`, dot: '#eab308' },
              PENDING_APPROVAL: { label: '1. Ожидает директора', dot: '#f59e0b' },
              PENDING_BUDGET: { label: '1. Ожидает директора', dot: '#f59e0b' },
              PENDING: { label: '1. Ожидает директора', dot: '#f59e0b' },
              APPROVED_BY_DIRECTOR: { label: '2. Одобрено (ждёт бухгалтерию)', dot: '#8b5cf6' },
              DOCS_READY: { label: '3. Документы готовы (к оплате)', dot: '#3b82f6' },
              APPROVED_FOR_PAYMENT: { label: '3. Документы готовы (к оплате)', dot: '#3b82f6' },
              APPROVED: { label: '3. Документы готовы (к оплате)', dot: '#3b82f6' },
              PAID: { label: '4. Оплачено', dot: '#10b981' },
              DOCS_SUBMITTED: { label: '5. Документы сданы', dot: '#14b8a6' },
              COMPLETED: { label: '5. Документы сданы', dot: '#14b8a6' },
              REJECTED: { label: 'Отклонено', dot: '#ef4444' },
            };
            const info = badgeMap[t.status] || { label: t.status, dot: '#64748b' };

            const timelineStages = [
              { label: 'Создана', done: true, date: t.createdAt },
              ...(t.department === 'KIPIA' || t.department === 'ELECTRIC'
                ? [{
                    label: `Согл. ${deptLabel}`,
                    done: Boolean(t.deptHeadApprovedAt) || ['PENDING_APPROVAL', 'APPROVED_BY_DIRECTOR', 'DOCS_READY', 'APPROVED_FOR_PAYMENT', 'APPROVED', 'PAID', 'DOCS_SUBMITTED', 'COMPLETED'].includes(t.status),
                    date: t.deptHeadApprovedAt,
                  }]
                : []),
              { label: 'Одобрена', done: ['APPROVED_BY_DIRECTOR', 'DOCS_READY', 'APPROVED_FOR_PAYMENT', 'APPROVED', 'PAID', 'DOCS_SUBMITTED', 'COMPLETED'].includes(t.status), date: t.directorApprovedAt || t.approvedAt },
              { label: 'Принята бухгалтерией', done: ['DOCS_READY', 'APPROVED_FOR_PAYMENT', 'APPROVED', 'PAID', 'DOCS_SUBMITTED', 'COMPLETED'].includes(t.status) },
              { label: 'Оплачена', done: ['PAID', 'DOCS_SUBMITTED', 'COMPLETED'].includes(t.status) },
              { label: 'Документы сданы', done: ['DOCS_SUBMITTED', 'COMPLETED'].includes(t.status) },
            ];

            const topUpsSum = fin.activeTopUpsTotal;
            const accomSum = fin.activeFactAccomTotal;
            const grandTotalBudget = fin.grandTotal;
            const fullBreakdown = [
              breakdown,
              topUpsSum > 0 ? `доплаты: ${formatMoney(topUpsSum)}` : '',
              accomSum > 0 ? `жильё (факт): ${formatMoney(accomSum)}` : '',
            ].filter(Boolean).join(' · ');

            return (
              <div
                key={t.id}
                id={`trip-row-${t.id}`}
                className={`bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs flex flex-col gap-3 transition-all ${activeHighlightTripId === t.id ? 'ring-2 ring-slate-900 dark:ring-white shadow-md' : ''}`}
              >
                {/* УРОВЕНЬ 1: Шапка карточки */}
                <div className="flex flex-col md:flex-row md:items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-sm sm:text-base text-slate-900 dark:text-white">
                        #{t.id} · {(() => {
                          const pNames = Array.isArray(t.participants) && t.participants.length > 0
                            ? t.participants.map((pt: any) => `${pt.employee?.name || 'Сотрудник'}${pt.employee?.title ? ` (${pt.employee.title})` : ''}`)
                            : (t.employee?.name ? [`${t.employee.name}${t.employee?.title ? ` (${t.employee.title})` : ''}`] : []);
                          if (pNames.length === 0) return 'Сотрудник';
                          return pNames.length > 3
                            ? `${pNames.slice(0, 3).join(', ')} + ещё ${pNames.length - 3} чел.`
                            : pNames.join(', ');
                        })()}
                      </span>
                    </div>
                    <div className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="font-semibold text-slate-900 dark:text-white">{t.destination}</span>
                      <span>·</span>
                      <span>{formatDate(t.startDate)} – {formatDate(t.endDate)}</span>
                      <span>·</span>
                      <span>{t.daysCount || 1} дн.</span>
                      <span>·</span>
                      <span>{t.department === 'KIPIA' ? 'КИПиА' : t.department === 'ELECTRIC' ? 'Электрика' : 'Общее'}</span>
                      {t.project?.name && (
                        <>
                          <span>·</span>
                          <span>{t.project.name}</span>
                        </>
                      )}
                    </div>
                    {t.purpose && (
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                        Цель: {t.purpose}
                      </div>
                    )}
                    {t.orderNumber && (
                      <div className="text-xs text-slate-700 dark:text-slate-300 mt-1 font-medium">
                        Приказ №{t.orderNumber} {t.certificateNumber ? `· Удостоверение №${t.certificateNumber}` : ''}
                      </div>
                    )}
                    {(t.approvedByName || t.directorName) && (t.directorApprovedAt || t.approvedAt) && (
                      <div className="text-xs text-slate-600 dark:text-slate-300 mt-1 font-medium">
                        ✅ Утверждено: {formatDirectorSignature(t.approvedByName || t.directorName)} ({formatShortDateTime(t.directorApprovedAt || t.approvedAt)})
                      </div>
                    )}
                  </div>

                  <div className="flex flex-row md:flex-col items-center md:items-end justify-between gap-2 shrink-0">
                    {isAccountingOrAdmin && (
                      <div className="md:text-right" title={fullBreakdown}>
                        <div className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white tabular-nums">
                          {formatMoney(grandTotalBudget)}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">{fullBreakdown}</div>
                      </div>
                    )}
                    <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-700 whitespace-nowrap">
                      {info.label}
                    </span>
                  </div>
                </div>

                {/* Хронологический таймлайн */}
                <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-1.5">
                  {timelineStages.map((st, idx) => (
                    <React.Fragment key={st.label}>
                      <span className={st.done ? 'text-slate-900 dark:text-white font-semibold' : 'text-slate-400 dark:text-slate-500'}>
                        {st.done ? '✓ ' : ''}{st.label}{st.date ? ` (${formatShortDateTime(st.date)})` : ''}
                      </span>
                      {idx < timelineStages.length - 1 && <span className="opacity-40">→</span>}
                    </React.Fragment>
                  ))}
                </div>

                {/* УРОВЕНЬ 2: Единая полоса документов PDF */}
                {(() => {
                  const isTripPendingDir =
                    canFinancialApprove(currentUser) &&
                    ['PENDING_DEPARTMENT_HEAD', 'PENDING_APPROVAL', 'PENDING', 'PENDING_BUDGET'].includes(t.status);
                  const tripSub = `Командировка #${t.id} · ${t.project?.name || 'Без проекта'} · ${t.destination} · ${formatMoney(grandTotalBudget)}`;
                  const tripDirAction = isTripPendingDir
                    ? {
                        approveLabel: t.status === 'PENDING_DEPARTMENT_HEAD' ? '✅ Согласовать и утвердить' : '✅ Одобрить',
                        rejectLabel: '❌ Отклонить',
                        onApprove: () => updateTripStatus(t.id, 'APPROVED_BY_DIRECTOR', `trip_${t.id}_APPROVED_BY_DIRECTOR`, { skipConfirm: true }),
                        onReject: () => updateTripStatus(t.id, 'REJECTED', `trip_${t.id}_REJECTED`),
                      }
                    : null;

                  return (
                <div className="flex flex-wrap items-center gap-1.5 pt-2.5 border-t border-slate-100 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={() => {
                      const pdfUrl = t.requestPdfUrl || `/api/trips/request-pdf/${t.id}`;
                      setPreviewFile({
                        url: pdfUrl,
                        downloadUrl: pdfUrl,
                        title: `📄 Заявка на командирование #${t.id}`,
                        subtitle: tripSub,
                        directorAction: tripDirAction,
                      });
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-50 hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                  >
                    📄 Заявка
                  </button>
                  {Array.isArray(t.ticketFileUrls) && t.ticketFileUrls.map((url: string, idx: number) => (
                    <button
                      key={`${t.id}-tkt-${idx}`}
                      type="button"
                      onClick={() =>
                        setPreviewFile({
                          url: formatTelegramOrFileUrl(url),
                          title: `🎫 Билет #${idx + 1} (Командировка #${t.id})`,
                          subtitle: tripSub,
                          directorAction: tripDirAction,
                        })
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-50 hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                    >
                      🎫 Билеты{t.ticketFileUrls.length > 1 ? ` #${idx + 1}` : ''}
                    </button>
                  ))}
                  {Array.isArray(t.accommodationRequests) &&
                    t.accommodationRequests.map((acc: any, idx: number) =>
                      acc.receiptFileUrl || acc.closingReceiptUrl ? (
                        <button
                          key={`doc-acc-${acc.id}`}
                          type="button"
                          onClick={() =>
                            setPreviewFile({
                              url: formatTelegramOrFileUrl(acc.closingReceiptUrl || acc.receiptFileUrl),
                              title: `🏠 Счёт проживания #${idx + 1}`,
                              subtitle: `Проживание #${acc.id} · Командировка #${t.id} (${t.destination}) · ${acc.employee?.name || 'Сотрудник'} · ${formatMoney(acc.amount || 0)}`,
                              directorAction:
                                canFinancialApprove(currentUser) && acc.status === 'PENDING_DIRECTOR'
                                  ? {
                                      approveLabel: '✅ Одобрить',
                                      rejectLabel: '❌ Отклонить',
                                      onApprove: () => handleAccommodationAction(acc.id, 'APPROVE', Number(acc.amount) || 0, { skipConfirm: true }),
                                      onReject: () => handleAccommodationAction(acc.id, 'REJECT', Number(acc.amount) || 0),
                                    }
                                  : null,
                            })
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-50 hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                        >
                          🏠 Счёт проживания{t.accommodationRequests.length > 1 ? ` #${idx + 1}` : ''}
                        </button>
                      ) : null
                    )}
                  {t.advanceReportFileUrl && (
                    <button
                      type="button"
                      onClick={() => setPreviewFile({ url: formatTelegramOrFileUrl(t.advanceReportFileUrl), title: `📎 Авансовый отчет (Командировка #${t.id})` })}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-50 hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                    >
                      📎 Авансовый отчёт
                    </button>
                  )}
                  {['APPROVED_BY_DIRECTOR', 'DOCS_READY', 'PAID', 'DOCS_SUBMITTED', 'APPROVED_FOR_PAYMENT', 'APPROVED', 'COMPLETED'].includes(t.status) && (() => {
                    const rawParts = Array.isArray(t.participants) && t.participants.length > 0
                      ? t.participants
                      : [{
                          id: null,
                          employeeId: t.employeeId,
                          employee: t.employee,
                          status: ['DOCS_READY', 'PAID', 'DOCS_SUBMITTED', 'APPROVED_FOR_PAYMENT', 'APPROVED', 'COMPLETED'].includes(t.status) ? 'DOCS_READY' : 'PENDING',
                          orderNumber: t.orderNumber,
                          certificateNumber: t.certificateNumber,
                          totalBudget: t.totalBudget || t.budget || 0,
                        }];
                    const isLegacyTripDocsReady = ['DOCS_READY', 'PAID', 'DOCS_SUBMITTED', 'APPROVED_FOR_PAYMENT', 'APPROVED', 'COMPLETED'].includes(t.status);

                    const readyPartsData = rawParts
                      .filter((pt: any) => pt.status === 'DOCS_READY' || (rawParts.length === 1 && isLegacyTripDocsReady && Boolean(pt.orderNumber || t.orderNumber)))
                      .map((pt: any) => ({
                        ...t,
                        employee: pt.employee || t.employee,
                        orderNumber: pt.orderNumber || t.orderNumber,
                        certificateNumber: pt.certificateNumber || t.certificateNumber,
                      }));

                    if (rawParts.length >= 2) {
                      const isGroupExpanded = Boolean(expandedGroupDocsTripIds[t.id]);
                      return (
                        <div className="w-full flex flex-col gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedGroupDocsTripIds((prev) => ({ ...prev, [t.id]: !prev[t.id] }))
                              }
                              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 text-xs font-semibold cursor-pointer"
                            >
                              📁 Документы группы ({readyPartsData.length} прик., {readyPartsData.length} удост.) {isGroupExpanded ? '▴' : '▾'}
                            </button>
                            {readyPartsData.length > 0 && (
                              <button
                                type="button"
                                onClick={() => generateGroupPackPDF(readyPartsData)}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 dark:bg-white dark:hover:bg-slate-200 text-white dark:text-slate-900 text-xs font-semibold cursor-pointer"
                              >
                                🖨️ Весь пакет (PDF)
                              </button>
                            )}
                          </div>
                          {isGroupExpanded && (
                            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 grid grid-cols-1 sm:grid-cols-2 gap-2">
                              {rawParts.map((pt: any, pIdx: number) => {
                                const isPartReady = pt.status === 'DOCS_READY';
                                const partTripData = {
                                  ...t,
                                  employee: pt.employee || t.employee,
                                  orderNumber: pt.orderNumber || t.orderNumber,
                                  certificateNumber: pt.certificateNumber || t.certificateNumber,
                                };
                                const fullName = pt.employee?.name || users.find((u: any) => u.id === pt.employeeId)?.name || `Сотрудник #${pt.employeeId}`;
                                return (
                                  <div
                                    key={pt.id || `grp-doc-${pIdx}`}
                                    className="flex flex-wrap items-center justify-between gap-2 p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs"
                                  >
                                    <span className="font-semibold text-slate-900 dark:text-white truncate">{fullName}</span>
                                    <div className="flex items-center gap-1 shrink-0">
                                      {isPartReady ? (
                                        <>
                                          <button
                                            type="button"
                                            onClick={() => generateTripPDF(partTripData)}
                                            className="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 text-[11px] font-semibold cursor-pointer"
                                          >
                                            📄 Приказ
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => generateTripCertificatePDF(partTripData)}
                                            className="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 text-[11px] font-semibold cursor-pointer"
                                          >
                                            📄 Удост.
                                          </button>
                                        </>
                                      ) : isAccountingOrAdmin && ['APPROVED_BY_DIRECTOR', 'DOCS_READY'].includes(t.status) ? (
                                        <button
                                          type="button"
                                          onClick={() => openInWorkModalForParticipant(t, pt, pIdx)}
                                          className="px-2 py-1 rounded bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-[11px] font-semibold cursor-pointer"
                                        >
                                          ⚙️ Принять в работу
                                        </button>
                                      ) : (
                                        <span className="text-[11px] text-slate-500 dark:text-slate-400">Ожидает оформления</span>
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    }

                    return rawParts.map((pt: any, pIdx: number) => {
                      const isPartReady =
                        pt.status === 'DOCS_READY' ||
                        (rawParts.length === 1 && isLegacyTripDocsReady && Boolean(pt.orderNumber || t.orderNumber));
                      const partTripData = {
                        ...t,
                        employee: pt.employee || t.employee,
                        orderNumber: pt.orderNumber || t.orderNumber,
                        certificateNumber: pt.certificateNumber || t.certificateNumber,
                      };
                      const empLabel = rawParts.length > 1 && pt.employee?.name ? ` (${pt.employee.name.split(' ')[0]})` : '';
                      if (isPartReady) {
                        return (
                          <React.Fragment key={pt.id || `doc-part-${pIdx}`}>
                            <button
                              type="button"
                              onClick={() => generateTripPDF(partTripData)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-50 hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                            >
                              📄 Приказ{empLabel}
                            </button>
                            <button
                              type="button"
                              onClick={() => generateTripCertificatePDF(partTripData)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-50 hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                            >
                              📄 Удостоверение{empLabel}
                            </button>
                          </React.Fragment>
                        );
                      }
                      if (isAccountingOrAdmin && ['APPROVED_BY_DIRECTOR', 'DOCS_READY'].includes(t.status)) {
                        return (
                          <button
                            key={pt.id || `doc-work-${pIdx}`}
                            type="button"
                            onClick={() => openInWorkModalForParticipant(t, pt, pIdx)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-semibold cursor-pointer"
                          >
                            ⚙️ Принять в работу{empLabel}
                          </button>
                        );
                      }
                      return null;
                    });
                  })()}
                </div>
                  );
                })()}

                {/* УРОВЕНЬ 3: Нижняя панель действий без перегруза */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-slate-100 dark:border-slate-800">
                  <div className="flex flex-wrap items-center gap-2">
                    {t.status === 'PENDING_DEPARTMENT_HEAD' && canApproveTripDepartment(currentUser, t.department) && (
                      <>
                        {(() => {
                          const isDirectorUser = canFinancialApprove(currentUser);
                          const targetStatus = isDirectorUser ? 'APPROVED_BY_DIRECTOR' : 'PENDING_APPROVAL';
                          const k = isDirectorUser ? `trip_${t.id}_APPROVED_BY_DIRECTOR` : `trip_${t.id}_DEPT_APPROVE`;
                          const isL = loadingKey === k;
                          return (
                            <button
                              disabled={isL}
                              onClick={() => updateTripStatus(t.id, targetStatus, k)}
                              className={
                                isDirectorUser
                                  ? 'inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 dark:bg-white dark:text-slate-900 text-white text-xs font-semibold cursor-pointer disabled:opacity-60'
                                  : 'inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer disabled:opacity-60'
                              }
                            >
                              {isL ? (
                                <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span>
                              ) : isDirectorUser ? (
                                '✅ Согласовать и утвердить'
                              ) : (
                                `✅ Согласовать (${deptLabel})`
                              )}
                            </button>
                          );
                        })()}
                        <button
                          disabled={loadingKey === `trip_${t.id}_REJECTED`}
                          onClick={() => updateTripStatus(t.id, 'REJECTED', `trip_${t.id}_REJECTED`)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-rose-600 border border-slate-200 dark:border-slate-700 hover:bg-rose-50 text-xs font-semibold cursor-pointer"
                        >
                          {loadingKey === `trip_${t.id}_REJECTED` ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : '❌ Отклонить'}
                        </button>
                      </>
                    )}

                    {(t.status === 'PENDING_APPROVAL' || t.status === 'PENDING' || t.status === 'PENDING_BUDGET') && canFinancialApprove(currentUser) && (
                      <>
                        {(() => {
                          const k = `trip_${t.id}_APPROVED_BY_DIRECTOR`;
                          const isL = loadingKey === k;
                          const isC = confirmedKey === k;
                          return (
                            <button
                              disabled={isL}
                              onClick={() => updateTripStatus(t.id, 'APPROVED_BY_DIRECTOR', k)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                            >
                              {isL ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : isC ? '✅ Подтверждено' : '✅ Одобрить'}
                            </button>
                          );
                        })()}
                        <button
                          disabled={loadingKey === `trip_${t.id}_REJECTED`}
                          onClick={() => updateTripStatus(t.id, 'REJECTED', `trip_${t.id}_REJECTED`)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-rose-600 border border-slate-200 dark:border-slate-700 hover:bg-rose-50 text-xs font-semibold cursor-pointer"
                        >
                          {loadingKey === `trip_${t.id}_REJECTED` ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : '✕ Отклонить'}
                        </button>
                      </>
                    )}

                    {/* Этап 2: Принятие бухгалтерией (К оплате) */}
                    {t.status === 'APPROVED_BY_DIRECTOR' && isAccountingOrAdmin && (() => {
                      const kIntake = `trip_${t.id}_DOCS_READY`;
                      const isLIntake = loadingKey === kIntake;
                      const parts = Array.isArray(t.participants) ? t.participants : [];
                      const allPartsReady = parts.length === 0 || parts.every((pt: any) => pt.status === 'DOCS_READY');
                      const kPay = `trip_${t.id}_PAID`;
                      const isLPay = loadingKey === kPay;
                      return (
                        <>
                          <button
                            type="button"
                            disabled={isLIntake}
                            onClick={() => updateTripStatus(t.id, 'DOCS_READY', kIntake)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 hover:bg-slate-50 text-xs font-semibold cursor-pointer disabled:opacity-60"
                          >
                            {isLIntake ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : '📥 Принять бухгалтерией (К оплате)'}
                          </button>
                          {allPartsReady && isChiefAccountantOrAdmin && (
                            <button
                              type="button"
                              disabled={isLPay}
                              onClick={() => updateTripStatus(t.id, 'PAID', kPay)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                            >
                              {isLPay ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : '💳 Подтвердить оплату'}
                            </button>
                          )}
                        </>
                      );
                    })()}

                    {(t.status === 'DOCS_READY' || t.status === 'APPROVED_FOR_PAYMENT' || t.status === 'APPROVED') && isChiefAccountantOrAdmin && (() => {
                      const k = `trip_${t.id}_PAID`;
                      const isL = loadingKey === k;
                      const isC = confirmedKey === k;
                      return (
                        <button
                          disabled={isL}
                          onClick={() => updateTripStatus(t.id, 'PAID', k)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                        >
                          {isL ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : isC ? '✅ Подтверждено' : '💳 Подтвердить оплату'}
                        </button>
                      );
                    })()}

                    {t.status === 'PAID' && isAccountingOrAdmin && (
                      <button
                        type="button"
                        onClick={() => {
                          setAdvanceReportTrip(t);
                          setAdvSubCert(Boolean(t.submittedCertificate));
                          setAdvSubTickets(Boolean(t.submittedTickets));
                          setAdvSubAccom(Boolean(t.submittedAccommodation));
                          setAdvFileUrl(t.advanceReportFileUrl || '');
                        }}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
                      >
                        📁 Документы сданы (Закрыть авансовый отчёт)
                      </button>
                    )}

                    {['APPROVED_BY_DIRECTOR', 'DOCS_READY', 'APPROVED_FOR_PAYMENT', 'APPROVED', 'PAID'].includes(t.status) &&
                      (isAccountingOrAdmin ||
                        currentUser?.role === 'MANAGER' ||
                        isCurrentUserTripParticipant(t)) && (
                      <button
                        type="button"
                        onClick={() => openTrancheModal(t)}
                        className="inline-flex items-center gap-1 min-h-[38px] px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-semibold cursor-pointer"
                      >
                        ➕ Запросить доплату
                      </button>
                    )}

                    {!['DOCS_SUBMITTED', 'COMPLETED', 'REJECTED'].includes(t.status) &&
                      (isAccountingOrAdmin || canFinancialApprove(currentUser)) && (
                      <button
                        type="button"
                        onClick={() => openMergeTripsModal(t)}
                        className="inline-flex items-center gap-1 min-h-[38px] px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-semibold cursor-pointer"
                        title="Объединить эту командировку с другими в одну группу"
                      >
                        🔗 Объединить в группу
                      </button>
                    )}

                    {(() => {
                      const commentsCount = Array.isArray(t.comments) ? t.comments.length : 0;
                      return (
                        <button
                          type="button"
                          onClick={() => {
                            setCommentsModalTrip(t);
                            setNewCommentText('');
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                        >
                          💬 Комментарии{commentsCount > 0 ? ` (${commentsCount})` : ''}
                        </button>
                      );
                    })()}

                    {(isAccountingOrAdmin ||
                      (currentUser?.id &&
                        currentUser.id === t.employeeId &&
                        !['PAID', 'DOCS_SUBMITTED', 'COMPLETED'].includes(t.status)) ||
                      (currentUser?.role === 'MANAGER' &&
                        (canApproveTripDepartment(currentUser, t.department) || currentUser?.id === t.employeeId) &&
                        !['PAID', 'DOCS_SUBMITTED', 'COMPLETED'].includes(t.status))) && (
                      <button
                        onClick={() => {
                          const rawParts =
                            Array.isArray(t.participants) && t.participants.length > 0
                              ? t.participants
                              : [{ employeeId: t.employeeId, employee: t.employee, dailyAllowanceTotal: 0, transportCost: 0, accommodationCost: 0, totalBudget: 0 }];
                          const pCount = Math.max(1, rawParts.length);
                          const hasStoredBreakdown = rawParts.some(
                            (pt: any) =>
                              (Number(pt.dailyAllowanceTotal) || 0) > 0 ||
                              (Number(pt.transportCost) || 0) > 0 ||
                              (Number(pt.accommodationCost) || 0) > 0
                          );
                          const baseDaily = fin.baseDaily;
                          const baseTrans = fin.baseTransport;
                          const baseAccom = fin.baseAccommodation;
                          const evenD = Math.round((baseDaily / pCount) * 100) / 100;
                          const evenT = Math.round((baseTrans / pCount) * 100) / 100;
                          const evenA = Math.round((baseAccom / pCount) * 100) / 100;

                          const initBreakdown = rawParts.map((pt: any, idx: number) => {
                            const d = hasStoredBreakdown
                              ? Number(pt.dailyAllowanceTotal) || 0
                              : idx === pCount - 1
                                ? Math.max(0, Math.round((baseDaily - evenD * (pCount - 1)) * 100) / 100)
                                : evenD;
                            const tr = hasStoredBreakdown
                              ? Number(pt.transportCost) || 0
                              : idx === pCount - 1
                                ? Math.max(0, Math.round((baseTrans - evenT * (pCount - 1)) * 100) / 100)
                                : evenT;
                            const ac = hasStoredBreakdown
                              ? Number(pt.accommodationCost) || 0
                              : idx === pCount - 1
                                ? Math.max(0, Math.round((baseAccom - evenA * (pCount - 1)) * 100) / 100)
                                : evenA;
                            return {
                              employeeId: pt.employeeId,
                              name: pt.employee?.name || users.find((u: any) => u.id === pt.employeeId)?.name || `ID ${pt.employeeId}`,
                              dailyAllowanceTotal: d,
                              transportCost: tr,
                              accommodationCost: ac,
                            };
                          });

                          setEditingTrip({
                            ...t,
                            employeeIds: rawParts.map((pt: any) => pt.employeeId),
                            participantsBreakdown: initBreakdown,
                            allowanceMode: t.allowanceMode || 'FULL',
                            ticketAmount: t.ticketAmount ?? 0,
                            requireAccommodation: Boolean(t.requireAccommodation),
                            orderNumber: t.orderNumber || '',
                            certificateNumber: t.certificateNumber || '',
                            dailyAllowanceTotal: fin.baseDaily,
                            transportCost: fin.baseTransport,
                            accommodationCost: fin.baseAccommodation,
                            manualOverrideBudget: fin.baseTotal,
                          });
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                        title="Редактировать данные командировки"
                      >
                        ✏️ {isAccountingOrAdmin && ['APPROVED_BY_DIRECTOR', 'DOCS_READY', 'PAID'].includes(t.status) ? 'Редактировать документы / данные' : 'Редактировать'}
                      </button>
                    )}
                    {(currentUser?.role === 'ADMIN' ||
                      isChiefAccountantOrAdmin ||
                      (currentUser?.role === 'MANAGER' &&
                        (canApproveTripDepartment(currentUser, t.department) || currentUser?.id === t.employeeId) &&
                        !['PAID', 'DOCS_SUBMITTED', 'COMPLETED'].includes(t.status)) ||
                      (currentUser?.id &&
                        currentUser.id === t.employeeId &&
                        !['PAID', 'DOCS_SUBMITTED', 'COMPLETED'].includes(t.status))) && (
                      <button
                        onClick={() => handleDeleteTrip(t.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-800 text-rose-600 border border-rose-200 dark:border-rose-800 hover:bg-rose-50 text-xs font-semibold cursor-pointer"
                        title="Отменить и удалить заявку"
                      >
                        🗑️ Удалить
                      </button>
                    )}
                  </div>
                </div>

                {/* Доплаты к командировке */}
                {['APPROVED_BY_DIRECTOR', 'DOCS_READY', 'APPROVED_FOR_PAYMENT', 'APPROVED', 'PAID', 'DOCS_SUBMITTED', 'COMPLETED'].includes(t.status) &&
                  Array.isArray(t.weeklyTranches) &&
                  t.weeklyTranches.length > 0 && (
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex flex-col gap-2">
                    <div className="text-xs font-bold text-slate-900 dark:text-white">
                      💵 Доплаты к командировке ({t.weeklyTranches.length}):
                    </div>
                    {t.weeklyTranches.map((tr: any) => {
                      const canSeeTrancheSum = isAccountingOrAdmin || currentUser?.role === 'MANAGER' || tr.requesterId === currentUser?.id;
                      const isTrancheAuthor = tr.requesterId === currentUser?.id || t.employeeId === currentUser?.id;
                      const canEditOrDelTranche =
                        ['ADMIN', 'DIRECTOR'].includes(currentUser?.role || '') ||
                        isChiefAccountantOrAdmin ||
                        (isTrancheAuthor && tr.status !== 'PAID');
                      const ticketMatch = String(tr.comment || '').match(/^Билет:\s*(\S+)/im);
                      const accomMatch = String(tr.comment || '').match(/^Счёт проживания:\s*(\S+)/im);
                      const trTicketUrl = ticketMatch?.[1] || '';
                      const trAccomUrl = accomMatch?.[1] || '';
                      const cleanTrComment = String(tr.comment || '')
                        .split('\n')
                        .filter((line) => !/^Билет:\s*\S+$/i.test(line.trim()) && !/^Счёт проживания:\s*\S+$/i.test(line.trim()))
                        .join('\n')
                        .trim();
                      return (
                        <div key={tr.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs">
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-900 dark:text-white">
                              Доплата #{tr.id}
                              {tr.targetSummary ? ` (${tr.targetSummary})` : ''}: {tr.weekLabel}
                              {tr.daysCount > 0 ? ` (${tr.daysCount} дн.)` : ''}
                              {canSeeTrancheSum && (
                                <span className="ml-1.5 font-extrabold tabular-nums">— {formatMoney(tr.totalAmount || 0)}</span>
                              )}
                            </div>
                            {canSeeTrancheSum && (
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                                суточные: {formatMoney(tr.dailyAllowance || 0)}
                                {tr.accommodationCost > 0 ? ` · жильё: ${formatMoney(tr.accommodationCost)}` : ''}
                                {tr.otherExpenses > 0 ? ` · билет/проезд: ${formatMoney(tr.otherExpenses)}` : ''}
                              </div>
                            )}
                            {cleanTrComment && (
                              <div className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5 whitespace-pre-wrap">{cleanTrComment}</div>
                            )}
                            {tr.approvedByName && tr.directorApprovedAt && (
                              <div className="text-[11px] text-slate-700 dark:text-slate-300 font-medium mt-0.5">
                                ✅ Утверждено: {formatDirectorSignature(tr.approvedByName)} ({formatShortDateTime(tr.directorApprovedAt)})
                              </div>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-700 whitespace-nowrap">
                              {tr.status === 'PAID'
                                ? 'Оплачено'
                                : tr.status === 'APPROVED_BY_DIRECTOR'
                                  ? 'На оплате у Бухгалтерии'
                                  : tr.status === 'REJECTED'
                                    ? 'Отклонено'
                                    : 'Ждёт директора'}
                            </span>
                            {tr.status === 'PENDING_DIRECTOR' && canFinancialApprove(currentUser) && (
                              <>
                                <button
                                  type="button"
                                  disabled={loadingKey === `tranche_${tr.id}_APPROVE`}
                                  onClick={() => handleTrancheAction(tr.id, 'APPROVE', tr.totalAmount)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-[11px] font-semibold cursor-pointer"
                                >
                                  {loadingKey === `tranche_${tr.id}_APPROVE` ? <span className="inline-flex items-center gap-1"><InlineClockSpinner /> Подождите...</span> : '✅ Одобрить'}
                                </button>
                                <button
                                  type="button"
                                  disabled={loadingKey === `tranche_${tr.id}_REJECT`}
                                  onClick={() => handleTrancheAction(tr.id, 'REJECT', tr.totalAmount)}
                                  className="inline-flex items-center justify-center px-2 py-1 rounded-lg bg-white dark:bg-slate-800 text-rose-600 border border-slate-300 dark:border-slate-600 hover:bg-rose-50 text-[11px] font-semibold cursor-pointer"
                                  title="Отклонить"
                                >
                                  {loadingKey === `tranche_${tr.id}_REJECT` ? <InlineClockSpinner /> : '✕'}
                                </button>
                              </>
                            )}
                            {tr.status === 'APPROVED_BY_DIRECTOR' && isChiefAccountantOrAdmin && (
                              <button
                                type="button"
                                disabled={loadingKey === `tranche_${tr.id}_PAY`}
                                onClick={() => handleTrancheAction(tr.id, 'PAY', tr.totalAmount)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-[11px] font-semibold cursor-pointer disabled:opacity-60"
                              >
                                {loadingKey === `tranche_${tr.id}_PAY` ? <span className="inline-flex items-center gap-1"><InlineClockSpinner /> Подождите...</span> : '💳 Подтвердить оплату'}
                              </button>
                            )}
                            {(() => {
                              const trSubtitle = `Доплата #${tr.id} · Командировка #${t.id} (${t.destination})${tr.targetSummary ? ` · ${tr.targetSummary}` : ''} · ${formatMoney(tr.totalAmount || 0)}`;
                              const trDirAction =
                                canFinancialApprove(currentUser) && tr.status === 'PENDING_DIRECTOR'
                                  ? {
                                      approveLabel: '✅ Одобрить',
                                      rejectLabel: '❌ Отклонить',
                                      onApprove: () => handleTrancheAction(tr.id, 'APPROVE', Number(tr.totalAmount) || 0, { skipConfirm: true }),
                                      onReject: () => handleTrancheAction(tr.id, 'REJECT', Number(tr.totalAmount) || 0),
                                    }
                                  : null;
                              return (
                                <>
                                  {trTicketUrl && (
                                    <button
                                      type="button"
                                      onClick={() => setPreviewFile({
                                        url: formatTelegramOrFileUrl(trTicketUrl),
                                        downloadUrl: formatTelegramOrFileUrl(trTicketUrl),
                                        title: `🎫 Билет к доплате #${tr.id}`,
                                        subtitle: trSubtitle,
                                        directorAction: trDirAction,
                                      })}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 hover:bg-slate-200 text-[11px] font-semibold cursor-pointer"
                                    >
                                      🎫 Билет
                                    </button>
                                  )}
                                  {trAccomUrl && (
                                    <button
                                      type="button"
                                      onClick={() => setPreviewFile({
                                        url: formatTelegramOrFileUrl(trAccomUrl),
                                        downloadUrl: formatTelegramOrFileUrl(trAccomUrl),
                                        title: `🏠 Счёт проживания к доплате #${tr.id}`,
                                        subtitle: trSubtitle,
                                        directorAction: trDirAction,
                                      })}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 hover:bg-slate-200 text-[11px] font-semibold cursor-pointer"
                                    >
                                      🏠 Счёт
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      if (tr.pdfUrl) {
                                        setPreviewFile({
                                          url: tr.pdfUrl,
                                          downloadUrl: tr.pdfUrl,
                                          title: `📄 Доплата #${tr.id} (${tr.weekLabel})`,
                                          subtitle: trSubtitle,
                                          directorAction: trDirAction,
                                        });
                                        return;
                                      }
                                      try {
                                        const res = await fetch(`/api/trips/tranche?pdfId=${tr.id}`, { headers: getAuthHeaders() });
                                        const d = await res.json().catch(() => ({}));
                                        if (d.pdfUrl) {
                                          setPreviewFile({
                                            url: d.pdfUrl,
                                            downloadUrl: d.pdfUrl,
                                            title: `📄 Доплата #${tr.id} (${tr.weekLabel})`,
                                            subtitle: trSubtitle,
                                            directorAction: trDirAction,
                                          });
                                          fetchData(true);
                                        } else {
                                          showToast('Не удалось сформировать PDF доплаты', 'error');
                                        }
                                      } catch {
                                        showToast('Ошибка при открытии PDF доплаты', 'error');
                                      }
                                    }}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-50 hover:bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700 text-[11px] font-semibold cursor-pointer"
                                  >
                                    📄 PDF
                                  </button>
                                </>
                              );
                            })()}
                            {canEditOrDelTranche && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => openTrancheModal(t, tr)}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 hover:bg-slate-100 text-[11px] font-semibold cursor-pointer"
                                  title="Редактировать доплату"
                                >
                                  ✏️
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteTranche(tr.id)}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white dark:bg-slate-800 text-rose-600 border border-rose-200 dark:border-rose-800 hover:bg-rose-50 text-[11px] font-semibold cursor-pointer"
                                  title="Удалить доплату"
                                >
                                  🗑️
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Заявки на проживание по факту */}
                {Array.isArray(t.accommodationRequests) && t.accommodationRequests.length > 0 && (
                  <div style={{ marginTop: '8px', padding: '10px 12px', borderRadius: '8px', background: 'rgba(245, 158, 11, 0.06)', border: '1px solid rgba(245, 158, 11, 0.22)', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#fbbf24' }}>
                      🏠 Проживание по факту ({t.accommodationRequests.length}):
                    </div>
                    {t.accommodationRequests.map((ar: any) => {
                      const canSeeAccomSum = isAccountingOrAdmin || ar.employeeId === currentUser?.id;
                      const isAdvance = ar.paymentMode !== 'REIMBURSEMENT';
                      const canUploadClosing =
                        ar.status === 'AWAITING_RECEIPT' &&
                        (isAccountingOrAdmin ||
                          ar.employeeId === currentUser?.id ||
                          t.employeeId === currentUser?.id ||
                          (Array.isArray(t.participants) && t.participants.some((pt: any) => pt.employeeId === currentUser?.id)));
                      return (
                        <div key={ar.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', fontSize: '0.78rem', padding: '8px 10px', borderRadius: '8px', background: 'var(--bg-input)', border: '1px solid var(--border-color)' }}>
                          <div>
                            <span className="inline-block text-[11px] px-2 py-0.5 rounded-full mr-1.5 bg-slate-200/70 dark:bg-slate-700 text-slate-800 dark:text-slate-100 font-semibold">
                              {isAdvance ? '💸 Аванс' : '🧾 Возмещение'}
                            </span>
                            <strong style={{ color: 'var(--text-primary)' }}>{ar.employee?.name || 'Сотрудник'}</strong>
                            {canSeeAccomSum && <> — <strong className="tabular-nums">{formatMoney(ar.amount || 0)}</strong></>}
                            {ar.days ? ` (${ar.days} сут.)` : ''}
                            {ar.comment ? ` • ${ar.comment}` : ''}
                            {ar.receiptFileUrl && (
                              <button
                                type="button"
                                onClick={() =>
                                  setPreviewFile({
                                    url: formatTelegramOrFileUrl(ar.receiptFileUrl),
                                    title: `🧾 Чек / документ проживания #${ar.id}`,
                                    subtitle: `Проживание #${ar.id} · Командировка #${t.id} (${t.destination}) · ${ar.employee?.name || 'Сотрудник'} · ${formatMoney(ar.amount || 0)}`,
                                    directorAction:
                                      canFinancialApprove(currentUser) && ar.status === 'PENDING_DIRECTOR'
                                        ? {
                                            approveLabel: '✅ Одобрить',
                                            rejectLabel: '❌ Отклонить',
                                            onApprove: () => handleAccommodationAction(ar.id, 'APPROVE', Number(ar.amount) || 0, { skipConfirm: true }),
                                            onReject: () => handleAccommodationAction(ar.id, 'REJECT', Number(ar.amount) || 0),
                                          }
                                        : null,
                                  })
                                }
                                className="inline-flex items-center gap-1 ml-2 px-2 py-0.5 rounded-lg bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 text-[11px] font-semibold cursor-pointer"
                              >
                                🧾 Чек
                              </button>
                            )}
                            {ar.closingReceiptUrl && ar.closingReceiptUrl !== ar.receiptFileUrl && (
                              <button
                                type="button"
                                onClick={() => setPreviewFile({ url: formatTelegramOrFileUrl(ar.closingReceiptUrl), title: `🧾 Закрывающий чек/АВР #${ar.id}` })}
                                className="inline-flex items-center gap-1 ml-1.5 px-2 py-0.5 rounded-lg bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 text-[11px] font-semibold cursor-pointer"
                              >
                                📎 Закр. чек/АВР
                              </button>
                            )}
                            {ar.approvedByName && ar.directorApprovedAt && (
                              <div style={{ fontSize: '0.7rem', color: '#059669', fontWeight: 600, marginTop: '2px' }}>
                                ✅ Утверждено: {formatDirectorSignature(ar.approvedByName)} ({formatShortDateTime(ar.directorApprovedAt)})
                              </div>
                            )}
                          </div>
                          <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 whitespace-nowrap">
                              <span
                                className="w-1.5 h-1.5 rounded-full shrink-0"
                                style={{
                                  background:
                                    ar.status === 'PAID'
                                      ? '#10b981'
                                      : ar.status === 'AWAITING_RECEIPT'
                                        ? '#3b82f6'
                                        : ar.status === 'APPROVED_BY_DIRECTOR'
                                          ? '#10b981'
                                          : ar.status === 'REJECTED'
                                            ? '#ef4444'
                                            : '#f59e0b',
                                }}
                              />
                              {ar.status === 'PAID'
                                ? (isAdvance ? 'Закрыто (чек/АВР сдан)' : 'Возмещено и закрыто')
                                : ar.status === 'AWAITING_RECEIPT'
                                  ? 'Деньги выданы (ждём чек/АВР)'
                                  : ar.status === 'APPROVED_BY_DIRECTOR'
                                    ? 'Одобрено директором'
                                    : ar.status === 'REJECTED'
                                      ? 'Отклонено'
                                      : 'Ждёт директора'}
                            </span>
                            {canUploadClosing && (
                              <label
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold"
                                style={{ cursor: uploadingClosingAccomId === ar.id ? 'wait' : 'pointer' }}
                              >
                                {uploadingClosingAccomId === ar.id ? '🤖 Проверка чека...' : '📎 Загрузить чек или АВР'}
                                <input
                                  type="file"
                                  accept=".pdf,image/*"
                                  style={{ display: 'none' }}
                                  disabled={uploadingClosingAccomId === ar.id}
                                  onChange={(e) => {
                                    const f = e.target.files?.[0];
                                    if (f) handleUploadClosingReceipt(ar.id, f);
                                    e.target.value = '';
                                  }}
                                />
                              </label>
                            )}
                            {ar.status === 'PENDING_DIRECTOR' && canFinancialApprove(currentUser) && (
                              <>
                                <button
                                  type="button"
                                  disabled={loadingKey === `accom_${ar.id}_APPROVE`}
                                  onClick={() => handleAccommodationAction(ar.id, 'APPROVE', ar.amount)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold cursor-pointer"
                                >
                                  {loadingKey === `accom_${ar.id}_APPROVE` ? <span className="inline-flex items-center gap-1"><InlineClockSpinner /> Подождите...</span> : '✅ Одобрить проживание'}
                                </button>
                                <button
                                  type="button"
                                  disabled={loadingKey === `accom_${ar.id}_REJECT`}
                                  onClick={() => handleAccommodationAction(ar.id, 'REJECT', ar.amount)}
                                  className="inline-flex items-center justify-center px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-rose-600 border border-slate-200 dark:border-slate-700 hover:bg-rose-50 text-[11px] font-semibold cursor-pointer"
                                  title="Отклонить"
                                >
                                  {loadingKey === `accom_${ar.id}_REJECT` ? <InlineClockSpinner /> : '✕'}
                                </button>
                              </>
                            )}
                            {ar.status === 'APPROVED_BY_DIRECTOR' && isChiefAccountantOrAdmin && (
                              <button
                                type="button"
                                disabled={loadingKey === `accom_${ar.id}_PAY`}
                                onClick={() => handleAccommodationAction(ar.id, 'PAY', ar.amount)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold cursor-pointer disabled:opacity-60"
                              >
                                {loadingKey === `accom_${ar.id}_PAY` ? (
                                  <span className="inline-flex items-center gap-1"><InlineClockSpinner /> Подождите...</span>
                                ) : ar.paymentMode !== 'REIMBURSEMENT' ? (
                                  '💳 Подтвердить оплату (Аванс)'
                                ) : (
                                  '💳 Возместить и закрыть'
                                )}
                              </button>
                            )}
                            {(['ADMIN', 'DIRECTOR'].includes(currentUser?.role || '') ||
                              ((ar.employeeId === currentUser?.id || t.employeeId === currentUser?.id) &&
                                ar.status !== 'PAID')) && (
                              <button
                                type="button"
                                onClick={() => handleDeleteAccommodation(ar.id)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 text-rose-600 border border-rose-200 dark:border-rose-800 hover:bg-rose-50 text-[11px] font-semibold cursor-pointer"
                                title="Удалить заявку на проживание"
                              >
                                🗑️ Удалить
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
          {trips.length === 0 && (
            <div style={{ padding: '20px', textAlign: 'center', color: 'var(--text-muted)' }}>
              Командировок нет.
            </div>
          )}
        </div>
        <GmailPaginationBar
          page={page}
          limit={limit}
          totalCount={totalCount}
          totalPages={totalPages}
          onLimitChange={(nextLim) => {
            setLimit(nextLim);
            setPage(1);
            if (typeof window !== 'undefined') localStorage.setItem('ae_trips_limit', String(nextLim));
          }}
          onPageChange={(nextPage) => setPage(nextPage)}
          showFilters={false}
        />
      </div>

      {/* Модальное окно настройки ставок суточных (ТОЛЬКО ADMIN / Бухгалтерия) */}
      {showRatesModal && isAccountingOrAdmin && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.8)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000, padding: '16px' }}>
          <div className="form-card" style={{ width: '520px', maxWidth: '100%', maxHeight: '90vh', overflowY: 'auto', background: '#151b26' }}>
            <h3 style={{ marginTop: 0, marginBottom: '15px' }}>⚙️ Нормы суточных компании</h3>
            <form onSubmit={handleSaveRates} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div style={{ padding: '12px', borderRadius: '8px', background: 'rgba(59, 130, 246, 0.08)', border: '1px solid rgba(59, 130, 246, 0.25)' }}>
                <label style={{ display: 'block', fontSize: '0.82rem', color: '#93c5fd', fontWeight: 700, marginBottom: '6px' }}>
                  Уровень 1 (3 МРП, ₸ / сутки)
                </label>
                <input className="form-input" type="number" min="1" value={editTier3MrpRate} onChange={(e) => setEditTier3MrpRate(e.target.value)} required />
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '8px' }}>
                  {editTier3Employees.map((emp) => (
                    <span key={emp} style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '0.75rem', padding: '3px 8px', borderRadius: '999px', background: 'rgba(59, 130, 246, 0.2)', color: '#e0f2fe', border: '1px solid rgba(59, 130, 246, 0.4)' }}>
                      {emp}
                      <button
                        type="button"
                        onClick={() => setEditTier3Employees((prev) => prev.filter((x) => x !== emp))}
                        style={{ background: 'transparent', border: 'none', color: '#f87171', cursor: 'pointer', padding: 0, fontWeight: 700 }}
                        title="Убрать из уровня 1"
                      >
                        ✕
                      </button>
                    </span>
                  ))}
                </div>
                <div style={{ display: 'flex', gap: '6px', marginTop: '8px' }}>
                  <select className="form-select" value={newTier3Emp} onChange={(e) => setNewTier3Emp(e.target.value)} style={{ flex: 1, fontSize: '0.78rem', padding: '4px 8px' }}>
                    <option value="">-- Выбрать сотрудника для уровня 1 --</option>
                    {users.filter((u: any) => !editTier3Employees.includes(u.name)).map((u: any) => (
                      <option key={u.id} value={u.name}>{u.name}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="inline-btn"
                    style={{ background: '#3b82f6', color: '#fff', fontSize: '0.76rem', padding: '4px 10px' }}
                    onClick={() => {
                      if (!newTier3Emp) return;
                      setEditTier3Employees((prev) => (prev.includes(newTier3Emp) ? prev : [...prev, newTier3Emp]));
                      setNewTier3Emp('');
                    }}
                  >
                    + Добавить
                  </button>
                </div>
              </div>

              <div style={{ padding: '12px', borderRadius: '8px', background: 'rgba(168, 85, 247, 0.08)', border: '1px solid rgba(168, 85, 247, 0.25)' }}>
                <label style={{ display: 'block', fontSize: '0.82rem', color: '#d8b4fe', fontWeight: 700, marginBottom: '6px' }}>
                  Уровень 2 (Спец. ставка, ₸ / сутки)
                </label>
                <input className="form-input" type="number" min="1" value={editTierSeniorRate} onChange={(e) => setEditTierSeniorRate(e.target.value)} required />
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '8px' }}>
                  {editTierSeniorEmployees.map((emp) => (
                    <span key={emp} style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '0.75rem', padding: '3px 8px', borderRadius: '999px', background: 'rgba(168, 85, 247, 0.2)', color: '#f3e8ff', border: '1px solid rgba(168, 85, 247, 0.4)' }}>
                      {emp}
                      <button
                        type="button"
                        onClick={() => setEditTierSeniorEmployees((prev) => prev.filter((x) => x !== emp))}
                        style={{ background: 'transparent', border: 'none', color: '#f87171', cursor: 'pointer', padding: 0, fontWeight: 700 }}
                        title="Убрать из уровня 2"
                      >
                        ✕
                      </button>
                    </span>
                  ))}
                </div>
                <div style={{ display: 'flex', gap: '6px', marginTop: '8px' }}>
                  <select className="form-select" value={newTierSeniorEmp} onChange={(e) => setNewTierSeniorEmp(e.target.value)} style={{ flex: 1, fontSize: '0.78rem', padding: '4px 8px' }}>
                    <option value="">-- Выбрать сотрудника для уровня 2 --</option>
                    {users.filter((u: any) => !editTierSeniorEmployees.includes(u.name)).map((u: any) => (
                      <option key={u.id} value={u.name}>{u.name}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="inline-btn"
                    style={{ background: '#8b5cf6', color: '#fff', fontSize: '0.76rem', padding: '4px 10px' }}
                    onClick={() => {
                      if (!newTierSeniorEmp) return;
                      setEditTierSeniorEmployees((prev) => (prev.includes(newTierSeniorEmp) ? prev : [...prev, newTierSeniorEmp]));
                      setNewTierSeniorEmp('');
                    }}
                  >
                    + Добавить
                  </button>
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '5px' }}>
                  Уровень 3 — Остальные сотрудники (₸ / сутки)
                </label>
                <input className="form-input" type="number" min="1" value={editStandardRate} onChange={(e) => setEditStandardRate(e.target.value)} required />
              </div>
              <div style={{ display: 'flex', gap: '10px', marginTop: '8px' }}>
                <button
                  type="button"
                  onClick={() => setShowRatesModal(false)}
                  className="px-4 py-2 rounded-xl bg-slate-100 text-slate-900 border border-slate-300 hover:bg-slate-200 dark:bg-slate-800 dark:text-white dark:border-slate-600 dark:hover:bg-slate-700 text-xs font-medium cursor-pointer"
                >
                  Отмена
                </button>
                <button type="submit" className="btn-submit">
                  💾 Сохранить нормы
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Модальное окно редактирования/корректировки командировки */}
      {editingTrip && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.8)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000, padding: '16px' }}>
          <div className="form-card" style={{ width: '500px', maxWidth: '100%', maxHeight: '90vh', overflowY: 'auto', background: '#151b26' }}>
            <h3 style={{ marginTop: 0, marginBottom: '15px' }}>Редактировать командировку #{editingTrip.id}</h3>
            <form onSubmit={handleEditSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ padding: '8px 10px', borderRadius: '8px', background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border-color)' }}>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: 600, marginBottom: '6px' }}>
                  Участники командировки (Выбрано: {(editingTrip.employeeIds || []).length} чел.)
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', maxHeight: '120px', overflowY: 'auto' }}>
                  {users.map((u: any) => {
                    const checked = (editingTrip.employeeIds || []).includes(u.id);
                    return (
                      <label
                        key={u.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '5px',
                          fontSize: '0.76rem',
                          padding: '3px 7px',
                          borderRadius: '6px',
                          cursor: 'pointer',
                          background: checked ? 'rgba(59, 130, 246, 0.2)' : 'rgba(255,255,255,0.04)',
                          border: checked ? '1px solid #3b82f6' : '1px solid rgba(255,255,255,0.08)',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            const prev: number[] = editingTrip.employeeIds || [];
                            const next = e.target.checked ? [...prev, u.id] : prev.filter((id) => id !== u.id);
                            if (next.length > 0) {
                              setEditingTrip({ ...editingTrip, employeeIds: next, employeeId: next[0] });
                            }
                          }}
                        />
                        {u.name}
                      </label>
                    );
                  })}
                </div>
              </div>
              <input className="form-input" value={editingTrip.destination} onChange={(e) => setEditingTrip({ ...editingTrip, destination: e.target.value })} required />
              <input className="form-input" value={editingTrip.purpose} onChange={(e) => setEditingTrip({ ...editingTrip, purpose: e.target.value })} required />

              <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                <DatePicker
                  selected={editingTrip.startDate ? new Date(editingTrip.startDate) : null}
                  onChange={(date: Date | null) => setEditingTrip({ ...editingTrip, startDate: date ? date.toISOString().split('T')[0] : '' })}
                  dateFormat="dd/MM/yyyy"
                  locale={ru}
                  className="form-input"
                  required
                  wrapperClassName="date-picker-wrapper"
                />
                <span style={{ fontSize: '0.8rem', color: '#94a3b8' }}>по</span>
                <DatePicker
                  selected={editingTrip.endDate ? new Date(editingTrip.endDate) : null}
                  onChange={(date: Date | null) => setEditingTrip({ ...editingTrip, endDate: date ? date.toISOString().split('T')[0] : '' })}
                  dateFormat="dd/MM/yyyy"
                  locale={ru}
                  className="form-input"
                  required
                  wrapperClassName="date-picker-wrapper"
                />
              </div>

              {['TRAIN', 'PLANE'].includes(editingTrip.transportType || 'TRAIN') && (
                <div>
                  <label style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Сумма билетов (₸)</label>
                  <input
                    className="form-input"
                    type="number"
                    step="0.01"
                    min="0"
                    value={editingTrip.ticketAmount ?? 0}
                    onChange={(e) => setEditingTrip({ ...editingTrip, ticketAmount: e.target.value })}
                  />
                </div>
              )}

              <select
                className="form-select"
                value={editingTrip.allowanceMode || 'FULL'}
                onChange={(e) => setEditingTrip({ ...editingTrip, allowanceMode: e.target.value })}
              >
                <option value="FULL">Расчет суточных: Весь срок сразу</option>
                <option value="WEEKLY">Расчет суточных: Еженедельно (по 7 дней)</option>
              </select>

              {isAccountingOrAdmin && Array.isArray(editingTrip.participantsBreakdown) && editingTrip.participantsBreakdown.length >= 1 && (
                <div style={{ padding: '8px 10px', borderRadius: '8px', background: 'rgba(56, 189, 248, 0.06)', border: '1px solid rgba(56, 189, 248, 0.25)', overflowX: 'auto' }}>
                  <div style={{ fontSize: '0.76rem', fontWeight: 700, color: '#38bdf8', marginBottom: '6px' }}>
                    📊 Разбивка сумм по участникам (₸)
                  </div>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.75rem' }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.12)', color: 'var(--text-muted)', textAlign: 'left' }}>
                        <th style={{ padding: '4px' }}>Сотрудник</th>
                        <th style={{ padding: '4px' }}>Суточные</th>
                        <th style={{ padding: '4px' }}>Билеты/проезд</th>
                        <th style={{ padding: '4px' }}>Жилье</th>
                        <th style={{ padding: '4px', textAlign: 'right' }}>Итого</th>
                      </tr>
                    </thead>
                    <tbody>
                      {editingTrip.participantsBreakdown.map((row: any, rIdx: number) => {
                        const rTot = (Number(row.dailyAllowanceTotal) || 0) + (Number(row.transportCost) || 0) + (Number(row.accommodationCost) || 0);
                        const updateRowField = (field: string, val: string) => {
                          const nextRows = editingTrip.participantsBreakdown.map((r: any, idx: number) =>
                            idx === rIdx ? { ...r, [field]: val } : r
                          );
                          const sumD = nextRows.reduce((s: number, r: any) => s + (Number(r.dailyAllowanceTotal) || 0), 0);
                          const sumT = nextRows.reduce((s: number, r: any) => s + (Number(r.transportCost) || 0), 0);
                          const sumA = nextRows.reduce((s: number, r: any) => s + (Number(r.accommodationCost) || 0), 0);
                          const sumAll = Math.round((sumD + sumT + sumA) * 100) / 100;
                          setEditingTrip({
                            ...editingTrip,
                            participantsBreakdown: nextRows,
                            dailyAllowanceTotal: sumD,
                            transportCost: sumT,
                            ticketAmount: ['TRAIN', 'PLANE'].includes(editingTrip.transportType || 'TRAIN') ? sumT : editingTrip.ticketAmount,
                            accommodationCost: sumA,
                            manualOverrideBudget: sumAll,
                          });
                        };
                        return (
                          <tr key={row.employeeId} style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                            <td style={{ padding: '4px', fontWeight: 600 }}>{row.name}</td>
                            <td style={{ padding: '3px 4px' }}>
                              <input className="form-input" type="number" min="0" style={{ padding: '3px 5px', fontSize: '0.75rem', width: '78px' }} value={row.dailyAllowanceTotal} onChange={(e) => updateRowField('dailyAllowanceTotal', e.target.value)} />
                            </td>
                            <td style={{ padding: '3px 4px' }}>
                              <input className="form-input" type="number" min="0" style={{ padding: '3px 5px', fontSize: '0.75rem', width: '78px' }} value={row.transportCost} onChange={(e) => updateRowField('transportCost', e.target.value)} />
                            </td>
                            <td style={{ padding: '3px 4px' }}>
                              <input className="form-input" type="number" min="0" style={{ padding: '3px 5px', fontSize: '0.75rem', width: '78px' }} value={row.accommodationCost} onChange={(e) => updateRowField('accommodationCost', e.target.value)} />
                            </td>
                            <td style={{ padding: '4px', textAlign: 'right', fontWeight: 700, color: '#34d399' }}>
                              {formatMoney(rTot)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {isAccountingOrAdmin && (
                <>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <div style={{ flex: 1 }}>
                      <label style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Номер приказа</label>
                      <input
                        className="form-input"
                        placeholder="Напр.: 23-л/с"
                        value={editingTrip.orderNumber ?? ''}
                        onChange={(e) => setEditingTrip({ ...editingTrip, orderNumber: e.target.value })}
                      />
                    </div>
                    <div style={{ flex: 1 }}>
                      <label style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Номер удостоверения</label>
                      <input
                        className="form-input"
                        placeholder="Напр.: 23"
                        value={editingTrip.certificateNumber ?? ''}
                        onChange={(e) => setEditingTrip({ ...editingTrip, certificateNumber: e.target.value })}
                      />
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: '8px' }}>
                    <div style={{ flex: 1 }}>
                      <label style={{ fontSize: '0.75rem', color: '#38bdf8' }}>Суточные (₸)</label>
                      <input
                        className="form-input"
                        type="number"
                        min="0"
                        value={editingTrip.dailyAllowanceTotal ?? 0}
                        onChange={(e) => {
                          const d = e.target.value;
                          const tot = (Number(d) || 0) + (Number(editingTrip.transportCost) || 0) + (Number(editingTrip.accommodationCost) || 0);
                          setEditingTrip({ ...editingTrip, dailyAllowanceTotal: d, manualOverrideBudget: tot });
                        }}
                      />
                    </div>
                    <div style={{ flex: 1 }}>
                      <label style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Проезд (₸)</label>
                      <input
                        className="form-input"
                        type="number"
                        min="0"
                        value={editingTrip.transportCost ?? 0}
                        onChange={(e) => {
                          const v = e.target.value;
                          const tot = (Number(editingTrip.dailyAllowanceTotal) || 0) + (Number(v) || 0) + (Number(editingTrip.accommodationCost) || 0);
                          setEditingTrip({ ...editingTrip, transportCost: v, manualOverrideBudget: tot });
                        }}
                      />
                    </div>
                    <div style={{ flex: 1 }}>
                      <label style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Проживание (₸)</label>
                      <input
                        className="form-input"
                        type="number"
                        min="0"
                        value={editingTrip.accommodationCost ?? 0}
                        onChange={(e) => {
                          const v = e.target.value;
                          const tot = (Number(editingTrip.dailyAllowanceTotal) || 0) + (Number(editingTrip.transportCost) || 0) + (Number(v) || 0);
                          setEditingTrip({ ...editingTrip, accommodationCost: v, manualOverrideBudget: tot });
                        }}
                      />
                    </div>
                  </div>

                  <div>
                    <label style={{ fontSize: '0.75rem', color: '#fbbf24' }}>Итоговая сумма (корректировка Бухгалтерии/Директора, ₸)</label>
                    <input
                      className="form-input"
                      type="number"
                      min="0"
                      value={editingTrip.manualOverrideBudget ?? editingTrip.budget}
                      onChange={(e) => setEditingTrip({ ...editingTrip, manualOverrideBudget: e.target.value })}
                    />
                  </div>
                </>
              )}

              <select className="form-select" value={editingTrip.projectId || ''} onChange={(e) => setEditingTrip({ ...editingTrip, projectId: e.target.value })}>
                <option value="">-- Проект (опционально) --</option>
                {projects.map((p: any) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>

              {currentUser?.role === 'ADMIN' && (
                <div>
                  <label style={{ fontSize: '0.78rem', color: '#fbbf24', display: 'block', marginBottom: '4px', fontWeight: 600 }}>
                    Текущая стадия / Статус заявки (ADMIN)
                  </label>
                  <select
                    className="form-select"
                    value={editingTrip.status || 'PENDING_APPROVAL'}
                    onChange={(e) => setEditingTrip({ ...editingTrip, status: e.target.value })}
                  >
                    <option value="PENDING_DEPARTMENT_HEAD">1. Ожидает рук. направления</option>
                    <option value="PENDING_APPROVAL">1. Ожидает одобрения Директора</option>
                    <option value="APPROVED_BY_DIRECTOR">2. Одобрено Директором / В бухгалтерии</option>
                    <option value="DOCS_READY">3. Документы готовы (на оплату)</option>
                    <option value="PAID">4. Оплачено</option>
                    <option value="DOCS_SUBMITTED">5. Документы сданы (Закрыто)</option>
                    <option value="REJECTED">❌ Отклонено</option>
                  </select>
                </div>
              )}

              <div style={{ display: 'flex', gap: '10px', marginTop: '10px' }}>
                <button
                  type="button"
                  onClick={() => setEditingTrip(null)}
                  className="px-4 py-2 rounded-xl bg-slate-100 text-slate-900 border border-slate-300 hover:bg-slate-200 dark:bg-slate-800 dark:text-white dark:border-slate-600 dark:hover:bg-slate-700 text-xs font-medium cursor-pointer"
                >
                  Отмена
                </button>
                <button type="submit" className="btn-submit">
                  💾 Сохранить и переформировать PDF
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Модальное окно «Принять в работу» (Бухгалтерия: номера документов + бюджет) */}
      {inWorkTrip && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.8)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000 }}>
          <div className="form-card" style={{ width: '460px', background: '#151b26' }}>
            <h3 style={{ marginTop: 0, marginBottom: '6px' }}>⚙️ Принять командировку в работу #{inWorkTrip.id}</h3>
            <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)', marginTop: 0, marginBottom: '14px' }}>
              <strong>{inWorkParticipant?.employee?.name || inWorkTrip.employee?.name}</strong> · {inWorkTrip.destination}
            </p>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const key = `trip_${inWorkTrip.id}_DOCS_READY`;
                if (loadingKey === key) return;
                const empName = inWorkParticipant?.employee?.name || inWorkTrip.employee?.name || 'сотрудника';
                if (!window.confirm(`Подтвердите действие: принять в работу и оформить документы для ${empName} (Командировка #${inWorkTrip.id})?`)) return;
                setLoadingKey(key);
                try {
                  const res = await fetch('/api/trips', {
                    method: 'PATCH',
                    headers: getAuthHeaders(),
                    body: JSON.stringify({
                      id: inWorkTrip.id,
                      participantId: inWorkParticipant?.id || undefined,
                      status: 'DOCS_READY',
                      orderNumber: inWorkOrderNumber.trim(),
                      certificateNumber: inWorkCertificateNumber.trim(),
                      dailyAllowanceTotal: Number(inWorkDailyAllowance) || 0,
                      transportCost: Number(inWorkTransportCost) || 0,
                      accommodationCost: Number(inWorkAccommodationCost) || 0,
                      requireCertificate: true,
                      requireTickets: inWorkRequireTickets,
                      requireAccommodation: inWorkRequireAccommodation,
                      ...(inWorkBudget ? { totalBudget: Number(inWorkBudget) } : {}),
                    }),
                  });
                  if (!res.ok) {
                    const err = await res.json().catch(() => ({}));
                    showToast(err.error || 'Ошибка сохранения', 'error');
                    return;
                  }
                  showToast('✅ Номера присвоены, PDF-документы доступны', 'success');
                  setInWorkTrip(null);
                  fetchData();
                } catch (err) {
                  console.error(err);
                } finally {
                  setLoadingKey(null);
                }
              }}
              style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}
            >
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '4px' }}>
                  Регистрационный номер приказа (необязательно — если пусто, в PDF будет прочерк)
                </label>
                <input
                  className="form-input"
                  placeholder="Оставьте пустым для прочерка № ______________"
                  value={inWorkOrderNumber}
                  onChange={(e) => setInWorkOrderNumber(e.target.value)}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '4px' }}>
                  Номер командировочного удостоверения (необязательно — если пусто, в PDF будет прочерк)
                </label>
                <input
                  className="form-input"
                  placeholder="Оставьте пустым для прочерка № ______________"
                  value={inWorkCertificateNumber}
                  onChange={(e) => setInWorkCertificateNumber(e.target.value)}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: '#38bdf8', marginBottom: '4px' }}>
                  Суточные (авто-расчет, можно скорректировать, ₸)
                </label>
                <input
                  className="form-input"
                  type="number"
                  min="0"
                  value={inWorkDailyAllowance}
                  onChange={(e) => {
                    const nextDaily = e.target.value;
                    setInWorkDailyAllowance(nextDaily);
                    const total = (Number(nextDaily) || 0) + (Number(inWorkTransportCost) || 0) + (Number(inWorkAccommodationCost) || 0);
                    setInWorkBudget(String(total));
                  }}
                />
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Проезд (₸)</label>
                  <input
                    className="form-input"
                    type="number"
                    min="0"
                    value={inWorkTransportCost}
                    onChange={(e) => {
                      const v = e.target.value;
                      setInWorkTransportCost(v);
                      const total = (Number(inWorkDailyAllowance) || 0) + (Number(v) || 0) + (Number(inWorkAccommodationCost) || 0);
                      setInWorkBudget(String(total));
                    }}
                  />
                </div>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Проживание (₸)</label>
                  <input
                    className="form-input"
                    type="number"
                    min="0"
                    value={inWorkAccommodationCost}
                    onChange={(e) => {
                      const v = e.target.value;
                      setInWorkAccommodationCost(v);
                      const total = (Number(inWorkDailyAllowance) || 0) + (Number(inWorkTransportCost) || 0) + (Number(v) || 0);
                      setInWorkBudget(String(total));
                    }}
                  />
                </div>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', color: '#fbbf24', marginBottom: '4px' }}>
                  Итоговая сумма бюджета (₸)
                </label>
                <input className="form-input" type="number" step="0.01" min="0" value={inWorkBudget} onChange={(e) => setInWorkBudget(e.target.value)} />
              </div>
              <div style={{ padding: '10px', borderRadius: '8px', background: 'rgba(14, 165, 233, 0.08)', border: '1px solid rgba(14, 165, 233, 0.25)', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#38bdf8' }}>
                  📋 Что сотрудник должен сдать после поездки:
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.8rem', opacity: 0.85 }}>
                  <input type="checkbox" checked disabled />
                  Командировочное удостоверение (с отметками) — обязательно
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.8rem', cursor: 'pointer' }}>
                  <input type="checkbox" checked={inWorkRequireTickets} onChange={(e) => setInWorkRequireTickets(e.target.checked)} />
                  Билеты на проезд
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.8rem', cursor: 'pointer' }}>
                  <input type="checkbox" checked={inWorkRequireAccommodation} onChange={(e) => setInWorkRequireAccommodation(e.target.checked)} />
                  Документы на проживание
                </label>
              </div>
              <div style={{ display: 'flex', gap: '10px', marginTop: '6px' }}>
                <button type="button" className="px-4 py-2 rounded-xl bg-slate-100 text-slate-900 border border-slate-300 hover:bg-slate-200 dark:bg-slate-800 dark:text-white dark:border-slate-600 dark:hover:bg-slate-700 text-xs font-medium cursor-pointer" onClick={() => setInWorkTrip(null)}>Отмена</button>
                <button type="submit" disabled={loadingKey === `trip_${inWorkTrip.id}_DOCS_READY`} className="btn-submit" style={{ background: '#8b5cf6' }}>
                  {loadingKey === `trip_${inWorkTrip.id}_DOCS_READY` ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : '💾 Сохранить и сформировать документы'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Модальное окно «Авансовый отчет / Проверка закрывающих документов» */}
      {advanceReportTrip && (() => {
        const reqCert = advanceReportTrip.requireCertificate !== false;
        const reqTickets = Boolean(advanceReportTrip.requireTickets);
        const reqAccom = Boolean(advanceReportTrip.requireAccommodation);
        const hasAwaitingReceipt =
          Array.isArray(advanceReportTrip.accommodationRequests) &&
          advanceReportTrip.accommodationRequests.some((ar: any) => ar.status === 'AWAITING_RECEIPT');
        const allChecked =
          (!reqCert || advSubCert) &&
          (!reqTickets || advSubTickets) &&
          (!reqAccom || advSubAccom) &&
          !hasAwaitingReceipt;
        const key = `trip_${advanceReportTrip.id}_DOCS_SUBMITTED`;
        return (
          <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.82)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000 }}>
            <div className="form-card" style={{ width: '460px', maxWidth: '94vw', background: '#151b26' }}>
              <h3 style={{ marginTop: 0, marginBottom: '6px' }}>📄 Авансовый отчет (Командировка #{advanceReportTrip.id})</h3>
              <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)', marginTop: 0, marginBottom: '14px' }}>
                {advanceReportTrip.employee?.name} • {advanceReportTrip.destination}
              </p>
              {hasAwaitingReceipt && (
                <div style={{ marginBottom: '12px', padding: '8px 10px', borderRadius: '6px', background: 'rgba(239, 68, 68, 0.14)', border: '1px solid rgba(239, 68, 68, 0.45)', color: '#fca5a5', fontSize: '0.78rem' }}>
                  ⛔ <strong>Нельзя закрыть авансовый отчёт:</strong> по выданному авансу на проживание сотрудник ещё не загрузил закрывающий чек или АВР.
                </div>
              )}
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!allChecked || loadingKey === key) return;
                  if (!window.confirm(`Подтвердите действие: закрыть авансовый отчет по командировке #${advanceReportTrip.id}?`)) return;
                  setLoadingKey(key);
                  try {
                    const res = await fetch('/api/trips', {
                      method: 'PATCH',
                      headers: getAuthHeaders(),
                      body: JSON.stringify({
                        id: advanceReportTrip.id,
                        status: 'DOCS_SUBMITTED',
                        submittedCertificate: advSubCert,
                        submittedTickets: advSubTickets,
                        submittedAccommodation: advSubAccom,
                        advanceReportFileUrl: advFileUrl.trim() || null,
                      }),
                    });
                    if (!res.ok) {
                      const err = await res.json().catch(() => ({}));
                      showToast(err.error || 'Ошибка закрытия авансового отчета', 'error');
                      return;
                    }
                    showToast('✅ Авансовый отчет закрыт, документы приняты', 'success');
                    setAdvanceReportTrip(null);
                    fetchData();
                  } catch (err) {
                    console.error(err);
                  } finally {
                    setLoadingKey(null);
                  }
                }}
                style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}
              >
                <div style={{ padding: '10px', borderRadius: '8px', background: 'rgba(16, 185, 129, 0.08)', border: '1px solid rgba(16, 185, 129, 0.25)', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#34d399' }}>
                    Отметьте фактически сданные документы:
                  </div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.84rem', cursor: 'pointer' }}>
                    <input type="checkbox" checked={advSubCert} onChange={(e) => setAdvSubCert(e.target.checked)} />
                    Командировочное удостоверение (с отметками) *
                  </label>
                  {reqTickets && (
                    <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.84rem', cursor: 'pointer' }}>
                      <input type="checkbox" checked={advSubTickets} onChange={(e) => setAdvSubTickets(e.target.checked)} />
                      Билеты на проезд *
                    </label>
                  )}
                  {reqAccom && (
                    <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.84rem', cursor: 'pointer' }}>
                      <input type="checkbox" checked={advSubAccom} onChange={(e) => setAdvSubAccom(e.target.checked)} />
                      Документы на проживание *
                    </label>
                  )}
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '4px' }}>
                    Скан закрывающих документов / чеков (опционально)
                  </label>
                  <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                    <input
                      className="form-input"
                      placeholder="https://..."
                      value={advFileUrl}
                      onChange={(e) => setAdvFileUrl(e.target.value)}
                    />
                    <input
                      type="file"
                      accept=".pdf,image/*"
                      style={{ maxWidth: '145px', fontSize: '0.75rem' }}
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        if (!f) return;
                        const url = await uploadFileCompressed(f, 'trips', getAuthHeaders());
                        setAdvFileUrl(url);
                        showToast('📎 Скан сжат и загружен', 'info');
                      }}
                    />
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '10px', marginTop: '6px' }}>
                  <button
                    type="button"
                    onClick={() => setAdvanceReportTrip(null)}
                    className="px-4 py-2 rounded-xl bg-slate-100 text-slate-900 border border-slate-300 hover:bg-slate-200 dark:bg-slate-800 dark:text-white dark:border-slate-600 dark:hover:bg-slate-700 text-xs font-medium cursor-pointer"
                  >
                    Отмена
                  </button>
                  <button
                    type="submit"
                    disabled={!allChecked || loadingKey === key}
                    className="btn-submit"
                    style={{
                      background: allChecked ? '#10b981' : '#475569',
                      opacity: allChecked ? 1 : 0.6,
                      cursor: allChecked ? 'pointer' : 'not-allowed',
                    }}
                  >
                    {loadingKey === key ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span> : '✅ Закрыть авансовый отчет'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      {trancheModalTrip && (() => {
        const allParts = getTripParticipantsList(trancheModalTrip);
        const selectedCount = Math.max(1, trancheSelectedParticipantIds.length || allParts.length);
        const tRate = Number(trancheModalTrip.dailyAllowanceRate) || rates.standardRate || 10000;
        const tNumDays = Math.max(0, Number(trancheDays) || 0);
        const mult = tranchePerPersonMode ? selectedCount : 1;
        const effOther = Math.round((Number(trancheOtherCost) || 0) * mult * 100) / 100;
        const effAccom = Math.round((Number(trancheAccomCost) || 0) * mult * 100) / 100;
        const totalTopUp = (Number(trancheDailyAllowance) || 0) + effAccom + effOther;

        const applyParticipantSelection = (nextScope: 'GROUP' | 'SINGLE' | 'CUSTOM', nextIds: number[]) => {
          setTrancheTargetScope(nextScope);
          setTrancheSelectedParticipantIds(nextIds);
          if (tNumDays > 0) {
            const cnt = Math.max(1, nextIds.length);
            setTrancheDailyAllowance(String(Math.round(tRate * tNumDays * cnt * 100) / 100));
          }
        };

        return (
          <div
            onClick={(e) => { if (e.target === e.currentTarget && !isSubmittingTranche) setTrancheModalTrip(null); }}
            className="fixed inset-0 z-[1000] bg-black/65 flex items-end md:items-center justify-center p-0 md:p-4"
          >
            <div className="w-full md:max-w-[560px] max-h-[92dvh] overflow-y-auto bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-700 rounded-t-3xl md:rounded-2xl p-5 shadow-2xl">
              <div className="flex justify-between items-start gap-2 mb-3">
                <div>
                  <h3 className="m-0 text-base font-bold text-slate-900 dark:text-white">
                    {editingTrancheId ? `✏️ Редактировать доплату #${editingTrancheId}` : `➕ Запрос доплаты к командировке #${trancheModalTrip.id}`}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 mb-0">
                    {trancheModalTrip.destination} · {formatDate(trancheModalTrip.startDate)} – {formatDate(trancheModalTrip.endDate)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setTrancheModalTrip(null)}
                  className="w-8 h-8 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 font-bold cursor-pointer"
                >
                  ✕
                </button>
              </div>

              <form onSubmit={handleTrancheSubmit} className="flex flex-col gap-3">
                {/* 0. Для кого запрашивается доплата (для групповых командировок >= 2 чел.) */}
                {allParts.length >= 2 && (
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex flex-col gap-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-slate-900 dark:text-white">
                        👥 Для кого запрашивается доплата
                      </span>
                      <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                        Выбрано: {selectedCount} из {allParts.length} чел.
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
                      <button
                        type="button"
                        onClick={() => applyParticipantSelection('GROUP', allParts.map((p) => p.employeeId))}
                        className={`px-2.5 py-2 rounded-lg text-xs font-semibold border cursor-pointer text-left ${
                          trancheTargetScope === 'GROUP'
                            ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 border-slate-900 dark:border-white'
                            : 'bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 border-slate-300 dark:border-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        👥 Вся группа ({allParts.length} чел.)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const selfMatch = allParts.find((p) => p.employeeId === currentUser?.id);
                          const defId = selfMatch ? selfMatch.employeeId : allParts[0].employeeId;
                          applyParticipantSelection('SINGLE', [defId]);
                        }}
                        className={`px-2.5 py-2 rounded-lg text-xs font-semibold border cursor-pointer text-left ${
                          trancheTargetScope === 'SINGLE'
                            ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 border-slate-900 dark:border-white'
                            : 'bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 border-slate-300 dark:border-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        👤 Только я / Один
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const base = trancheSelectedParticipantIds.length > 0 ? trancheSelectedParticipantIds : [allParts[0].employeeId];
                          applyParticipantSelection('CUSTOM', base);
                        }}
                        className={`px-2.5 py-2 rounded-lg text-xs font-semibold border cursor-pointer text-left ${
                          trancheTargetScope === 'CUSTOM'
                            ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 border-slate-900 dark:border-white'
                            : 'bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 border-slate-300 dark:border-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        ☑️ Выбрать людей
                      </button>
                    </div>

                    {trancheTargetScope === 'SINGLE' && (
                      <select
                        className="form-input text-xs"
                        value={trancheSelectedParticipantIds[0] || allParts[0].employeeId}
                        onChange={(e) => applyParticipantSelection('SINGLE', [Number(e.target.value)])}
                      >
                        {allParts.map((p) => (
                          <option key={p.employeeId} value={p.employeeId}>
                            {p.name}{p.employeeId === currentUser?.id ? ' (Вы)' : ''}
                          </option>
                        ))}
                      </select>
                    )}

                    {trancheTargetScope === 'CUSTOM' && (
                      <div className="max-h-36 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1.5 p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700">
                        {allParts.map((p) => {
                          const checked = trancheSelectedParticipantIds.includes(p.employeeId);
                          return (
                            <label key={p.employeeId} className="flex items-center gap-2 text-xs text-slate-800 dark:text-slate-200 cursor-pointer py-0.5">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => {
                                  const next = checked
                                    ? trancheSelectedParticipantIds.filter((id) => id !== p.employeeId)
                                    : [...trancheSelectedParticipantIds, p.employeeId];
                                  applyParticipantSelection('CUSTOM', next);
                                }}
                              />
                              <span className="truncate">{p.name}</span>
                            </label>
                          );
                        })}
                      </div>
                    )}

                    {selectedCount > 1 && (
                      <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-200 dark:border-slate-700 text-[11px]">
                        <span className="text-slate-600 dark:text-slate-300">Расчёт билетов и жилья:</span>
                        <div className="inline-flex rounded-lg border border-slate-300 dark:border-slate-600 overflow-hidden">
                          <button
                            type="button"
                            onClick={() => setTranchePerPersonMode(false)}
                            className={`px-2 py-1 text-[11px] font-semibold cursor-pointer ${
                              !tranchePerPersonMode
                                ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900'
                                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300'
                            }`}
                          >
                            Общая сумма
                          </button>
                          <button
                            type="button"
                            onClick={() => setTranchePerPersonMode(true)}
                            className={`px-2 py-1 text-[11px] font-semibold cursor-pointer ${
                              tranchePerPersonMode
                                ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900'
                                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300'
                            }`}
                          >
                            На 1 чел. (×{selectedCount})
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* 1. Обратный билет / Проезд */}
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex flex-col gap-2">
                  <div className="text-xs font-bold text-slate-900 dark:text-white">
                    1. 🎫 Обратный билет / Проезд {tranchePerPersonMode && selectedCount > 1 ? `(на 1 чел.)` : ''}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      className="form-input"
                      type="number"
                      step="0.01"
                      min="0"
                      placeholder={tranchePerPersonMode && selectedCount > 1 ? 'Сумма на 1 чел. (₸)' : 'Сумма (₸), напр. 25000'}
                      value={trancheOtherCost}
                      onChange={(e) => setTrancheOtherCost(e.target.value)}
                    />
                    <input
                      type="file"
                      accept="application/pdf,image/*,.pdf"
                      disabled={isUploadingTrancheFile}
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        if (!f) return;
                        setIsUploadingTrancheFile(true);
                        try {
                          const url = await uploadFileCompressed(f, 'trip-tickets', getAuthHeaders());
                          setTrancheTicketFileUrl(url);
                          showToast('📎 Файл билета загружен', 'success');
                        } catch {
                          showToast('Ошибка загрузки файла билета', 'error');
                        } finally {
                          setIsUploadingTrancheFile(false);
                        }
                      }}
                      className="text-xs text-slate-700 dark:text-slate-300 file:mr-2 file:py-1.5 file:px-2.5 file:rounded-lg file:border file:border-slate-300 dark:file:border-slate-600 file:bg-white dark:file:bg-slate-800 file:text-slate-900 dark:file:text-white file:text-xs file:font-semibold"
                    />
                  </div>
                  {tranchePerPersonMode && selectedCount > 1 && Number(trancheOtherCost) > 0 && (
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Итого билеты: {(Number(trancheOtherCost) || 0).toLocaleString('ru-RU')} ₸ × {selectedCount} чел. = {effOther.toLocaleString('ru-RU')} ₸
                    </div>
                  )}
                  {trancheTicketFileUrl && <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">✅ Файл билета/квитанции прикреплён</div>}
                </div>

                {/* 2. Продление срока командировки (Доп. суточные) */}
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex flex-col gap-2">
                  <div className="text-xs font-bold text-slate-900 dark:text-white">
                    2. 📅 Продление срока командировки (Доп. суточные)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div>
                      <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">Новая дата возвращения</label>
                      <input
                        className="form-input"
                        type="date"
                        value={trancheNewEndDate}
                        onChange={(e) => {
                          const val = e.target.value;
                          setTrancheNewEndDate(val);
                          if (val && trancheModalTrip.endDate) {
                            const oldEnd = new Date(trancheModalTrip.endDate);
                            const newEnd = new Date(val);
                            const diff = Math.max(0, Math.round((newEnd.getTime() - oldEnd.getTime()) / 86400000));
                            setTrancheDays(String(diff));
                            setTrancheDailyAllowance(String(Math.round(tRate * diff * selectedCount * 100) / 100));
                          }
                        }}
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">Доп. дней</label>
                      <input
                        className="form-input"
                        type="number"
                        min="0"
                        value={trancheDays}
                        onChange={(e) => {
                          const d = e.target.value;
                          setTrancheDays(d);
                          const numD = Math.max(0, Number(d) || 0);
                          setTrancheDailyAllowance(String(Math.round(tRate * numD * selectedCount * 100) / 100));
                        }}
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">Сумма суточных (₸)</label>
                      <input
                        className="form-input"
                        type="number"
                        step="0.01"
                        min="0"
                        value={trancheDailyAllowance}
                        onChange={(e) => setTrancheDailyAllowance(e.target.value)}
                      />
                    </div>
                  </div>
                  {tNumDays > 0 && (
                    <div className="text-[11px] text-slate-600 dark:text-slate-300 font-medium">
                      Расчёт: {tNumDays} дн. × {tRate.toLocaleString('ru-RU')} ₸ × {selectedCount} чел. = {Math.round(tRate * tNumDays * selectedCount).toLocaleString('ru-RU')} ₸
                    </div>
                  )}
                </div>

                {/* 3. Проживание (по факту) */}
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex flex-col gap-2">
                  <div className="text-xs font-bold text-slate-900 dark:text-white">
                    3. 🏠 Проживание (по факту) {tranchePerPersonMode && selectedCount > 1 ? `(на 1 чел.)` : ''}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      className="form-input"
                      type="number"
                      step="0.01"
                      min="0"
                      placeholder={tranchePerPersonMode && selectedCount > 1 ? 'Сумма на 1 чел. (₸)' : 'Сумма гостиницы / квартиры (₸)'}
                      value={trancheAccomCost}
                      onChange={(e) => setTrancheAccomCost(e.target.value)}
                    />
                    <input
                      type="file"
                      accept="application/pdf,image/*,.pdf"
                      disabled={isUploadingTrancheFile}
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        if (!f) return;
                        setIsUploadingTrancheFile(true);
                        try {
                          const url = await uploadFileCompressed(f, 'trip-accom', getAuthHeaders());
                          setTrancheAccomFileUrl(url);
                          showToast('📎 Счёт/чек проживания загружен', 'success');
                        } catch {
                          showToast('Ошибка загрузки счёта проживания', 'error');
                        } finally {
                          setIsUploadingTrancheFile(false);
                        }
                      }}
                      className="text-xs text-slate-700 dark:text-slate-300 file:mr-2 file:py-1.5 file:px-2.5 file:rounded-lg file:border file:border-slate-300 dark:file:border-slate-600 file:bg-white dark:file:bg-slate-800 file:text-slate-900 dark:file:text-white file:text-xs file:font-semibold"
                    />
                  </div>
                  {tranchePerPersonMode && selectedCount > 1 && Number(trancheAccomCost) > 0 && (
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Итого жильё: {(Number(trancheAccomCost) || 0).toLocaleString('ru-RU')} ₸ × {selectedCount} чел. = {effAccom.toLocaleString('ru-RU')} ₸
                    </div>
                  )}
                  {trancheAccomFileUrl && <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">✅ Счёт/чек гостиницы прикреплён</div>}
                </div>

                {/* 4. Комментарий / Обоснование */}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">4. 💬 Комментарий / Обоснование</label>
                  <textarea
                    rows={2}
                    className="form-textarea w-full text-xs"
                    placeholder="Например: продление пусконаладки на объекте, покупка обратного билета или оплата гостиницы..."
                    value={trancheComment}
                    onChange={(e) => setTrancheComment(e.target.value)}
                  />
                </div>

                <div className="flex items-center justify-between p-3 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">Итого к доплате:</span>
                  <span className="text-base font-extrabold text-slate-900 dark:text-white tabular-nums">{formatMoney(totalTopUp)}</span>
                </div>

                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setTrancheModalTrip(null)}
                    className="min-h-[40px] px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 text-xs font-semibold cursor-pointer"
                  >
                    Отмена
                  </button>
                  <button
                    type="submit"
                    disabled={isSubmittingTranche || isUploadingTrancheFile || totalTopUp <= 0}
                    className="min-h-[40px] px-5 py-2 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    {isSubmittingTranche ? (
                      <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span>
                    ) : editingTrancheId ? (
                      '💾 Сохранить изменения'
                    ) : canFinancialApprove(currentUser) ? (
                      '✅ Утвердить и передать в оплату'
                    ) : (
                      '➕ Отправить запрос доплаты'
                    )}
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      {accomModalTrip && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.8)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000, padding: '16px' }}>
          <div className="form-card" style={{ width: '500px', maxWidth: '100%', maxHeight: '92vh', overflowY: 'auto', background: '#151b26' }}>
            <h3 style={{ marginTop: 0, marginBottom: '6px' }}>🏠 Проживание и расходы в командировке</h3>
            <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)', marginTop: 0, marginBottom: '12px' }}>
              Командировка #{accomModalTrip.id} • {accomModalTrip.destination}
            </p>
            <form onSubmit={handleAccommodationSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <button
                  type="button"
                  onClick={() => {
                    setAccomPaymentMode('ADVANCE');
                    setAccomVerifyError('');
                  }}
                  style={{
                    textAlign: 'left',
                    padding: '10px 12px',
                    borderRadius: '8px',
                    cursor: 'pointer',
                    border: accomPaymentMode === 'ADVANCE' ? '2px solid #0284c7' : '1px solid var(--border-color)',
                    background: accomPaymentMode === 'ADVANCE' ? 'rgba(56, 189, 248, 0.14)' : 'var(--bg-input)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <div style={{ fontWeight: 700, fontSize: '0.84rem' }}>💸 Нужны деньги ДО оплаты (Аванс на карту)</div>
                  <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)', marginTop: '3px' }}>
                    Если своих денег нет: запросите сумму заранее (чек не нужен), а после получения денег и оплаты прикрепите чек или АВР.
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAccomPaymentMode('REIMBURSEMENT');
                    setAccomVerifyError('');
                  }}
                  style={{
                    textAlign: 'left',
                    padding: '10px 12px',
                    borderRadius: '8px',
                    cursor: 'pointer',
                    border: accomPaymentMode === 'REIMBURSEMENT' ? '2px solid #10b981' : '1px solid var(--border-color)',
                    background: accomPaymentMode === 'REIMBURSEMENT' ? 'rgba(16, 185, 129, 0.14)' : 'var(--bg-input)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <div style={{ fontWeight: 700, fontSize: '0.84rem' }}>🧾 Уже оплатил сам (Возмещение по чеку)</div>
                  <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)', marginTop: '3px' }}>
                    Если вы уже оплатили жилье/расходы из своих средств — прикрепите чек для возврата на карту.
                  </div>
                </button>
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <div style={{ flex: 2 }}>
                  <label style={{ display: 'block', fontSize: '0.76rem', color: 'var(--text-muted)', marginBottom: '4px' }}>Сумма за жилье (₸) *</label>
                  <input
                    className="form-input"
                    type="number"
                    step="0.01"
                    min="0.01"
                    placeholder="Напр.: 65000"
                    value={accomAmount}
                    onChange={(e) => setAccomAmount(e.target.value)}
                    required
                  />
                </div>
                <div style={{ flex: 1 }}>
                  <label style={{ display: 'block', fontSize: '0.76rem', color: 'var(--text-muted)', marginBottom: '4px' }}>Суток</label>
                  <input
                    className="form-input"
                    type="number"
                    min="1"
                    placeholder="5"
                    value={accomDays}
                    onChange={(e) => setAccomDays(e.target.value)}
                  />
                </div>
              </div>
              <input
                className="form-input"
                placeholder="Комментарий (напр.: Квартира 5 суток, г. Павлодар) *"
                value={accomComment}
                onChange={(e) => setAccomComment(e.target.value)}
                required
              />
              <div>
                <label style={{ display: 'block', fontSize: '0.76rem', color: accomPaymentMode === 'REIMBURSEMENT' ? '#34d399' : 'var(--text-muted)', fontWeight: accomPaymentMode === 'REIMBURSEMENT' ? 600 : 400, marginBottom: '4px' }}>
                  {accomPaymentMode === 'REIMBURSEMENT'
                    ? '📎 Фото или PDF чека / АВР * (обязательно, проверяется ИИ)'
                    : '📎 Скрин переписки / брони / счета от арендодателя (необязательно)'}
                </label>
                <input
                  type="file"
                  accept=".pdf,image/*"
                  style={{ fontSize: '0.78rem' }}
                  disabled={isUploadingAccom}
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    setIsUploadingAccom(true);
                    setAccomVerifyError('');
                    try {
                      if (accomPaymentMode === 'REIMBURSEMENT') {
                        const fd = new FormData();
                        fd.append('file', f);
                        const authHeaders = getAuthHeaders();
                        const verifyRes = await fetch('/api/receipts/verify', {
                          method: 'POST',
                          headers: {
                            'x-auth-password': authHeaders['x-auth-password'] || '',
                            'x-auth-login': authHeaders['x-auth-login'] || '',
                          },
                          body: fd,
                        });
                        const verifyData = await verifyRes.json().catch(() => ({}));
                        if (!verifyRes.ok || !verifyData.isValidReceipt) {
                          const reason = verifyData.rejectionReason || verifyData.error || 'Файл не распознан как читаемый чек или квитанция';
                          setAccomVerifyError(reason);
                          showToast(`❌ Файл отклонен: ${reason}`, 'error');
                          e.target.value = '';
                          return;
                        }
                        if (verifyData.amount && Number(verifyData.amount) > 0 && !accomAmount) {
                          setAccomAmount(String(verifyData.amount));
                        }
                      }
                      const url = await uploadFileCompressed(f, 'trip-accom', getAuthHeaders());
                      setAccomReceiptUrl(url);
                      showToast(accomPaymentMode === 'REIMBURSEMENT' ? '✅ Чек проверен ИИ и загружен' : '📎 Файл загружен', 'success');
                    } catch {
                      setAccomVerifyError('Ошибка при проверке или загрузке файла');
                      showToast('Ошибка загрузки файла', 'error');
                    } finally {
                      setIsUploadingAccom(false);
                    }
                  }}
                />
                {isUploadingAccom && (
                  <div style={{ fontSize: '0.74rem', color: '#38bdf8', marginTop: '4px' }}>
                    {accomPaymentMode === 'REIMBURSEMENT' ? '🤖 Проверка чека через Gemini ИИ и загрузка...' : '⏳ Загрузка файла...'}
                  </div>
                )}
                {accomVerifyError && (
                  <div style={{ marginTop: '6px', padding: '7px 9px', borderRadius: '6px', background: 'rgba(239,68,68,0.14)', border: '1px solid rgba(239,68,68,0.45)', color: '#fca5a5', fontSize: '0.76rem' }}>
                    ❌ {accomVerifyError}
                  </div>
                )}
                {accomReceiptUrl && !accomVerifyError && (
                  <div style={{ fontSize: '0.75rem', color: '#34d399', marginTop: '4px' }}>✅ Файл прикреплен</div>
                )}
              </div>
              <div style={{ display: 'flex', gap: '10px', marginTop: '6px' }}>
                <button type="button" className="px-4 py-2 rounded-xl bg-slate-100 text-slate-900 border border-slate-300 hover:bg-slate-200 dark:bg-slate-800 dark:text-white dark:border-slate-600 dark:hover:bg-slate-700 text-xs font-medium cursor-pointer" onClick={() => setAccomModalTrip(null)}>Отмена</button>
                <button
                  type="submit"
                  disabled={
                    isUploadingAccom ||
                    loadingKey === `accom_create_${accomModalTrip.id}` ||
                    (accomPaymentMode === 'REIMBURSEMENT' && !accomReceiptUrl.trim())
                  }
                  className="btn-submit"
                  style={{
                    background: (isUploadingAccom || (accomPaymentMode === 'REIMBURSEMENT' && !accomReceiptUrl.trim())) ? '#475569' : '#f59e0b',
                    color: '#fff',
                    cursor: (isUploadingAccom || (accomPaymentMode === 'REIMBURSEMENT' && !accomReceiptUrl.trim())) ? 'not-allowed' : 'pointer',
                  }}
                >
                  {loadingKey === `accom_create_${accomModalTrip.id}` ? '⏳ Отправка...' : '🏠 Отправить Директору'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {commentsModalTrip && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.8)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000, padding: '16px' }}>
          <div className="form-card" style={{ width: '540px', maxWidth: '100%', maxHeight: '90vh', display: 'flex', flexDirection: 'column', gap: '12px', background: '#151b26' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
              <div>
                <h3 style={{ margin: 0 }}>💬 Комментарии к командировке #{commentsModalTrip.id}</h3>
                <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '2px' }}>
                  {commentsModalTrip.destination} • {formatDate(commentsModalTrip.startDate)} – {formatDate(commentsModalTrip.endDate)}
                </div>
              </div>
              <button type="button" className="inline-btn" onClick={() => setCommentsModalTrip(null)}>✕</button>
            </div>

            <div style={{ flex: 1, overflowY: 'auto', maxHeight: '360px', display: 'flex', flexDirection: 'column', gap: '8px', padding: '4px 2px' }}>
              {(!commentsModalTrip.comments || commentsModalTrip.comments.length === 0) ? (
                <div style={{ padding: '20px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.84rem', background: 'rgba(255,255,255,0.03)', borderRadius: '8px' }}>
                  Пока нет комментариев. Напишите первый комментарий ниже.
                </div>
              ) : (
                commentsModalTrip.comments.map((c: any) => {
                  const roleLabelMap: Record<string, string> = {
                    ADMIN: 'Директор',
                    MANAGER: 'Руководитель',
                    CHIEF_ACCOUNTANT: 'Гл. бухгалтер',
                    ACCOUNTANT: 'Бухгалтер',
                    SUPPLY: 'Снабжение',
                    ENGINEER: 'Инженер',
                    ASSEMBLER: 'Сборщик',
                  };
                  const authorTitle = c.user?.title || (c.user?.role ? roleLabelMap[c.user.role] || c.user.role : '');
                  const dt = new Date(c.createdAt);
                  const timeStr = `${formatDate(dt)} ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
                  return (
                    <div
                      key={c.id}
                      style={{
                        padding: '10px 12px',
                        borderRadius: '8px',
                        background: 'rgba(245, 158, 11, 0.08)',
                        border: '1px solid rgba(245, 158, 11, 0.25)',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '4px', flexWrap: 'wrap' }}>
                        <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#b45309' }}>
                          {c.user?.name || c.authorName || 'Сотрудник'}
                          {authorTitle && (
                            <span style={{ fontWeight: 400, color: 'var(--text-muted)', marginLeft: '6px', fontSize: '0.75rem' }}>
                              ({authorTitle})
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)' }}>{timeStr}</div>
                      </div>
                      <div style={{ fontSize: '0.85rem', color: 'var(--text-primary)', whiteSpace: 'pre-wrap', lineHeight: 1.4 }}>
                        {c.text}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <form onSubmit={handleAddTripComment} style={{ display: 'flex', flexDirection: 'column', gap: '8px', borderTop: '1px solid var(--border-color)', paddingTop: '10px' }}>
              <textarea
                className="form-input"
                rows={3}
                placeholder="Написать комментарий по командировке..."
                value={newCommentText}
                onChange={(e) => setNewCommentText(e.target.value)}
                required
                style={{ width: '100%', resize: 'vertical' }}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button type="button" className="px-4 py-2 rounded-xl bg-slate-100 text-slate-900 border border-slate-300 hover:bg-slate-200 dark:bg-slate-800 dark:text-white dark:border-slate-600 dark:hover:bg-slate-700 text-xs font-medium cursor-pointer" onClick={() => setCommentsModalTrip(null)}>Закрыть</button>
                <button
                  type="submit"
                  disabled={isSubmittingComment || !newCommentText.trim()}
                  className="btn-submit"
                  style={{ margin: 0, background: '#f59e0b', color: '#0f172a', fontWeight: 700 }}
                >
                  {isSubmittingComment ? '⏳ Отправка...' : '💬 Отправить комментарий'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {mergeModalOpen && (() => {
        const activeTrips = trips.filter((tr: any) => !['DOCS_SUBMITTED', 'COMPLETED', 'REJECTED'].includes(tr.status));
        const primaryTrip = activeTrips.find((tr: any) => Number(tr.id) === Number(mergePrimaryId)) || null;
        const primaryDest = String(primaryTrip?.destination || '').trim().toLowerCase();
        const primaryStart = primaryTrip?.startDate ? new Date(primaryTrip.startDate).getTime() : 0;
        const primaryEnd = primaryTrip?.endDate ? new Date(primaryTrip.endDate).getTime() : 0;

        const isSimilarTrip = (cand: any) => {
          if (!primaryTrip) return false;
          const candDest = String(cand.destination || '').trim().toLowerCase();
          const sameCity = Boolean(primaryDest && candDest && (candDest.includes(primaryDest) || primaryDest.includes(candDest)));
          const cStart = cand.startDate ? new Date(cand.startDate).getTime() : 0;
          const cEnd = cand.endDate ? new Date(cand.endDate).getTime() : 0;
          const datesOverlap = Boolean(primaryStart && primaryEnd && cStart && cEnd && cStart <= primaryEnd && cEnd >= primaryStart);
          return sameCity && datesOverlap;
        };

        const otherCandidates = activeTrips
          .filter((tr: any) => Number(tr.id) !== Number(mergePrimaryId))
          .sort((a: any, b: any) => Number(isSimilarTrip(b)) - Number(isSimilarTrip(a)));

        const selectedTripsList = otherCandidates.filter((tr: any) => mergeSelectedIds.includes(Number(tr.id)));
        const combinedTotal =
          (primaryTrip ? computeTripFinancials(primaryTrip).grandTotal : 0) +
          selectedTripsList.reduce((sum: number, tr: any) => sum + computeTripFinancials(tr).grandTotal, 0);

        return (
          <div className="fixed inset-0 z-[1050] bg-black/75 flex items-center justify-center p-3">
            <div className="w-full max-w-xl max-h-[90dvh] rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl flex flex-col overflow-hidden">
              <div className="flex items-center justify-between gap-2 px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
                <h3 className="m-0 text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                  🔗 Объединить командировки в группу
                </h3>
                <button
                  type="button"
                  onClick={() => setMergeModalOpen(false)}
                  className="px-3 py-1 rounded-lg bg-slate-100 text-slate-900 border border-slate-300 hover:bg-slate-200 dark:bg-slate-800 dark:text-white dark:border-slate-600 text-xs font-medium cursor-pointer"
                >
                  ✕
                </button>
              </div>

              <form onSubmit={handleMergeTripsSubmit} className="flex flex-col flex-1 min-h-0">
                <div className="overflow-y-auto px-5 py-4 flex flex-col gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Основная командировка (в неё перенесутся участники, суммы, номера приказов и файлы):
                    </label>
                    <select
                      className="form-select w-full text-xs sm:text-sm"
                      value={mergePrimaryId ?? ''}
                      onChange={(e) => {
                        const nextId = Number(e.target.value) || null;
                        setMergePrimaryId(nextId);
                        setMergeSelectedIds((prev) => prev.filter((id) => id !== nextId));
                      }}
                      required
                    >
                      <option value="">-- Выберите основную командировку --</option>
                      {activeTrips.map((tr: any) => (
                        <option key={tr.id} value={tr.id}>
                          #{tr.id} · {tr.employee?.name || 'Сотрудник'} · {tr.destination} ({formatDate(tr.startDate)} – {formatDate(tr.endDate)})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <div className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                      Выберите командировки, которые нужно присоединить:
                    </div>
                    {otherCandidates.length === 0 ? (
                      <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-400">
                        Нет других активных командировок для объединения.
                      </div>
                    ) : (
                      <div className="flex flex-col gap-1.5 max-h-[260px] overflow-y-auto pr-1">
                        {otherCandidates.map((cand: any) => {
                          const cid = Number(cand.id);
                          const checked = mergeSelectedIds.includes(cid);
                          const similar = isSimilarTrip(cand);
                          const candFin = computeTripFinancials(cand);
                          return (
                            <label
                              key={cid}
                              className={`flex items-start gap-2.5 p-2.5 rounded-xl border cursor-pointer transition ${
                                checked
                                  ? 'bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900 dark:border-white'
                                  : 'bg-slate-50 hover:bg-slate-100 text-slate-900 border-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 dark:text-slate-100 dark:border-slate-700'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) => {
                                  setMergeSelectedIds((prev) =>
                                    e.target.checked ? [...prev, cid] : prev.filter((x) => x !== cid)
                                  );
                                }}
                                className="mt-0.5 cursor-pointer"
                              />
                              <div className="flex-1 min-w-0">
                                <div className="flex flex-wrap items-center justify-between gap-1 text-xs font-bold">
                                  <span className="truncate">
                                    #{cand.id} · {cand.employee?.name || 'Сотрудник'}
                                  </span>
                                  <span className="tabular-nums shrink-0">{formatMoney(candFin.grandTotal)}</span>
                                </div>
                                <div className={`text-[11px] mt-0.5 flex flex-wrap items-center gap-1.5 ${checked ? 'opacity-90' : 'text-slate-600 dark:text-slate-400'}`}>
                                  <span>{cand.destination}</span>
                                  <span>·</span>
                                  <span>{formatDate(cand.startDate)} – {formatDate(cand.endDate)}</span>
                                  {similar && (
                                    <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200 font-semibold text-[10px]">
                                      ✨ Похожая поездка
                                    </span>
                                  )}
                                </div>
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {primaryTrip && selectedTripsList.length > 0 && (
                    <div className="p-3 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-xs flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-800 dark:text-slate-200">
                        Будет объединено заявок: <strong>{1 + selectedTripsList.length}</strong> (дубли будут удалены после переноса данных)
                      </span>
                      <span className="font-extrabold text-slate-900 dark:text-white tabular-nums">
                        Итого: {formatMoney(combinedTotal)}
                      </span>
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                  <button
                    type="button"
                    disabled={isMergingTrips}
                    onClick={() => setMergeModalOpen(false)}
                    className="min-h-[40px] px-4 py-2 rounded-xl bg-slate-100 text-slate-900 border border-slate-300 hover:bg-slate-200 dark:bg-slate-800 dark:text-white dark:border-slate-600 dark:hover:bg-slate-700 font-medium text-xs cursor-pointer"
                  >
                    Отмена
                  </button>
                  <button
                    type="submit"
                    disabled={isMergingTrips || !mergePrimaryId || mergeSelectedIds.length === 0}
                    className="min-h-[40px] px-5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-white dark:hover:bg-slate-200 text-white dark:text-slate-900 text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    {isMergingTrips ? (
                      <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Объединяем...</span>
                    ) : (
                      '🔗 Объединить в группу'
                    )}
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      <FilePreviewModal file={previewFile} onClose={() => setPreviewFile(null)} />

      <div style={{ display: 'none' }}>
        <PrintTripOrder ref={tripPrintRef} trip={activeTripForPrint} />
        <PrintTripCertificate ref={tripCertPrintRef} trip={activeTripForCertPrint} />
        <PrintTripRequest ref={tripRequestPrintRef} trip={activeTripForReqPrint} canSeeFinance={isAccountingOrAdmin} />
        <div ref={tripGroupPackPrintRef}>
          {activeGroupPackTrips.map((ptData: any, idx: number) => (
            <React.Fragment key={`pack-${ptData.employee?.id || idx}`}>
              <div style={{ pageBreakAfter: 'always' }}>
                <PrintTripOrder trip={ptData} />
              </div>
              <div style={{ pageBreakAfter: idx < activeGroupPackTrips.length - 1 ? 'always' : 'auto' }}>
                <PrintTripCertificate trip={ptData} />
              </div>
            </React.Fragment>
          ))}
        </div>
      </div>
    </div>
  );
}
