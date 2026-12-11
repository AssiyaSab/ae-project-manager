'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useToast, playNotificationSound } from '@/components/ToastProvider';
import PurchasesTab from '@/components/PurchasesTab';
import TripsTab from '@/components/TripsTab';
import ToolsTab from '@/components/ToolsTab';
import AccountingTab from '@/components/AccountingTab';
import SalesTab from '@/components/SalesTab';
import ProjectEstimateModal from '@/components/ProjectEstimateModal';
import { HelpGuideModal } from '@/components/HelpGuideModal';
import DbLoadingIndicator, { InlineClockSpinner } from '@/components/DbLoadingIndicator';
import FilePreviewModal, { formatTelegramOrFileUrl, PreviewFileData } from '@/components/FilePreviewModal';
import { formatDate, formatDateTime, formatMoney } from '@/lib/formatters';
import { canFinancialApprove } from '@/lib/tripRules';

interface User {
  id: number;
  name: string;
  phone: string;
  telegramId: string | null;
  role: string;
  department?: string | null;
  title: string | null;
  isActive: boolean;
  login: string | null;
}

interface Alert {
  id: number;
  taskId: number;
  text: string;
  status: string;
  createdAt: string;
  task: {
    name: string;
    project: {
      name: string;
    };
  };
}

interface Task {
  id: number;
  name: string;
  description: string | null;
  status: 'PENDING' | 'IN_PROGRESS' | 'OTK' | 'BLOCKED' | 'DONE';
  department?: string;
  cost: number | null;
  assignees: User[];
  alerts: { id: number; status: string }[];
}

interface Project {
  id: number;
  name: string;
  description: string | null;
  status: 'DESIGN' | 'PURCHASE' | 'ASSEMBLY' | 'COMMISSIONING' | 'DONE';
  budget: number | null;
  createdAt: string;
  tasks: Task[];
  managerId: number | null;
  manager: User | null;
  _count?: {
    purchaseRequests?: number;
    businessTrips?: number;
    tasks?: number;
    estimateItems?: number;
  };
}

interface ChatMessage {
  sender: 'user' | 'bot';
  text: string;
  keyboard?: {
    inline_keyboard: { text: string; callback_data: string }[][];
  };
}

export default function Home() {
  const { showToast } = useToast();
  const knownTaskIdsRef = useRef<Set<number> | null>(null);
  const knownPaymentKeysRef = useRef<Set<string> | null>(null);
  const [activeNotificationCount, setActiveNotificationCount] = useState<number>(0);
  const [activeTab, setActiveTab] = useState<'dashboard' | 'forms' | 'alerts' | 'admin' | 'purchases' | 'trips' | 'tools' | 'accounting' | 'my-tasks' | 'sales'>('dashboard');
  const [purchasesInitialFilter, setPurchasesInitialFilter] = useState<string | undefined>(undefined);
  const openPurchasesWithFilter = (status?: string) => {
    setPurchasesInitialFilter(status);
    setActiveTab('purchases');
  };
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [highlightPurchaseId, setHighlightPurchaseId] = useState<number | null>(null);
  const [highlightTripId, setHighlightTripId] = useState<number | null>(null);
  const [estimateProject, setEstimateProject] = useState<{ id: number; name: string } | null>(null);
  const [helpModalOpen, setHelpModalOpen] = useState(false);
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  
  // Auth State
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [adminPassword, setAdminPassword] = useState<string>('');
  const [showLoginModal, setShowLoginModal] = useState<boolean>(true);
  const [loginUserId, setLoginUserId] = useState<string>('');
  const [loginPassword, setLoginPassword] = useState<string>('');
  const [loginError, setLoginError] = useState<string>('');

  const [projects, setProjects] = useState<Project[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [supplyPurchases, setSupplyPurchases] = useState<any[]>([]);
  const [dashboardPreviewFile, setDashboardPreviewFile] = useState<PreviewFileData | null>(null);
  const [expandedProjectIds, setExpandedProjectIds] = useState<number[]>([]);
  
  // Simulator State
  const [selectedPhone, setSelectedPhone] = useState<string>('');
  const [phoneMessages, setPhoneMessages] = useState<ChatMessage[]>([]);
  const [inputText, setInputText] = useState<string>('');
  const [isAiLoading, setIsAiLoading] = useState<boolean>(false);
  
  // Forms State
  const [projectName, setProjectName] = useState('');
  const [projectDesc, setProjectDesc] = useState('');
  const [projectStatus, setProjectStatus] = useState('DESIGN');
  const [projectBudget, setProjectBudget] = useState('');
  const [projectManagerId, setProjectManagerId] = useState('');
  
  const [taskName, setTaskName] = useState('');
  const [taskDesc, setTaskDesc] = useState('');
  const [taskProjectId, setTaskProjectId] = useState('');
  const [taskAssignedIds, setTaskAssignedIds] = useState<string[]>([]);
  const [taskCost, setTaskCost] = useState('');
  const [taskDepartment, setTaskDepartment] = useState<'KIPIA' | 'ELECTRIC' | 'GENERAL'>('GENERAL');
  const [taskDeptFilter, setTaskDeptFilter] = useState<'ALL' | 'KIPIA' | 'ELECTRIC' | 'GENERAL'>('ALL');

  // Editing Project State
  const [editingProjectId, setEditingProjectId] = useState<number | null>(null);
  const [editProjectName, setEditProjectName] = useState('');
  const [editProjectDesc, setEditProjectDesc] = useState('');
  const [editProjectStatus, setEditProjectStatus] = useState('');
  const [editProjectBudget, setEditProjectBudget] = useState('');
  const [editProjectManagerId, setEditProjectManagerId] = useState('');

  // Editing Task State
  const [editingTaskId, setEditingTaskId] = useState<number | null>(null);
  const [editTaskName, setEditTaskName] = useState('');
  const [editTaskDesc, setEditTaskDesc] = useState('');
  const [editTaskStatus, setEditTaskStatus] = useState('');
  const [editTaskDepartment, setEditTaskDepartment] = useState<'KIPIA' | 'ELECTRIC' | 'GENERAL'>('GENERAL');
  const [editTaskCost, setEditTaskCost] = useState('');
  const [editTaskAssignedIds, setEditTaskAssignedIds] = useState<string[]>([]);

  // Admin / User Management State
  const [editingUserId, setEditingUserId] = useState<number | null>(null);
  const [editUserName, setEditUserName] = useState('');
  const [editUserPhone, setEditUserPhone] = useState('');
  const [editUserRole, setEditUserRole] = useState('');
  const [editUserDepartment, setEditUserDepartment] = useState('GENERAL');
  const [editUserTitle, setEditUserTitle] = useState('');
  const [editUserLogin, setEditUserLogin] = useState('');
  const [editUserPassword, setEditUserPassword] = useState('');
  const [editUserPinCode, setEditUserPinCode] = useState('');
  const [editUserIsActive, setEditUserIsActive] = useState<boolean>(true);
  const [showUserModal, setShowUserModal] = useState<boolean>(false);

  const [newUserName, setNewUserName] = useState('');
  const [newUserPhone, setNewUserPhone] = useState('');
  const [newUserRole, setNewUserRole] = useState('ENGINEER');
  const [newUserDepartment, setNewUserDepartment] = useState('GENERAL');
  const [newUserTitle, setNewUserTitle] = useState('');
  const [newUserLogin, setNewUserLogin] = useState('');
  const [newUserPassword, setNewUserPassword] = useState('');
  const [newUserPinCode, setNewUserPinCode] = useState('');

  // Telegram Webhook Management State
  const [webhookLog, setWebhookLog] = useState<{ success?: boolean; message?: string; configuredUrl?: string; currentWebhookInfo?: any; error?: string } | null>(null);
  const [isConnectingWebhook, setIsConnectingWebhook] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState(false);

  const handleConnectWebhook = async () => {
    setIsConnectingWebhook(true);
    try {
      const res = await fetch('/api/telegram/setup');
      const data = await res.json();
      setWebhookLog(data);
    } catch (err: any) {
      setWebhookLog({ success: false, message: 'Ошибка сети при подключении Webhook: ' + err.message });
    } finally {
      setIsConnectingWebhook(false);
    }
  };

  const handleCopyInvite = () => {
    const text = `👋 Коллеги, мы запустили Telegram-бота для фиксации статусов и задач!\n\n1️⃣ Откройте бота: https://t.me/your_bot_username\n2️⃣ Нажмите /start и кнопку «📱 Поделиться контактом» (или отправьте свой номер телефона)\n3️⃣ Нажмите /tasks, чтобы увидеть текущие задачи\n\n💡 Если у вас возник блокер или задержка от смежников (АР, КР, ОВ, ВК, ЭОМ) — просто напишите текстом в бот (например: «Ждем подоснову от ОВ»), ИИ сам зафиксирует проблему и уведомит Директора!`;
    navigator.clipboard.writeText(text);
    setCopiedInvite(true);
    setTimeout(() => setCopiedInvite(false), 3000);
  };

  const chatEndRef = useRef<HTMLDivElement>(null);
  const lastNotifCountRef = useRef<number | null>(null);
  const [pushSupported, setPushSupported] = useState(false);
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [isSubscribingPush, setIsSubscribingPush] = useState(false);

  const urlBase64ToUint8Array = (base64String: string) => {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; ++i) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  };

  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window)) return;
    setPushSupported(true);
    navigator.serviceWorker
      .register('/sw.js')
      .then(async (reg) => {
        const sub = await reg.pushManager.getSubscription();
        if (sub) setPushSubscribed(true);
      })
      .catch(() => {});
  }, []);

  const handleEnablePushNotifications = async () => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !('Notification' in window)) return;
    setIsSubscribingPush(true);
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        showToast('Разрешите уведомления в настройках браузера/телефона', 'info');
        return;
      }
      const reg = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      const keyRes = await fetch('/api/push/subscribe');
      const keyData = await keyRes.json().catch(() => ({}));
      const vapidKey = keyData.publicKey || process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
      if (!vapidKey) {
        showToast('VAPID-ключ не настроен на сервере', 'error');
        return;
      }
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidKey),
        });
      }
      const pass = adminPassword || localStorage.getItem('ae_admin_password') || '';
      const login = loginUserId || localStorage.getItem('ae_auth_login') || currentUser?.login || '';
      const saveRes = await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-auth-login': login,
          'x-auth-password': pass,
          'x-admin-password': pass,
        },
        body: JSON.stringify(sub.toJSON()),
      });
      if (saveRes.ok) {
        setPushSubscribed(true);
        playNotificationSound();
        showToast('🔔 Уведомления на телефон включены!', 'success');
      } else {
        showToast('Не удалось сохранить подписку на уведомления', 'error');
      }
    } catch (err) {
      console.error('Push subscribe error:', err);
      showToast('Ошибка подключения уведомлений', 'error');
    } finally {
      setIsSubscribingPush(false);
    }
  };

  // Запрос разрешения на системные уведомления и оптимизированная фоновая проверка (пауза при скрытии вкладки, 50 сек)
  useEffect(() => {
    if (!currentUser?.id || currentUser.id === 999) return;

    let lastPollAt = 0;
    const checkNewTasks = async (force = false) => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (!force && now - lastPollAt < 45000) return;
      lastPollAt = now;
      const pass = adminPassword || localStorage.getItem('ae_admin_password') || '';
      const login = loginUserId || localStorage.getItem('ae_auth_login') || currentUser.login || '';
      if (!pass && !login) return;
      const headers = {
        'x-auth-login': login,
        'x-auth-password': pass,
        'x-admin-password': pass,
      };
      try {
        const countRes = await fetch('/api/notifications/count', { headers, cache: 'no-store' });
        if (countRes.ok) {
          const countData = await countRes.json();
          const newTotal = Number(countData.totalCount) || 0;
          setActiveNotificationCount(newTotal);
          if (lastNotifCountRef.current !== null && lastNotifCountRef.current === newTotal) {
            return;
          }
          lastNotifCountRef.current = newTotal;
        }

        const res = await fetch(`/api/tasks?assigneeId=${currentUser.id}`, {
          headers,
          cache: 'no-store',
        });
        let activeTasks: any[] = [];
        if (res.ok) {
          const tasks: any[] = await res.json();
          if (Array.isArray(tasks)) {
            const closedStatuses = new Set(['DONE', 'COMPLETED', 'ARCHIVED', 'REJECTED', 'CANCELLED', 'DECLINED', 'DOCS_SUBMITTED']);
            activeTasks = tasks.filter((t) => !closedStatuses.has(t.status));
            const currentIds = new Set(activeTasks.map((t) => t.id));
            if (knownTaskIdsRef.current === null) {
              knownTaskIdsRef.current = currentIds;
            } else {
              const newTasks = activeTasks.filter((t) => !knownTaskIdsRef.current!.has(t.id));
              knownTaskIdsRef.current = currentIds;
              if (newTasks.length > 0) {
                playNotificationSound();
                for (const nt of newTasks) {
                  const title = `Новая задача в AE Project Manager: ${nt.name}`;
                  showToast(`🔔 ${title}`, 'info');
                  if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
                    try {
                      new Notification('AE Project Manager', { body: title });
                    } catch {
                      // Ignore Notification constructor errors
                    }
                  }
                }
              }
            }
          }
        }

        if (currentUser.role === 'CHIEF_ACCOUNTANT') {
          const [purRes, tripRes] = await Promise.all([
            fetch('/api/purchases?limit=50', { headers, cache: 'no-store' }),
            fetch('/api/trips?limit=50', { headers, cache: 'no-store' }),
          ]);
          const paymentItems: { key: string; label: string }[] = [];

          if (purRes.ok) {
            const purData: any = await purRes.json();
            const purchases: any[] = Array.isArray(purData) ? purData : (Array.isArray(purData?.items) ? purData.items : []);
            if (purchases.length > 0) {
              for (const p of purchases) {
                if (p.status === 'APPROVED_FOR_PAYMENT') {
                  paymentItems.push({
                    key: `pur_${p.id}`,
                    label: `Счет на оплату по заявке #${p.id}: ${p.title}`,
                  });
                }
                if (Array.isArray(p.invoices)) {
                  for (const inv of p.invoices) {
                    if (inv.status === 'APPROVED_FOR_PAYMENT') {
                      paymentItems.push({
                        key: `inv_${inv.id}`,
                        label: `Счет #${inv.id} по заявке #${p.id}: ${inv.supplierName || p.title}`,
                      });
                    }
                  }
                }
              }
            }
          }

          if (tripRes.ok) {
            const tripData: any = await tripRes.json();
            const trips: any[] = Array.isArray(tripData) ? tripData : (Array.isArray(tripData?.items) ? tripData.items : []);
            if (trips.length > 0) {
              for (const t of trips) {
                if (t.status === 'DOCS_READY') {
                  paymentItems.push({
                    key: `trip_${t.id}`,
                    label: `Командировка #${t.id} ожидает оплаты (${t.employee?.name || t.destination})`,
                  });
                }
              }
            }
          }

          const currentPayKeys = new Set(paymentItems.map((it) => it.key));
          if (knownPaymentKeysRef.current === null) {
            knownPaymentKeysRef.current = currentPayKeys;
          } else {
            const newPayItems = paymentItems.filter((it) => !knownPaymentKeysRef.current!.has(it.key));
            knownPaymentKeysRef.current = currentPayKeys;
            if (newPayItems.length > 0) {
              playNotificationSound();
              for (const np of newPayItems) {
                showToast(`💳 ${np.label}`, 'info');
                if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
                  try {
                    new Notification('AE Project Manager — Оплата', { body: np.label });
                  } catch {
                    // Ignore Notification constructor errors
                  }
                }
              }
            }
          }

          setActiveNotificationCount(Math.max(activeTasks.length, paymentItems.length));
        } else if (currentUser.role === 'WAREHOUSE') {
          const purRes = await fetch('/api/purchases?limit=50', { headers, cache: 'no-store' });
          const warehouseItems: { key: string; label: string }[] = [];
          if (purRes.ok) {
            const purData: any = await purRes.json();
            const purchases: any[] = Array.isArray(purData) ? purData : (Array.isArray(purData?.items) ? purData.items : []);
            if (purchases.length > 0) {
              for (const p of purchases) {
                if (p.isService) continue;
                const hasRemainingItems =
                  Array.isArray(p.items) &&
                  p.items.some((it: any) => (Number(it.deliveredQty) || 0) < (Number(it.quantity) || 0));
                if (p.status === 'IN_TRANSIT' || (p.status === 'PARTIALLY_DELIVERED' && (hasRemainingItems || !p.items?.length))) {
                  warehouseItems.push({
                    key: `wh_pur_${p.id}`,
                    label: `Груз в пути по заявке #${p.id}: ${p.title}`,
                  });
                }
              }
            }
          }

          const currentWhKeys = new Set(warehouseItems.map((it) => it.key));
          if (knownPaymentKeysRef.current === null) {
            knownPaymentKeysRef.current = currentWhKeys;
          } else {
            const newWhItems = warehouseItems.filter((it) => !knownPaymentKeysRef.current!.has(it.key));
            knownPaymentKeysRef.current = currentWhKeys;
            if (newWhItems.length > 0) {
              playNotificationSound();
              for (const nw of newWhItems) {
                showToast(`🚚 ${nw.label}`, 'info');
                if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
                  try {
                    new Notification('AE Project Manager — Приемка на склад', { body: nw.label });
                  } catch {
                    // Ignore Notification constructor errors
                  }
                }
              }
            }
          }

          setActiveNotificationCount(Math.max(activeTasks.length, warehouseItems.length));
        } else if (currentUser.role === 'MANAGER') {
          const userDept = (currentUser as any).department;
          const [purRes, tripRes] = await Promise.all([
            fetch('/api/purchases?limit=50', { headers, cache: 'no-store' }),
            fetch('/api/trips?limit=50', { headers, cache: 'no-store' }),
          ]);
          let pendingApprovalsCount = 0;
          if (purRes.ok) {
            const purData: any = await purRes.json();
            const purchases: any[] = Array.isArray(purData) ? purData : (Array.isArray(purData?.items) ? purData.items : []);
            if (purchases.length > 0) {
              pendingApprovalsCount += purchases.filter(
                (p) =>
                  p.status === 'PENDING_DEPARTMENT_HEAD' &&
                  !p.deptHeadApprovedAt &&
                  (!userDept || userDept === 'GENERAL' || p.department === userDept)
              ).length;
            }
          }
          if (tripRes.ok) {
            const tripData: any = await tripRes.json();
            const trips: any[] = Array.isArray(tripData) ? tripData : (Array.isArray(tripData?.items) ? tripData.items : []);
            if (trips.length > 0) {
              pendingApprovalsCount += trips.filter(
                (t) =>
                  t.status === 'PENDING_DEPARTMENT_HEAD' &&
                  !t.deptHeadApprovedAt &&
                  (!userDept || userDept === 'GENERAL' || t.department === userDept)
              ).length;
            }
          }
          setActiveNotificationCount(Math.max(activeTasks.length, pendingApprovalsCount));
        } else {
          setActiveNotificationCount(activeTasks.length);
        }
      } catch {
        // Ignore polling errors
      }
    };

    checkNewTasks(true);
    const timer = setInterval(() => checkNewTasks(true), 120000);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkNewTasks(false);
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [currentUser?.id, currentUser?.role, adminPassword, loginUserId, showToast]);

  const [isInitialLoading, setIsInitialLoading] = useState(false);
  const [isAddingUser, setIsAddingUser] = useState(false);

  // Fetch initial data
  const refreshData = async (forceRefReload = false) => {
    const pass = adminPassword || localStorage.getItem('ae_admin_password') || '';
    const login = loginUserId || localStorage.getItem('ae_auth_login') || '';
    if (!pass) return;

    const REF_CACHE_KEY = 'ae_ref_cache_v1';
    const REF_TTL_MS = 10 * 60 * 1000;
    let usedRefCache = false;
    if (!forceRefReload && typeof window !== 'undefined') {
      try {
        const raw = localStorage.getItem(REF_CACHE_KEY) || sessionStorage.getItem(REF_CACHE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && Date.now() - Number(parsed.ts || 0) < REF_TTL_MS && Array.isArray(parsed.projects) && Array.isArray(parsed.users)) {
            if (projects.length === 0) setProjects(parsed.projects);
            if (users.length === 0) setUsers(parsed.users);
            usedRefCache = true;
          }
        }
      } catch {
        // ignore invalid cache
      }
    }

    if (projects.length === 0 && !usedRefCache) setIsInitialLoading(true);
    try {
      const headers = { 
        'x-auth-login': login,
        'x-auth-password': pass,
        'x-admin-password': pass 
      };
      const expectedAdmin = process.env.NEXT_PUBLIC_ADMIN_PASSWORD || 'AE_ADMIN_2026';
      const isAdmin = pass === expectedAdmin;

      const fetchProjectsAndUsers = !usedRefReloadNeeded(usedRefCache);
      function usedRefReloadNeeded(cached: boolean) {
        return cached;
      }

      const requests: Promise<any>[] = [
        fetchProjectsAndUsers ? fetch('/api/projects', { headers, cache: 'no-store' }).then(r => r.json()) : Promise.resolve(null),
        fetchProjectsAndUsers ? fetch('/api/users', { headers, cache: 'no-store' }).then(r => r.json()) : Promise.resolve(null),
        fetch('/api/purchases?limit=25', { headers, cache: 'no-store' }).then(r => r.json()).catch(() => [])
      ];

      if (isAdmin) {
        requests.push(
          fetch('/api/alerts', { headers }).then(r => r.json()),
          fetch('/api/audit', { headers }).then(r => r.json())
        );
      }

      const results = await Promise.all(requests);
      const [pRes, uRes, purRes, aRes, auditRes] = results;

      if (Array.isArray(pRes)) setProjects(pRes);
      if (Array.isArray(uRes)) setUsers(uRes);
      if (Array.isArray(pRes) && Array.isArray(uRes) && typeof window !== 'undefined') {
        try {
          const payload = JSON.stringify({ ts: Date.now(), projects: pRes, users: uRes });
          localStorage.setItem(REF_CACHE_KEY, payload);
          sessionStorage.setItem(REF_CACHE_KEY, payload);
        } catch {
          // ignore storage quota errors
        }
      }
      const purList = Array.isArray(purRes) ? purRes : (Array.isArray(purRes?.items) ? purRes.items : null);
      if (purList) setSupplyPurchases(purList);
      if (isAdmin) {
        if (Array.isArray(aRes)) setAlerts(aRes);
        if (Array.isArray(auditRes)) setAuditLogs(auditRes);
      }
    } catch (error) {
      console.error('Failed to load data:', error);
    } finally {
      setIsInitialLoading(false);
    }
  };

  const handleDashboardPurchaseDecision = async (
    pur: any,
    targetStatus: 'APPROVED_FOR_PAYMENT' | 'APPROVED_EXPENSE' | 'REJECTED',
    skipConfirm = false
  ): Promise<boolean> => {
    if (!skipConfirm && targetStatus === 'REJECTED') {
      if (!window.confirm(`Отклонить заявку #${pur.id}?`)) return false;
    }
    let pinCode: string | undefined;
    if (targetStatus === 'APPROVED_FOR_PAYMENT' && Number(pur.amount) >= 500000) {
      const entered = window.prompt(
        `🔒 Крупная сумма счёта (${formatMoney(Number(pur.amount))} превышает 500 000 ₸).\nВведите ваш персональный 4-значный ПИН-код:`
      );
      if (!entered) return false;
      pinCode = entered.trim();
    }
    const pass = adminPassword || localStorage.getItem('ae_admin_password') || '';
    const login = localStorage.getItem('ae_auth_login') || currentUser?.login || '';
    try {
      const res = await fetch('/api/purchases', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-password': pass,
          'x-auth-password': pass,
          'x-auth-login': login,
        },
        body: JSON.stringify({ id: pur.id, status: targetStatus, ...(pinCode ? { pinCode } : {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || 'Ошибка при обновлении статуса', 'error');
        return false;
      }
      setSupplyPurchases((prev) => prev.map((x) => (x.id === pur.id ? { ...x, ...data } : x)));
      showToast(
        targetStatus === 'REJECTED'
          ? '✅ Заявка отклонена'
          : '✅ Счёт утверждён и передан в бухгалтерию',
        'success'
      );
      return true;
    } catch {
      showToast('Ошибка сети при обновлении статуса', 'error');
      return false;
    }
  };

  const openDashboardInvoicePreview = (pur: any) => {
    const rawFile = pur.invoiceFileUrl || pur.fileUrl;
    if (!rawFile) return;
    const rawInvUrl = String(rawFile).startsWith('data:')
      ? `/api/purchases/invoice-file?id=${pur.id}`
      : formatTelegramOrFileUrl(rawFile);
    const isApproved = [
      'APPROVED_FOR_PAYMENT',
      'PAID_AND_ORDERED',
      'PAID',
      'POA_ISSUED',
      'IN_TRANSIT',
      'PARTIALLY_DELIVERED',
      'RECEIVED_PENDING_DOCS',
      'DELIVERED',
      'COMPLETED',
    ].includes(pur.status);
    const cachedStamped = isApproved && pur.stampedFileUrl ? pur.stampedFileUrl : null;
    const isDirector = canFinancialApprove(currentUser);
    const subtitle = `Заявка #${pur.id} · ${pur.project?.name || 'Без проекта'} · ${pur.supplierName || pur.requester?.name || 'Поставщик не указан'} · ${Number(pur.amount) > 0 ? formatMoney(Number(pur.amount)) : 'Сумма не указана'}`;

    setDashboardPreviewFile({
      url: cachedStamped || (isApproved && pur.invoiceFileUrl ? `/api/purchases/invoice-stamped/${pur.id}` : rawInvUrl),
      downloadUrl: cachedStamped || (isApproved && pur.invoiceFileUrl ? `/api/purchases/invoice-stamped/${pur.id}` : undefined),
      fallbackUrl: rawInvUrl,
      title: `📄 Счёт поставщика (Заявка #${pur.id})`,
      subtitle,
      directorAction:
        isDirector && pur.status === 'PENDING_PAYMENT_APPROVAL'
          ? {
              approveLabel: '✅ Утвердить к оплате',
              rejectLabel: '❌ Отклонить',
              onApprove: () => handleDashboardPurchaseDecision(pur, 'APPROVED_FOR_PAYMENT', true),
              onReject: () => handleDashboardPurchaseDecision(pur, 'REJECTED', false),
            }
          : isDirector && pur.status === 'PENDING_EXPENSE'
            ? {
                approveLabel: '✅ Одобрить подотчёт',
                rejectLabel: '❌ Отклонить',
                onApprove: () => handleDashboardPurchaseDecision(pur, 'APPROVED_EXPENSE', true),
                onReject: () => handleDashboardPurchaseDecision(pur, 'REJECTED', false),
              }
            : null,
    });
  };

  // Fetch data whenever password changes
  useEffect(() => {
    if (adminPassword) {
      refreshData();
    }
  }, [adminPassword]);

  // Load session & theme from localStorage on mount
  useEffect(() => {
    const savedTheme = localStorage.getItem('ae_theme') as 'dark' | 'light' | null;
    if (savedTheme === 'light' || savedTheme === 'dark') {
      setTheme(savedTheme);
      document.documentElement.setAttribute('data-theme', savedTheme);
    }

    try {
      const savedExpanded = localStorage.getItem('ae_dashboard_expanded_projects');
      if (savedExpanded) {
        const parsed = JSON.parse(savedExpanded);
        if (Array.isArray(parsed)) setExpandedProjectIds(parsed.map(Number).filter(n => !isNaN(n)));
      }
    } catch {}

    const savedUser = localStorage.getItem('ae_current_user');
    const savedPassword = localStorage.getItem('ae_admin_password');
    if (savedUser) {
      try {
        const u = JSON.parse(savedUser);
        setCurrentUser(u);
        if (u.login) {
          localStorage.setItem('ae_auth_login', u.login);
        } else if (u.id === 0) {
          localStorage.setItem('ae_auth_login', 'admin');
        }
        if (savedPassword) {
          setAdminPassword(savedPassword);
        }
        setShowLoginModal(false);
        if (u.role === 'MANAGER' && (u.department === 'KIPIA' || u.department === 'ELECTRIC')) {
          setTaskDeptFilter(u.department);
          setTaskDepartment(u.department);
        }
        if (u.role === 'ADMIN' || u.role === 'MANAGER' || u.role === 'SUPPLY') {
          setActiveTab('dashboard');
        } else if (u.role === 'ACCOUNTANT' || u.role === 'CHIEF_ACCOUNTANT') {
          setActiveTab('accounting');
        } else if (u.role === 'WAREHOUSE') {
          setActiveTab('tools');
        } else {
          setActiveTab('my-tasks');
        }
      } catch (e) {
        console.error(e);
      }
    }
  }, []);

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    localStorage.setItem('ae_theme', next);
    document.documentElement.setAttribute('data-theme', next);
  };

  const handleLogout = () => {
    localStorage.removeItem('ae_current_user');
    localStorage.removeItem('ae_admin_password');
    localStorage.removeItem('ae_auth_login');
    setCurrentUser(null);
    setAdminPassword('');
    setShowLoginModal(true);
    setLoginUserId('');
    setLoginPassword('');
    setLoginError('');
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!loginUserId && !loginPassword) {
      setLoginError('Пожалуйста, введите логин и пароль.');
      return;
    }
    
    try {
      const res = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ login: loginUserId, password: loginPassword })
      });
      const data = await res.json();
      
      if (!res.ok) {
        setLoginError(data.error || 'Ошибка авторизации');
        return;
      }

      setCurrentUser(data);
      // We store the password in state to pass it to APIs. In a real app we'd use a JWT.
      setAdminPassword(loginPassword); 
      // Also store login in localStorage so refreshData can use it
      localStorage.setItem('ae_auth_login', data.login || loginUserId);

      localStorage.setItem('ae_current_user', JSON.stringify(data));
      localStorage.setItem('ae_admin_password', loginPassword);
      
      if (data.role === 'ADMIN' || data.role === 'MANAGER' || data.role === 'SUPPLY') {
        setActiveTab('dashboard');
      } else if (data.role === 'ACCOUNTANT' || data.role === 'CHIEF_ACCOUNTANT') {
        setActiveTab('accounting');
      } else if (data.role === 'WAREHOUSE') {
        setActiveTab('tools');
      } else {
        setActiveTab('my-tasks');
      }
      
      setShowLoginModal(false);
      setLoginError('');
    } catch (err) {
      console.error(err);
      setLoginError('Ошибка сети');
    }
  };

  // Scroll to bottom of chat
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [phoneMessages]);

  // Handle phone select and simulate /start
  const handlePhoneChange = async (phoneVal: string) => {
    setSelectedPhone(phoneVal);
    setPhoneMessages([]);
    if (!phoneVal) return;

    // Local echo
    setPhoneMessages([{ sender: 'user', text: '/start' }]);

    try {
      const res = await fetch('/api/simulate-bot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: phoneVal, text: '/start' }),
      });
      const data = await res.json();
      setPhoneMessages(prev => [
        ...prev,
        { sender: 'bot', text: data.replyText, keyboard: data.keyboard }
      ]);
    } catch (err) {
      console.error(err);
    }
  };

  // Simulate sending a text command (/tasks or custom text)
  const sendSimMessage = async (textToSend: string) => {
    if (!selectedPhone) return;
    const cleanText = textToSend.trim();
    if (!cleanText) return;

    setInputText('');
    setPhoneMessages(prev => [...prev, { sender: 'user', text: cleanText }]);

    const isCustomText = !cleanText.startsWith('/');
    if (isCustomText) {
      setIsAiLoading(true);
    }

    try {
      const res = await fetch('/api/simulate-bot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: selectedPhone, text: cleanText }),
      });
      const data = await res.json();
      
      setPhoneMessages(prev => [
        ...prev,
        { sender: 'bot', text: data.replyText, keyboard: data.keyboard }
      ]);
      
      // Update UI data instantly
      refreshData();
    } catch (err) {
      console.error(err);
    } finally {
      setIsAiLoading(false);
    }
  };

  // Handle clicking inline button inside mock chat
  const handleInlineClick = async (callbackData: string, buttonText: string) => {
    if (!selectedPhone) return;
    
    setPhoneMessages(prev => [...prev, { sender: 'user', text: buttonText }]);

    try {
      const res = await fetch('/api/simulate-bot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: selectedPhone, text: callbackData }),
      });
      const data = await res.json();
      
      setPhoneMessages(prev => [
        ...prev,
        { sender: 'bot', text: data.replyText, keyboard: data.keyboard }
      ]);
      
      refreshData();
    } catch (err) {
      console.error(err);
    } finally {
      setIsAddingUser(false);
    }
  };

  // Resolve Alert from GIP panel
  const handleResolveAlert = async (alertId: number) => {
    try {
      await fetch('/api/alerts', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'x-admin-password': adminPassword || '', 'x-auth-password': adminPassword || '', 'x-auth-login': localStorage.getItem('ae_auth_login') || '' },
        body: JSON.stringify({ alertId, status: 'RESOLVED' }),
      });
      refreshData();
    } catch (err) {
      console.error(err);
    } finally {
      setIsAddingUser(false);
    }
  };

  // Create Project
  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!projectName) return;
    try {
      await fetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-password': adminPassword || '', 'x-auth-password': adminPassword || '', 'x-auth-login': localStorage.getItem('ae_auth_login') || '' },
        body: JSON.stringify({
          name: projectName,
          description: projectDesc,
          status: projectStatus,
          budget: projectBudget ? parseFloat(projectBudget) : null,
          managerId: projectManagerId || null
        }),
      });
      setProjectName('');
      setProjectDesc('');
      setProjectStatus('DESIGN');
      setProjectBudget('');
      setProjectManagerId('');
      refreshData();
      setActiveTab('dashboard');
    } catch (err) {
      console.error(err);
    }
  };

  // Start Editing Project
  const startEditingProject = (project: Project) => {
    setEditingProjectId(project.id);
    setEditProjectName(project.name);
    setEditProjectDesc(project.description || '');
    setEditProjectStatus(project.status);
    setEditProjectBudget(project.budget ? project.budget.toString() : '');
    setEditProjectManagerId(project.managerId ? project.managerId.toString() : '');
  };

  // Save Project Edit
  const handleSaveProjectEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProjectId || !editProjectName) return;
    try {
      await fetch('/api/projects', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'x-admin-password': adminPassword || '', 'x-auth-password': adminPassword || '', 'x-auth-login': localStorage.getItem('ae_auth_login') || '' },
        body: JSON.stringify({
          projectId: editingProjectId,
          name: editProjectName,
          description: editProjectDesc,
          status: editProjectStatus,
          budget: editProjectBudget ? parseFloat(editProjectBudget) : null,
          managerId: editProjectManagerId || null
        }),
      });
      setEditingProjectId(null);
      refreshData();
    } catch (err) {
      console.error(err);
    } finally {
      setIsAddingUser(false);
    }
  };

  // Create Task
  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!taskName || !taskProjectId) return;
    try {
      await fetch('/api/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-password': adminPassword || '', 'x-auth-password': adminPassword || '', 'x-auth-login': localStorage.getItem('ae_auth_login') || '' },
        body: JSON.stringify({
          projectId: taskProjectId,
          name: taskName,
          description: taskDesc,
          department: taskDepartment,
          assigneeIds: taskAssignedIds.map(Number),
          cost: taskCost ? parseFloat(taskCost) : null
        }),
      });
      setTaskName('');
      setTaskDesc('');
      setTaskProjectId('');
      setTaskAssignedIds([]);
      setTaskCost('');
      setTaskDepartment(
        currentUser?.role === 'MANAGER' && (currentUser.department === 'KIPIA' || currentUser.department === 'ELECTRIC')
          ? currentUser.department
          : 'GENERAL'
      );
      refreshData();
      setActiveTab('dashboard');
    } catch (err) {
      console.error(err);
    }
  };

  const [mergeSourceProject, setMergeSourceProject] = useState<Project | null>(null);
  const [mergeTargetId, setMergeTargetId] = useState<string>('');
  const [isMergingProject, setIsMergingProject] = useState(false);
  const [isCleaningBlobs, setIsCleaningBlobs] = useState(false);
  const [blobCleanupResult, setBlobCleanupResult] = useState<string | null>(null);
  const [blobPreviewData, setBlobPreviewData] = useState<{
    totalChecked: number;
    referencedCount: number;
    candidatesCount: number;
    totalSizeMb: string;
    candidates: { url: string; pathname: string; uploadedAt: string; sizeKb: number; sizeMb: string }[];
  } | null>(null);
  const [blobBackupConfirmed, setBlobBackupConfirmed] = useState(false);
  const [isDownloadingBlobZip, setIsDownloadingBlobZip] = useState(false);
  const [backupLoadingType, setBackupLoadingType] = useState<'excel' | 'zip' | null>(null);

  const handleDownloadFullBackup = async (type: 'excel' | 'zip') => {
    if (backupLoadingType) return;
    setBackupLoadingType(type);
    try {
      const res = await fetch(`/api/admin/backup?type=${type}`, {
        headers: {
          'x-admin-password': adminPassword || '',
          'x-auth-password': adminPassword || '',
          'x-auth-login': localStorage.getItem('ae_auth_login') || '',
        },
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        showToast(data.error || 'Не удалось сформировать резервную копию', 'error');
        return;
      }
      const blob = await res.blob();
      const dateStr = new Date().toISOString().slice(0, 10);
      const filename = type === 'excel'
        ? `AE_Project_Manager_Backup_${dateStr}.xlsx`
        : `AE_Project_Manager_Docs_${dateStr}.zip`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast(
        type === 'excel' ? '📊 Excel-бэкап базы данных скачан' : '🗂️ Архив актуальных документов скачан',
        'success'
      );
    } catch (err) {
      console.error(err);
      showToast('Ошибка сети при выгрузке резервной копии', 'error');
    } finally {
      setBackupLoadingType(null);
    }
  };

  const handleCheckBlobsDryRun = async () => {
    setIsCleaningBlobs(true);
    setBlobCleanupResult(null);
    setBlobBackupConfirmed(false);
    try {
      const res = await fetch('/api/admin/cleanup-blobs', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-password': adminPassword || '',
          'x-auth-password': adminPassword || '',
          'x-auth-login': localStorage.getItem('ae_auth_login') || '',
        },
        body: JSON.stringify({ dryRun: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || 'Не удалось проверить хранилище Blob', 'error');
        return;
      }
      setBlobPreviewData(data);
    } catch (err) {
      console.error(err);
      showToast('Ошибка сети при проверке Blob', 'error');
    } finally {
      setIsCleaningBlobs(false);
    }
  };

  const handleDownloadOrphanBlobsZip = async () => {
    if (!blobPreviewData || blobPreviewData.candidatesCount === 0 || isDownloadingBlobZip) return;
    setIsDownloadingBlobZip(true);
    try {
      const res = await fetch('/api/admin/cleanup-blobs', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-password': adminPassword || '',
          'x-auth-password': adminPassword || '',
          'x-auth-login': localStorage.getItem('ae_auth_login') || '',
        },
        body: JSON.stringify({ action: 'DOWNLOAD_ZIP' }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        showToast(data.error || 'Не удалось скачать ZIP-архив файлов', 'error');
        return;
      }
      const blob = await res.blob();
      const dateStr = new Date().toISOString().slice(0, 10);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `vercel_blob_orphans_${dateStr}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setBlobBackupConfirmed(true);
      showToast('📥 ZIP-страховка найденых файлов скачана', 'success');
    } catch (err) {
      console.error(err);
      showToast('Ошибка сети при скачивании ZIP-архива', 'error');
    } finally {
      setIsDownloadingBlobZip(false);
    }
  };

  const handleConfirmCleanupBlobs = async () => {
    if (!blobPreviewData || blobPreviewData.candidatesCount === 0) return;
    if (!blobBackupConfirmed) {
      showToast('Поставьте галочку подтверждения перед удалением файлов', 'error');
      return;
    }
    setIsCleaningBlobs(true);
    try {
      const res = await fetch('/api/admin/cleanup-blobs', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-password': adminPassword || '',
          'x-auth-password': adminPassword || '',
          'x-auth-login': localStorage.getItem('ae_auth_login') || '',
        },
        body: JSON.stringify({ dryRun: false, confirmedBackup: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || 'Не удалось очистить хранилище Blob', 'error');
        return;
      }
      setBlobPreviewData(null);
      setBlobCleanupResult(data.message || 'Очистка завершена');
      showToast(data.message || 'Очистка Blob завершена', 'success');
      refreshData();
    } catch (err) {
      console.error(err);
      showToast('Ошибка сети при очистке Blob', 'error');
    } finally {
      setIsCleaningBlobs(false);
    }
  };

  const openMergeProjectModal = (proj: Project) => {
    setMergeSourceProject(proj);
    const firstOther = projects.find((p) => p.id !== proj.id);
    setMergeTargetId(firstOther ? String(firstOther.id) : '');
  };

  const handleMergeProjects = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mergeSourceProject || !mergeTargetId) return;
    const targetProj = projects.find((p) => p.id === Number(mergeTargetId));
    if (!targetProj) return;
    if (!window.confirm(`Перенести все закупки, командировки, задачи и смету из «${mergeSourceProject.name}» в «${targetProj.name}» и удалить дубликат «${mergeSourceProject.name}»?`)) {
      return;
    }
    setIsMergingProject(true);
    try {
      const res = await fetch('/api/projects/merge', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-password': adminPassword || '',
          'x-auth-password': adminPassword || '',
          'x-auth-login': localStorage.getItem('ae_auth_login') || '',
        },
        body: JSON.stringify({
          sourceProjectId: mergeSourceProject.id,
          targetProjectId: Number(mergeTargetId),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.error || 'Не удалось объединить проекты', 'error');
        return;
      }
      const m = data.moved || {};
      showToast(
        `✅ Перенесено в «${targetProj.name}»: закупок ${m.purchasesCount || 0}, командировок ${m.tripsCount || 0}, задач ${m.tasksCount || 0}`,
        'success'
      );
      setMergeSourceProject(null);
      setMergeTargetId('');
      refreshData();
    } catch (err) {
      console.error(err);
      showToast('Ошибка сети при объединении проектов', 'error');
    } finally {
      setIsMergingProject(false);
    }
  };

  // Delete Project
  const handleDeleteProject = async (project: Project) => {
    const pCnt = project._count?.purchaseRequests || 0;
    const trCnt = project._count?.businessTrips || 0;
    const tCnt = project._count?.tasks ?? project.tasks?.length ?? 0;
    const eCnt = project._count?.estimateItems || 0;
    if (pCnt > 0 || trCnt > 0 || tCnt > 0 || eCnt > 0) {
      if (
        window.confirm(
          `⚠️ В проекте «${project.name}» есть связанные данные:\n` +
          `• Закупок ТМЦ/услуг: ${pCnt}\n` +
          `• Командировок: ${trCnt}\n` +
          `• Задач: ${tCnt}\n` +
          `• Позиций сметы: ${eCnt}\n\n` +
          `При удалении закупки, задачи и смета будут удалены безвозвратно!\n\n` +
          `Нажмите «ОК», чтобы открыть «🔀 Объединить» и перенести всё в основной проект.`
        )
      ) {
        openMergeProjectModal(project);
      }
      return;
    }
    if (!window.confirm(`Вы уверены, что хотите удалить пустой проект «${project.name}»?`)) return;
    try {
      await fetch(`/api/projects?projectId=${project.id}`, {
        method: 'DELETE',
        headers: { 'x-admin-password': adminPassword || '', 'x-auth-password': adminPassword || '', 'x-auth-login': localStorage.getItem('ae_auth_login') || '' }
      });
      refreshData();
    } catch (err) {
      console.error(err);
    } finally {
      setIsAddingUser(false);
    }
  };

  // Start Editing Task
  const startEditingTask = (task: Task) => {
    setEditingTaskId(task.id);
    setEditTaskName(task.name);
    setEditTaskDesc(task.description || '');
    setEditTaskStatus(task.status);
    setEditTaskDepartment((['KIPIA', 'ELECTRIC', 'GENERAL'].includes(task.department || '') ? task.department : 'GENERAL') as 'KIPIA' | 'ELECTRIC' | 'GENERAL');
    setEditTaskCost(task.cost ? task.cost.toString() : '');
    setEditTaskAssignedIds(task.assignees.map(a => a.id.toString()));
  };

  // Save Task Edit
  const handleSaveTaskEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTaskId || !editTaskName) return;
    try {
      await fetch('/api/tasks', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'x-admin-password': adminPassword || '', 'x-auth-password': adminPassword || '', 'x-auth-login': localStorage.getItem('ae_auth_login') || '' },
        body: JSON.stringify({
          taskId: editingTaskId,
          name: editTaskName,
          description: editTaskDesc,
          status: editTaskStatus,
          department: editTaskDepartment,
          cost: editTaskCost ? parseFloat(editTaskCost) : null,
          assigneeIds: editTaskAssignedIds.map(Number)
        }),
      });
      setEditingTaskId(null);
      refreshData();
    } catch (err) {
      console.error(err);
    } finally {
      setIsAddingUser(false);
    }
  };

  // Delete Task
  const handleDeleteTask = async (taskId: number) => {
    if (!window.confirm('Вы уверены, что хотите удалить эту задачу?')) return;
    try {
      await fetch(`/api/tasks?taskId=${taskId}`, {
        method: 'DELETE',
        headers: { 'x-admin-password': adminPassword || '', 'x-auth-password': adminPassword || '', 'x-auth-login': localStorage.getItem('ae_auth_login') || '' }
      });
      refreshData();
    } catch (err) {
      console.error(err);
    } finally {
      setIsAddingUser(false);
    }
  };

  // Start Editing User
  const startEditingUser = (user: User) => {
    setEditingUserId(user.id);
    setEditUserName(user.name);
    setEditUserPhone(user.phone || '');
    setEditUserRole(user.role);
    setEditUserDepartment(user.department || 'GENERAL');
    setEditUserTitle(user.title || '');
    setEditUserLogin((user as any).login || '');
    setEditUserPassword(''); // never populate password back
    setEditUserPinCode((user as any).pinCode || '');
    setEditUserIsActive(user.isActive);
    setShowUserModal(true);
  };

  // Save User Edit
  const handleSaveUserEdit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!editingUserId || !editUserName) return;
    try {
      await fetch('/api/users', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'x-admin-password': adminPassword || '', 'x-auth-password': adminPassword || '', 'x-auth-login': localStorage.getItem('ae_auth_login') || '' },
        body: JSON.stringify({
          userId: editingUserId,
          name: editUserName,
          phone: editUserPhone || null,
          role: editUserRole,
          department: editUserRole === 'MANAGER' ? editUserDepartment : null,
          title: editUserTitle || null,
          login: editUserLogin || null,
          password: editUserPassword || undefined,
          pinCode: editUserPinCode || null,
          isActive: editUserIsActive
        }),
      });
      setEditingUserId(null);
      setShowUserModal(false);
      refreshData();
    } catch (err) {
      console.error(err);
    } finally {
      setIsAddingUser(false);
    }
  };

  // Toggle User Active (Archive/Restore)
  const handleToggleUserActive = async (user: User) => {
    const actionText = user.isActive ? 'архивировать' : 'восстановить';
    if (!window.confirm(`Вы уверены, что хотите ${actionText} сотрудника ${user.name}?`)) return;
    try {
      await fetch('/api/users', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'x-admin-password': adminPassword || '', 'x-auth-password': adminPassword || '', 'x-auth-login': localStorage.getItem('ae_auth_login') || '' },
        body: JSON.stringify({
          userId: user.id,
          isActive: !user.isActive
        }),
      });
      refreshData();
    } catch (err) {
      console.error(err);
    } finally {
      setIsAddingUser(false);
    }
  };

  // Delete User
  const handleDeleteUser = async (userId: number) => {
    if (!window.confirm('Вы уверены, что хотите удалить этого сотрудника?')) return;
    try {
      await fetch(`/api/users?userId=${userId}`, {
        method: 'DELETE',
        headers: { 'x-admin-password': adminPassword || '', 'x-auth-password': adminPassword || '', 'x-auth-login': localStorage.getItem('ae_auth_login') || '' }
      });
      refreshData();
    } catch (err) {
      console.error(err);
    } finally {
      setIsAddingUser(false);
    }
  };

  // Create User
  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUserName || !newUserRole || isAddingUser) return;
    setIsAddingUser(true);
    try {
      await fetch('/api/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-password': adminPassword || '', 'x-auth-password': adminPassword || '', 'x-auth-login': localStorage.getItem('ae_auth_login') || '' },
        body: JSON.stringify({
          name: newUserName,
          phone: newUserPhone || null,
          role: newUserRole,
          department: newUserRole === 'MANAGER' ? newUserDepartment : null,
          title: newUserTitle || null,
          login: newUserLogin || null,
          password: newUserPassword || null,
          pinCode: newUserPinCode || null
        }),
      });
      setNewUserName('');
      setNewUserPhone('');
      setNewUserRole('ENGINEER');
      setNewUserDepartment('GENERAL');
      setNewUserTitle('');
      setNewUserLogin('');
      setNewUserPassword('');
      setNewUserPinCode('');
      refreshData();
    } catch (err) {
      console.error(err);
    } finally {
      setIsAddingUser(false);
    }
  };

  // CSV Export utility
  const exportToCSV = (filename: string, headers: string[], rows: any[][]) => {
    const csvContent = [
      headers.join(';'),
      ...rows.map(row => 
        row.map(val => {
          if (val === null || val === undefined) return '';
          const str = String(val).replace(/"/g, '""');
          return str.includes(';') || str.includes('\n') || str.includes('"') ? `"${str}"` : str;
        }).join(';')
      )
    ].join('\n');

    const blob = new Blob(['\ufeff' + csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);
    link.setAttribute('href', url);
    link.setAttribute('download', filename);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Export Projects CSV
  const handleExportProjects = () => {
    const headers = ['ID', 'Название проекта', 'Описание', 'Статус', 'Бюджет (₸)', 'Израсходовано (₸)', 'Остаток (₸)', 'Руководитель', 'Создан'];
    const rows = projects.map(p => {
      const totalSpent = p.tasks.reduce((sum, t) => sum + (t.cost || 0), 0);
      const remaining = p.budget ? p.budget - totalSpent : 0;
      return [
        p.id,
        p.name,
        p.description || '',
        p.status === 'DESIGN' ? 'Проектирование' : p.status === 'PURCHASE' ? 'Закупка' : p.status === 'ASSEMBLY' ? 'Сборка' : p.status === 'COMMISSIONING' ? 'Пусконаладка' : p.status === 'DONE' ? 'Завершен' : p.status,
        p.budget || 0,
        totalSpent,
        p.budget ? remaining : '—',
        p.manager ? p.manager.name : 'Не назначен',
        formatDate(p.createdAt)
      ];
    });
    exportToCSV('projects_report.csv', headers, rows);
  };

  // Export Users CSV
  const handleExportUsers = () => {
    const headers = ['ID', 'ФИО', 'Телефон', 'Должность', 'Роль', 'Статус'];
    const rows = users.map(u => [
      u.id,
      u.name,
      u.phone || '',
      u.title || '',
      u.role === 'ADMIN' ? 'Директор' : u.role === 'ENGINEER' ? 'Инженер' : 'Сборщик',
      u.isActive ? 'Активен' : 'В архиве'
    ]);
    exportToCSV('employees_report.csv', headers, rows);
  };

  // Export Tasks CSV
  const handleExportTasks = () => {
    const headers = ['ID', 'Название задачи', 'Описание', 'Проект', 'Исполнители', 'Должности исполнителей', 'Стоимость (₸)', 'Статус'];
    const allTasks: any[] = [];
    projects.forEach(p => {
      p.tasks.forEach(t => {
        allTasks.push({
          ...t,
          projectName: p.name
        });
      });
    });
    const rows = allTasks.map(t => [
      t.id,
      t.name,
      t.description || '',
      t.projectName,
      t.assignees && t.assignees.length > 0 ? t.assignees.map((a: any) => a.name).join(', ') : 'Не назначен',
      t.assignees && t.assignees.length > 0 ? t.assignees.map((a: any) => a.title || '').filter(Boolean).join(', ') : '',
      t.cost || 0,
      t.status === 'PENDING' ? 'Ожидает' : t.status === 'IN_PROGRESS' ? 'В работе' : t.status === 'OTK' ? 'В ОТК' : t.status === 'BLOCKED' ? 'Блок' : t.status === 'DONE' ? 'Готово' : t.status
    ]);
    exportToCSV('tasks_report.csv', headers, rows);
  };

  // Export Audit Logs to TXT (Формат Блокнота с поддержкой кириллицы UTF-8 BOM)
  const handleExportAuditLogsTxt = async () => {
    try {
      let logsToExport = auditLogs;
      // Try to fetch full history from API
      try {
        const headers = {
          'x-admin-password': adminPassword || '',
          'x-auth-password': adminPassword || '',
          'x-auth-login': localStorage.getItem('ae_auth_login') || ''
        };
        const res = await fetch('/api/audit?all=true', { headers });
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data) && data.length > 0) {
            logsToExport = data;
          }
        }
      } catch (e) {
        console.warn('Could not fetch all logs, using loaded state:', e);
      }

      if (!logsToExport || logsToExport.length === 0) {
        alert('Журнал действий пуст, нет записей для выгрузки.');
        return;
      }

      const nowStr = formatDateTime(new Date());
      let content = '========================================================================================\r\n';
      content += 'ЖУРНАЛ ДЕЙСТВИЙ И АУДИТА СИСТЕМЫ (AUDIT LOGS)\r\n';
      content += 'ТОО «АзияЭнергоАвтоматика»\r\n';
      content += `Дата выгрузки: ${nowStr}\r\n`;
      content += `Всего записей: ${logsToExport.length}\r\n`;
      content += '========================================================================================\r\n\r\n';

      logsToExport.forEach((log: any, index: number) => {
        const dt = formatDateTime(log.createdAt);
        const userName = log.user 
          ? `${log.user.name} (Роль: ${log.user.role}${log.user.title ? ', Должность: ' + log.user.title : ''})` 
          : 'Система / Мастер-Администратор';
        const action = log.action || 'ДЕЙСТВИЕ';
        const details = log.details || '—';

        content += `[${dt}] Запись #${log.id} (${index + 1} из ${logsToExport.length})\r\n`;
        content += `Пользователь: ${userName}\r\n`;
        content += `Действие:     ${action}\r\n`;
        content += `Детали:       ${details}\r\n`;
        content += '----------------------------------------------------------------------------------------\r\n';
      });

      const bom = '\uFEFF'; // UTF-8 BOM для безупречного открытия в Блокноте Windows
      const blob = new Blob([bom + content], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      const datePart = new Date().toISOString().split('T')[0];
      link.download = `Audit_Logs_${datePart}.txt`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error('Ошибка при выгрузке журнала аудита:', err);
      alert('Произошла ошибка при выгрузке журнала действий.');
    }
  };

  // CSV Import parser helper
  const parseCSVRow = (text: string, separator: string): string[] => {
    const result: string[] = [];
    let startIdx = 0;
    let inQuotes = false;

    for (let i = 0; i < text.length; i++) {
      if (text[i] === '"') {
        inQuotes = !inQuotes;
      } else if (text[i] === separator && !inQuotes) {
        let field = text.substring(startIdx, i).trim();
        if (field.startsWith('"') && field.endsWith('"')) {
          field = field.substring(1, field.length - 1).replace(/""/g, '"');
        }
        result.push(field);
        startIdx = i + 1;
      }
    }
    let lastField = text.substring(startIdx).trim();
    if (lastField.startsWith('"') && lastField.endsWith('"')) {
      lastField = lastField.substring(1, lastField.length - 1).replace(/""/g, '"');
    }
    result.push(lastField);
    return result;
  };

  // Handle CSV Import
  const handleImportCSV = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (evt) => {
      const text = evt.target?.result as string;
      if (!text) return;

      const lines = text.split('\n').map(line => line.trim()).filter(line => line.length > 0);
      if (lines.length < 2) {
        alert('Файл CSV пуст или содержит только одну строку.');
        return;
      }

      const separator = lines[0].includes(';') ? ';' : ',';
      
      let startIndex = 0;
      if (lines[0].toLowerCase().includes('фио') || lines[0].toLowerCase().includes('name') || lines[0].toLowerCase().includes('роль')) {
        startIndex = 1;
      }

      let successCount = 0;
      let errorCount = 0;

      for (let i = startIndex; i < lines.length; i++) {
        const row = parseCSVRow(lines[i], separator);
        if (row.length < 2) continue;

        const name = row[0]?.trim();
        const phone = row[1]?.trim();
        const title = row[2]?.trim();
        const roleInput = row[3]?.trim()?.toUpperCase();

        if (!name) continue;

        let role = 'ENGINEER';
        if (roleInput) {
          if (roleInput.includes('ADMIN') || roleInput.includes('ГИП') || roleInput.includes('ДИРЕКТОР') || roleInput.includes('РУКОВОД')) {
            role = 'ADMIN';
          } else if (roleInput.includes('ASSEMBLER') || roleInput.includes('СБОР') || roleInput.includes('МОНТАЖ')) {
            role = 'ASSEMBLER';
          }
        }

        try {
          const res = await fetch('/api/users', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-admin-password': adminPassword || '', 'x-auth-password': adminPassword || '', 'x-auth-login': localStorage.getItem('ae_auth_login') || '' },
            body: JSON.stringify({
              name,
              phone: phone || null,
              role,
              title: title || null
            })
          });
          if (res.ok) {
            successCount++;
          } else {
            errorCount++;
          }
        } catch (err) {
          console.error(err);
          errorCount++;
        }
      }

      alert(`Импорт завершен!\nУспешно добавлено сотрудников: ${successCount}\nОшибок (например, дубликаты номеров): ${errorCount}`);
      refreshData();
      e.target.value = '';
    };

    reader.readAsText(file, 'utf-8');
  };

  // Helper stats count
  const stats = {
    projectsCount: projects.length,
    activeTasks: projects.reduce((acc, p) => acc + p.tasks.filter(t => t.status !== 'DONE').length, 0),
    activeKipiaTasks: projects.reduce((acc, p) => acc + p.tasks.filter(t => t.status !== 'DONE' && (t.department || 'GENERAL') === 'KIPIA').length, 0),
    activeElectricTasks: projects.reduce((acc, p) => acc + p.tasks.filter(t => t.status !== 'DONE' && (t.department || 'GENERAL') === 'ELECTRIC').length, 0),
    activeGeneralTasks: projects.reduce((acc, p) => acc + p.tasks.filter(t => t.status !== 'DONE' && (t.department || 'GENERAL') === 'GENERAL').length, 0),
    blockedTasks: projects.reduce((acc, p) => acc + p.tasks.filter(t => t.status === 'BLOCKED').length, 0),
    completedTasks: projects.reduce((acc, p) => acc + p.tasks.filter(t => t.status === 'DONE').length, 0),
  };

  return (
    <div className="app-container">
      {/* 1. GIP Dashboard Panel */}
      <div className="dashboard-panel">
        <header className="dashboard-header !p-0 md:!px-6 md:!py-3">
          {(() => {
            const role = currentUser?.role;
            const navItems: { id: typeof activeTab; label: string; refresh?: boolean }[] = [];
            if (['ADMIN', 'CHIEF_ACCOUNTANT', 'ACCOUNTANT', 'MANAGER', 'SUPPLY'].includes(role || '')) {
              navItems.push({ id: 'dashboard', label: '📊 Дашборд' });
            }
            if (['ADMIN', 'MANAGER', 'CHIEF_ACCOUNTANT', 'SUPPLY'].includes(role || '')) {
              navItems.push({ id: 'forms', label: '➕ Добавить' });
            }
            if (['ADMIN', 'MANAGER', 'CHIEF_ACCOUNTANT'].includes(role || '')) {
              navItems.push({ id: 'alerts', label: `⚠️ Алерты (${alerts.filter(a => a.status === 'ACTIVE').length})`, refresh: true });
            }
            if (['ENGINEER', 'ASSEMBLER', 'ACCOUNTANT', 'CHIEF_ACCOUNTANT'].includes(role || '')) {
              navItems.push({ id: 'my-tasks', label: '📋 Мои задачи' });
            }
            navItems.push({ id: 'purchases', label: '🛒 Закупки ТМЦ' });
            navItems.push({ id: 'sales', label: '💼 Продажи' });
            navItems.push({ id: 'trips', label: '✈️ Командировки' });
            navItems.push({ id: 'tools', label: '📦 Инструменты' });
            if (['ADMIN', 'CHIEF_ACCOUNTANT', 'ACCOUNTANT', 'MANAGER', 'SUPPLY'].includes(role || '')) {
              navItems.push({ id: 'accounting', label: '📊 Бухгалтерия' });
            }
            if (role === 'ADMIN') {
              navItems.push({ id: 'admin', label: '⚙️ Админка', refresh: true });
            }

            const selectTab = (item: { id: typeof activeTab; refresh?: boolean }) => {
              setActiveTab(item.id);
              setMobileMenuOpen(false);
              if (item.refresh) refreshData();
            };

            const getFirstName = (fullName?: string): string => {
              if (!fullName || !fullName.trim()) return 'Коллега';
              const parts = fullName.trim().split(/\s+/);
              return parts.length >= 2 ? parts[1] : parts[0];
            };
            const firstName = getFirstName(currentUser?.name);
            const headerBtnStyle: React.CSSProperties = {
              background: theme === 'dark' ? '#334155' : '#F1F5F9',
              color: theme === 'dark' ? '#F8FAFC' : '#1E293B',
              border: theme === 'dark' ? '1px solid #475569' : '1px solid #E2E8F0',
              padding: '5px 9px',
              borderRadius: '8px',
              fontSize: '12px',
              cursor: 'pointer',
              fontWeight: 600,
              flexShrink: 0,
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
            };

            return (
              <>
                {/* Desktop Header */}
                <div className="hidden md:flex w-full items-center justify-between gap-2">
                  <div className="flex items-center gap-2 shrink-0">
                    <img
                      src="/logo-512.png"
                      alt="АзияЭнергоАвтоматика"
                      className="w-9 h-9 object-contain shrink-0"
                    />
                  </div>

                  <nav className="dashboard-nav flex-1 flex items-center gap-1 flex-wrap min-w-0">
                    {navItems.map((item) => (
                      <button
                        key={item.id}
                        className={`nav-btn !px-2.5 !py-1.5 !text-xs ${activeTab === item.id ? 'active' : ''}`}
                        onClick={() => selectTab(item)}
                      >
                        {item.label}
                      </button>
                    ))}
                  </nav>

                  {currentUser && (
                    <div className="flex items-center gap-1.5 shrink-0 whitespace-nowrap text-xs">
                      {(currentUser.role === 'CHIEF_ACCOUNTANT' || currentUser.role === 'WAREHOUSE' || activeNotificationCount > 0) && (
                        <button
                          type="button"
                          onClick={() => {
                            setActiveTab(
                              currentUser.role === 'CHIEF_ACCOUNTANT'
                                ? 'accounting'
                                : currentUser.role === 'WAREHOUSE'
                                  ? 'purchases'
                                  : 'my-tasks'
                            );
                            refreshData();
                          }}
                          style={headerBtnStyle}
                        >
                          {activeNotificationCount > 0 && (
                            <span className="w-2 h-2 rounded-full bg-emerald-500 inline-block" />
                          )}
                          🔔 {currentUser.role === 'CHIEF_ACCOUNTANT' ? 'Оплата' : currentUser.role === 'WAREHOUSE' ? 'К приемке' : 'Задачи'}: {activeNotificationCount}
                        </button>
                      )}
                      {pushSupported && !pushSubscribed && (
                        <button
                          type="button"
                          disabled={isSubscribingPush}
                          onClick={handleEnablePushNotifications}
                          title="Включить push-уведомления на телефон и компьютер"
                          style={headerBtnStyle}
                        >
                          {isSubscribingPush ? '⏳...' : '🔔 Уведомления'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setHelpModalOpen(true)}
                        title="Открыть инструкцию по системе"
                        style={headerBtnStyle}
                      >
                        ❓ Инструкция
                      </button>
                      <button
                        type="button"
                        onClick={toggleTheme}
                        title={theme === 'dark' ? 'Переключить на светлую тему' : 'Переключить на тёмную тему'}
                        style={headerBtnStyle}
                      >
                        {theme === 'dark' ? '☀️ Светлая' : '🌙 Тёмная'}
                      </button>
                      <span className="font-medium text-slate-600 dark:text-slate-300 px-1 max-w-[135px] truncate" title={currentUser.name}>
                        👤 {currentUser.name}
                      </span>
                      <button
                        onClick={handleLogout}
                        style={headerBtnStyle}
                      >
                        Выйти 🚪
                      </button>
                    </div>
                  )}
                </div>

                {/* Mobile Bank-Style Header */}
                <div className="flex md:hidden w-full items-center justify-between px-4 py-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <img
                      src="/logo-512.png"
                      alt="АЭА"
                      className="w-9 h-9 object-contain shrink-0"
                    />
                    <div className="min-w-0">
                      <div className="text-xs text-slate-500 leading-tight">Добрый день,</div>
                      <div className="text-sm font-bold text-slate-900 dark:text-white truncate">{firstName}</div>
                    </div>
                  </div>
                  {currentUser && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      {(currentUser.role === 'CHIEF_ACCOUNTANT' || currentUser.role === 'WAREHOUSE' || activeNotificationCount > 0) && (
                        <button
                          type="button"
                          onClick={() => {
                            setActiveTab(
                              currentUser.role === 'CHIEF_ACCOUNTANT'
                                ? 'accounting'
                                : currentUser.role === 'WAREHOUSE'
                                  ? 'purchases'
                                  : 'my-tasks'
                            );
                            refreshData();
                          }}
                          className="relative w-9 h-9 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 flex items-center justify-center border border-slate-200 dark:border-slate-700"
                          title="Задачи и уведомления"
                        >
                          🔔
                          {activeNotificationCount > 0 && (
                            <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-slate-900 text-white text-[10px] font-bold flex items-center justify-center">
                              {activeNotificationCount}
                            </span>
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={toggleTheme}
                        className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 flex items-center justify-center border border-slate-200 dark:border-slate-700"
                        title="Тема"
                      >
                        {theme === 'dark' ? '☀️' : '🌙'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setHelpModalOpen(true)}
                        className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 flex items-center justify-center border border-slate-200 dark:border-slate-700"
                        title="Инструкция"
                      >
                        ❓
                      </button>
                    </div>
                  )}
                </div>

                {/* Mobile Fixed Bottom Tab Bar */}
                <nav className="fixed bottom-0 left-0 right-0 z-40 flex md:hidden items-center justify-around bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 px-2 py-1.5 shadow-lg">
                  <button
                    type="button"
                    onClick={() => setActiveTab('dashboard')}
                    className={`flex flex-col items-center gap-0.5 px-3 py-1 rounded-xl text-[11px] font-semibold ${activeTab === 'dashboard' ? 'text-slate-900 dark:text-white' : 'text-slate-400'}`}
                  >
                    <span className="text-base leading-none">🏠</span>
                    <span>Главная</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab('dashboard');
                      setTimeout(() => {
                        document.getElementById('projects-section')?.scrollIntoView({ behavior: 'smooth' });
                      }, 80);
                    }}
                    className="flex flex-col items-center gap-0.5 px-3 py-1 rounded-xl text-[11px] font-semibold text-slate-500"
                  >
                    <span className="text-base leading-none">📁</span>
                    <span>Проекты</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('purchases')}
                    className={`flex flex-col items-center gap-0.5 px-3 py-1 rounded-xl text-[11px] font-semibold ${activeTab === 'purchases' ? 'text-slate-900 dark:text-white' : 'text-slate-400'}`}
                  >
                    <span className="text-base leading-none">🛒</span>
                    <span>Закупки</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('trips')}
                    className={`flex flex-col items-center gap-0.5 px-3 py-1 rounded-xl text-[11px] font-semibold ${activeTab === 'trips' ? 'text-slate-900 dark:text-white' : 'text-slate-400'}`}
                  >
                    <span className="text-base leading-none">✈️</span>
                    <span>Командир.</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setMobileMenuOpen(true)}
                    className={`flex flex-col items-center gap-0.5 px-3 py-1 rounded-xl text-[11px] font-semibold ${mobileMenuOpen ? 'text-slate-900 dark:text-white' : 'text-slate-400'}`}
                  >
                    <span className="text-base leading-none">☰</span>
                    <span>Меню</span>
                  </button>
                </nav>

                {/* Mobile All-Sections Drawer */}
                {mobileMenuOpen && (
                  <div
                    className="fixed inset-0 z-50 md:hidden bg-black/50 flex items-end"
                    onClick={() => setMobileMenuOpen(false)}
                  >
                    <div
                      className="w-full bg-white dark:bg-slate-900 rounded-t-3xl p-5 max-h-[82dvh] overflow-y-auto shadow-2xl border-t border-slate-200 dark:border-slate-800"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="w-10 h-1 bg-slate-300 dark:bg-slate-700 rounded-full mx-auto mb-4" />
                      <div className="flex items-center justify-between mb-3">
                        <h3 className="text-base font-bold text-slate-900 dark:text-white">Все разделы</h3>
                        <button
                          type="button"
                          onClick={() => setMobileMenuOpen(false)}
                          className="w-8 h-8 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 flex items-center justify-center text-sm font-bold"
                        >
                          ✕
                        </button>
                      </div>
                      <div className="grid grid-cols-2 gap-2.5 mb-4">
                        {navItems.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => selectTab(item)}
                            className={`text-left px-3.5 py-3 rounded-xl text-sm font-semibold border transition ${
                              activeTab === item.id
                                ? 'bg-slate-900 text-white border-slate-900'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 border-slate-200 dark:border-slate-700'
                            }`}
                          >
                            {item.label}
                          </button>
                        ))}
                      </div>
                      {pushSupported && !pushSubscribed && (
                        <button
                          type="button"
                          disabled={isSubscribingPush}
                          onClick={handleEnablePushNotifications}
                          className="w-full mb-2.5 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-sm font-semibold border border-slate-200 dark:border-slate-700"
                        >
                          {isSubscribingPush ? '⏳ Подключение...' : '🔔 Включить push-уведомления'}
                        </button>
                      )}
                      {currentUser && (
                        <button
                          type="button"
                          onClick={handleLogout}
                          className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-sm font-semibold border border-slate-200 dark:border-slate-700"
                        >
                          Выйти из аккаунта 🚪
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </>
            );
          })()}
        </header>

        <main className="dashboard-content">
          {activeTab === 'dashboard' && (
            <>
              {isInitialLoading && projects.length === 0 && <DbLoadingIndicator />}
              {/* Mobile Bank-Style 3x3 Quick Services Grid */}
              <section className="md:hidden bg-white dark:bg-slate-800 rounded-2xl border border-slate-200/80 dark:border-slate-700 p-4 mb-4 shadow-sm">
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-3">
                  Сервисы
                </div>
                <div className="grid grid-cols-3 gap-2.5">
                  {[
                    { label: 'На подпись', icon: '✍️', badge: activeNotificationCount > 0 ? activeNotificationCount : null, action: () => openPurchasesWithFilter('PENDING_GIP') },
                    { label: 'Закупки ТМЦ', icon: '🛒', action: () => openPurchasesWithFilter('ALL') },
                    { label: 'Командировки', icon: '✈️', action: () => setActiveTab('trips') },
                    { label: 'Проекты', icon: '📁', action: () => document.getElementById('projects-section')?.scrollIntoView({ behavior: 'smooth' }) },
                    { label: 'Задачи', icon: '📋', action: () => setActiveTab(['ENGINEER', 'ASSEMBLER', 'ACCOUNTANT', 'CHIEF_ACCOUNTANT'].includes(currentUser?.role || '') ? 'my-tasks' : 'dashboard') },
                    { label: 'Приёмка', icon: '📥', action: () => openPurchasesWithFilter('IN_TRANSIT') },
                    { label: 'Накладные ЭДО', icon: '📄', action: () => openPurchasesWithFilter('RECEIVED_PENDING_DOCS') },
                    { label: 'Бухгалтерия', icon: '💳', action: () => setActiveTab('accounting') },
                    { label: 'Все разделы', icon: '☰', action: () => setMobileMenuOpen(true) },
                  ].map((srv) => (
                    <button
                      key={srv.label}
                      type="button"
                      onClick={srv.action}
                      className="relative flex flex-col items-center justify-center gap-1.5 py-3 px-2 rounded-xl bg-slate-100 dark:bg-slate-700/60 text-slate-800 dark:text-slate-100 active:scale-95 transition"
                    >
                      {srv.badge !== undefined && srv.badge !== null && (
                        <span className="absolute top-1.5 right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-slate-900 text-white text-[10px] font-bold flex items-center justify-center">
                          {srv.badge}
                        </span>
                      )}
                      <span className="text-xl leading-none">{srv.icon}</span>
                      <span className="text-[11px] font-semibold text-center leading-tight">{srv.label}</span>
                    </button>
                  ))}
                </div>
              </section>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '15px' }}>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <button
                    type="button"
                    onClick={() => {
                      const allExpanded = projects.length > 0 && projects.every(p => expandedProjectIds.includes(p.id));
                      const next = allExpanded ? [] : projects.map(p => p.id);
                      setExpandedProjectIds(next);
                      try { localStorage.setItem('ae_dashboard_expanded_projects', JSON.stringify(next)); } catch {}
                    }}
                    className="inline-btn"
                    style={{ background: theme === 'dark' ? '#334155' : '#F1F5F9', color: theme === 'dark' ? '#F8FAFC' : '#1E293B', border: theme === 'dark' ? '1px solid #475569' : '1px solid #E2E8F0', padding: '6px 12px', fontSize: '0.82rem', fontWeight: 600, borderRadius: '10px' }}
                  >
                    {projects.length > 0 && projects.every(p => expandedProjectIds.includes(p.id)) ? '− Свернуть все' : '+ Развернуть все'}
                  </button>
                </div>
                <button 
                  onClick={handleExportProjects} 
                  className="inline-btn" 
                  style={{ background: theme === 'dark' ? '#334155' : '#F1F5F9', color: theme === 'dark' ? '#F8FAFC' : '#1E293B', border: theme === 'dark' ? '1px solid #475569' : '1px solid #E2E8F0', padding: '6px 12px', fontSize: '0.85rem', fontWeight: 600, borderRadius: '10px' }}
                >
                  📥 Экспорт проектов (CSV)
                </button>
              </div>

              {/* Счета на утверждение Директора (встроенный просмотрщик + утверждение в 1 клик) */}
              {canFinancialApprove(currentUser) && (() => {
                const pendingForDirector = supplyPurchases.filter((pur: any) =>
                  ['PENDING_PAYMENT_APPROVAL', 'PENDING_EXPENSE'].includes(pur.status)
                );
                if (pendingForDirector.length === 0) return null;
                return (
                  <section className="mb-4 p-4 rounded-2xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 shadow-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                      <div className="text-sm font-bold text-slate-900 dark:text-white">
                        ⏳ Счета на утверждение Директора ({pendingForDirector.length})
                      </div>
                      <button
                        type="button"
                        onClick={() => openPurchasesWithFilter('PENDING_GIP')}
                        className="text-xs font-semibold text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white underline cursor-pointer bg-transparent border-0"
                      >
                        Все счета в Закупках ТМЦ →
                      </button>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      {pendingForDirector.slice(0, 6).map((pur: any) => (
                        <div
                          key={`dir-dash-pur-${pur.id}`}
                          className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-3 rounded-xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700"
                        >
                          <div className="min-w-0">
                            <div className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">
                              #{pur.id} · {pur.supplierName || pur.title}
                            </div>
                            <div className="text-[11px] sm:text-xs text-slate-600 dark:text-slate-300 truncate mt-0.5">
                              {pur.project?.name || 'Без проекта'} ·{' '}
                              <strong className="text-slate-900 dark:text-white tabular-nums">
                                {Number(pur.amount) > 0 ? formatMoney(Number(pur.amount)) : 'Сумма не указана'}
                              </strong>
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {(pur.invoiceFileUrl || pur.fileUrl) ? (
                              <button
                                type="button"
                                onClick={() => openDashboardInvoicePreview(pur)}
                                className="inline-flex items-center justify-center min-h-[38px] px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 dark:bg-white dark:hover:bg-slate-200 text-white dark:text-slate-900 text-xs font-semibold cursor-pointer"
                              >
                                📄 Просмотреть счёт
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setHighlightPurchaseId(pur.id);
                                  setActiveTab('purchases');
                                }}
                                className="inline-flex items-center justify-center min-h-[38px] px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 text-xs font-semibold cursor-pointer"
                              >
                                Открыть заявку
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                );
              })()}

              {/* Панель фильтров задач по направлениям */}
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '14px', padding: '10px 14px', borderRadius: '14px', background: theme === 'dark' ? '#1E293B' : '#FFFFFF', border: '1px solid var(--border-color)' }}>
                <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)', fontWeight: 600, marginRight: '4px' }}>Раздел задач:</span>
                {[
                  { key: 'ALL', label: `Все (${stats.activeTasks})` },
                  { key: 'KIPIA', label: `🔧 КИПиА (${stats.activeKipiaTasks})` },
                  { key: 'ELECTRIC', label: `⚡ Электрика (${stats.activeElectricTasks})` },
                  { key: 'GENERAL', label: `🏢 Общее (${stats.activeGeneralTasks})` },
                ].map((tab) => {
                  const active = taskDeptFilter === tab.key;
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => setTaskDeptFilter(tab.key as any)}
                      className="inline-btn"
                      style={{
                        padding: '5px 12px',
                        fontSize: '0.78rem',
                        fontWeight: 600,
                        borderRadius: '10px',
                        background: active ? '#111827' : (theme === 'dark' ? '#334155' : '#F1F5F9'),
                        color: active ? '#FFFFFF' : (theme === 'dark' ? '#F8FAFC' : '#1E293B'),
                        border: active ? '1px solid #111827' : '1px solid #E2E8F0',
                      }}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              {/* Stats row */}
              <section className="stats-grid">
                <div className="stat-card">
                  <span className="stat-value orange">{stats.projectsCount}</span>
                  <span className="stat-label">Всего проектов</span>
                </div>
                <div className="stat-card">
                  <span className="stat-value cyan">{stats.activeTasks}</span>
                  <span className="stat-label">Активных задач</span>
                  <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '4px' }}>
                    🔧 {stats.activeKipiaTasks} • ⚡ {stats.activeElectricTasks} • 🏢 {stats.activeGeneralTasks}
                  </span>
                </div>
                <div className="stat-card">
                  <span className="stat-value red">{stats.blockedTasks}</span>
                  <span className="stat-label">Блокировок (Проблем)</span>
                </div>
                <div className="stat-card">
                  <span className="stat-value green">{stats.completedTasks}</span>
                  <span className="stat-label">Выполненных задач</span>
                </div>
              </section>

              {/* Projects Grid */}
              <section id="projects-section" className="projects-grid">
                {projects.map((project) => {
                  const isProjectBlocked = project.tasks.some(t => t.status === 'BLOCKED');
                  const totalSpent = project.tasks.reduce((sum, t) => sum + (t.cost || 0), 0);
                  const remaining = project.budget ? project.budget - totalSpent : 0;
                  const isExpanded = expandedProjectIds.includes(project.id);
                  const toggleProject = () => {
                    setExpandedProjectIds(prev => {
                      const next = prev.includes(project.id) ? prev.filter(id => id !== project.id) : [...prev, project.id];
                      try { localStorage.setItem('ae_dashboard_expanded_projects', JSON.stringify(next)); } catch {}
                      return next;
                    });
                  };
                  const doneTasksCount = project.tasks.filter(t => t.status === 'DONE').length;
                  const progressPct = project.tasks.length > 0 ? Math.round((doneTasksCount / project.tasks.length) * 100) : 0;
                  const activeTasksCount = project.tasks.filter(t => t.status !== 'DONE').length;
                  const projectPurchases = supplyPurchases.filter((pur: any) => pur.projectId === project.id && pur.status !== 'REJECTED');
                  const activePurchases = projectPurchases.filter((pur: any) => pur.status !== 'DELIVERED');
                  const expectedDates = activePurchases
                    .map((pur: any) => pur.expectedDeliveryDate || pur.plannedDeliveryDate)
                    .filter(Boolean)
                    .map((d: string) => new Date(d))
                    .filter((d: Date) => !isNaN(d.getTime()))
                    .sort((a: Date, b: Date) => a.getTime() - b.getTime());
                  const nearestDeadline = expectedDates.length > 0 ? expectedDates[0] : null;
                  
                  return (
                    <article 
                      key={project.id} 
                      className={`project-card ${isProjectBlocked ? 'alert-pulse' : ''}`}
                    >
                      {editingProjectId === project.id ? (
                        <form onSubmit={handleSaveProjectEdit} style={{ display: 'flex', flexDirection: 'column', gap: '12px', width: '100%' }}>
                          <h4 style={{ color: 'var(--accent-orange)', fontWeight: 600, fontSize: '0.95rem' }}>Редактирование проекта</h4>
                          <div className="form-group" style={{ marginBottom: '0px' }}>
                            <label className="form-label" style={{ fontSize: '0.78rem' }}>Название</label>
                            <input 
                              type="text" 
                              className="form-input" 
                              style={{ padding: '8px 12px', fontSize: '0.88rem' }}
                              value={editProjectName}
                              onChange={(e) => setEditProjectName(e.target.value)}
                              required 
                            />
                          </div>
                          <div className="form-group" style={{ marginBottom: '0px' }}>
                            <label className="form-label" style={{ fontSize: '0.78rem' }}>Описание</label>
                            <textarea 
                              className="form-textarea" 
                              style={{ padding: '8px 12px', fontSize: '0.88rem' }}
                              rows={2} 
                              value={editProjectDesc}
                              onChange={(e) => setEditProjectDesc(e.target.value)}
                            />
                          </div>
                          <div className="form-group" style={{ marginBottom: '0px' }}>
                            <label className="form-label" style={{ fontSize: '0.78rem' }}>Руководитель проекта</label>
                            <select
                              className="form-select"
                              style={{ padding: '8px 12px', fontSize: '0.88rem' }}
                              value={editProjectManagerId}
                              onChange={(e) => setEditProjectManagerId(e.target.value)}
                            >
                              <option value="">-- Не назначен --</option>
                              {users.filter(u => u.isActive && (u.role === 'ADMIN' || u.role === 'MANAGER' || u.role === 'ENGINEER')).map(u => (
                                <option key={u.id} value={u.id}>{u.name} ({u.title || 'Руководитель'})</option>
                              ))}
                            </select>
                          </div>
                          <div style={{ display: 'flex', gap: '10px' }}>
                            <div className="form-group" style={{ flex: 1, marginBottom: '0px' }}>
                              <label className="form-label" style={{ fontSize: '0.78rem' }}>Бюджет (₸)</label>
                              <input 
                                type="number" 
                                className="form-input" 
                                style={{ padding: '8px 12px', fontSize: '0.88rem' }}
                                value={editProjectBudget}
                                onChange={(e) => setEditProjectBudget(e.target.value)}
                              />
                            </div>
                            <div className="form-group" style={{ flex: 1, marginBottom: '0px' }}>
                              <label className="form-label" style={{ fontSize: '0.78rem' }}>Этап</label>
                              <select 
                                className="form-select" 
                                style={{ padding: '8px 12px', fontSize: '0.88rem' }}
                                value={editProjectStatus}
                                onChange={(e) => setEditProjectStatus(e.target.value)}
                              >
                                <option value="DESIGN">Проектирование</option>
                                <option value="PURCHASE">Закупка</option>
                                <option value="ASSEMBLY">Сборка</option>
                                <option value="COMMISSIONING">Пусконаладка</option>
                                <option value="DONE">Завершен</option>
                              </select>
                            </div>
                          </div>
                          <div style={{ display: 'flex', gap: '8px', marginTop: '6px' }}>
                            <button type="submit" className="inline-btn" style={{ flex: 1, background: 'var(--accent-orange)', color: '#000', borderColor: 'var(--accent-orange)', padding: '6px' }}>Сохранить</button>
                            <button type="button" className="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-900 border border-slate-300 hover:bg-slate-200 dark:bg-slate-800 dark:text-white dark:border-slate-600 dark:hover:bg-slate-700 text-xs font-medium cursor-pointer" style={{ flex: 1 }} onClick={() => setEditingProjectId(null)}>Отмена</button>
                          </div>
                        </form>
                      ) : (
                        <>
                          <div
                            className="project-title-row"
                            onClick={toggleProject}
                            style={{ cursor: 'pointer', userSelect: 'none' }}
                          >
                            <h3 className="project-name" style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                              {project.name}
                              <button
                                type="button"
                                onClick={(e) => { e.stopPropagation(); setEstimateProject({ id: project.id, name: project.name }); }}
                                className="inline-btn"
                                style={{ fontSize: '0.73rem', padding: '3px 9px', background: 'rgba(139, 92, 246, 0.2)', color: '#c4b5fd', border: '1px solid rgba(139, 92, 246, 0.35)', borderRadius: '6px' }}
                                title="Открыть смету и сверку комплектации проекта"
                              >
                                📊 Смета и комплектация
                              </button>
                              {currentUser?.role === 'ADMIN' && (
                                <>
                                  <button 
                                    onClick={(e) => { e.stopPropagation(); startEditingProject(project); }}
                                    style={{ background: 'transparent', border: 'none', cursor: 'pointer', fontSize: '0.95rem', opacity: 0.6, padding: '2px 6px', borderRadius: '4px', display: 'inline-flex', alignItems: 'center' }}
                                    title="Редактировать проект"
                                  >
                                    ✏️
                                  </button>
                                  <button 
                                    type="button"
                                    onClick={(e) => { e.stopPropagation(); openMergeProjectModal(project); }}
                                    className="inline-btn"
                                    style={{ fontSize: '0.73rem', padding: '3px 8px', background: 'rgba(56, 189, 248, 0.16)', color: '#38bdf8', border: '1px solid rgba(56, 189, 248, 0.35)', borderRadius: '6px' }}
                                    title="Перенести все заявки и задачи в другой проект и удалить дубликат"
                                  >
                                    🔀 Объединить
                                  </button>
                                  <button 
                                    onClick={(e) => { e.stopPropagation(); handleDeleteProject(project); }}
                                    style={{ background: 'transparent', border: 'none', cursor: 'pointer', fontSize: '0.95rem', opacity: 0.6, padding: '2px 6px', borderRadius: '4px', display: 'inline-flex', alignItems: 'center' }}
                                    title="Удалить проект"
                                  >
                                    🗑️
                                  </button>
                                </>
                              )}
                            </h3>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                              <span className={`badge ${project.status.toLowerCase()}`}>
                                {project.status === 'DESIGN' && 'Проектирование'}
                                {project.status === 'PURCHASE' && 'Закупка'}
                                {project.status === 'ASSEMBLY' && 'Сборка'}
                                {project.status === 'COMMISSIONING' && 'Пусконаладка'}
                                {project.status === 'DONE' && 'Завершен'}
                              </span>
                              <button
                                type="button"
                                onClick={(e) => { e.stopPropagation(); toggleProject(); }}
                                className="inline-btn"
                                style={{
                                  minWidth: '30px',
                                  height: '28px',
                                  padding: '0 8px',
                                  fontWeight: 700,
                                  fontSize: '0.95rem',
                                  background: isExpanded ? 'rgba(59, 130, 246, 0.18)' : 'rgba(255,255,255,0.08)',
                                  color: isExpanded ? '#60a5fa' : '#e2e8f0',
                                  border: '1px solid rgba(255,255,255,0.18)',
                                  borderRadius: '6px',
                                }}
                                title={isExpanded ? 'Свернуть карточку' : 'Развернуть карточку'}
                              >
                                {isExpanded ? '−' : '+'}
                              </button>
                            </div>
                          </div>

                          {/* Компактная сводка (всегда видна, особенно полезна в свернутом виде) */}
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: isExpanded ? '10px' : '0px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.76rem', color: 'var(--text-muted)', flexWrap: 'wrap' }}>
                              <span>Задачи: <strong style={{ color: 'var(--text-primary)' }}>{activeTasksCount}</strong> акт. ({progressPct}%)</span>
                              <span>•</span>
                              <span>Закупки ТМЦ: <strong style={{ color: '#38bdf8' }}>{activePurchases.length}</strong> акт.</span>
                              {nearestDeadline && (
                                <>
                                  <span>•</span>
                                  <span style={{ color: '#fbbf24' }}>🚚 Доставка: {nearestDeadline.toLocaleDateString('ru-RU')}</span>
                                </>
                              )}
                            </div>
                            <div style={{ height: '5px', width: '100%', background: 'rgba(255,255,255,0.08)', borderRadius: '999px', overflow: 'hidden' }}>
                              <div style={{ height: '100%', width: `${progressPct}%`, background: progressPct === 100 ? '#10b981' : '#3b82f6', transition: 'width 0.25s ease' }} />
                            </div>
                          </div>

                          {isExpanded && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                          
                          {project.description && (
                            <p className="project-desc">{project.description}</p>
                          )}

                          <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '10px', display: 'flex', alignItems: 'center', gap: '5px' }}>
                            <span>💼 Руководитель:</span>
                            <span style={{ color: 'var(--text-primary)', fontWeight: 500 }}>
                              {project.manager ? project.manager.name : 'Не назначен'}
                            </span>
                          </div>

                          {/* Financial info */}
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.82rem', padding: '10px 12px', background: 'rgba(255,255,255,0.03)', borderRadius: '8px', border: '1px solid var(--border-color)' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                              <span style={{ color: 'var(--text-secondary)' }}>Бюджет проекта:</span>
                              <span style={{ color: 'var(--accent-cyan)', fontWeight: 600 }}>{project.budget ? `${project.budget.toLocaleString('ru-RU')} ₸` : 'Не указан'}</span>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                              <span style={{ color: 'var(--text-secondary)' }}>Всего израсходовано:</span>
                              <span style={{ color: totalSpent > (project.budget || Infinity) ? '#ff3344' : 'var(--accent-orange)', fontWeight: 600 }}>
                                {totalSpent.toLocaleString('ru-RU')} ₸
                              </span>
                            </div>
                            {project.budget !== null && (
                              <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px dashed var(--border-color)', paddingTop: '4px', marginTop: '2px' }}>
                                <span style={{ color: 'var(--text-secondary)' }}>Остаток:</span>
                                <span style={{ color: remaining < 0 ? '#ff3344' : '#00ff66', fontWeight: 600 }}>
                                  {remaining.toLocaleString('ru-RU')} ₸
                                </span>
                              </div>
                            )}
                          </div>

                          <div className="tasks-list">
                            {(() => {
                              const filteredTasks = taskDeptFilter === 'ALL'
                                ? project.tasks
                                : project.tasks.filter((t) => (t.department || 'GENERAL') === taskDeptFilter);

                              if (project.tasks.length === 0) {
                                return (
                                  <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)', textAlign: 'center' }}>
                                    Задач пока нет.
                                  </span>
                                );
                              }

                              if (filteredTasks.length === 0) {
                                return (
                                  <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)', textAlign: 'center', padding: '6px 0' }}>
                                    Нет задач в выбранном разделе.
                                  </span>
                                );
                              }

                              const deptGroups: { key: string; title: string; color: string; items: Task[] }[] =
                                taskDeptFilter === 'ALL'
                                  ? [
                                      { key: 'KIPIA', title: '🔧 КИПиА', color: '#38bdf8', items: filteredTasks.filter(t => (t.department || 'GENERAL') === 'KIPIA') },
                                      { key: 'ELECTRIC', title: '⚡ Электрика', color: '#fbbf24', items: filteredTasks.filter(t => (t.department || 'GENERAL') === 'ELECTRIC') },
                                      { key: 'GENERAL', title: '🏢 Общее', color: '#a78bfa', items: filteredTasks.filter(t => (t.department || 'GENERAL') === 'GENERAL') },
                                    ].filter((g) => g.items.length > 0)
                                  : [
                                      {
                                        key: taskDeptFilter,
                                        title: taskDeptFilter === 'KIPIA' ? '🔧 КИПиА' : taskDeptFilter === 'ELECTRIC' ? '⚡ Электрика' : '🏢 Общее',
                                        color: taskDeptFilter === 'KIPIA' ? '#38bdf8' : taskDeptFilter === 'ELECTRIC' ? '#fbbf24' : '#a78bfa',
                                        items: filteredTasks,
                                      },
                                    ];

                              return deptGroups.map((group) => (
                                <div key={group.key} style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                                  {taskDeptFilter === 'ALL' && (
                                    <div style={{ fontSize: '0.74rem', fontWeight: 700, color: group.color, marginTop: '4px', paddingBottom: '2px', borderBottom: '1px dashed var(--border-color)' }}>
                                      {group.title} ({group.items.length})
                                    </div>
                                  )}
                                  {group.items.map((task) => {
                                    const isTaskEditing = editingTaskId === task.id;
                                    const tDept = (task.department || 'GENERAL') as 'KIPIA' | 'ELECTRIC' | 'GENERAL';
                                    const tDeptLabel = tDept === 'KIPIA' ? 'КИПиА' : tDept === 'ELECTRIC' ? 'Электрика' : 'Общее';
                                    return (
                                      <div key={task.id} className="task-item">
                                        {isTaskEditing ? (
                                          <form onSubmit={handleSaveTaskEdit} style={{ display: 'flex', flexDirection: 'column', gap: '8px', width: '100%' }}>
                                            <div className="form-group" style={{ marginBottom: '0px' }}>
                                              <label className="form-label" style={{ fontSize: '0.75rem' }}>Название задачи</label>
                                              <input 
                                                type="text" 
                                                className="form-input" 
                                                style={{ padding: '6px 10px', fontSize: '0.82rem' }}
                                                value={editTaskName}
                                                onChange={(e) => setEditTaskName(e.target.value)}
                                                required 
                                              />
                                            </div>
                                            <div className="form-group" style={{ marginBottom: '0px' }}>
                                              <label className="form-label" style={{ fontSize: '0.75rem' }}>Описание</label>
                                              <textarea 
                                                className="form-textarea" 
                                                style={{ padding: '6px 10px', fontSize: '0.82rem' }}
                                                rows={2}
                                                value={editTaskDesc}
                                                onChange={(e) => setEditTaskDesc(e.target.value)}
                                              />
                                            </div>
                                            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                                              <div className="form-group" style={{ flex: 1, marginBottom: '0px' }}>
                                                <label className="form-label" style={{ fontSize: '0.75rem' }}>Раздел</label>
                                                <select
                                                  className="form-select"
                                                  style={{ padding: '6px 10px', fontSize: '0.82rem' }}
                                                  value={editTaskDepartment}
                                                  onChange={(e) => setEditTaskDepartment(e.target.value as any)}
                                                >
                                                  <option value="KIPIA">🔧 КИПиА</option>
                                                  <option value="ELECTRIC">⚡ Электрика</option>
                                                  <option value="GENERAL">🏢 Общее</option>
                                                </select>
                                              </div>
                                              <div className="form-group" style={{ flex: 1, marginBottom: '0px' }}>
                                                <label className="form-label" style={{ fontSize: '0.75rem' }}>Стоимость (₸)</label>
                                                <input 
                                                  type="number" 
                                                  className="form-input" 
                                                  style={{ padding: '6px 10px', fontSize: '0.82rem' }}
                                                  value={editTaskCost}
                                                  onChange={(e) => setEditTaskCost(e.target.value)}
                                                />
                                              </div>
                                              <div className="form-group" style={{ flex: 1, marginBottom: '0px' }}>
                                                <label className="form-label" style={{ fontSize: '0.75rem' }}>Статус</label>
                                                <select 
                                                  className="form-select" 
                                                  style={{ padding: '6px 10px', fontSize: '0.82rem' }}
                                                  value={editTaskStatus}
                                                  onChange={(e) => setEditTaskStatus(e.target.value)}
                                                >
                                                  <option value="PENDING">Ожидает</option>
                                                  <option value="IN_PROGRESS">В работе</option>
                                                  <option value="OTK">В ОТК</option>
                                                  <option value="BLOCKED">Блок</option>
                                                  <option value="DONE">Готово</option>
                                                </select>
                                              </div>
                                            </div>
                                            <div className="form-group" style={{ marginBottom: '0px' }}>
                                              <label className="form-label" style={{ fontSize: '0.75rem' }}>Исполнители</label>
                                              <div style={{
                                                display: 'flex',
                                                flexDirection: 'column',
                                                gap: '6px',
                                                maxHeight: '120px',
                                                overflowY: 'auto',
                                                padding: '8px',
                                                background: 'rgba(255,255,255,0.03)',
                                                border: '1px solid var(--border-color)',
                                                borderRadius: '6px'
                                              }}>
                                                {users.filter(u => u.isActive && u.role !== 'ADMIN').map(u => {
                                                  const isChecked = editTaskAssignedIds.includes(u.id.toString());
                                                  return (
                                                    <label key={u.id} style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontSize: '0.8rem' }}>
                                                      <input 
                                                        type="checkbox"
                                                        checked={isChecked}
                                                        style={{ width: '14px', height: '14px', cursor: 'pointer' }}
                                                        onChange={(e) => {
                                                          if (e.target.checked) {
                                                            setEditTaskAssignedIds([...editTaskAssignedIds, u.id.toString()]);
                                                          } else {
                                                            setEditTaskAssignedIds(editTaskAssignedIds.filter(id => id !== u.id.toString()));
                                                          }
                                                        }}
                                                      />
                                                      <span>{u.name} <span style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>({u.title || (u.role === 'ENGINEER' ? 'Инженер' : 'Сборщик')})</span></span>
                                                    </label>
                                                  );
                                                })}
                                                {users.filter(u => u.isActive && u.role !== 'ADMIN').length === 0 && (
                                                  <div style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>Нет сотрудников.</div>
                                                )}
                                              </div>
                                            </div>
                                            <div style={{ display: 'flex', gap: '6px', marginTop: '4px' }}>
                                              <button type="submit" className="inline-btn" style={{ flex: 1, background: 'var(--accent-cyan)', color: '#000', borderColor: 'var(--accent-cyan)', padding: '4px' }}>Сохранить</button>
                                              <button type="button" className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-900 border border-slate-300 hover:bg-slate-200 dark:bg-slate-800 dark:text-white dark:border-slate-600 dark:hover:bg-slate-700 text-xs font-medium cursor-pointer" style={{ flex: 1 }} onClick={() => setEditingTaskId(null)}>Отмена</button>
                                            </div>
                                          </form>
                                        ) : (
                                          <>
                                            <div className="task-header">
                                              <span className="task-title" style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                                                {task.name}
                                                <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold bg-slate-200 text-slate-900 dark:bg-slate-700 dark:text-white border border-slate-300 dark:border-slate-600">
                                                  {tDeptLabel}
                                                </span>
                                                {currentUser?.role === 'ADMIN' && (
                                                  <>
                                                    <button
                                                      type="button"
                                                      onClick={() => startEditingTask(task)}
                                                      className="inline-flex items-center justify-center w-7 h-7 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs cursor-pointer"
                                                      title="Редактировать задачу"
                                                    >
                                                      ✏️
                                                    </button>
                                                    <button
                                                      type="button"
                                                      onClick={() => handleDeleteTask(task.id)}
                                                      className="inline-flex items-center justify-center w-7 h-7 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 hover:bg-red-50 dark:hover:bg-red-950/40 text-xs cursor-pointer"
                                                      title="Удалить задачу"
                                                    >
                                                      🗑️
                                                    </button>
                                                  </>
                                                )}
                                              </span>
                                              <span className={`badge ${task.status.toLowerCase()}`}>
                                                {task.status === 'PENDING' && 'Ожидает'}
                                                {task.status === 'IN_PROGRESS' && 'В работе'}
                                                {task.status === 'OTK' && 'В ОТК'}
                                                {task.status === 'BLOCKED' && 'Блок'}
                                                {task.status === 'DONE' && 'Готово'}
                                              </span>
                                            </div>
                                            {task.description && (
                                              <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', margin: '4px 0 6px 0' }}>{task.description}</p>
                                            )}
                                            <div className="task-meta">
                                              <span style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center' }}>
                                                Исполнители: 
                                                {task.assignees && task.assignees.length > 0 ? (
                                                  task.assignees.map(a => (
                                                    <span 
                                                      key={a.id} 
                                                      className="badge done" 
                                                      style={{ fontSize: '0.72rem', background: 'rgba(255,255,255,0.06)', border: '1px solid var(--border-color)', color: 'var(--text-primary)', padding: '2px 6px' }}
                                                      title={a.title || a.role}
                                                    >
                                                      👤 {a.name}
                                                    </span>
                                                  ))
                                                ) : (
                                                  <span style={{ color: 'var(--text-muted)' }}>Не назначен</span>
                                                )}
                                              </span>
                                            </div>
                                            {task.cost !== null && (
                                              <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', display: 'flex', justifyContent: 'space-between', marginTop: '2px' }}>
                                                <span>Затраты на задачу:</span>
                                                <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{task.cost.toLocaleString('ru-RU')} ₸</span>
                                              </div>
                                            )}
                                            
                                            {/* Alert text inside task card */}
                                            {task.status === 'BLOCKED' && task.alerts.some(a => a.status === 'ACTIVE') && (
                                              <div style={{ color: '#ff3344', fontSize: '0.8rem', marginTop: '6px', fontWeight: 600 }}>
                                                ⚠️ Заблокировано: {alerts.find(a => a.taskId === task.id && a.status === 'ACTIVE')?.text || 'Не указано'}
                                              </div>
                                            )}
                                          </>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              ));
                            })()}
                          </div>

                          {activePurchases.length > 0 && (
                            <div style={{ marginTop: '6px', padding: '8px 10px', borderRadius: '8px', background: 'rgba(14, 165, 233, 0.08)', border: '1px solid rgba(14, 165, 233, 0.25)', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                              <div style={{ fontSize: '0.76rem', fontWeight: 700, color: '#38bdf8' }}>
                                🛒 Активные заявки ТМЦ ({activePurchases.length}):
                              </div>
                              {activePurchases.slice(0, 4).map((pur: any) => (
                                <div
                                  key={pur.id}
                                  onClick={() => { setHighlightPurchaseId(pur.id); setActiveTab('purchases'); }}
                                  style={{ fontSize: '0.75rem', color: 'var(--text-primary)', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}
                                >
                                  <span className="truncate">#{pur.id} {pur.title}</span>
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                                    {(pur.invoiceFileUrl || pur.fileUrl) && (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          openDashboardInvoicePreview(pur);
                                        }}
                                        className="px-2 py-0.5 rounded bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 text-[11px] font-semibold cursor-pointer"
                                      >
                                        📄 Счёт
                                      </button>
                                    )}
                                    {(pur.expectedDeliveryDate || pur.plannedDeliveryDate) && (
                                      <span style={{ color: '#fbbf24', whiteSpace: 'nowrap' }}>
                                        🚚 {new Date(pur.expectedDeliveryDate || pur.plannedDeliveryDate).toLocaleDateString('ru-RU')}
                                      </span>
                                    )}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                            </div>
                          )}
                        </>
                      )}
                    </article>
                  );
                })}
              </section>
            </>
          )}

          {activeTab === 'forms' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '40px' }}>
              {/* Create Project Form */}
              <section className="form-card">
                <h2 className="form-title">📁 Создать Новый Проект</h2>
                <form onSubmit={handleCreateProject}>
                  <div className="form-group">
                    <label className="form-label">Название проекта</label>
                    <input 
                      type="text" 
                      className="form-input" 
                      placeholder="Например: Модернизация шкафа управления" 
                      value={projectName}
                      onChange={(e) => setProjectName(e.target.value)}
                      required 
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Описание</label>
                    <textarea 
                      className="form-textarea" 
                      rows={3} 
                      placeholder="Подробное описание этапов, используемого оборудования..." 
                      value={projectDesc}
                      onChange={(e) => setProjectDesc(e.target.value)}
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Бюджет проекта (₸)</label>
                    <input 
                      type="number" 
                      className="form-input" 
                      placeholder="Например: 5000000" 
                      value={projectBudget}
                      onChange={(e) => setProjectBudget(e.target.value)}
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Текущий этап</label>
                    <select 
                      className="form-select" 
                      value={projectStatus}
                      onChange={(e) => setProjectStatus(e.target.value)}
                    >
                      <option value="DESIGN">Проектирование (Схемы/Спецификации)</option>
                      <option value="PURCHASE">Закупка (Ожидание комплектующих)</option>
                      <option value="ASSEMBLY">Сборка щитового оборудования</option>
                      <option value="COMMISSIONING">Пусконаладка (ПНР)</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label className="form-label">Руководитель проекта (Директор / Инженер)</label>
                    <select 
                      className="form-select" 
                      value={projectManagerId}
                      onChange={(e) => setProjectManagerId(e.target.value)}
                    >
                      <option value="">-- Выберите руководителя --</option>
                      {users.filter(u => u.isActive && (u.role === 'ADMIN' || u.role === 'MANAGER' || u.role === 'ENGINEER')).map(u => (
                        <option key={u.id} value={u.id}>{u.name} ({u.title || 'Руководитель'})</option>
                      ))}
                    </select>
                  </div>
                  <button type="submit" className="btn-submit">Создать проект</button>
                </form>
              </section>

              {/* Create Task Form */}
              <section className="form-card">
                <h2 className="form-title">🔧 Добавить Задачу в Проект</h2>
                <form onSubmit={handleCreateTask}>
                  <div className="form-group">
                    <label className="form-label">Выберите проект</label>
                    <select 
                      className="form-select" 
                      value={taskProjectId}
                      onChange={(e) => setTaskProjectId(e.target.value)}
                      required
                    >
                      <option value="">-- Выберите проект --</option>
                      {projects.map(p => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                      ))}
                    </select>
                  </div>
                  <div className="form-group">
                    <label className="form-label">Раздел задачи</label>
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      {[
                        { key: 'KIPIA', label: '🔧 КИПиА', color: '#0ea5e9' },
                        { key: 'ELECTRIC', label: '⚡ Электрика', color: '#f59e0b' },
                        { key: 'GENERAL', label: '🏢 Общее', color: '#8b5cf6' },
                      ].map((opt) => (
                        <button
                          key={opt.key}
                          type="button"
                          onClick={() => setTaskDepartment(opt.key as any)}
                          className="inline-btn"
                          style={{
                            flex: 1,
                            padding: '8px 10px',
                            fontSize: '0.82rem',
                            fontWeight: 600,
                            background: taskDepartment === opt.key ? opt.color : 'rgba(255,255,255,0.04)',
                            color: taskDepartment === opt.key ? '#fff' : 'var(--text-primary)',
                            border: taskDepartment === opt.key ? `1px solid ${opt.color}` : '1px solid var(--border-color)',
                          }}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="form-group">
                    <label className="form-label">Название задачи</label>
                    <input 
                      type="text" 
                      className="form-input" 
                      placeholder="Например: Заливка ПО в Siemens S7-1200" 
                      value={taskName}
                      onChange={(e) => setTaskName(e.target.value)}
                      required 
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Описание задачи</label>
                    <textarea 
                      className="form-textarea" 
                      rows={2} 
                      placeholder="Что конкретно нужно сделать..." 
                      value={taskDesc}
                      onChange={(e) => setTaskDesc(e.target.value)}
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Стоимость/затраты на задачу (₸)</label>
                    <input 
                      type="number" 
                      className="form-input" 
                      placeholder="Например: 150000" 
                      value={taskCost}
                      onChange={(e) => setTaskCost(e.target.value)}
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Назначить исполнителей (выберите одного или нескольких)</label>
                    <div style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '8px',
                      maxHeight: '180px',
                      overflowY: 'auto',
                      padding: '10px',
                      background: 'rgba(255,255,255,0.03)',
                      border: '1px solid var(--border-color)',
                      borderRadius: '8px'
                    }}>
                      {users.filter(u => u.isActive && u.role !== 'ADMIN').map(u => {
                        const isChecked = taskAssignedIds.includes(u.id.toString());
                        return (
                          <label key={u.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.85rem' }}>
                            <input 
                              type="checkbox"
                              checked={isChecked}
                              style={{ width: '16px', height: '16px', cursor: 'pointer' }}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setTaskAssignedIds([...taskAssignedIds, u.id.toString()]);
                                } else {
                                  setTaskAssignedIds(taskAssignedIds.filter(id => id !== u.id.toString()));
                                }
                              }}
                            />
                            <span>{u.name} <span style={{ color: 'var(--text-muted)' }}>({u.title || (u.role === 'ENGINEER' ? 'Инженер' : 'Сборщик')})</span></span>
                          </label>
                        );
                      })}
                      {users.filter(u => u.isActive && u.role !== 'ADMIN').length === 0 && (
                        <div style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>Нет доступных активных сотрудников.</div>
                      )}
                    </div>
                  </div>
                  <button type="submit" className="btn-submit">Добавить задачу</button>
                </form>
              </section>
            </div>
          )}

          {activeTab === 'alerts' && (
            <section className="alerts-list">
              <h2 style={{ marginBottom: '20px', fontWeight: 700 }}>⚠️ Активные предупреждения от ИИ и сотрудников</h2>
              {alerts.filter(a => a.status === 'ACTIVE').map((alert) => (
                <div key={alert.id} className="alert-card alert-pulse">
                  <div className="alert-info">
                    <div className="alert-title-row">
                      <span className="badge blocked">Проблема</span>
                      <span className="alert-task-name">{alert.task.name}</span>
                    </div>
                    <span className="alert-project-name">Проект: {alert.task.project.name}</span>
                    <p className="alert-text-content">{alert.text}</p>
                  </div>
                  <button 
                    className="alert-btn-resolve"
                    onClick={() => handleResolveAlert(alert.id)}
                  >
                    ✅ Решить проблему
                  </button>
                </div>
              ))}
              {alerts.filter(a => a.status === 'ACTIVE').length === 0 && (
                <div className="no-alerts">
                  🎉 Нет активных алертов. Все инженеры работают в штатном режиме!
                </div>
              )}
            </section>
          )}

          {activeTab === 'admin' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '30px' }}>
              {/* Telegram Webhook & Onboarding Section */}
              <section className="form-card" style={{ border: '1px solid rgba(14, 165, 233, 0.3)', background: 'linear-gradient(180deg, rgba(14, 165, 233, 0.05) 0%, rgba(15, 23, 42, 0.6) 100%)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '15px', marginBottom: '15px' }}>
                  <div>
                    <h2 className="form-title" style={{ color: 'var(--accent-cyan)', marginBottom: '4px' }}>
                      🤖 Telegram Webhook & Внедрение для инженеров
                    </h2>
                    <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>
                      Серверный режим 24/7 на Vercel (0 серверов, мгновенные уведомления Директору о блокерах).
                    </p>
                  </div>
                  <button
                    onClick={handleConnectWebhook}
                    disabled={isConnectingWebhook}
                    className="inline-btn"
                    style={{
                      background: 'var(--accent-cyan)',
                      color: '#000',
                      borderColor: 'var(--accent-cyan)',
                      fontWeight: 700,
                      padding: '8px 16px',
                      fontSize: '0.9rem',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '8px',
                    }}
                  >
                    {isConnectingWebhook ? '⏳ Подключение...' : '🚀 Привязать Webhook к Vercel'}
                  </button>
                </div>

                {webhookLog && (
                  <div
                    style={{
                      padding: '12px 16px',
                      borderRadius: '8px',
                      marginBottom: '15px',
                      fontSize: '0.85rem',
                      background: webhookLog.success ? 'rgba(34, 197, 94, 0.15)' : 'rgba(239, 68, 68, 0.15)',
                      border: `1px solid ${webhookLog.success ? 'rgba(34, 197, 94, 0.3)' : 'rgba(239, 68, 68, 0.3)'}`,
                      color: webhookLog.success ? '#4ade80' : '#f87171',
                    }}
                  >
                    <div style={{ fontWeight: 600, marginBottom: '4px' }}>
                      {webhookLog.message || (webhookLog.success ? '✅ Webhook успешно настроен!' : '❌ Ошибка настройки')}
                    </div>
                    {webhookLog.configuredUrl && (
                      <div style={{ color: '#cbd5e1', fontSize: '0.8rem' }}>
                        🔗 Webhook URL: <code>{webhookLog.configuredUrl}</code>
                      </div>
                    )}
                  </div>
                )}

                {/* Onboarding instructions template for engineers */}
                <div style={{ background: 'rgba(0,0,0,0.3)', padding: '15px', borderRadius: '8px', border: '1px solid var(--border-color)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                    <span style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--accent-orange)' }}>
                      📋 Текст-приглашение для чата проектировщиков / инженеров:
                    </span>
                    <button
                      onClick={handleCopyInvite}
                      className="inline-btn"
                      style={{ padding: '4px 10px', fontSize: '0.78rem' }}
                    >
                      {copiedInvite ? '✅ Скопировано!' : '📋 Скопировать текст'}
                    </button>
                  </div>
                  <pre
                    style={{
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                      color: '#94a3b8',
                      fontSize: '0.82rem',
                      lineHeight: '1.45',
                      margin: 0,
                      fontFamily: 'inherit',
                    }}
                  >
                    {`👋 Коллеги, мы запустили систему управления задачами и фиксации блокеров в Telegram!\n\n1️⃣ Откройте бота: https://t.me/your_bot_username\n2️⃣ Нажмите /start и кнопку «📱 Поделиться контактом» (или отправьте свой номер телефона)\n3️⃣ Нажмите /tasks, чтобы увидеть текущие задачи и разделы\n\n💡 Если у вас возник блокер или задержка от смежников (АР, КР, ОВ, ВК, ЭОМ) — просто напишите текстом в бот (например: «Ждем подоснову от ОВ»), ИИ сам зафиксирует проблему и уведомит Директора!`}
                  </pre>
                </div>
              </section>

              {/* Add Employee Form */}
              <section className="form-card">
                <h2 className="form-title">👤 Добавить Сотрудника</h2>
                <form onSubmit={handleCreateUser} style={{ display: 'flex', flexWrap: 'wrap', gap: '15px' }}>
                  <div className="form-group" style={{ flex: '1 1 200px', marginBottom: '0px' }}>
                    <label className="form-label">ФИО сотрудника</label>
                    <input 
                      type="text" 
                      className="form-input" 
                      placeholder="Например: Иванов Иван" 
                      value={newUserName}
                      onChange={(e) => setNewUserName(e.target.value)}
                      required 
                    />
                  </div>
                  <div className="form-group" style={{ flex: '1 1 200px', marginBottom: '0px' }}>
                    <label className="form-label">Номер телефона (для Telegram)</label>
                    <input 
                      type="text" 
                      className="form-input" 
                      placeholder="Например: +77071234567" 
                      value={newUserPhone}
                      onChange={(e) => setNewUserPhone(e.target.value)}
                    />
                  </div>
                  <div className="form-group" style={{ flex: '1 1 150px', marginBottom: '0px' }}>
                    <label className="form-label">Роль</label>
                    <select 
                      className="form-select" 
                      value={newUserRole}
                      onChange={(e) => setNewUserRole(e.target.value)}
                      required
                    >
                      <option value="ADMIN">Директор / Администратор</option>
                      <option value="MANAGER">Руководитель</option>
                      <option value="CHIEF_ACCOUNTANT">Главный бухгалтер</option>
                      <option value="ACCOUNTANT">Бухгалтер</option>
                      <option value="SUPPLY">Снабжение / Закупщик</option>
                      <option value="WAREHOUSE">Кладовщик</option>
                      <option value="ENGINEER">Инженер</option>
                      <option value="ASSEMBLER">Сборщик</option>
                    </select>
                  </div>
                  {newUserRole === 'MANAGER' && (
                    <div className="form-group" style={{ flex: '1 1 180px', marginBottom: '0px' }}>
                      <label className="form-label">Направление руководителя</label>
                      <select
                        className="form-select"
                        value={newUserDepartment}
                        onChange={(e) => setNewUserDepartment(e.target.value)}
                      >
                        <option value="KIPIA">🔧 КИПиА</option>
                        <option value="ELECTRIC">⚡ Электрика</option>
                        <option value="GENERAL">🏢 Общие / Проекты</option>
                      </select>
                    </div>
                  )}
                  <div className="form-group" style={{ flex: '1 1 200px', marginBottom: '0px' }}>
                    <label className="form-label">Должность</label>
                    <input 
                      type="text" 
                      className="form-input" 
                      placeholder="Например: Слесарь КИПиА" 
                      value={newUserTitle}
                      onChange={(e) => setNewUserTitle(e.target.value)}
                    />
                  </div>
                  <div className="form-group" style={{ flex: '1 1 200px', marginBottom: '0px' }}>
                    <label className="form-label">Логин (для веб-портала)</label>
                    <input 
                      type="text" 
                      className="form-input" 
                      placeholder="nickname" 
                      autoComplete="new-password"
                      value={newUserLogin}
                      onChange={(e) => setNewUserLogin(e.target.value)}
                    />
                  </div>
                  <div className="form-group" style={{ flex: '1 1 200px', marginBottom: '0px' }}>
                    <label className="form-label">Пароль</label>
                    <input 
                      type="text" 
                      className="form-input" 
                      placeholder="password123" 
                      autoComplete="new-password"
                      value={newUserPassword}
                      onChange={(e) => setNewUserPassword(e.target.value)}
                    />
                  </div>
                  <div className="form-group" style={{ flex: '1 1 140px', marginBottom: '0px' }}>
                    <label className="form-label">ПИН-код (4 цифры)</label>
                    <input 
                      type="text" 
                      maxLength={4}
                      className="form-input" 
                      placeholder="Напр: 4821" 
                      value={newUserPinCode}
                      onChange={(e) => setNewUserPinCode(e.target.value.replace(/\D/g, ''))}
                    />
                  </div>
                  <button type="submit" disabled={isAddingUser} className="btn-submit" style={{ alignSelf: 'flex-end', height: '42px', marginTop: '10px', opacity: isAddingUser ? 0.75 : 1, cursor: isAddingUser ? 'not-allowed' : 'pointer' }}>
                    {isAddingUser ? (
                      <span className="inline-flex items-center justify-center gap-2 text-white">
                        <InlineClockSpinner /> Подождите...
                      </span>
                    ) : (
                      'Добавить сотрудника'
                    )}
                  </button>
                </form>
              </section>

              {/* Manage Employees Table */}
              <section className="form-card">
                <h2 className="form-title">⚙️ Список Сотрудников и Роли</h2>
                
                {/* CSV Import/Export Toolbar */}
                <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginBottom: '20px', borderBottom: '1px dashed var(--border-color)', paddingBottom: '15px' }}>
                  <button onClick={handleExportUsers} className="inline-btn" style={{ background: 'var(--accent-cyan)', color: '#000', borderColor: 'var(--accent-cyan)', padding: '6px 12px', fontSize: '0.82rem', fontWeight: 600 }}>
                    📥 Экспорт сотрудников (CSV)
                  </button>
                  <button onClick={handleExportTasks} className="inline-btn" style={{ background: 'var(--accent-cyan)', color: '#000', borderColor: 'var(--accent-cyan)', padding: '6px 12px', fontSize: '0.82rem', fontWeight: 600 }}>
                    📥 Экспорт всех задач (CSV)
                  </button>
                  <label className="inline-btn" style={{ cursor: 'pointer', background: 'rgba(255,255,255,0.08)', padding: '6px 12px', fontSize: '0.82rem', display: 'inline-flex', alignItems: 'center', borderColor: 'rgba(255,255,255,0.2)' }}>
                    📤 Импорт из CSV (массовый)
                    <input 
                      type="file" 
                      accept=".csv" 
                      onChange={handleImportCSV} 
                      style={{ display: 'none' }} 
                    />
                  </label>
                </div>

                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.88rem' }}>
                    <thead>
                      <tr style={{ borderBottom: '2px solid var(--border-color)', textAlign: 'left', color: 'var(--text-muted)' }}>
                        <th style={{ padding: '10px' }}>ФИО</th>
                        <th style={{ padding: '10px' }}>Телефон</th>
                        <th style={{ padding: '10px' }}>Должность</th>
                        <th style={{ padding: '10px' }}>Роль</th>
                        <th style={{ padding: '10px', textAlign: 'right' }}>Действия</th>
                      </tr>
                    </thead>
                    <tbody>
                      {users.map(u => {
                        const rowOpacity = u.isActive ? 1 : 0.55;
                        return (
                          <tr key={u.id} style={{ borderBottom: '1px solid var(--border-color)', opacity: rowOpacity }}>
                            <td style={{ padding: '10px', fontWeight: 600 }}>
                              <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                {u.name}
                                {!u.isActive && <span className="badge blocked" style={{ fontSize: '0.68rem', padding: '2px 6px' }}>Архив</span>}
                              </span>
                            </td>
                            <td style={{ padding: '10px', color: 'var(--text-muted)' }}>{u.phone || '—'}</td>
                            <td style={{ padding: '10px' }}>{u.title || '—'}</td>
                            <td style={{ padding: '10px' }}>
                              <span className={`badge ${u.role.toLowerCase() === 'admin' ? 'design' : u.role.toLowerCase() === 'manager' ? 'design' : u.role.toLowerCase().includes('accountant') ? 'purchase' : u.role.toLowerCase() === 'supply' ? 'purchase' : u.role.toLowerCase() === 'engineer' ? 'commissioning' : 'assembly'}`}>
                                {u.role === 'ADMIN' ? 'Директор' : u.role === 'MANAGER' ? `Руководитель${u.department === 'KIPIA' ? ' • КИПиА' : u.department === 'ELECTRIC' ? ' • Электрика' : u.department === 'GENERAL' ? ' • Общие' : ''}` : u.role === 'CHIEF_ACCOUNTANT' ? 'Главный бухгалтер' : u.role === 'ACCOUNTANT' ? 'Бухгалтер' : u.role === 'SUPPLY' ? 'Снабжение' : u.role === 'WAREHOUSE' ? 'Кладовщик' : u.role === 'ENGINEER' ? 'Инженер' : 'Сборщик'}
                              </span>
                            </td>
                            <td style={{ padding: '10px' }}>
                              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '15px' }}>
                                <button 
                                  onClick={() => startEditingUser(u)} 
                                  style={{ background: 'transparent', border: 'none', cursor: 'pointer', fontSize: '1.2rem', padding: '4px' }} 
                                  title="Редактировать сотрудника"
                                >
                                  ✏️
                                </button>
                                <button 
                                  onClick={() => handleToggleUserActive(u)} 
                                  style={{ background: 'transparent', border: 'none', cursor: 'pointer', fontSize: '1.2rem', padding: '4px' }} 
                                  title={u.isActive ? "Архивировать сотрудника" : "Восстановить из архива"}
                                >
                                  {u.isActive ? "📦" : "🔄"}
                                </button>
                                <button 
                                  onClick={() => handleDeleteUser(u.id)} 
                                  style={{ background: 'transparent', border: 'none', cursor: 'pointer', fontSize: '1.2rem', padding: '4px' }} 
                                  title="Удалить сотрудника из системы"
                                >
                                  🗑️
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* History Alerts Log */}
              <section className="form-card">
                <h2 className="form-title">📋 История алертов и задержек</h2>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  {alerts.map(a => (
                    <div key={a.id} className="alert-card" style={{ animation: 'none', borderColor: a.status === 'ACTIVE' ? '#ff3344' : 'var(--border-color)', opacity: a.status === 'ACTIVE' ? 1 : 0.65 }}>
                      <div className="alert-info">
                        <div className="alert-title-row">
                          <span className={`badge ${a.status === 'ACTIVE' ? 'blocked' : 'done'}`}>
                            {a.status === 'ACTIVE' ? 'Проблема' : 'Решена'}
                          </span>
                          <span className="alert-task-name">{a.task.name}</span>
                        </div>
                        <span className="alert-project-name">Проект: {a.task.project.name}</span>
                        <p className="alert-text-content">{a.text}</p>
                        <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                          Создано: {formatDateTime(a.createdAt)}
                        </span>
                      </div>
                      {a.status === 'ACTIVE' && (
                        <button className="alert-btn-resolve" onClick={() => handleResolveAlert(a.id)}>
                          ✅ Решить проблему
                        </button>
                      )}
                    </div>
                  ))}
                  {alerts.length === 0 && (
                    <div style={{ textAlign: 'center', padding: '20px', color: 'var(--text-muted)' }}>
                      История алертов пуста. Проблем на производстве не зафиксировано.
                    </div>
                  )}
                </div>
              </section>

              {/* Full System Backup (Excel + Documents ZIP) */}
              {currentUser?.role === 'ADMIN' && (
                <section className="form-card mb-4">
                  <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 mb-3">
                    <div>
                      <h2 className="form-title m-0">📦 Полная выгрузка данных (Excel + Документы)</h2>
                      <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 mb-0">
                        Резервная копия всех таблиц Neon PostgreSQL и актуальных PDF-документов из Vercel Blob
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2.5">
                    <button
                      type="button"
                      disabled={backupLoadingType !== null}
                      onClick={() => handleDownloadFullBackup('excel')}
                      className="inline-flex items-center justify-center gap-2 min-h-[40px] px-4 py-2 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 border border-slate-900 dark:border-white text-xs font-semibold shadow-sm hover:opacity-90 cursor-pointer disabled:opacity-60"
                    >
                      {backupLoadingType === 'excel'
                        ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Подождите...</span>
                        : '📊 Скачать всю базу в Excel (.xlsx)'}
                    </button>
                    <button
                      type="button"
                      disabled={backupLoadingType !== null}
                      onClick={() => handleDownloadFullBackup('zip')}
                      className="inline-flex items-center justify-center gap-2 min-h-[40px] px-4 py-2 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 text-xs font-semibold hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer disabled:opacity-60"
                    >
                      {backupLoadingType === 'zip'
                        ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Собираем архив...</span>
                        : '🗂️ Скачать архив всех актуальных документов (.zip)'}
                    </button>
                  </div>
                </section>
              )}

              {/* Audit Logs */}
              <section className="form-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '15px', flexWrap: 'wrap', gap: '10px' }}>
                  <h2 className="form-title" style={{ margin: 0 }}>🔍 Журнал действий (Audit Logs)</h2>
                  <div className="flex flex-wrap items-center gap-2">
                    {currentUser?.role === 'ADMIN' && (
                      <button
                        type="button"
                        disabled={isCleaningBlobs}
                        onClick={handleCheckBlobsDryRun}
                        className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 text-xs font-semibold hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer disabled:opacity-60"
                        title="Предпросмотр неиспользуемых файлов в Vercel Blob (старше 48 часов)"
                      >
                        {isCleaningBlobs ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Проверка Blob...</span> : '🔍 Проверить мусор в хранилище (Blob)'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleExportAuditLogsTxt}
                      className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 border border-slate-900 dark:border-white text-xs font-semibold hover:opacity-90 cursor-pointer"
                      title="Выгрузить журнал действий в текстовый файл (.txt для Блокнота)"
                    >
                      📝 Скачать в Блокнот (.txt)
                    </button>
                  </div>
                </div>
                {blobCleanupResult && (
                  <div className="mb-3 px-3.5 py-2.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-300 dark:border-emerald-700 text-emerald-900 dark:text-emerald-200 text-xs font-semibold">
                    ✅ {blobCleanupResult}
                  </div>
                )}
                <div style={{ overflowX: 'auto' }}>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Дата и Время</th>
                        <th>Сотрудник</th>
                        <th>Действие</th>
                        <th>Детали</th>
                      </tr>
                    </thead>
                    <tbody>
                      {auditLogs.map(log => (
                        <tr key={log.id}>
                          <td>{formatDateTime(log.createdAt)}</td>
                          <td>{log.user ? `${log.user.name} (${log.user.role})` : 'Система / Мастер-Админ'}</td>
                          <td>
                            <span className="badge" style={{ background: '#3b82f6', color: '#fff' }}>
                              {log.action}
                            </span>
                          </td>
                          <td>{log.details || '-'}</td>
                        </tr>
                      ))}
                      {auditLogs.length === 0 && (
                        <tr>
                          <td colSpan={4} style={{ textAlign: 'center', padding: '20px', color: 'var(--text-muted)' }}>
                            Журнал действий пока пуст.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          )}

          {activeTab === 'my-tasks' && (
            <section className="form-card">
              <h2 className="form-title">📋 Мои задачи</h2>
              {currentUser?.role === 'SUPPLY' && (() => {
                const activeSupplyPurchases = supplyPurchases.filter(
                  (pur: any) =>
                    ['IN_SUPPLY', 'IN_PROCUREMENT', 'APPROVED'].includes(pur.status) ||
                    (['PAID_AND_ORDERED', 'PAID', 'POA_ISSUED'].includes(pur.status) && !pur.isDirectByManager)
                );
                if (activeSupplyPurchases.length === 0) return null;
                return (
                  <div style={{ marginBottom: '24px' }}>
                    <h3 style={{ color: '#38bdf8', marginBottom: '10px' }}>
                      📦 Заявки ТМЦ к отработке ({activeSupplyPurchases.length})
                    </h3>
                    <div className="tasks-list">
                      {activeSupplyPurchases.map((pur: any) => {
                        const needsInTransit = ['PAID_AND_ORDERED', 'PAID', 'POA_ISSUED'].includes(pur.status);
                        return (
                          <div
                            key={`sup_pur_${pur.id}`}
                            className="task-item"
                            onClick={() => {
                              setHighlightPurchaseId(pur.id);
                              setActiveTab('purchases');
                            }}
                            style={{
                              borderLeft: `3px solid ${needsInTransit ? '#8b5cf6' : '#f59e0b'}`,
                              cursor: 'pointer',
                            }}
                          >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', flexWrap: 'wrap' }}>
                              <div>
                                <div style={{ fontWeight: 600, fontSize: '1rem', color: 'var(--text-primary)' }}>
                                  #{pur.id} — {pur.title}
                                </div>
                                <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginTop: '4px' }}>
                                  Проект: <strong>{pur.project?.name || 'Без проекта'}</strong> • Инициатор: {pur.requester?.name || 'Сотрудник'}
                                  {pur.plannedDeliveryDate || pur.expectedDeliveryDate ? (
                                    <> • 🚚 Доставка: {new Date(pur.expectedDeliveryDate || pur.plannedDeliveryDate).toLocaleDateString('ru-RU')}</>
                                  ) : null}
                                </div>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setHighlightPurchaseId(pur.id);
                                    setActiveTab('purchases');
                                  }}
                                  className="inline-btn"
                                  style={{ marginTop: '8px', background: '#3b82f6', color: '#fff', fontSize: '0.78rem', padding: '4px 10px' }}
                                >
                                  🛒 Отработать заявку #{pur.id} в Закупках ТМЦ
                                </button>
                              </div>
                              <span className="badge purchase">
                                {needsInTransit ? 'Оплачено / Отправить в путь' : 'В снабжении'}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}
              {projects.map(p => {
                const myTasks = p.tasks.filter(t => t.assignees?.some(a => a.id === currentUser?.id));
                if (myTasks.length === 0) return null;
                return (
                  <div key={p.id} style={{ marginBottom: '20px' }}>
                    <h3 style={{ color: 'var(--accent-cyan)', marginBottom: '10px' }}>Проект: {p.name}</h3>
                    <div className="tasks-list">
                      {myTasks.map(t => {
                        const purMatch = (t.description || '').match(/(?:по заявке|Заявка на закупку ТМЦ)\s*#(\d+)/i);
                        const linkedPurchaseId = purMatch ? Number(purMatch[1]) : null;
                        return (
                          <div
                            key={t.id}
                            className="task-item"
                            onClick={() => {
                              if (linkedPurchaseId) {
                                setHighlightPurchaseId(linkedPurchaseId);
                                setActiveTab('purchases');
                              }
                            }}
                            style={{
                              borderLeft: `3px solid ${t.status === 'DONE' ? '#10b981' : t.status === 'BLOCKED' ? '#ef4444' : '#3b82f6'}`,
                              cursor: linkedPurchaseId ? 'pointer' : 'default',
                            }}
                          >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
                              <div>
                                <div style={{ fontWeight: 600, fontSize: '1rem', color: 'var(--text-primary)' }}>{t.name}</div>
                                {t.description && <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', marginTop: '4px', whiteSpace: 'pre-line' }}>{t.description}</div>}
                                {linkedPurchaseId && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setHighlightPurchaseId(linkedPurchaseId);
                                      setActiveTab('purchases');
                                    }}
                                    className="inline-btn"
                                    style={{ marginTop: '8px', background: '#3b82f6', color: '#fff', fontSize: '0.78rem', padding: '4px 10px' }}
                                  >
                                    🛒 Открыть заявку #{linkedPurchaseId} в Закупках ТМЦ
                                  </button>
                                )}
                              </div>
                              <span className={`badge ${t.status === 'DONE' ? 'done' : t.status === 'BLOCKED' ? 'blocked' : 'in_progress'}`}>
                                {t.status}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
              {projects.every(p => p.tasks.filter(t => t.assignees?.some(a => a.id === currentUser?.id)).length === 0) &&
                !(currentUser?.role === 'SUPPLY' && supplyPurchases.some((pur: any) =>
                  ['IN_SUPPLY', 'IN_PROCUREMENT', 'APPROVED'].includes(pur.status) ||
                  (['PAID_AND_ORDERED', 'PAID', 'POA_ISSUED'].includes(pur.status) && !pur.isDirectByManager)
                )) && (
                <div style={{ color: 'var(--text-muted)' }}>У вас пока нет активных задач.</div>
              )}
            </section>
          )}

          {activeTab === 'purchases' && (
            <PurchasesTab currentUser={currentUser} projects={projects} users={users} highlightPurchaseId={highlightPurchaseId} initialStatusFilter={purchasesInitialFilter} />
          )}

          {activeTab === 'trips' && (
            <TripsTab currentUser={currentUser} projects={projects} users={users} highlightTripId={highlightTripId} />
          )}

          {activeTab === 'tools' && (
            <ToolsTab currentUser={currentUser} projects={projects} users={users} />
          )}

          {activeTab === 'accounting' && (
            <AccountingTab
              currentUser={currentUser}
              projects={projects}
              users={users}
              onNavigateToPurchase={(id: number) => {
                setPurchasesInitialFilter(undefined);
                setHighlightPurchaseId(id);
                setActiveTab('purchases');
              }}
              onNavigateToTrip={(id: number) => {
                setHighlightTripId(id);
                setActiveTab('trips');
              }}
            />
          )}

          {activeTab === 'sales' && (
            <SalesTab currentUser={currentUser} />
          )}
        </main>
        <HelpGuideModal
          isOpen={helpModalOpen}
          onClose={() => setHelpModalOpen(false)}
          role={currentUser?.role}
          department={currentUser?.department}
          userName={currentUser?.name}
        />
      </div>

      {/* 2. Interactive Telegram Simulator Panel (hidden in production) */}
      {process.env.NEXT_PUBLIC_SHOW_BOT_SIMULATOR === 'true' && currentUser?.role === 'ADMIN' && (
        <aside className="simulator-panel">
          <div className="simulator-header">
          <h2 className="simulator-title">📱 Симулятор Telegram-Бота</h2>
          <p className="simulator-desc">Для тестирования логики инженеров в реальном времени</p>
        </div>

        {/* Dropdown controls */}
        <div className="sim-controls">
          <label className="sim-label">Выберите инженера:</label>
          <select 
            className="sim-select" 
            value={selectedPhone}
            onChange={(e) => handlePhoneChange(e.target.value)}
          >
            <option value="">-- Выберите сотрудника --</option>
            {users.filter(u => u.isActive).map(u => (
              <option key={u.id} value={u.phone}>
                {u.name} ({u.title || (u.role === 'ADMIN' ? 'Директор' : u.role === 'ENGINEER' ? 'Инженер' : 'Сборщик')})
              </option>
            ))}
          </select>
          {selectedPhone && (
            <div style={{ display: 'flex', gap: '8px', marginTop: '5px' }}>
              <button 
                className="inline-btn" 
                style={{ flex: 1, padding: '4px', fontSize: '0.75rem' }}
                onClick={() => sendSimMessage('/tasks')}
              >
                📋 Задачи (/tasks)
              </button>
              <button 
                className="inline-btn" 
                style={{ flex: 1, padding: '4px', fontSize: '0.75rem' }}
                onClick={() => sendSimMessage('/start')}
              >
                🔄 Сброс бота (/start)
              </button>
            </div>
          )}
        </div>

        {/* Mock Phone Bezel */}
        <div className="phone-mockup">
          <div className="phone-notch"></div>
          <div className="phone-screen">
            {selectedPhone ? (
              <>
                {/* Chat window */}
                <div className="chat-messages">
                  {phoneMessages.map((msg, idx) => (
                    <div 
                      key={idx} 
                      className={`message-bubble ${msg.sender === 'user' ? 'sent' : 'received'}`}
                    >
                      {msg.text}

                      {/* Render bot keyboards */}
                      {msg.sender === 'bot' && msg.keyboard && msg.keyboard.inline_keyboard && (
                        <div className="inline-buttons-container">
                          {msg.keyboard.inline_keyboard.map((row, rIdx) => (
                            <div key={rIdx} style={{ display: 'flex', gap: '5px' }}>
                              {row.map((btn, bIdx) => (
                                <button
                                  key={bIdx}
                                  className="inline-btn"
                                  style={{ flex: 1 }}
                                  onClick={() => handleInlineClick(btn.callback_data, btn.text)}
                                >
                                  {btn.text}
                                </button>
                              ))}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                  {isAiLoading && (
                    <div className="message-bubble received" style={{ display: 'flex', alignItems: 'center', gap: '8px', fontStyle: 'italic', color: 'var(--accent-cyan)' }}>
                      <span style={{ animation: 'blink 1.5s infinite' }}>🤖 Gemini AI анализирует отчет...</span>
                    </div>
                  )}
                  <div ref={chatEndRef} />
                </div>

                {/* Input area */}
                <div className="chat-input-area">
                  <input
                    type="text"
                    className="chat-input"
                    placeholder="Наберите текст или отчет..."
                    value={inputText}
                    onChange={(e) => setInputText(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && sendSimMessage(inputText)}
                    disabled={isAiLoading}
                  />
                  <button 
                    className="send-btn"
                    onClick={() => sendSimMessage(inputText)}
                    disabled={isAiLoading}
                  >
                    ✈️
                  </button>
                </div>
              </>
            ) : (
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', padding: '30px', textAlign: 'center', color: 'var(--text-muted)' }}>
                <span style={{ fontSize: '3rem', marginBottom: '15px' }}>📱</span>
                <p>Выберите инженера в меню выше, чтобы активировать симулятор телефона.</p>
              </div>
            )}
          </div>
        </div>
      </aside>
      )}

      {/* 3. Edit Employee Modal */}
      {showUserModal && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(0, 0, 0, 0.8)',
          backdropFilter: 'blur(8px)',
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          zIndex: 1000,
        }}>
          <div className="form-card" style={{
            width: '100%',
            maxWidth: '500px',
            margin: '20px',
            maxHeight: '90vh',
            overflowY: 'auto',
            boxShadow: '0 20px 40px rgba(0,0,0,0.5)',
            border: '1px solid var(--border-color)',
            background: '#151b26'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', borderBottom: '1px solid var(--border-color)', paddingBottom: '10px' }}>
              <h2 className="form-title" style={{ margin: 0, fontSize: '1.25rem' }}>👤 Редактировать Сотрудника</h2>
              <button 
                onClick={() => setShowUserModal(false)}
                style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', fontSize: '1.5rem', cursor: 'pointer' }}
              >
                &times;
              </button>
            </div>
            <form onSubmit={handleSaveUserEdit} style={{ display: 'flex', flexDirection: 'column', gap: '15px' }}>
              <div className="form-group">
                <label className="form-label">ФИО сотрудника</label>
                <input 
                  type="text" 
                  className="form-input" 
                  value={editUserName}
                  onChange={(e) => setEditUserName(e.target.value)}
                  required 
                />
              </div>
              <div className="form-group">
                <label className="form-label">Номер телефона (для Telegram)</label>
                <input 
                  type="text" 
                  className="form-input" 
                  value={editUserPhone}
                  onChange={(e) => setEditUserPhone(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label className="form-label">Должность</label>
                <input 
                  type="text" 
                  className="form-input" 
                  value={editUserTitle}
                  onChange={(e) => setEditUserTitle(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label className="form-label">Логин (веб-портал)</label>
                <input 
                  type="text" 
                  className="form-input" 
                  autoComplete="new-password"
                  value={editUserLogin}
                  onChange={(e) => setEditUserLogin(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label className="form-label">Сменить пароль (оставьте пустым, чтобы не менять)</label>
                <input 
                  type="password" 
                  className="form-input" 
                  placeholder="Новый пароль..."
                  autoComplete="new-password"
                  value={editUserPassword}
                  onChange={(e) => setEditUserPassword(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label className="form-label">Персональный ПИН-код (4 цифры для счетов &gt;500k ₸)</label>
                <input 
                  type="text" 
                  maxLength={4}
                  className="form-input" 
                  placeholder="Напр: 4821" 
                  value={editUserPinCode}
                  onChange={(e) => setEditUserPinCode(e.target.value.replace(/\D/g, ''))}
                />
              </div>
              <div className="form-group">
                <label className="form-label">Роль</label>
                <select 
                  className="form-select" 
                  value={editUserRole}
                  onChange={(e) => setEditUserRole(e.target.value)}
                  required
                >
                  <option value="ADMIN">Директор / Администратор</option>
                  <option value="MANAGER">Руководитель</option>
                  <option value="CHIEF_ACCOUNTANT">Главный бухгалтер</option>
                  <option value="ACCOUNTANT">Бухгалтер</option>
                  <option value="SUPPLY">Снабжение / Закупщик</option>
                  <option value="WAREHOUSE">Кладовщик</option>
                  <option value="ENGINEER">Инженер</option>
                  <option value="ASSEMBLER">Сборщик</option>
                </select>
              </div>
              {editUserRole === 'MANAGER' && (
                <div className="form-group">
                  <label className="form-label">Направление руководителя</label>
                  <select
                    className="form-select"
                    value={editUserDepartment}
                    onChange={(e) => setEditUserDepartment(e.target.value)}
                  >
                    <option value="KIPIA">🔧 КИПиА</option>
                    <option value="ELECTRIC">⚡ Электрика</option>
                    <option value="GENERAL">🏢 Общие / Проекты</option>
                  </select>
                </div>
              )}
              
              <div className="form-group" style={{ flexDirection: 'row', alignItems: 'center', gap: '10px', marginTop: '5px' }}>
                <input 
                  type="checkbox" 
                  id="editUserIsActive"
                  checked={editUserIsActive}
                  onChange={(e) => setEditUserIsActive(e.target.checked)}
                  style={{ width: '18px', height: '18px', cursor: 'pointer' }}
                />
                <label htmlFor="editUserIsActive" style={{ cursor: 'pointer', userSelect: 'none', fontWeight: 500, fontSize: '0.9rem' }}>
                  Сотрудник активен (не в архиве)
                </label>
              </div>

              <div style={{ display: 'flex', gap: '12px', marginTop: '15px', justifyContent: 'flex-end' }}>
                <button 
                  type="button" 
                  className="px-4 py-2 rounded-xl bg-slate-100 text-slate-900 border border-slate-300 hover:bg-slate-200 dark:bg-slate-800 dark:text-white dark:border-slate-600 dark:hover:bg-slate-700 text-xs font-medium cursor-pointer"
                  onClick={() => setShowUserModal(false)}
                >
                  Отмена
                </button>
                <button 
                  type="submit" 
                  className="btn-submit" 
                  style={{ width: 'auto', padding: '8px 20px', marginTop: 0 }}
                >
                  Сохранить
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* 4. Login Overlay Modal */}
      {showLoginModal && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(5, 8, 16, 0.95)',
          backdropFilter: 'blur(12px)',
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          zIndex: 9999,
        }}>
          <div className="form-card" style={{
            width: '100%',
            maxWidth: '420px',
            margin: '20px',
            boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.7)',
            border: '1px solid rgba(255, 255, 255, 0.08)',
            background: 'linear-gradient(135deg, #111827 0%, #0b0f19 100%)',
            padding: '40px 30px',
            borderRadius: '16px',
            textAlign: 'center'
          }}>
            <div style={{ marginBottom: '30px' }}>
              <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '18px' }}>
                <img
                  src="/logo-512.png"
                  alt="АзияЭнергоАвтоматика"
                  className="w-16 h-16 object-contain"
                />
              </div>
              <h2 style={{ fontSize: '1.4rem', color: '#fff', fontWeight: 600, margin: '0 0 8px 0' }}>AE Project Manager</h2>
              <p style={{ fontSize: '0.85rem', color: '#94a3b8', margin: 0 }}>Управление и мониторинг шкафов автоматики</p>
            </div>
            
            <form onSubmit={handleLoginSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '20px', textAlign: 'left' }}>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label" style={{ color: '#94a3b8' }}>Логин (телефон или никнейм)</label>
                <input 
                  type="text" 
                  className="form-input" 
                  placeholder="Введите логин..."
                  style={{ background: '#1f2937', color: '#fff', border: '1px solid #374151', height: '42px', marginBottom: '15px' }}
                  value={loginUserId}
                  onChange={(e) => {
                    setLoginUserId(e.target.value);
                    setLoginError('');
                  }}
                  required
                />
                
                <label className="form-label" style={{ color: '#94a3b8' }}>Введите пароль доступа</label>
                <input 
                  type="password" 
                  className="form-input" 
                  placeholder="Введите пароль..."
                  style={{ background: '#1f2937', color: '#fff', border: '1px solid #374151', height: '42px' }}
                  value={loginPassword}
                  onChange={(e) => {
                    setLoginPassword(e.target.value);
                    setLoginError('');
                  }}
                  required
                />
              </div>

              {loginError && (
                <div style={{ color: '#ff3344', fontSize: '0.82rem', fontWeight: 500, padding: '8px 12px', background: 'rgba(255, 51, 68, 0.1)', border: '1px solid rgba(255, 51, 68, 0.2)', borderRadius: '8px' }}>
                  ❌ {loginError}
                </div>
              )}

              <button 
                type="submit" 
                className="btn-submit" 
                style={{ 
                  width: '100%', 
                  background: 'linear-gradient(135deg, var(--accent-orange) 0%, #e06000 100%)', 
                  color: '#000', 
                  fontWeight: 700, 
                  height: '42px', 
                  fontSize: '0.95rem',
                  borderRadius: '8px',
                  boxShadow: '0 4px 14px rgba(224, 96, 0, 0.3)'
                }}
              >
                Войти в систему
              </button>
            </form>
          </div>
        </div>
      )}
      {estimateProject && (
        <ProjectEstimateModal project={estimateProject} onClose={() => setEstimateProject(null)} />
      )}
      {blobPreviewData && (
        <div
          onClick={(e) => { if (e.target === e.currentTarget && !isCleaningBlobs && !isDownloadingBlobZip) setBlobPreviewData(null); }}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1100, padding: '16px' }}
        >
          <div className="w-full max-w-[700px] max-h-[88vh] flex flex-col gap-3 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-2xl p-5 shadow-2xl">
            <div className="flex justify-between items-center gap-2">
              <h3 className="m-0 text-base font-bold text-slate-900 dark:text-white">🔍 Проверка хранилища Vercel Blob (Dry Run)</h3>
              <button
                type="button"
                disabled={isCleaningBlobs || isDownloadingBlobZip}
                onClick={() => setBlobPreviewData(null)}
                className="inline-flex items-center justify-center w-9 h-9 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 font-bold hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer"
              >
                ✕
              </button>
            </div>
            <div className="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-100 leading-relaxed">
              Проверено файлов в Blob: <strong>{blobPreviewData.totalChecked}</strong> · Актуальных ссылок в БД: <strong>{blobPreviewData.referencedCount}</strong><br />
              Найдено «осиротевших» файлов (старше 48 часов): <strong>{blobPreviewData.candidatesCount}</strong> ({blobPreviewData.totalSizeMb} МБ)
            </div>
            {blobPreviewData.candidatesCount === 0 ? (
              <div className="p-5 text-center text-emerald-700 dark:text-emerald-300 text-sm font-semibold">
                ✅ Неиспользуемых файлов старше 48 часов не найдено!
              </div>
            ) : (
              <>
                <div className="overflow-y-auto max-h-[40vh] border border-slate-300 dark:border-slate-700 rounded-xl">
                  <table className="data-table" style={{ fontSize: '0.78rem' }}>
                    <thead>
                      <tr>
                        <th>Файл</th>
                        <th>Загружен</th>
                        <th>Размер</th>
                      </tr>
                    </thead>
                    <tbody>
                      {blobPreviewData.candidates.map((c) => (
                        <tr key={c.url}>
                          <td style={{ wordBreak: 'break-all' }}>{c.pathname}</td>
                          <td style={{ whiteSpace: 'nowrap' }}>{new Date(c.uploadedAt).toLocaleString('ru-RU')}</td>
                          <td style={{ whiteSpace: 'nowrap' }}>{c.sizeKb} КБ</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <label className="flex items-start gap-2.5 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-900 dark:text-slate-100 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={blobBackupConfirmed}
                    onChange={(e) => setBlobBackupConfirmed(e.target.checked)}
                    className="mt-0.5 w-4 h-4 accent-slate-900 cursor-pointer"
                  />
                  <span>Я скачал резервный архив или проверил список файлов перед безвозвратным удалением</span>
                </label>
              </>
            )}
            <div className="flex flex-wrap justify-between items-center gap-2 pt-1">
              <button
                type="button"
                disabled={isCleaningBlobs || isDownloadingBlobZip}
                onClick={() => setBlobPreviewData(null)}
                className="inline-flex items-center justify-center min-h-[40px] px-4 py-2 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-300 dark:border-slate-600 text-xs font-semibold hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer"
              >
                Закрыть
              </button>
              {blobPreviewData.candidatesCount > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={isCleaningBlobs || isDownloadingBlobZip}
                    onClick={handleDownloadOrphanBlobsZip}
                    className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 border border-slate-900 dark:border-white text-xs font-semibold hover:opacity-90 cursor-pointer disabled:opacity-60"
                  >
                    {isDownloadingBlobZip ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Скачивание ZIP...</span> : '📥 Скачать найденные файлы (ZIP)'}
                  </button>
                  <button
                    type="button"
                    disabled={isCleaningBlobs || isDownloadingBlobZip || !blobBackupConfirmed}
                    onClick={handleConfirmCleanupBlobs}
                    className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 py-2 rounded-lg bg-red-600 text-white border border-red-700 text-xs font-bold hover:bg-red-700 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                    title={!blobBackupConfirmed ? 'Сначала отметьте чекбокс подтверждения или скачайте ZIP-архив' : 'Удалить неиспользуемые файлы'}
                  >
                    {isCleaningBlobs ? <span className="inline-flex items-center gap-1.5"><InlineClockSpinner /> Удаление...</span> : '🧹 Удалить найденный мусор'}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {mergeSourceProject && (
        <div
          onClick={(e) => { if (e.target === e.currentTarget && !isMergingProject) setMergeSourceProject(null); }}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.78)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1100, padding: '16px' }}
        >
          <div className="form-card" style={{ width: 'min(520px, 100%)', background: '#151b26', border: '1px solid rgba(255,255,255,0.12)', borderRadius: '12px', padding: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
              <h3 style={{ margin: 0, fontSize: '1.05rem' }}>🔀 Объединить проекты</h3>
              <button
                type="button"
                disabled={isMergingProject}
                onClick={() => setMergeSourceProject(null)}
                className="inline-btn"
                style={{ background: 'rgba(255,255,255,0.08)', color: 'var(--text-primary)', padding: '4px 10px' }}
              >
                ✕
              </button>
            </div>
            <form onSubmit={handleMergeProjects} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div style={{ padding: '10px 12px', borderRadius: '8px', background: 'rgba(239, 68, 68, 0.1)', border: '1px solid rgba(239, 68, 68, 0.3)' }}>
                <div style={{ fontSize: '0.78rem', color: '#fca5a5', marginBottom: '4px', fontWeight: 600 }}>
                  Откуда переносим (дубликат будет удалён):
                </div>
                <div style={{ fontWeight: 700, fontSize: '0.95rem', color: 'var(--text-primary)' }}>
                  {mergeSourceProject.name}
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '4px' }}>
                  Закупок ТМЦ: <strong>{mergeSourceProject._count?.purchaseRequests || 0}</strong> ·
                  Командировок: <strong>{mergeSourceProject._count?.businessTrips || 0}</strong> ·
                  Задач: <strong>{mergeSourceProject._count?.tasks ?? mergeSourceProject.tasks?.length ?? 0}</strong> ·
                  Позиций сметы: <strong>{mergeSourceProject._count?.estimateItems || 0}</strong>
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '6px' }}>
                  В какой основной проект перенести все заявки и задачи:
                </label>
                <select
                  className="form-select"
                  value={mergeTargetId}
                  onChange={(e) => setMergeTargetId(e.target.value)}
                  required
                >
                  <option value="">-- Выберите основной проект --</option>
                  {projects
                    .filter((p) => p.id !== mergeSourceProject.id)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} (закупок: {p._count?.purchaseRequests || 0}, задач: {p._count?.tasks ?? p.tasks?.length ?? 0})
                      </option>
                    ))}
                </select>
              </div>

              <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end', marginTop: '6px' }}>
                <button
                  type="button"
                  disabled={isMergingProject}
                  onClick={() => setMergeSourceProject(null)}
                  className="px-4 py-2 rounded-xl bg-slate-100 text-slate-900 border border-slate-300 hover:bg-slate-200 dark:bg-slate-800 dark:text-white dark:border-slate-600 dark:hover:bg-slate-700 text-xs font-medium cursor-pointer"
                >
                  Отмена
                </button>
                <button
                  type="submit"
                  disabled={isMergingProject || !mergeTargetId}
                  className="btn-submit"
                  style={{ background: '#10b981', color: '#fff', fontWeight: 700 }}
                >
                  {isMergingProject ? '⏳ Перенос данных...' : '✅ Перенести заявки и удалить дубликат'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <FilePreviewModal
        file={dashboardPreviewFile}
        onClose={() => setDashboardPreviewFile(null)}
      />
    </div>
  );
}




