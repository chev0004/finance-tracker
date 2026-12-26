import {
  getPocketPaydays,
  getSourceAmountForDate,
} from '@/lib/budget-calculations';
import {
  getPocketAmountForPayday,
  getPocketPerPeriodForDate,
} from '@/lib/pocket-per-period';
import { getRecurringStartDate } from '@/lib/recurring-expenses';
import type {
  BudgetSettings,
  BudgetState,
  Expense,
  RecurringExpense,
  RecurringExpenseOccurrenceOverride,
  SavingsGoal,
} from '@/types';

export function expenseToGoal(expense: Expense): SavingsGoal {
  const label = expense.label.trim();
  return {
    id: expense.id,
    name: label,
    startDate: expense.date,
    endDate: expense.date,
    lineItems: [{ id: crypto.randomUUID(), label, amount: expense.amount }],
    pauseIncome: false,
    pausePocket: false,
    pausedExpenseIds: [],
  };
}

export function goalToExpense(goal: SavingsGoal): Expense {
  return {
    id: goal.id,
    date: goal.startDate,
    label: goal.name.trim(),
    amount: goal.lineItems.reduce((sum, item) => sum + item.amount, 0),
  };
}

export function normalizeRecurringExpense(
  expense: RecurringExpense,
): RecurringExpense {
  const startDate = getRecurringStartDate(expense);
  return {
    ...expense,
    startDate,
    startMonth: startDate.slice(0, 7),
    prorateFirstMonth: expense.prorateFirstMonth ?? false,
  };
}

export function setOccurrence(
  expense: RecurringExpense,
  scheduledDate: string,
  patch: Partial<RecurringExpenseOccurrenceOverride>,
): RecurringExpense {
  const overrides = expense.occurrenceOverrides ?? [];
  const current = overrides.find(
    (override) => override.scheduledDate === scheduledDate,
  );
  return {
    ...expense,
    occurrenceOverrides: [
      ...overrides.filter(
        (override) => override.scheduledDate !== scheduledDate,
      ),
      { ...current, ...patch, scheduledDate },
    ],
  };
}

export function resetOccurrence(
  expense: RecurringExpense,
  scheduledDate: string,
): RecurringExpense {
  return {
    ...expense,
    occurrenceOverrides: (expense.occurrenceOverrides ?? []).filter(
      (override) => override.scheduledDate !== scheduledDate,
    ),
  };
}

export function restoreOccurrenceAmount(
  expense: RecurringExpense,
  scheduledDate: string,
): RecurringExpense {
  const movedDate = expense.occurrenceOverrides?.find(
    (override) => override.scheduledDate === scheduledDate,
  )?.date;
  const reset = resetOccurrence(expense, scheduledDate);
  return movedDate
    ? setOccurrence(reset, scheduledDate, { date: movedDate })
    : reset;
}

export function setPaydayAmounts(
  settings: BudgetSettings,
  date: string,
  amounts: { sourceId: string; amount: number | null }[],
): BudgetSettings {
  const paydayIncomeOverrides = [...settings.paydayIncomeOverrides];
  for (const { sourceId, amount } of amounts) {
    const source = settings.incomeSources.find((s) => s.id === sourceId);
    if (!source) continue;
    const base = getSourceAmountForDate(source, date);
    const idx = paydayIncomeOverrides.findIndex(
      (o) => o.date === date && o.sourceId === sourceId,
    );
    if (amount === null || Math.abs(amount - base) < 0.005) {
      if (idx >= 0) paydayIncomeOverrides.splice(idx, 1);
    } else if (idx >= 0) {
      paydayIncomeOverrides[idx] = { ...paydayIncomeOverrides[idx], amount };
    } else {
      paydayIncomeOverrides.push({
        id: crypto.randomUUID(),
        date,
        sourceId,
        amount,
      });
    }
  }
  return { ...settings, paydayIncomeOverrides };
}

export function setPocketPeriodAmount(
  settings: BudgetSettings,
  periodStart: string,
  amount: number | null,
): BudgetSettings {
  const overrides = settings.pocketAmountOverrides;
  const current = overrides.find((o) => o.date === periodStart);
  const others = overrides.filter((o) => o.date !== periodStart);
  const scheduled = getPocketPerPeriodForDate(settings, periodStart);
  return {
    ...settings,
    pocketAmountOverrides:
      amount === null || Math.abs(amount - scheduled) < 0.005
        ? others
        : [
            ...others,
            {
              id: current?.id ?? crypto.randomUUID(),
              date: periodStart,
              amount,
            },
          ],
  };
}

export function clearMissingIncomeLinks(
  settings: BudgetSettings,
): BudgetSettings {
  const ids = new Set(settings.incomeSources.map((source) => source.id));
  const pocketSource = settings.incomeSources.find(
    (source) => source.id === settings.pocketIncomeSourceId,
  );
  const pocketLinkBroken =
    settings.pocketIncomeSourceId !== undefined &&
    (!pocketSource || pocketSource.hidden);
  const isBillLinkBroken = (expense: RecurringExpense) =>
    expense.deductIncomeSourceId !== undefined &&
    !ids.has(expense.deductIncomeSourceId);
  if (!pocketLinkBroken && !settings.recurringExpenses.some(isBillLinkBroken)) {
    return settings;
  }
  return {
    ...settings,
    pocketIncomeSourceId: pocketLinkBroken
      ? undefined
      : settings.pocketIncomeSourceId,
    recurringExpenses: settings.recurringExpenses.map((expense) =>
      isBillLinkBroken(expense)
        ? { ...expense, deductIncomeSourceId: undefined }
        : expense,
    ),
  };
}

export function startStateFrom(
  state: BudgetState,
  startDate: string,
  savingsBalance: number,
): BudgetState {
  const expenses = state.expenses.filter((expense) => expense.date > startDate);
  const expenseDates = expenses.map((expense) => expense.date);
  const settings: BudgetSettings = {
    ...state.settings,
    startDate,
    pocketFirstPayday: state.settings.pocketIncomeSourceId
      ? state.settings.pocketFirstPayday
      : startDate,
  };
  const paydays = getPocketPaydays(settings, expenseDates);
  const firstPayday = paydays[0];
  const startOffset =
    firstPayday && firstPayday <= startDate
      ? getPocketAmountForPayday(settings, firstPayday)
      : 0;
  return {
    expenses,
    spentPerPeriod: paydays.map(() => 0),
    settings: { ...settings, startingBalance: savingsBalance + startOffset },
  };
}
