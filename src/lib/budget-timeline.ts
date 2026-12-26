import {
  dateInPeriod,
  genFixedEvents,
  getCurrentBalances,
  getMonthlyIncome,
  getMonthlySavings,
  getPeriodIndexWithBounds,
  getPocketDeductingRecurringPerPeriod,
  getPocketSchedule,
  periodsPerYear,
} from '@/lib/budget-calculations';
import {
  getPocketAmountForPayday,
  getPocketPerPeriodForDate,
} from '@/lib/pocket-per-period';
import { getPocketPeriodRange } from '@/lib/pocketPeriods';
import type {
  BudgetSettings,
  BudgetState,
  FixedEvent,
  GoalStat,
  PocketPoint,
  SavingsPoint,
  ValidationError,
} from '@/types';

function getMonthlyNetSavings(state: BudgetState): number {
  const { settings } = state;
  const fixedEvents = genFixedEvents(
    settings,
    state.expenses.map((expense) => expense.date),
  );
  const startD = new Date(`${settings.startDate}T00:00:00`);
  const startYear = startD.getFullYear();
  const startMonth = startD.getMonth();
  const endYear = startYear + 4;
  const monthsInRange = (endYear - startYear) * 12 + (12 - startMonth);
  if (monthsInRange <= 0) return 0;

  const lastDate = `${endYear}-12-31`;
  let total = 0;
  for (const ev of fixedEvents) {
    if (ev.type === 'pocket') continue;
    if (ev.date <= settings.startDate) continue;
    if (ev.date > lastDate) continue;
    total += ev.delta;
  }
  return total / monthsInRange;
}

export function getSavingsTimeline(state: BudgetState): SavingsPoint[] {
  const { expenses, spentPerPeriod, settings } = state;
  const { paydays, bounds: pocketPeriodBounds } = getPocketSchedule(state);
  const pocketDeductingRecurringPerPeriod =
    getPocketDeductingRecurringPerPeriod(settings, paydays, pocketPeriodBounds);
  const fixedEvents = genFixedEvents(
    settings,
    expenses.map((expense) => expense.date),
  );
  const overflowEvents: FixedEvent[] = [];
  let pocketBal = 0;

  for (let i = 0; i < pocketPeriodBounds.length; i++) {
    const periodPayday = paydays[i] ?? pocketPeriodBounds[i].start;
    pocketBal += getPocketAmountForPayday(settings, periodPayday);
    const range = pocketPeriodBounds[i];

    const periodExpenses = expenses
      .filter((e) => dateInPeriod(e.date, range.start, range.end))
      .sort((a, b) => a.date.localeCompare(b.date));

    const recurringItems = pocketDeductingRecurringPerPeriod.items[i] ?? [];
    for (const it of recurringItems) {
      const covered = Math.min(it.amount, pocketBal);
      const overflow = it.amount - covered;
      pocketBal -= covered;
      if (overflow > 0 || it.amount <= 0) {
        overflowEvents.push({
          date: it.date ?? range.end,
          label: it.label,
          delta: -overflow,
          type: 'recurring',
          recurringExpenseId: it.recurringExpenseId,
        });
      }
    }

    if (periodExpenses.length > 0) {
      for (const exp of periodExpenses) {
        const covered = Math.min(exp.amount, pocketBal);
        const overflow = exp.amount - covered;
        pocketBal -= covered;
        if (overflow > 0) {
          overflowEvents.push({
            date: exp.date,
            label: exp.label,
            delta: -overflow,
            type: 'user-expense',
          });
        }
      }
    } else {
      const manualSpent = spentPerPeriod[i] || 0;
      pocketBal = Math.max(0, pocketBal - manualSpent);
    }
  }

  for (const exp of expenses) {
    if (getPeriodIndexWithBounds(exp.date, pocketPeriodBounds) === null) {
      overflowEvents.push({
        date: exp.date,
        label: exp.label,
        delta: -exp.amount,
        type: 'user-expense',
      });
    }
  }

  const events: FixedEvent[] = [...fixedEvents, ...overflowEvents];
  events.sort((a, b) => a.date.localeCompare(b.date) || (a.delta > 0 ? -1 : 1));

  const startD = new Date(`${settings.startDate}T00:00:00`);
  const startLabel = startD.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });

  const firstPeriodPayday = paydays[0];
  const preStartPocket =
    firstPeriodPayday && firstPeriodPayday <= settings.startDate
      ? getPocketAmountForPayday(settings, firstPeriodPayday)
      : 0;
  const effectiveStartBalance = settings.startingBalance - preStartPocket;

  const points: SavingsPoint[] = [
    {
      date: startLabel,
      rawDate: settings.startDate,
      balance: effectiveStartBalance,
      label: 'start',
      type: 'start',
      events: [],
    },
  ];
  let running = effectiveStartBalance;
  const grouped: Record<string, FixedEvent[]> = {};

  for (const e of events) {
    if (e.date <= settings.startDate) continue;
    if (!grouped[e.date]) grouped[e.date] = [];
    grouped[e.date].push(e);
  }

  for (const date of Object.keys(grouped).sort()) {
    const evs = grouped[date];
    for (const e of evs.filter((x) => x.delta > 0)) running += e.delta;
    for (const e of evs.filter((x) => x.delta < 0)) running += e.delta;

    const paydays = evs.filter((e) => e.type === 'payday');
    const others = evs.filter(
      (e) => e.type !== 'pocket' && e.type !== 'payday',
    );
    const pocketOnThisDate = evs
      .filter((e) => e.type === 'pocket')
      .reduce((s, e) => s + Math.abs(e.delta), 0);

    const displayPaydays: FixedEvent[] = [];
    if (paydays.length > 0 && pocketOnThisDate > 0) {
      const sorted = [...paydays].sort((a, b) => b.delta - a.delta);
      const allocation = new Map<FixedEvent, number>();
      let remaining = pocketOnThisDate;

      for (const p of sorted) {
        if (remaining <= 0) break;
        const take = Math.min(remaining, p.delta);
        allocation.set(p, take);
        remaining -= take;
      }

      for (const p of paydays) {
        const taken = allocation.get(p) || 0;
        const net = p.delta - taken;
        displayPaydays.push({
          ...p,
          delta: net,
          label: p.label.replace(/\$\d+(\.\d+)?/, `$${net.toFixed(2)}`),
        });
      }
    } else {
      displayPaydays.push(...paydays);
    }

    const visible = [...displayPaydays, ...others];
    if (visible.length === 0) continue;

    const hasPayday = displayPaydays.length > 0;
    const hasRecurring = others.some((e) => e.type === 'recurring');
    const hasGoal = others.some((e) => e.type === 'goal');
    const hasUser = others.some((e) => e.type === 'user-expense');
    const hasOneTime = others.some((e) => e.type === 'one-time');

    let type: FixedEvent['type'] = 'payday';
    if (hasGoal && !hasPayday) type = 'goal';
    else if (hasGoal && hasPayday) type = 'payday-recurring';
    else if ((hasRecurring || hasUser) && !hasPayday)
      type = hasRecurring ? 'recurring' : 'user-expense';
    else if (hasPayday && (hasRecurring || hasUser)) type = 'payday-recurring';
    else if (hasOneTime && !hasPayday && !hasRecurring && !hasGoal && !hasUser)
      type = 'one-time';
    else if (hasRecurring) type = 'recurring';

    const d = new Date(`${date}T00:00:00`);
    const fmt = d.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
    });
    points.push({
      date: fmt,
      rawDate: date,
      balance: running,
      label: visible.map((e) => e.label).join(' + '),
      type,
      events: visible.map((e) => ({
        label: e.label,
        delta: e.delta,
        type: e.type,
        sourceId: e.sourceId,
        recurringExpenseId: e.recurringExpenseId,
        recurringOccurrenceDate: e.recurringOccurrenceDate,
      })),
    });
  }
  return points;
}

function getPocketTimeline(state: BudgetState): PocketPoint[] {
  const { expenses, spentPerPeriod, settings } = state;
  const {
    paydays,
    bounds: pocketPeriodBounds,
    frequency,
    interval,
  } = getPocketSchedule(state);
  const pocketDeductingRecurringPerPeriod =
    getPocketDeductingRecurringPerPeriod(settings, paydays, pocketPeriodBounds);
  const expensesPerPeriod = getExpensesPerPeriod(state, pocketPeriodBounds);
  let balance = 0;
  return paydays.map((payday, i) => {
    const scheduledPocket = getPocketPerPeriodForDate(settings, payday);
    const periodPocket = getPocketAmountForPayday(settings, payday);
    const range = getPocketPeriodRange(
      payday,
      paydays[i + 1],
      frequency,
      interval,
    );
    const expenseTotal = expensesPerPeriod.totals[i] || 0;
    const expenseCount = expensesPerPeriod.counts[i] || 0;
    const recurringTotal = pocketDeductingRecurringPerPeriod.totals[i] || 0;
    const recurringItems = pocketDeductingRecurringPerPeriod.items[i] || [];

    const periodExpenses = expenses.filter((e) =>
      dateInPeriod(e.date, range.start, range.end),
    );

    const baseSpent = expenseCount > 0 ? expenseTotal : spentPerPeriod[i] || 0;
    const spent = baseSpent + recurringTotal;
    const avail = balance + periodPocket;
    const finalSpent = Math.min(spent, avail);
    balance = avail - finalSpent;

    const type =
      finalSpent < periodPocket
        ? 'surplus'
        : finalSpent > periodPocket
          ? 'over'
          : 'flat';

    const expenseItems =
      periodExpenses.length > 0 || recurringItems.length > 0
        ? [
            ...periodExpenses.map((e) => ({
              label: e.label,
              amount: e.amount,
            })),
            ...recurringItems,
          ]
        : spent > 0
          ? [{ label: 'Spent', amount: spent }]
          : [];

    return {
      date: range.label,
      rawDate: payday,
      weekStart: range.start,
      weekEnd: range.end,
      balance,
      available: avail,
      spent: finalSpent,
      overage: Math.max(0, spent - avail),
      type,
      idx: i,
      expenseCount,
      pocketAllocated: periodPocket,
      scheduledPocket,
      expenseItems,
    };
  });
}

function getExpensesPerPeriod(
  { expenses }: BudgetState,
  pocketPeriodBounds: readonly { start: string; end: string }[],
) {
  const totals: number[] = pocketPeriodBounds.map(() => 0);
  const counts: number[] = pocketPeriodBounds.map(() => 0);

  for (const expense of expenses) {
    const idx = getPeriodIndexWithBounds(expense.date, pocketPeriodBounds);
    if (idx !== null) {
      totals[idx] += expense.amount;
      counts[idx]++;
    }
  }

  return { totals, counts };
}

function getGoalStats(
  settings: BudgetSettings,
  savingsTimeline: SavingsPoint[],
): GoalStat[] {
  return settings.goals.map((goal) => {
    const total = goal.lineItems.reduce((s, item) => s + item.amount, 0);
    if (goal.hidden) {
      return {
        goalId: goal.id,
        totalCost: total,
        preBalance: 0,
        postBalance: 0,
        isFeasible: true,
        isWarning: false,
      };
    }
    const prePt = [...savingsTimeline]
      .filter((p) => p.rawDate < goal.startDate)
      .pop();
    const goalPt = savingsTimeline.find((p) => p.rawDate === goal.startDate);
    const preBalance = prePt ? prePt.balance : settings.startingBalance;
    const postBalance = goalPt ? goalPt.balance : preBalance - total;

    return {
      goalId: goal.id,
      totalCost: total,
      preBalance,
      postBalance,
      isFeasible: postBalance >= 0,
      isWarning: postBalance >= 0 && postBalance < 500,
    };
  });
}

function getValidation(
  state: BudgetState,
  savingsTimeline: SavingsPoint[],
  goalStats: GoalStat[],
  today: string,
) {
  const { settings } = state;
  const { frequency, interval } = getPocketSchedule(state);
  const monthlyIncome = getMonthlyIncome(settings);
  const errors: ValidationError[] = [];

  const negPt = savingsTimeline.find((p) => p.balance < 0);
  if (negPt) {
    errors.push({
      field: 'balance',
      message: `Balance goes negative ($${negPt.balance.toLocaleString()}) on ${negPt.date}. You're spending more than you've saved.`,
    });
  }

  for (const goal of settings.goals) {
    if (goal.hidden) continue;
    const stat = goalStats.find((s) => s.goalId === goal.id);
    if (stat && !stat.isFeasible) {
      errors.push({
        field: 'goal',
        message: `You'd be $${Math.abs(stat.postBalance).toLocaleString()} short for ${goal.name}.`,
      });
    } else if (stat?.isWarning) {
      errors.push({
        field: 'goal',
        message: `Cutting it close for ${goal.name}. Only $${stat.postBalance.toLocaleString()} left after.`,
      });
    }
  }

  const pocketPeriods = periodsPerYear(frequency, interval);
  const pocketNow = getPocketPerPeriodForDate(settings, today);
  const monthlyPocket =
    pocketPeriods > 0 ? (pocketNow * pocketPeriods) / 12 : 0;
  if (monthlyPocket > 0 && monthlyPocket > monthlyIncome) {
    errors.push({
      field: 'pocket',
      message: `Your pocket exceeds your income. Reduce your pocket/period or increase income.`,
    });
  }

  return {
    errors,
    hasError: errors.length > 0,
    isCritical:
      !!negPt ||
      goalStats.some((s) => !s.isFeasible) ||
      monthlyPocket > monthlyIncome,
  };
}

export function analyzeBudget(state: BudgetState, today: string) {
  const { settings } = state;
  const { paydays, bounds: pocketPeriodBounds } = getPocketSchedule(state);
  const savingsTimeline = getSavingsTimeline(state);
  const goalStats = getGoalStats(settings, savingsTimeline);
  const balances = getCurrentBalances(state, today);
  return {
    paydays,
    pocketPeriodBounds,
    savingsTimeline,
    pocketTimeline: getPocketTimeline(state),
    currentSavings: balances.savings,
    currentPocketBalance: balances.pocket,
    currentCombinedBalance: balances.combined,
    goalStats,
    validation: getValidation(state, savingsTimeline, goalStats, today),
    monthlyIncome: getMonthlyIncome(settings),
    monthlySavings: getMonthlySavings(settings),
    monthlyNetSavings: getMonthlyNetSavings(state),
    effectivePocketPerPeriod: getPocketPerPeriodForDate(settings, today),
  };
}
