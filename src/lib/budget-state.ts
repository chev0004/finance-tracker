import { getPocketPaydays, isValidIsoDate } from '@/lib/budget-calculations';
import { getHourlyNetAmount } from '@/lib/income';
import { getRecurringStartDate } from '@/lib/recurring-expenses';
import { getLocalDateString } from '@/lib/utils';
import type {
  BudgetBranch,
  BudgetSettings,
  BudgetState,
  BudgetWorkspace,
  Expense,
  IncomeSource,
  PayFrequency,
  PocketPerPeriodChange,
  RecurringExpense,
  RecurringExpenseOccurrenceOverride,
  RecurringExpenseSkip,
  SavingsGoal,
} from '@/types';

export const DEFAULT_SETTINGS: BudgetSettings = {
  startingBalance: 0,
  startDate: getLocalDateString(),
  pocketPerPeriod: 0,
  pocketPerPeriodChanges: [],
  pocketFrequency: 'weekly',
  pocketFirstPayday: getLocalDateString(),
  pocketIncomeSourceId: undefined,
  goals: [],
  recurringExpenses: [],
  recurringExpenseSkips: [],
  incomeSources: [],
  oneTimeIncome: [],
  paydayIncomeOverrides: [],
  pocketAmountOverrides: [],
};

export const DEFAULT_BRANCH_NAME = 'Main';

function migrateGoal(g: Record<string, unknown>): SavingsGoal {
  const base =
    'startDate' in g
      ? (g as unknown as SavingsGoal)
      : {
          id: (g.id as string) ?? crypto.randomUUID(),
          name: (g.name as string) ?? '',
          startDate: (g.targetDate as string) ?? getLocalDateString(),
          endDate: (g.targetDate as string) ?? getLocalDateString(),
          lineItems: (g.lineItems as SavingsGoal['lineItems']) ?? [],
          pauseIncome: (g.pauseIncome as boolean) ?? false,
          pausePocket: (g.pausePocket as boolean) ?? false,
          pausedExpenseIds: [] as string[],
        };
  return {
    ...base,
    incomeResumeDate: base.incomeResumeDate,
    pausePocket: base.pausePocket ?? false,
    pausedExpenseIds: base.pausedExpenseIds ?? [],
  };
}

function migrateRecurringExpenses(
  expenses: RecurringExpense[],
): RecurringExpense[] {
  return expenses.map((e) => {
    const base = e.dayOfMonth === 31 ? { ...e, dayOfMonth: 0 } : e;
    const startDate = getRecurringStartDate(base);
    return {
      ...base,
      startDate,
      startMonth: startDate.slice(0, 7),
      prorateFirstMonth: base.prorateFirstMonth ?? false,
      occurrenceOverrides: migrateRecurringExpenseOccurrenceOverrides(
        base.occurrenceOverrides,
      ),
      deductFromPocket: base.deductFromPocket ?? false,
      deductIncomeSourceId: base.deductIncomeSourceId,
    };
  });
}

function migrateRecurringExpenseOccurrenceOverrides(
  raw: unknown,
): RecurringExpenseOccurrenceOverride[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (value): value is Record<string, unknown> =>
        value !== null && typeof value === 'object',
    )
    .map((value): RecurringExpenseOccurrenceOverride | null => {
      const scheduledDate =
        typeof value.scheduledDate === 'string'
          ? value.scheduledDate.slice(0, 10)
          : '';
      if (!isValidIsoDate(scheduledDate)) return null;
      const date =
        typeof value.date === 'string' &&
        isValidIsoDate(value.date.slice(0, 10)) &&
        value.date.slice(0, 10) !== scheduledDate
          ? value.date.slice(0, 10)
          : undefined;
      const amount =
        typeof value.amount === 'number' &&
        Number.isFinite(value.amount) &&
        value.amount >= 0
          ? value.amount
          : undefined;
      if (!date && amount === undefined) return null;
      const note = typeof value.note === 'string' ? value.note : undefined;
      return { scheduledDate, date, amount, note };
    })
    .filter(
      (value): value is RecurringExpenseOccurrenceOverride => value !== null,
    );
}

function migratePaydayIncomeOverrides(
  list: {
    id?: string;
    date: string;
    sourceId: string;
    amount: number;
  }[],
) {
  return list.map((o) => ({
    id: o.id ?? crypto.randomUUID(),
    date: o.date,
    sourceId: o.sourceId,
    amount: o.amount,
  }));
}

function migratePocketAmountOverrides(raw: unknown) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (x): x is Record<string, unknown> => x !== null && typeof x === 'object',
    )
    .map((x) => ({
      id: typeof x.id === 'string' ? x.id : crypto.randomUUID(),
      date: typeof x.date === 'string' ? x.date.slice(0, 10) : '',
      amount:
        typeof x.amount === 'number' && !Number.isNaN(x.amount) ? x.amount : 0,
    }))
    .filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x.date));
}

function migrateRecurringExpenseSkips(raw: unknown): RecurringExpenseSkip[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (x): x is Record<string, unknown> => x !== null && typeof x === 'object',
    )
    .map((x) => ({
      id: typeof x.id === 'string' ? x.id : crypto.randomUUID(),
      recurringExpenseId:
        typeof x.recurringExpenseId === 'string' ? x.recurringExpenseId : '',
      date: typeof x.date === 'string' ? x.date.slice(0, 10) : '',
      amount:
        typeof x.amount === 'number' && !Number.isNaN(x.amount) ? x.amount : 0,
      note: typeof x.note === 'string' ? x.note : '',
    }))
    .filter((x) => x.recurringExpenseId && /^\d{4}-\d{2}-\d{2}$/.test(x.date));
}

function applyRecurringExpenseSkips(
  expenses: RecurringExpense[],
  skips: RecurringExpenseSkip[],
): RecurringExpense[] {
  if (skips.length === 0) return expenses;
  return expenses.map((expense) => {
    const matching = skips.filter(
      (skip) => skip.recurringExpenseId === expense.id,
    );
    if (matching.length === 0) return expense;
    let occurrenceOverrides = [...(expense.occurrenceOverrides ?? [])];
    for (const skip of matching) {
      const existing = occurrenceOverrides.find(
        (override) => override.scheduledDate === skip.date,
      );
      occurrenceOverrides = [
        ...occurrenceOverrides.filter(
          (override) => override.scheduledDate !== skip.date,
        ),
        {
          ...existing,
          scheduledDate: skip.date,
          amount: skip.amount,
          note: skip.note,
        },
      ];
    }
    return { ...expense, occurrenceOverrides };
  });
}

function migratePocketPerPeriodChanges(raw: unknown): PocketPerPeriodChange[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (x): x is Record<string, unknown> => x !== null && typeof x === 'object',
    )
    .map((x) => ({
      id: typeof x.id === 'string' ? x.id : crypto.randomUUID(),
      effectiveDate:
        typeof x.effectiveDate === 'string'
          ? x.effectiveDate.slice(0, 10)
          : getLocalDateString(),
      amount:
        typeof x.amount === 'number' && !Number.isNaN(x.amount) ? x.amount : 0,
    }));
}

export function normalizeIncomeSource(s: IncomeSource): IncomeSource {
  const rawEnd =
    typeof s.endsOn === 'string' ? s.endsOn.slice(0, 10) : undefined;
  const endsOn = rawEnd && isValidIsoDate(rawEnd) ? rawEnd : undefined;
  const source = {
    ...s,
    hidden: Boolean(s.hidden),
    endsOn,
    endsOnIgnored: endsOn ? Boolean(s.endsOnIgnored) : false,
  };
  return {
    ...source,
    rateChanges: source.rateChanges.map((change) =>
      change.hourlyRate === undefined
        ? change
        : {
            ...change,
            amount: getHourlyNetAmount(source, change.hourlyRate),
          },
    ),
  };
}

function migrateIncomeSources(raw: Record<string, unknown>): IncomeSource[] {
  const globalFreq =
    (raw.payFrequency as PayFrequency) ??
    (raw.pocketFrequency as PayFrequency) ??
    'weekly';
  const globalPayday =
    (raw.firstPayday as string) ??
    (raw.pocketFirstPayday as string) ??
    getLocalDateString();

  if (Array.isArray(raw.incomeSources) && raw.incomeSources.length > 0) {
    return (raw.incomeSources as IncomeSource[]).map((s) => {
      const merged: IncomeSource =
        'payFrequency' in s && s.payFrequency
          ? (s as IncomeSource)
          : {
              ...(s as IncomeSource),
              payFrequency: globalFreq,
              firstPayday: (s as IncomeSource).firstPayday ?? globalPayday,
              payInterval: (s as IncomeSource).payInterval,
            };
      return normalizeIncomeSource(merged);
    });
  }

  const baseIncome = (raw.incomePerPeriod as number) ?? 0;
  const oldChanges =
    (raw.incomeChanges as {
      id: string;
      effectiveDate: string;
      incomePerPeriod: number;
    }[]) ?? [];

  return [
    normalizeIncomeSource({
      id: crypto.randomUUID(),
      name: 'Income',
      amount: baseIncome,
      payFrequency: globalFreq,
      firstPayday: globalPayday,
      rateChanges: oldChanges.map((c) => ({
        id: c.id ?? crypto.randomUUID(),
        effectiveDate: c.effectiveDate,
        amount: c.incomePerPeriod,
      })),
    }),
  ];
}

export function migrateSettings(raw: Record<string, unknown>): BudgetSettings {
  if (raw.goals) {
    const settings = raw as unknown as BudgetSettings & {
      incomePerPeriod?: number;
      incomeChanges?: unknown[];
      payFrequency?: PayFrequency;
      firstPayday?: string;
      recurringPocketSkips?: unknown;
      recurringExpenseSkips?: unknown;
      recurringPocketExpenses?: {
        id: string;
        label: string;
        amount: number;
        everyNPeriods?: number;
      }[];
    };
    const startMonth = (settings.startDate ?? getLocalDateString()).slice(0, 7);
    const legacyPocket = settings.recurringPocketExpenses ?? [];
    const fromLegacyPocket: RecurringExpense[] = legacyPocket.map((p) => ({
      id: p.id,
      label: p.label,
      amount: p.amount,
      dayOfMonth: 1,
      startDate: `${startMonth}-01`,
      startMonth,
      endMonth: null,
      prorateFirstMonth: false,
      deductFromPocket: true,
    }));
    const recurringExpenseSkips = migrateRecurringExpenseSkips(
      settings.recurringExpenseSkips ?? settings.recurringPocketSkips,
    );
    const recurringExpenses = applyRecurringExpenseSkips(
      [
        ...migrateRecurringExpenses(settings.recurringExpenses ?? []),
        ...fromLegacyPocket,
      ],
      recurringExpenseSkips,
    );
    return {
      startingBalance: settings.startingBalance,
      startDate: settings.startDate ?? getLocalDateString(),
      pocketPerPeriod: settings.pocketPerPeriod,
      pocketPerPeriodChanges: migratePocketPerPeriodChanges(
        settings.pocketPerPeriodChanges,
      ),
      pocketFrequency:
        settings.pocketFrequency ?? settings.pocketFrequency ?? 'weekly',
      pocketFirstPayday:
        settings.pocketFirstPayday ??
        settings.firstPayday ??
        getLocalDateString(),
      pocketInterval: settings.pocketInterval,
      pocketIncomeSourceId: settings.pocketIncomeSourceId,
      recurringExpenses,
      recurringExpenseSkips: [],
      goals: (settings.goals as unknown as Record<string, unknown>[]).map(
        migrateGoal,
      ),
      incomeSources: migrateIncomeSources(raw),
      oneTimeIncome: settings.oneTimeIncome ?? [],
      paydayIncomeOverrides: migratePaydayIncomeOverrides(
        settings.paydayIncomeOverrides ?? [],
      ),
      pocketAmountOverrides: migratePocketAmountOverrides(
        settings.pocketAmountOverrides,
      ),
    };
  }

  const old = raw as {
    startingBalance?: number;
    weeklySave?: number;
    weeklyPocket?: number;
  };
  const weeklySave = old.weeklySave ?? 0;
  const weeklyPocket = old.weeklyPocket ?? 0;

  const payday = getLocalDateString();
  return {
    startingBalance: old.startingBalance ?? 0,
    startDate: payday,
    pocketPerPeriod: weeklyPocket,
    pocketPerPeriodChanges: [],
    pocketFrequency: 'weekly',
    pocketFirstPayday: payday,
    pocketIncomeSourceId: undefined,
    incomeSources: [
      {
        id: crypto.randomUUID(),
        name: 'Income',
        amount: weeklySave + weeklyPocket,
        payFrequency: 'weekly',
        firstPayday: payday,
        rateChanges: [],
      },
    ],
    goals: [],
    oneTimeIncome: [],
    recurringExpenses: [],
    recurringExpenseSkips: [],
    paydayIncomeOverrides: [],
    pocketAmountOverrides: [],
  };
}

function parseAndApplyStored(raw: unknown): {
  expenses: Expense[];
  spentPerPeriod: number[];
  settings: BudgetSettings;
  needsStartDatePrompt: boolean;
} {
  if (!raw || typeof raw !== 'object') {
    const pd = getPocketPaydays(DEFAULT_SETTINGS);
    return {
      expenses: [],
      spentPerPeriod: pd.map(() => 0),
      settings: DEFAULT_SETTINGS,
      needsStartDatePrompt: true,
    };
  }
  const data = raw as Record<string, unknown>;
  const expenses = (data.expenses as Expense[]) || [];
  const settings = migrateSettings(
    (data.settings as Record<string, unknown>) || {},
  );
  const pd = getPocketPaydays(
    settings,
    expenses.map((e) => e.date),
  );
  const storedSpent =
    (data.spentPerPeriod as number[]) || (data.spentPerWeek as number[]) || [];
  const spentPerPeriod =
    storedSpent.length === pd.length ? storedSpent : pd.map(() => 0);
  return {
    expenses,
    spentPerPeriod,
    settings,
    needsStartDatePrompt: false,
  };
}

export function makeBudgetState(
  expenses: Expense[],
  spentPerPeriod: number[],
  settings: BudgetSettings,
): BudgetState {
  return { expenses, spentPerPeriod, settings };
}

export function makeBranch(name: string, state: BudgetState): BudgetBranch {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    name,
    state,
    createdAt: now,
    updatedAt: now,
  };
}

export function uniqueBranchName(
  branches: BudgetBranch[],
  baseName: string,
): string {
  const names = new Set(branches.map((branch) => branch.name));
  if (!names.has(baseName)) return baseName;
  let n = 2;
  while (names.has(`${baseName} ${n}`)) n++;
  return `${baseName} ${n}`;
}

export function withCurrentBranchState(
  branches: BudgetBranch[],
  activeBranchId: string,
  state: BudgetState,
): BudgetBranch[] {
  const now = new Date().toISOString();
  return branches.map((branch) =>
    branch.id === activeBranchId
      ? { ...branch, state, updatedAt: now }
      : branch,
  );
}

export function parseStoredWorkspace(raw: unknown): {
  branches: BudgetBranch[];
  activeBranchId: string;
  activeState: BudgetState;
  needsStartDatePrompt: boolean;
} {
  if (
    raw &&
    typeof raw === 'object' &&
    Array.isArray((raw as Partial<BudgetWorkspace>).branches)
  ) {
    const workspace = raw as Partial<BudgetWorkspace>;
    const branches = (workspace.branches ?? [])
      .map((branch, index) => {
        if (!branch || typeof branch !== 'object') return null;
        const parsed = parseAndApplyStored(
          (branch as Partial<BudgetBranch>).state,
        );
        const now = new Date().toISOString();
        return {
          id:
            typeof (branch as Partial<BudgetBranch>).id === 'string'
              ? (branch as BudgetBranch).id
              : crypto.randomUUID(),
          name:
            typeof (branch as Partial<BudgetBranch>).name === 'string' &&
            (branch as BudgetBranch).name.trim()
              ? (branch as BudgetBranch).name.trim()
              : `Branch ${index + 1}`,
          state: makeBudgetState(
            parsed.expenses,
            parsed.spentPerPeriod,
            parsed.settings,
          ),
          createdAt:
            typeof (branch as Partial<BudgetBranch>).createdAt === 'string'
              ? (branch as BudgetBranch).createdAt
              : now,
          updatedAt:
            typeof (branch as Partial<BudgetBranch>).updatedAt === 'string'
              ? (branch as BudgetBranch).updatedAt
              : now,
        };
      })
      .filter((branch): branch is BudgetBranch => branch !== null);

    if (branches.length > 0) {
      const activeBranchId = branches.some(
        (branch) => branch.id === workspace.activeBranchId,
      )
        ? (workspace.activeBranchId as string)
        : branches[0].id;
      const activeBranch = branches.find(
        (branch) => branch.id === activeBranchId,
      ) as BudgetBranch;
      return {
        branches,
        activeBranchId,
        activeState: activeBranch.state,
        needsStartDatePrompt: false,
      };
    }
  }

  const parsed = parseAndApplyStored(raw);
  const activeState = makeBudgetState(
    parsed.expenses,
    parsed.spentPerPeriod,
    parsed.settings,
  );
  const branch = makeBranch(DEFAULT_BRANCH_NAME, activeState);
  return {
    branches: [branch],
    activeBranchId: branch.id,
    activeState,
    needsStartDatePrompt: parsed.needsStartDatePrompt,
  };
}
