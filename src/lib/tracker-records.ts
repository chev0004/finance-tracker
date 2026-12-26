import {
  genFixedEvents,
  getGoalPausingIncome,
  getSourceAmountForDate,
  getSourcePaydays,
  includeIncomePayday,
} from '@/lib/budget-calculations';
import {
  getCalendarRecurringInstances,
  getRecurringStartDate,
} from '@/lib/recurring-expenses';
import type {
  BudgetBranch,
  BudgetSettings,
  BudgetState,
  Expense,
  IncomeRateChange,
  IncomeSource,
  OneTimeIncome,
  PocketPerPeriodChange,
  RecurringExpense,
  SavingsGoal,
} from '@/types';

export class TrackerDataError extends Error {}

export type RecordTypes = {
  pocket_purchase: Expense;
  goal: SavingsGoal;
  bill: RecurringExpense;
  income_source: IncomeSource;
  income_rate_change: IncomeRateChange;
  one_time_income: OneTimeIncome;
  pocket_allowance_change: PocketPerPeriodChange;
};

export type RecordKind = keyof RecordTypes;

export const RECORD_KINDS = [
  'pocket_purchase',
  'goal',
  'bill',
  'income_source',
  'income_rate_change',
  'one_time_income',
  'pocket_allowance_change',
] as const satisfies readonly RecordKind[];

export type TrackerRecord = {
  [Kind in RecordKind]: {
    kind: Kind;
    record: RecordTypes[Kind];
    label: string;
    date: string;
  };
}[RecordKind];

export function listRecords({
  expenses,
  settings,
}: BudgetState): TrackerRecord[] {
  return [
    ...expenses.map((record) => ({
      kind: 'pocket_purchase' as const,
      record,
      label: record.label,
      date: record.date,
    })),
    ...settings.goals.map((record) => ({
      kind: 'goal' as const,
      record,
      label: record.name,
      date: record.startDate,
    })),
    ...settings.recurringExpenses.map((record) => ({
      kind: 'bill' as const,
      record,
      label: record.label,
      date: getRecurringStartDate(record),
    })),
    ...settings.incomeSources.flatMap((source) => [
      {
        kind: 'income_source' as const,
        record: source,
        label: source.name,
        date: source.firstPayday,
      },
      ...source.rateChanges.map((record) => ({
        kind: 'income_rate_change' as const,
        record,
        label: source.name,
        date: record.effectiveDate,
      })),
    ]),
    ...settings.oneTimeIncome.map((record) => ({
      kind: 'one_time_income' as const,
      record,
      label: record.label,
      date: record.date,
    })),
    ...settings.pocketPerPeriodChanges.map((record) => ({
      kind: 'pocket_allowance_change' as const,
      record,
      label: 'Pocket allowance',
      date: record.effectiveDate,
    })),
  ];
}

export function findRecord(
  branches: BudgetBranch[],
  branch: BudgetBranch,
  id: string,
): TrackerRecord {
  const records = listRecords(branch.state);
  const exact = records.find(({ record }) => record.id === id);
  if (exact) return exact;

  const original = branches
    .flatMap(({ state }) => listRecords(state))
    .find(({ record }) => record.id === id);
  if (!original) {
    throw new TrackerDataError(
      `No record has the id ${id}. Use find_records to get current ids.`,
    );
  }
  const copies = records.filter(
    ({ kind, label, date }) =>
      kind === original.kind &&
      label === original.label &&
      date === original.date,
  );
  if (copies.length === 1) return copies[0];
  throw new TrackerDataError(
    `"${original.label}" (${original.date}) has ${copies.length} matches in branch "${branch.name}". Use find_records on that branch and edit it with its own id. Nothing was saved.`,
  );
}

export type BillPayment = {
  scheduledDate: string;
  date: string;
  scheduledAmount: number;
  amount: number;
  note?: string;
};

export function getBillPayments(
  settings: BudgetSettings,
  bill: RecurringExpense,
): BillPayment[] {
  const withNote = (payment: Omit<BillPayment, 'note'>) => ({
    ...payment,
    note: bill.occurrenceOverrides?.find(
      (override) => override.scheduledDate === payment.scheduledDate,
    )?.note,
  });
  const endYear = Number(settings.startDate.slice(0, 4)) + 4;
  if (!bill.deductIncomeSourceId) {
    return getCalendarRecurringInstances(bill, endYear).map(withNote);
  }
  const source = settings.incomeSources.find(
    ({ id }) => id === bill.deductIncomeSourceId,
  );
  if (!source) return [];
  const startDate = getRecurringStartDate(bill);
  const endMonth = bill.endMonth ?? `${endYear}-12`;
  return getSourcePaydays(settings, source)
    .filter(
      (payday) =>
        includeIncomePayday(source, payday) &&
        payday >= startDate &&
        payday.slice(0, 7) <= endMonth,
    )
    .map((payday) =>
      withNote({
        scheduledDate: payday,
        date: payday,
        scheduledAmount: bill.amount,
        amount:
          bill.occurrenceOverrides?.find(
            ({ scheduledDate }) => scheduledDate === payday,
          )?.amount ?? bill.amount,
      }),
    );
}

export function getPaychecks(settings: BudgetSettings, source: IncomeSource) {
  return getSourcePaydays(settings, source)
    .filter((payday) =>
      includeIncomePayday({ ...source, hidden: false }, payday),
    )
    .map((payday) => {
      const scheduledAmount = getSourceAmountForDate(source, payday);
      const override = settings.paydayIncomeOverrides.find(
        ({ date, sourceId }) => date === payday && sourceId === source.id,
      );
      return {
        payday,
        scheduledAmount,
        amount: override?.amount ?? scheduledAmount,
        pausedByGoal: getGoalPausingIncome(settings, payday, source.id)?.name,
      };
    });
}

type Change = {
  kind: string;
  id?: string;
  label?: string;
  change: 'added' | 'edited' | 'deleted';
  before?: unknown;
  after?: unknown;
};

const isSame = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

function getFieldChanges(before: object, after: object) {
  const old = before as Record<string, unknown>;
  const current = after as Record<string, unknown>;
  const fields = [
    ...new Set([...Object.keys(old), ...Object.keys(current)]),
  ].filter((field) => !isSame(old[field], current[field]));
  const without = (value: unknown, other: unknown) =>
    Array.isArray(value) && Array.isArray(other)
      ? value.filter((item) => !other.some((match) => isSame(item, match)))
      : (value ?? null);
  return {
    before: Object.fromEntries(
      fields.map((field) => [field, without(old[field], current[field])]),
    ),
    after: Object.fromEntries(
      fields.map((field) => [field, without(current[field], old[field])]),
    ),
  };
}

function listEditable(state: BudgetState) {
  const { settings } = state;
  const sourceName = (id: string) =>
    settings.incomeSources.find((source) => source.id === id)?.name ?? id;
  return [
    ...listRecords(state).map(({ kind, label, record }) => ({
      kind: kind as string,
      label,
      record:
        kind === 'income_source'
          ? { ...record, rateChanges: undefined }
          : record,
    })),
    ...settings.paydayIncomeOverrides.map((record) => ({
      kind: 'paycheck_amount',
      label: `${sourceName(record.sourceId)} ${record.date}`,
      record,
    })),
    ...settings.pocketAmountOverrides.map((record) => ({
      kind: 'pocket_period_amount',
      label: `Pocket period ${record.date}`,
      record,
    })),
  ];
}

function getGeneralSettings(settings: BudgetSettings) {
  return Object.fromEntries(
    Object.entries(settings).filter(([, value]) => !Array.isArray(value)),
  );
}

export function getChanges(before: BudgetState, after: BudgetState): Change[] {
  const old = listEditable(before);
  const current = listEditable(after);
  const matches = (kind: string, id: string) => (item: (typeof old)[number]) =>
    item.kind === kind && item.record.id === id;
  const settingsBefore = getGeneralSettings(before.settings);
  const settingsAfter = getGeneralSettings(after.settings);
  return [
    ...old
      .filter(({ kind, record }) => !current.some(matches(kind, record.id)))
      .map(({ kind, label, record }) => ({
        kind,
        id: record.id,
        label,
        change: 'deleted' as const,
        before: record,
      })),
    ...current.flatMap(({ kind, label, record }): Change[] => {
      const previous = old.find(matches(kind, record.id));
      if (!previous)
        return [{ kind, id: record.id, label, change: 'added', after: record }];
      return isSame(previous.record, record)
        ? []
        : [
            {
              kind,
              id: record.id,
              label,
              change: 'edited',
              ...getFieldChanges(previous.record, record),
            },
          ];
    }),
    ...(isSame(settingsBefore, settingsAfter)
      ? []
      : [
          {
            kind: 'settings',
            change: 'edited' as const,
            ...getFieldChanges(settingsBefore, settingsAfter),
          },
        ]),
  ];
}

function listDatedEvents({ expenses, settings }: BudgetState) {
  return [
    ...genFixedEvents(
      settings,
      expenses.map(({ date }) => date),
    )
      .filter(({ date }) => date >= settings.startDate)
      .map(({ date, label, delta }) => ({ date, label, amount: delta })),
    ...expenses.map(({ date, label, amount }) => ({
      date,
      label: `${label} (pocket)`,
      amount: -amount,
    })),
  ];
}

const MAX_EVENTS = 20;

export function getProjectionChanges(before: BudgetState, after: BudgetState) {
  const missingFrom = (state: BudgetState, other: BudgetState) => {
    const remaining = new Map<string, number>();
    for (const event of listDatedEvents(other)) {
      const key = JSON.stringify(event);
      remaining.set(key, (remaining.get(key) ?? 0) + 1);
    }
    const events = listDatedEvents(state)
      .filter((event) => {
        const key = JSON.stringify(event);
        const count = remaining.get(key) ?? 0;
        remaining.set(key, count - 1);
        return count <= 0;
      })
      .sort((a, b) => a.date.localeCompare(b.date));
    return { total: events.length, first: events.slice(0, MAX_EVENTS) };
  };
  return {
    noLongerHappens: missingFrom(before, after),
    nowHappens: missingFrom(after, before),
  };
}
