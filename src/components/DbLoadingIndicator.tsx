'use client';

import React, { useEffect, useState } from 'react';

export function InlineClockSpinner({ className = 'w-3.5 h-3.5' }: { className?: string }) {
  return (
    <svg
      className={`animate-spin shrink-0 ${className}`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" className="opacity-25" />
      <path d="M12 7v5l3 2" />
      <path d="M12 3a9 9 0 0 1 9 9" />
    </svg>
  );
}

interface DbLoadingIndicatorProps {
  message?: string;
  compact?: boolean;
}

export default function DbLoadingIndicator({
  message = 'Подождите, загружаем данные...',
  compact = false,
}: DbLoadingIndicatorProps) {
  const [showColdStartHint, setShowColdStartHint] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      setShowColdStartHint(true);
    }, 1500);
    return () => clearTimeout(timer);
  }, []);

  return (
    <div
      className={`flex items-center justify-center ${
        compact ? 'py-4' : 'py-10 px-4'
      }`}
    >
      <div className="bg-white dark:bg-slate-800 rounded-2xl border border-slate-200/80 dark:border-slate-700 shadow-sm px-6 py-5 flex items-center gap-3.5 max-w-sm w-full">
        <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-700 flex items-center justify-center text-slate-900 dark:text-white shrink-0">
          <InlineClockSpinner className="w-5 h-5" />
        </div>
        <div className="min-w-0 flex flex-col">
          <span className="text-sm font-semibold text-slate-900 dark:text-white leading-snug">
            {message}
          </span>
          {showColdStartHint && (
            <span className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Подключаемся к базе данных...
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
