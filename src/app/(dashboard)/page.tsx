'use client';

import { format, isValid, parseISO } from 'date-fns';
import {
  Briefcase,
  CalendarIcon,
  ChevronDown,
  ChevronRight,
  Gift,
  Loader2,
  Repeat,
  Target,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AuthNavButton } from '@/components/features/auth/AuthNavButton';
import { BranchManager } from '@/components/features/budget/BranchManager';
import { DashboardNavSheet } from '@/components/features/budget/DashboardNavSheet';
import { ExpenseForm } from '@/components/features/budget/ExpenseForm';
import { ExpenseList } from '@/components/features/budget/ExpenseList';
import { ExportMenu } from '@/components/features/budget/ExportMenu';
import { GoalForm } from '@/components/features/budget/GoalForm';
import { IncomeSourceManager } from '@/components/features/budget/IncomeSourceManager';
import { MobileAddExpenseSheet } from '@/components/features/budget/MobileAddExpenseSheet';
import { MobileAddIncomeSheet } from '@/components/features/budget/MobileAddIncomeSheet';
import { MobileBalancesOverview } from '@/components/features/budget/MobileBalancesOverview';
import { OneTimeIncomeManager } from '@/components/features/budget/OneTimeIncomeManager';
import { PocketAllocationEditor } from '@/components/features/budget/PocketAllocationEditor';
import { PocketChart } from '@/components/features/budget/PocketChart';
import { RecurringExpenseManager } from '@/components/features/budget/RecurringExpenseManager';
import { SavingsChart } from '@/components/features/budget/SavingsChart';
import { SavingsGoalManager } from '@/components/features/budget/SavingsGoalManager';
import { SettingsPanel } from '@/components/features/budget/SettingsPanel';
import { StatsCard } from '@/components/features/budget/StatsCard';
import { SyncAlert } from '@/components/features/budget/SyncAlert';
import { ValidationAlert } from '@/components/features/budget/ValidationAlert';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { NavStepper } from '@/components/ui/nav-stepper';
import { ResponsivePicker } from '@/components/ui/responsive-picker';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { useBudget } from '@/hooks/useBudget';
import { useNarrowViewport } from '@/hooks/useNarrowViewport';
import { pocketPeriodEndsOnOrAfterBalance } from '@/lib/pocketPeriods';
import { cn, getLocalDateString } from '@/lib/utils';

export default function Home() {
  const {
    isLoaded,
    isMutating,
    needsStartDatePrompt,
    syncProblem,
    resolveSyncProblem,
    expenses,
    spentPerPeriod,
    settings,
    branches,
    activeBranchId,
    savingsTimeline,
    pocketTimeline,
    currentSavings,
    currentPocketBalance,
    currentCombinedBalance,
    goalStats,
    validation,
    paydays,
    addExpense,
    removeExpense,
    updateExpense,
    moveExpenseToGoal,
    updateSettings,
    addGoal,
    updateGoal,
    removeGoal,
    moveGoalToExpense,
    toggleGoalHidden,
    addRecurringExpense,
    updateRecurringExpense,
    removeRecurringExpense,
    toggleRecurringExpenseHidden,
    addRecurringExpenseSkip,
    removeRecurringExpenseSkip,
    getPaydayEditRowsForDate,
    applyPaydayIncomeAmounts,
    applyPocketAmountForPayday,
    resetPocketAmountForPayday,
    monthlyIncome,
    monthlySavings,
    monthlyNetSavings,
    effectivePocketPerPeriod,
    addIncomeSource,
    updateIncomeSource,
    removeIncomeSource,
    toggleIncomeSourceHidden,
    switchBranch,
    createBranch,
    branchFromSavingsPoint,
    renameBranch,
    deleteBranch,
    importState,
    addOneTimeIncome,
    updateOneTimeIncome,
    removeOneTimeIncome,
    toggleOneTimeIncomeHidden,
  } = useBudget();

  const [editingGoalId, setEditingGoalId] = useState<string | null>(null);
  const [collapsedSections, setCollapsedSections] = useState<{
    goals: boolean;
    recurring: boolean;
    oneTime: boolean;
  }>({ goals: false, recurring: false, oneTime: false });
  const toggleSection = (key: 'goals' | 'recurring' | 'oneTime') =>
    setCollapsedSections((prev) => ({ ...prev, [key]: !prev[key] }));
  const [addPanel, setAddPanel] = useState<
    'goal' | 'recurring' | 'one-time' | 'income' | null
  >(null);
  const [activeExpensePeriodStart, setActiveExpensePeriodStart] = useState<
    string | null
  >(null);
  const [activeExpensePeriodIdx, setActiveExpensePeriodIdx] = useState<
    number | null
  >(null);
  const expenseLogRef = useRef<HTMLDivElement>(null);
  const goalsRef = useRef<HTMLDivElement>(null);

  const openExpensePeriod = (period: { start: string }) => {
    setActiveExpensePeriodStart(period.start);
    requestAnimationFrame(() => {
      expenseLogRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      });
    });
  };

  const openGoalEditor = (goalId: string) => {
    setCollapsedSections((prev) => ({ ...prev, goals: false }));
    setEditingGoalId(goalId);
    requestAnimationFrame(() => {
      goalsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  const handleActiveExpensePeriodChange = useCallback(
    (period: { index: number }) => {
      setActiveExpensePeriodIdx(period.index);
    },
    [],
  );

  const activePocketPoint = useMemo(() => {
    if (activeExpensePeriodIdx === null) return null;
    return pocketTimeline[activeExpensePeriodIdx] ?? null;
  }, [activeExpensePeriodIdx, pocketTimeline]);

  const chartStartYear = Number(settings.startDate.slice(0, 4));
  const chartEndYear = chartStartYear + 4;
  const [chartYear, setChartYear] = useState(() => {
    const y = new Date().getFullYear();
    if (y < chartStartYear) return chartStartYear;
    if (y > chartEndYear) return chartEndYear;
    return y;
  });
  const chartYearClamped = Math.max(
    chartStartYear,
    Math.min(chartEndYear, chartYear),
  );

  const [startDateDraft, setStartDateDraft] = useState<string>('');
  const [startDatePromptDismissed, setStartDatePromptDismissed] =
    useState(false);
  const [startDatePickerOpen, setStartDatePickerOpen] = useState(false);
  const showStartDatePrompt = needsStartDatePrompt && !startDatePromptDismissed;

  useEffect(() => {
    if (!showStartDatePrompt) return;
    setStartDateDraft(settings.startDate);
  }, [showStartDatePrompt, settings.startDate]);

  const parsedBalanceStartDate = startDateDraft
    ? parseISO(startDateDraft)
    : parseISO(settings.startDate);
  const isParsedBalanceStartDateValid = isValid(parsedBalanceStartDate);

  const narrow = useNarrowViewport();
  const currentMonth = new Date().getMonth() + 1;
  const firstHalf = currentMonth <= 6;
  const halfYearRange = useMemo(() => {
    if (firstHalf) {
      return {
        start: `${chartYearClamped}-01-01`,
        end: `${chartYearClamped}-06-30`,
      };
    }
    return {
      start: `${chartYearClamped}-07-01`,
      end: `${chartYearClamped}-12-31`,
    };
  }, [chartYearClamped, firstHalf]);

  const savingsChartData = useMemo(() => {
    const yearStart = `${chartYearClamped}-01-01`;
    const yearEnd = `${chartYearClamped}-12-31`;
    const inYear = savingsTimeline.filter(
      (p) => p.rawDate >= yearStart && p.rawDate <= yearEnd,
    );
    const hasJan1 = inYear.some((p) => p.rawDate === yearStart);
    let fullData: typeof inYear;
    if (hasJan1) {
      fullData = inYear;
    } else {
      const beforeYear = savingsTimeline
        .filter((p) => p.rawDate < yearStart)
        .sort((a, b) => b.rawDate.localeCompare(a.rawDate));
      const carryOver = beforeYear[0];
      if (!carryOver) {
        fullData = inYear;
      } else {
        const d = new Date(`${yearStart}T00:00:00`);
        const fmtDate = d.toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
        });
        fullData = [
          { ...carryOver, date: fmtDate, rawDate: yearStart, label: '…' },
          ...inYear,
        ];
      }
    }
    if (!narrow) return fullData;
    const { start: rangeStart, end: rangeEnd } = halfYearRange;
    const filtered = fullData.filter(
      (p) => p.rawDate >= rangeStart && p.rawDate <= rangeEnd,
    );
    if (!firstHalf && filtered.length > 0) {
      const lastBefore = fullData.filter((p) => p.rawDate < rangeStart).pop();
      if (lastBefore && filtered[0].rawDate !== rangeStart) {
        const d = new Date(`${rangeStart}T00:00:00`);
        const fmtDate = d.toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
        });
        filtered.unshift({
          ...lastBefore,
          date: fmtDate,
          rawDate: rangeStart,
          label: '…',
        });
        filtered.sort((a, b) => a.rawDate.localeCompare(b.rawDate));
      }
    }
    return filtered;
  }, [savingsTimeline, chartYearClamped, narrow, halfYearRange, firstHalf]);

  const pocketChartData = useMemo(() => {
    const yearStart = `${chartYearClamped}-01-01`;
    const yearEnd = `${chartYearClamped}-12-31`;
    const full = pocketTimeline.filter(
      (p) =>
        p.rawDate >= yearStart &&
        p.rawDate <= yearEnd &&
        pocketPeriodEndsOnOrAfterBalance(p.weekEnd, settings.startDate),
    );
    if (!narrow) return full;
    const { start: rangeStart, end: rangeEnd } = halfYearRange;
    return full.filter((p) => p.rawDate >= rangeStart && p.rawDate <= rangeEnd);
  }, [
    pocketTimeline,
    chartYearClamped,
    settings.startDate,
    narrow,
    halfYearRange,
  ]);

  const togglePanel = (panel: typeof addPanel) =>
    setAddPanel((prev) => (prev === panel ? null : panel));

  const eoySavings = useMemo(() => {
    const yearEnd = `${chartYearClamped}-12-31`;
    const inYear = savingsTimeline.filter((p) => p.rawDate <= yearEnd);
    const last = inYear[inYear.length - 1];
    return last ? last.balance : settings.startingBalance;
  }, [savingsTimeline, chartYearClamped, settings.startingBalance]);

  const eoyPocket = useMemo(() => {
    const yearEnd = `${chartYearClamped}-12-31`;
    const inYear = pocketTimeline.filter((p) => p.rawDate <= yearEnd);
    const last = inYear[inYear.length - 1];
    return last ? last.balance : 0;
  }, [pocketTimeline, chartYearClamped]);

  const eoyCombined = eoySavings + eoyPocket;

  const formatMoney = (n: number): string =>
    n < 0
      ? `-$${Math.abs(n).toLocaleString(undefined, {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })}`
      : `$${n.toLocaleString(undefined, {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })}`;

  const selectedPocketSource = settings.pocketIncomeSourceId
    ? settings.incomeSources.find((s) => s.id === settings.pocketIncomeSourceId)
    : undefined;

  const pocketFreqLabel =
    selectedPocketSource?.payFrequency === 'custom' &&
    selectedPocketSource.payInterval
      ? `every ${selectedPocketSource.payInterval} days`
      : selectedPocketSource?.payFrequency === 'monthly' ||
          (!selectedPocketSource && settings.pocketFrequency === 'monthly')
        ? 'monthly'
        : selectedPocketSource?.payFrequency === 'biweekly' ||
            (!selectedPocketSource && settings.pocketFrequency === 'biweekly')
          ? 'every 2 weeks'
          : 'weekly';

  const effectivePocketFrequency =
    selectedPocketSource?.payFrequency ?? settings.pocketFrequency;
  const effectivePocketInterval =
    selectedPocketSource?.payInterval ?? settings.pocketInterval;

  const syncAlert = syncProblem && (
    <SyncAlert problem={syncProblem} onResolve={resolveSyncProblem} />
  );

  if (!isLoaded) {
    return (
      <div className="min-h-dvh bg-background p-4 sm:p-6 lg:p-8">
        <div className="mx-auto max-w-6xl space-y-6">
          {syncAlert}
          <Skeleton className="h-8 w-64" />
          <div className="space-y-5 sm:hidden">
            <Skeleton className="h-8 w-40" />
            <Skeleton className="h-[7.5rem] w-full rounded-2xl" />
            <Skeleton className="h-28 w-full rounded-2xl" />
            <Skeleton className="h-7 w-36" />
            <div className="grid grid-cols-2 gap-3">
              {[...Array(4)].map((_, i) => (
                <Skeleton key={i} className="h-28 rounded-2xl" />
              ))}
            </div>
          </div>
          <div className="hidden grid-cols-3 gap-3 sm:grid">
            {[...Array(3)].map((_, i) => (
              <Skeleton key={i} className="h-24" />
            ))}
          </div>
          <Skeleton className="h-[400px]" />
        </div>
      </div>
    );
  }

  const eoyVariant =
    eoyCombined < 0 ? 'danger' : eoyCombined < 500 ? 'warning' : 'success';
  const eoyColor = {
    danger: 'text-red-500',
    warning: 'text-amber-500',
    success: 'text-emerald-500',
  }[eoyVariant];

  const today = getLocalDateString();
  const todayParsed = parseISO(today);
  const todayLabel = isValid(todayParsed)
    ? format(todayParsed, 'EEE, MMM d, yyyy')
    : today;
  const combinedBalance = currentCombinedBalance;

  return (
    <div className="min-h-dvh bg-background p-4 sm:p-6 lg:p-8">
      {isMutating && (
        <div className="pointer-events-none fixed right-4 bottom-4 z-50 flex items-center gap-2 rounded-md border border-border/60 bg-card/95 px-3 py-2 font-mono text-muted-foreground text-xs shadow-lg backdrop-blur">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          updating
        </div>
      )}
      <div className="mx-auto max-w-6xl space-y-6">
        {syncAlert}
        <Dialog
          open={showStartDatePrompt}
          onOpenChange={(open) => {
            if (!open) setStartDatePromptDismissed(true);
          }}
        >
          <DialogContent onOpenAutoFocus={(e) => e.preventDefault()}>
            <DialogHeader>
              <DialogTitle>Starting Balance Date</DialogTitle>
              <DialogDescription>
                When did you start tracking this budget? This date sets the
                start of the projection.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <Label className="text-muted-foreground text-xs uppercase tracking-wider">
                Balance Start
              </Label>
              <ResponsivePicker
                open={startDatePickerOpen}
                onOpenChange={setStartDatePickerOpen}
                sheetTitle="Balance start date"
                popoverContentClassName="w-auto border-border/50 bg-popover p-0"
                trigger={
                  <Button
                    type="button"
                    variant="outline"
                    className={cn(
                      'h-11 min-h-11 w-full justify-start border-border/50 bg-transparent text-left font-normal text-base text-white hover:bg-white/10 focus:ring-0 focus-visible:outline-none focus-visible:ring-0 focus-visible:ring-transparent sm:h-9 sm:min-h-9 sm:text-sm',
                      !isParsedBalanceStartDateValid && 'text-muted-foreground',
                    )}
                  >
                    <CalendarIcon className="mr-2 h-4 w-4 shrink-0 text-white" />
                    {isParsedBalanceStartDateValid
                      ? format(parsedBalanceStartDate, 'MMM d, yyyy')
                      : 'Select date'}
                  </Button>
                }
              >
                {(close) => (
                  <Calendar
                    mode="single"
                    selected={
                      isParsedBalanceStartDateValid
                        ? parsedBalanceStartDate
                        : undefined
                    }
                    defaultMonth={parsedBalanceStartDate}
                    onSelect={(d) => {
                      if (d && isValid(d)) {
                        setStartDateDraft(format(d, 'yyyy-MM-dd'));
                        close();
                      }
                    }}
                    className="mx-auto w-full max-w-[100vw] rounded-lg"
                  />
                )}
              </ResponsivePicker>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <Button
                variant="secondary"
                onClick={() => setStartDatePromptDismissed(true)}
              >
                Skip
              </Button>
              <Button
                variant="ghost"
                className="bg-white! text-black! hover:bg-white/90!"
                onClick={() => {
                  if (!startDateDraft) return;
                  updateSettings({
                    startDate: startDateDraft,
                    pocketFirstPayday: startDateDraft,
                  });
                  setStartDatePromptDismissed(true);
                }}
                disabled={!startDateDraft}
              >
                Set date
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        <header className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h1 className="break-words font-mono text-muted-foreground text-sm uppercase tracking-wider">
              chev.dev / budget tracker
            </h1>
            <p className="mt-1 font-mono text-foreground text-sm">
              {todayLabel}
            </p>
            <p className="mt-0.5 text-muted-foreground/60 text-xs">
              {chartStartYear}-{chartEndYear} projection
            </p>
          </div>
          <div className="flex w-full min-w-0 flex-wrap items-center justify-end gap-2 sm:w-auto">
            <BranchManager
              branches={branches}
              activeBranchId={activeBranchId}
              onSwitchBranch={switchBranch}
              onCreateBranch={createBranch}
              onRenameBranch={renameBranch}
              onDeleteBranch={deleteBranch}
            />
            <DashboardNavSheet
              exportState={{ settings, expenses, spentPerPeriod }}
              exportAnalysisPayload={{
                settings,
                expenses,
                spentPerPeriod,
                today,
                currentSavings,
                currentPocketBalance,
                combinedBalance,
                monthlyIncome,
                monthlySavings,
                savingsTimeline,
                pocketTimeline,
                goalStats,
                eoyBalance: eoySavings,
                eoyCombined,
                validationErrors: validation.errors,
              }}
              onImport={importState}
              settings={settings}
              onUpdateSettings={updateSettings}
              onAddIncomeSource={addIncomeSource}
              onUpdateIncomeSource={updateIncomeSource}
              onRemoveIncomeSource={removeIncomeSource}
              onToggleIncomeSourceHidden={toggleIncomeSourceHidden}
            />
            <div className="hidden items-center gap-2 sm:flex">
              <AuthNavButton />
              <ExportMenu
                state={{ settings, expenses, spentPerPeriod }}
                analysisPayload={{
                  settings,
                  expenses,
                  spentPerPeriod,
                  today,
                  currentSavings,
                  currentPocketBalance,
                  combinedBalance,
                  monthlyIncome,
                  monthlySavings,
                  savingsTimeline,
                  pocketTimeline,
                  goalStats,
                  eoyBalance: eoySavings,
                  eoyCombined,
                  validationErrors: validation.errors,
                }}
                onImport={importState}
              />
            </div>
          </div>
        </header>

        <MobileBalancesOverview
          currentSavings={currentSavings}
          currentPocketBalance={currentPocketBalance}
          combinedBalance={combinedBalance}
          monthlySavings={monthlySavings}
          monthlyNetSavings={monthlyNetSavings}
          monthlyIncome={monthlyIncome}
          eoyCombined={eoyCombined}
          chartYearClamped={chartYearClamped}
          pocketPerPeriod={effectivePocketPerPeriod}
          pocketFreqLabel={pocketFreqLabel}
          formatMoney={formatMoney}
          todayLabel={todayLabel}
        />

        <div className="hidden grid-cols-3 gap-3 sm:grid">
          <Card className="border-border/50 bg-card/50 hover:border-border hover:shadow-md">
            <CardContent className="p-4">
              <div className="mb-2 text-muted-foreground text-xs uppercase tracking-wider">
                Balances
              </div>
              <div className="space-y-1.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-muted-foreground text-xs">Savings</span>
                  <span className="font-mono text-sm">
                    {formatMoney(currentSavings)}
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-muted-foreground text-xs">Pocket</span>
                  <span className="font-mono text-sm">
                    {formatMoney(currentPocketBalance)}
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-2 border-border/50 border-t pt-1.5">
                  <span className="text-muted-foreground text-xs">
                    Combined
                  </span>
                  <span className="font-bold font-mono text-xl">
                    {formatMoney(combinedBalance)}
                  </span>
                </div>
              </div>
            </CardContent>
          </Card>
          <StatsCard
            label="Savings /mo"
            value={monthlySavings}
            variant={monthlySavings >= 0 ? 'success' : 'danger'}
            prefix={monthlySavings >= 0 ? '+' : ''}
            secondaryLabel="Net"
            secondaryValue={monthlyNetSavings}
            secondaryVariant={monthlyNetSavings >= 0 ? 'success' : 'danger'}
            secondaryPrefix={monthlyNetSavings >= 0 ? '+' : ''}
          />
          <Card className="border-border/50 bg-card/50 hover:border-border hover:shadow-md">
            <CardContent className="p-4">
              <div className="mb-2 text-muted-foreground text-xs uppercase tracking-wider">
                End of {chartYearClamped}
              </div>
              <div className="space-y-1.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-muted-foreground text-xs">Savings</span>
                  <span className="font-mono text-sm">
                    {formatMoney(eoySavings)}
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-muted-foreground text-xs">Pocket</span>
                  <span className="font-mono text-sm">
                    {formatMoney(eoyPocket)}
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-2 border-border/50 border-t pt-1.5">
                  <span className="text-muted-foreground text-xs">
                    Combined
                  </span>
                  <span className={`font-bold font-mono text-xl ${eoyColor}`}>
                    {formatMoney(eoyCombined)}
                  </span>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>

        <div className="hidden sm:block">
          <SettingsPanel
            settings={settings}
            onUpdate={updateSettings}
            onAddIncomeSource={addIncomeSource}
            onUpdateIncomeSource={updateIncomeSource}
            onRemoveIncomeSource={removeIncomeSource}
            onToggleIncomeSourceHidden={toggleIncomeSourceHidden}
          />
        </div>

        {/* --- Savings --- */}
        <Card className="border-border/50 bg-card/50 hover:border-border/80">
          <CardHeader className="flex flex-col gap-3 pb-2 sm:flex-row sm:items-center sm:justify-between sm:gap-2">
            <CardTitle className="font-mono text-muted-foreground text-xs uppercase tracking-wider">
              Savings
            </CardTitle>
            <TooltipProvider delayDuration={200}>
              <div className="flex items-center gap-1">
                {(
                  [
                    { id: 'goal', icon: Target, tip: 'Add goal' },
                    {
                      id: 'recurring',
                      icon: Repeat,
                      tip: 'Add recurring expense',
                    },
                    { id: 'one-time', icon: Gift, tip: 'Add one-time income' },
                    { id: 'income', icon: Briefcase, tip: 'Add income source' },
                  ] as const
                ).map(({ id, icon: Icon, tip }) => (
                  <Tooltip key={id}>
                    <TooltipTrigger asChild>
                      <Button
                        variant={addPanel === id ? 'secondary' : 'ghost'}
                        size="icon"
                        className="size-9 sm:h-7 sm:w-7"
                        onClick={() => togglePanel(id)}
                      >
                        <Icon className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>{tip}</TooltipContent>
                  </Tooltip>
                ))}
              </div>
            </TooltipProvider>
          </CardHeader>
          <CardContent className="space-y-4">
            <ValidationAlert
              errors={validation.errors}
              isCritical={validation.isCritical}
            />
            <NavStepper
              disablePrev={chartYearClamped <= chartStartYear}
              disableNext={chartYearClamped >= chartEndYear}
              onPrev={() =>
                setChartYear((y) => Math.max(chartStartYear, y - 1))
              }
              onNext={() => setChartYear((y) => Math.min(chartEndYear, y + 1))}
            >
              <span className="min-w-16 text-center font-medium font-mono text-sm">
                {chartYearClamped}
              </span>
            </NavStepper>
            <SavingsChart
              data={savingsChartData}
              comparisonData={savingsTimeline}
              today={today}
              getPaydayEditRowsForDate={getPaydayEditRowsForDate}
              onApplyPaydayIncomeAmounts={applyPaydayIncomeAmounts}
              onBranchFromPoint={branchFromSavingsPoint}
              onEditGoal={openGoalEditor}
              onSkipRecurringInstance={(
                recurringExpenseId,
                occurrenceDate,
                note,
                amount,
              ) =>
                addRecurringExpenseSkip(
                  recurringExpenseId,
                  occurrenceDate,
                  note,
                  amount,
                )
              }
              onRestoreRecurringInstance={removeRecurringExpenseSkip}
            />
          </CardContent>
        </Card>

        <Dialog
          open={addPanel === 'goal'}
          onOpenChange={(open) => !open && setAddPanel(null)}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Add Goal</DialogTitle>
              <DialogDescription>
                Trips, a car, a big purchase, anything. Pick one date or a date
                range for a period like a trip.
              </DialogDescription>
            </DialogHeader>
            <GoalForm
              recurringExpenses={settings.recurringExpenses}
              incomeSources={settings.incomeSources}
              onSave={(goal) => {
                addGoal(goal);
                setAddPanel(null);
              }}
              onCancel={() => setAddPanel(null)}
            />
          </DialogContent>
        </Dialog>

        <Dialog
          open={addPanel === 'recurring'}
          onOpenChange={(open) => !open && setAddPanel(null)}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Add Recurring Expense</DialogTitle>
              <DialogDescription>
                A fixed cost that repeats monthly (rent, subscriptions, etc.).
              </DialogDescription>
            </DialogHeader>
            <RecurringExpenseManager
              expenses={[]}
              incomeSources={settings.incomeSources}
              projectionStartDate={settings.startDate}
              onAdd={(e) => {
                addRecurringExpense(e);
                setAddPanel(null);
              }}
              onUpdate={updateRecurringExpense}
              onRemove={removeRecurringExpense}
              startOpen
              onCancel={() => setAddPanel(null)}
            />
          </DialogContent>
        </Dialog>

        {narrow && (addPanel === 'income' || addPanel === 'one-time') && (
          <MobileAddIncomeSheet
            open
            onOpenChange={(open) => !open && setAddPanel(null)}
            initialView={addPanel === 'income' ? 'recurring' : 'one-time'}
            onAddIncomeSource={addIncomeSource}
            onUpdateIncomeSource={updateIncomeSource}
            onRemoveIncomeSource={removeIncomeSource}
            onToggleIncomeSourceHidden={toggleIncomeSourceHidden}
            onAddOneTimeIncome={addOneTimeIncome}
            onUpdateOneTimeIncome={updateOneTimeIncome}
            onRemoveOneTimeIncome={removeOneTimeIncome}
            incomeSources={settings.incomeSources}
            oneTimeIncome={settings.oneTimeIncome}
          />
        )}
        <Dialog
          open={addPanel === 'one-time' && !narrow}
          onOpenChange={(open) => !open && setAddPanel(null)}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Add One-time Income</DialogTitle>
              <DialogDescription>
                Gifts, refunds, or other one-off money in.
              </DialogDescription>
            </DialogHeader>
            <OneTimeIncomeManager
              items={[]}
              onAdd={(o) => {
                addOneTimeIncome(o);
                setAddPanel(null);
              }}
              onUpdate={updateOneTimeIncome}
              onRemove={removeOneTimeIncome}
              startOpen
              onCancel={() => setAddPanel(null)}
            />
          </DialogContent>
        </Dialog>

        <Dialog
          open={addPanel === 'income' && !narrow}
          onOpenChange={(open) => !open && setAddPanel(null)}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Add Income Source</DialogTitle>
              <DialogDescription>
                A recurring income stream with its own frequency and rate.
              </DialogDescription>
            </DialogHeader>
            <IncomeSourceManager
              sources={[]}
              onAdd={(s) => {
                addIncomeSource(s);
                setAddPanel(null);
              }}
              onUpdate={updateIncomeSource}
              onRemove={removeIncomeSource}
              startOpen
              onCancel={() => setAddPanel(null)}
            />
          </DialogContent>
        </Dialog>

        {/* --- Goals --- */}
        {settings.goals.length > 0 && (
          <Card
            ref={goalsRef}
            className={cn(
              'gap-3 border-border/50 bg-card/50 hover:border-border/80',
              collapsedSections.goals && 'py-3',
            )}
          >
            <CardHeader className="pb-0">
              <button
                type="button"
                className="-mx-2 flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left transition-colors hover:bg-muted/40 hover:text-foreground"
                onClick={() => toggleSection('goals')}
                aria-expanded={!collapsedSections.goals}
              >
                {collapsedSections.goals ? (
                  <ChevronRight className="h-3 w-3 text-muted-foreground" />
                ) : (
                  <ChevronDown className="h-3 w-3 text-muted-foreground" />
                )}
                <CardTitle className="font-mono text-muted-foreground text-xs uppercase tracking-wider">
                  Savings Goals
                </CardTitle>
                <span className="ml-auto font-mono text-[10px] text-muted-foreground/70">
                  {settings.goals.filter((g) => !g.hidden).length}/
                  {settings.goals.length}
                </span>
              </button>
            </CardHeader>
            {!collapsedSections.goals && (
              <CardContent>
                <SavingsGoalManager
                  goals={settings.goals}
                  goalStats={goalStats}
                  recurringExpenses={settings.recurringExpenses}
                  incomeSources={settings.incomeSources}
                  editingGoalId={editingGoalId}
                  onEditingGoalChange={setEditingGoalId}
                  onUpdate={updateGoal}
                  onRemove={removeGoal}
                  onMoveToPocket={moveGoalToExpense}
                  onToggleHidden={toggleGoalHidden}
                />
              </CardContent>
            )}
          </Card>
        )}

        {/* --- Recurring Expenses --- */}
        {settings.recurringExpenses.length > 0 && (
          <Card
            className={cn(
              'gap-3 border-border/50 bg-card/50 hover:border-border/80',
              collapsedSections.recurring && 'py-3',
            )}
          >
            <CardHeader className="pb-0">
              <button
                type="button"
                className="-mx-2 flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left transition-colors hover:bg-muted/40"
                onClick={() => toggleSection('recurring')}
                aria-expanded={!collapsedSections.recurring}
              >
                {collapsedSections.recurring ? (
                  <ChevronRight className="h-3 w-3 text-muted-foreground" />
                ) : (
                  <ChevronDown className="h-3 w-3 text-muted-foreground" />
                )}
                <CardTitle className="font-mono text-muted-foreground text-xs uppercase tracking-wider">
                  Recurring Expenses
                </CardTitle>
                <span className="ml-auto font-mono text-[10px] text-muted-foreground/70">
                  {settings.recurringExpenses.filter((e) => !e.hidden).length}/
                  {settings.recurringExpenses.length}
                </span>
              </button>
            </CardHeader>
            {!collapsedSections.recurring && (
              <CardContent>
                <RecurringExpenseManager
                  expenses={settings.recurringExpenses}
                  incomeSources={settings.incomeSources}
                  projectionStartDate={settings.startDate}
                  onAdd={addRecurringExpense}
                  onUpdate={updateRecurringExpense}
                  onRemove={removeRecurringExpense}
                  onToggleHidden={toggleRecurringExpenseHidden}
                />
              </CardContent>
            )}
          </Card>
        )}

        {/* --- One-time income --- */}
        {settings.oneTimeIncome.length > 0 && (
          <Card
            className={cn(
              'gap-3 border-border/50 bg-card/50 hover:border-border/80',
              collapsedSections.oneTime && 'py-3',
            )}
          >
            <CardHeader className="pb-0">
              <button
                type="button"
                className="-mx-2 flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left transition-colors hover:bg-muted/40"
                onClick={() => toggleSection('oneTime')}
                aria-expanded={!collapsedSections.oneTime}
              >
                {collapsedSections.oneTime ? (
                  <ChevronRight className="h-3 w-3 text-muted-foreground" />
                ) : (
                  <ChevronDown className="h-3 w-3 text-muted-foreground" />
                )}
                <CardTitle className="font-mono text-muted-foreground text-xs uppercase tracking-wider">
                  One-time income
                </CardTitle>
                <span className="ml-auto font-mono text-[10px] text-muted-foreground/70">
                  {settings.oneTimeIncome.filter((o) => !o.hidden).length}/
                  {settings.oneTimeIncome.length}
                </span>
              </button>
            </CardHeader>
            {!collapsedSections.oneTime && (
              <CardContent>
                <OneTimeIncomeManager
                  items={settings.oneTimeIncome}
                  onAdd={addOneTimeIncome}
                  onUpdate={updateOneTimeIncome}
                  onRemove={removeOneTimeIncome}
                  onToggleHidden={toggleOneTimeIncomeHidden}
                />
              </CardContent>
            )}
          </Card>
        )}

        {/* --- Pocket Money --- */}
        <Card className="border-border/50 bg-card/50 hover:border-border/80">
          <CardHeader className="pb-2">
            <CardTitle className="font-mono text-muted-foreground text-xs uppercase tracking-wider">
              Pocket Money
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <NavStepper
              disablePrev={chartYearClamped <= chartStartYear}
              disableNext={chartYearClamped >= chartEndYear}
              onPrev={() =>
                setChartYear((y) => Math.max(chartStartYear, y - 1))
              }
              onNext={() => setChartYear((y) => Math.min(chartEndYear, y + 1))}
            >
              <span className="min-w-16 text-center font-medium font-mono text-sm">
                {chartYearClamped}
              </span>
            </NavStepper>
            <PocketChart
              data={pocketChartData}
              today={today}
              onSelectExpensePeriod={openExpensePeriod}
              onSkipRecurringInstance={(
                recurringExpenseId,
                occurrenceDate,
                note,
              ) =>
                addRecurringExpenseSkip(
                  recurringExpenseId,
                  occurrenceDate,
                  note,
                )
              }
            />
          </CardContent>
        </Card>

        {/* --- Expense Log --- */}
        <div ref={expenseLogRef}>
          <Card className="border-border/50 bg-card/50 hover:border-border/80">
            <CardHeader className="pb-2">
              <CardTitle className="font-mono text-muted-foreground text-xs uppercase tracking-wider">
                Log an Expense
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="hidden sm:block">
                <ExpenseForm
                  balanceStartDate={settings.startDate}
                  onAdd={addExpense}
                />
              </div>
              <div className="sm:hidden">
                <MobileAddExpenseSheet
                  balanceStartDate={settings.startDate}
                  onAdd={addExpense}
                  trigger={
                    <Button
                      variant="muted"
                      size="lg"
                      className="h-12 w-full font-semibold text-base"
                    >
                      Log expense
                    </Button>
                  }
                />
              </div>
              <div className="space-y-4 border-border/50 border-t pt-4">
                <ExpenseList
                  expenses={expenses}
                  paydays={paydays}
                  payFrequency={effectivePocketFrequency}
                  payInterval={effectivePocketInterval}
                  balanceStartDate={settings.startDate}
                  activePeriodStart={activeExpensePeriodStart}
                  onRemove={removeExpense}
                  onUpdateExpense={updateExpense}
                  onMoveToGoal={moveExpenseToGoal}
                  onActivePeriodChange={handleActiveExpensePeriodChange}
                />
                {activePocketPoint && (
                  <div className="border-border/50 border-t pt-4">
                    <PocketAllocationEditor
                      point={activePocketPoint}
                      onApply={applyPocketAmountForPayday}
                      onReset={resetPocketAmountForPayday}
                    />
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        </div>

        <footer className="pt-4 text-center text-muted-foreground/50 text-xs">
          Budget Tracker v2.0 - Data stored locally in your browser
        </footer>
      </div>
    </div>
  );
}
