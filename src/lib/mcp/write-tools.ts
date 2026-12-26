import { differenceInCalendarDays, parseISO } from 'date-fns';
import { z } from 'zod';
import { getPocketSchedule } from '@/lib/budget-calculations';
import {
  expenseToGoal,
  goalToExpense,
  normalizeRecurringExpense,
  resetOccurrence,
  restoreOccurrenceAmount,
  setOccurrence,
  setPaydayAmounts,
  setPocketPeriodAmount,
} from '@/lib/budget-edits';
import { migrateSettings, normalizeIncomeSource } from '@/lib/budget-state';
import { getHourlyNetAmount } from '@/lib/income';
import {
  amount,
  defineBranchEdit,
  isoDate,
  positiveAmount,
  refuse,
  text,
  yearMonth,
} from '@/lib/mcp/tool';
import { nextRecurringDateOnOrAfter } from '@/lib/recurring-expenses';
import {
  type BillPayment,
  getBillPayments,
  getPaychecks,
  type RecordKind,
  type RecordTypes,
  type TrackerRecord,
} from '@/lib/tracker-records';
import type {
  BudgetSettings,
  BudgetState,
  IncomeSource,
  RecurringExpense,
  SavingsGoal,
} from '@/types';

const TOOL_FOR_KIND: Record<RecordKind, string> = {
  pocket_purchase: 'edit_pocket_purchase',
  goal: 'save_goal',
  bill: 'set_bill_payments, change_bill_from_date, or save_bill',
  income_source: 'set_paychecks or save_income_source',
  income_rate_change: 'save_income_rate_change',
  one_time_income: 'save_one_time_income',
  pocket_allowance_change: 'set_pocket_from_date',
};

function expectKind<Kind extends RecordKind>(
  found: TrackerRecord,
  kind: Kind,
): RecordTypes[Kind] {
  if (found.kind !== kind) {
    refuse(
      `"${found.label}" is a ${found.kind}, not a ${kind}. Use ${TOOL_FOR_KIND[found.kind]}.`,
    );
  }
  return found.record as RecordTypes[Kind];
}

function replaceRecord<T extends { id: string }>(list: T[], record: T): T[] {
  return list.some(({ id }) => id === record.id)
    ? list.map((item) => (item.id === record.id ? record : item))
    : [...list, record];
}

function withSettings(
  state: BudgetState,
  patch: Partial<BudgetSettings>,
): BudgetState {
  return { ...state, settings: { ...state.settings, ...patch } };
}

function saveBill(state: BudgetState, bill: RecurringExpense): BudgetState {
  return withSettings(state, {
    recurringExpenses: replaceRecord(state.settings.recurringExpenses, bill),
  });
}

function saveIncomeSource(
  state: BudgetState,
  source: IncomeSource,
): BudgetState {
  return withSettings(state, {
    incomeSources: replaceRecord(
      state.settings.incomeSources,
      normalizeIncomeSource(source),
    ),
  });
}

function requireFields(fields: Record<string, unknown>, kind: string) {
  const missing = Object.keys(fields).filter(
    (field) => fields[field] === undefined,
  );
  if (missing.length > 0) {
    refuse(
      `A new ${kind} needs ${missing.join(', ')}. To edit an existing one, pass its id.`,
    );
  }
}

const simplify = (label: string) =>
  label.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

function isSameName(a: string, b: string): boolean {
  const [short, long] = [simplify(a), simplify(b)].sort(
    (first, second) => first.length - second.length,
  );
  return short.length >= 4 ? long.includes(short) : short === long;
}

const daysApart = (a: string, b: string) =>
  Math.abs(differenceInCalendarDays(parseISO(a), parseISO(b)));

function nearest<T>(items: T[], date: string, getDate: (item: T) => string) {
  return items
    .toSorted(
      (a, b) => daysApart(getDate(a), date) - daysApart(getDate(b), date),
    )
    .slice(0, 3);
}

type NewPurchase = { date: string; label: string; amount: number };

function refuseIfRecorded(state: BudgetState, purchase: NewPurchase) {
  const { expenses, settings } = state;
  for (const bill of settings.recurringExpenses.filter(
    ({ hidden }) => !hidden,
  )) {
    const [payment] = nearest(
      getBillPayments(settings, bill),
      purchase.date,
      ({ date }) => date,
    );
    if (!payment) continue;
    const distance = daysApart(payment.date, purchase.date);
    const isSamePrice = [payment.amount, payment.scheduledAmount].includes(
      purchase.amount,
    );
    if (
      (distance <= 20 && isSameName(bill.label, purchase.label)) ||
      (distance <= 5 && isSamePrice)
    ) {
      refuse(
        `"${purchase.label}" ${purchase.date} $${purchase.amount} looks like the bill "${bill.label}" (id ${bill.id}), whose payment scheduled ${payment.scheduledDate} is $${payment.amount} on ${payment.date}. If it is that bill, use set_bill_payments. If the user confirms it is a separate purchase, pass confirmedSeparate: true.`,
      );
    }
  }
  const duplicate = [
    ...expenses,
    ...settings.goals.map((goal) => goalToExpense(goal)),
  ].find(
    (existing) =>
      existing.date === purchase.date &&
      Math.abs(existing.amount - purchase.amount) < 0.005 &&
      isSameName(existing.label, purchase.label),
  );
  if (duplicate) {
    refuse(
      `"${duplicate.label}" ${duplicate.date} $${duplicate.amount} is already recorded (id ${duplicate.id}). If the user confirms there were two, pass confirmedSeparate: true.`,
    );
  }
}

const confirmedSeparate = z
  .boolean()
  .default(false)
  .describe(
    'Only after a refusal, and only if the user confirms it is a separate transaction.',
  );

const rewriteHistory = z
  .boolean()
  .default(false)
  .describe(
    'Only after a refusal, and only if the user wants past dates to change too.',
  );

const goalItems = z
  .array(z.object({ label: text, amount }).strict())
  .min(1)
  .describe('The cost line by line.');

function toLineItems(items: { label: string; amount: number }[]) {
  return items.map((item) => ({ id: crypto.randomUUID(), ...item }));
}

const listPayments = (payments: BillPayment[]) =>
  payments
    .map(
      (payment) =>
        `${payment.scheduledDate} ($${payment.amount} on ${payment.date})`,
    )
    .join(', ');

function getPastBillPayments(
  settings: BudgetSettings,
  bill: RecurringExpense,
  asOfDate: string,
) {
  return getBillPayments(settings, bill)
    .filter(({ date }) => date <= asOfDate)
    .map(({ date, amount: paid }) => ({
      date,
      amount: paid,
      fromPocket: bill.deductFromPocket,
    }));
}

const isSame = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

export const writeTools = [
  defineBranchEdit({
    name: 'add_purchases',
    title: 'Add purchases',
    description:
      'Log money the user spent, one entry per receipt line. Not for bills already in the tracker (set_bill_payments), future plans (save_goal), or new repeating charges (save_bill). Ask whether it came from pocket or savings if the user has not said.',
    input: {
      purchases: z
        .array(
          z
            .object({
              date: isoDate,
              label: text.describe('Plain item name, without a store prefix.'),
              amount: positiveAmount,
              paidFrom: z.enum(['pocket', 'savings']),
              items: goalItems
                .optional()
                .describe(
                  'Savings only. Line items that add up to amount, such as products and tax.',
                ),
              confirmedSeparate,
            })
            .strict(),
        )
        .min(1)
        .max(100),
    },
    edit: ({ purchases }) => {
      const entries = purchases.map(
        ({ date, label, amount: price, items, ...options }) => {
          if (items && options.paidFrom === 'pocket') {
            refuse(
              `Pocket purchases have no line items. Add each line of "${label}" as its own purchase.`,
            );
          }
          const itemTotal = items?.reduce((sum, item) => sum + item.amount, 0);
          if (itemTotal !== undefined && Math.abs(itemTotal - price) >= 0.005) {
            refuse(
              `The items of "${label}" add up to $${itemTotal.toFixed(2)}, not $${price}.`,
            );
          }
          const expense = {
            id: crypto.randomUUID(),
            date,
            label,
            amount: price,
          };
          const goal = expenseToGoal(expense);
          return {
            expense,
            goal: items ? { ...goal, lineItems: toLineItems(items) } : goal,
            ...options,
          };
        },
      );
      return (state) => {
        for (const entry of entries) {
          if (!entry.confirmedSeparate) refuseIfRecorded(state, entry.expense);
        }
        const fromPocket = entries.filter(
          ({ paidFrom }) => paidFrom === 'pocket',
        );
        const fromSavings = entries.filter(
          ({ paidFrom }) => paidFrom === 'savings',
        );
        return {
          ...withSettings(state, {
            goals: [
              ...state.settings.goals,
              ...fromSavings.map(({ goal }) => goal),
            ],
          }),
          expenses: [
            ...state.expenses,
            ...fromPocket.map(({ expense }) => expense),
          ],
        };
      };
    },
  }),
  defineBranchEdit({
    name: 'edit_pocket_purchase',
    title: 'Edit a pocket purchase',
    description:
      'Correct the date, name, or amount of a purchase paid from pocket. For one paid from savings, use save_goal with its id.',
    input: {
      id: text,
      date: isoDate.optional(),
      label: text.optional(),
      amount: positiveAmount.optional(),
    },
    edit:
      ({ id, date, label, amount: price }) =>
      (state, { find }) => {
        const purchase = expectKind(find(id), 'pocket_purchase');
        return {
          ...state,
          expenses: replaceRecord(state.expenses, {
            ...purchase,
            date: date ?? purchase.date,
            label: label ?? purchase.label,
            amount: price ?? purchase.amount,
          }),
        };
      },
  }),
  defineBranchEdit({
    name: 'move_purchases',
    title: 'Move purchases between pocket and savings',
    description:
      'Change which balance existing purchases came from, keeping the same entries. Moving a savings goal to pocket keeps its name, start date, and total, and drops its line items, date range, and pauses. For a bill, use save_bill or change_bill_from_date with paidFrom.',
    input: {
      ids: z.array(text).min(1),
      to: z.enum(['pocket', 'savings']),
    },
    edit:
      ({ ids, to }) =>
      (state, { find }) =>
        [...new Set(ids)].reduce((current, id) => {
          const { expenses, settings } = current;
          const found = find(id);
          if (to === 'savings') {
            const purchase = expectKind(found, 'pocket_purchase');
            return {
              ...withSettings(current, {
                goals: [...settings.goals, expenseToGoal(purchase)],
              }),
              expenses: expenses.filter((item) => item.id !== purchase.id),
            };
          }
          const goal = expectKind(found, 'goal');
          return {
            ...withSettings(current, {
              goals: settings.goals.filter((item) => item.id !== goal.id),
            }),
            expenses: [...expenses, goalToExpense(goal)],
          };
        }, state),
  }),
  defineBranchEdit({
    name: 'set_bill_payments',
    title: 'Set individual bill payments',
    description:
      'Record what happened with one or more payments of existing bills: a different amount, a different date, not paid yet, or paid after being skipped. Only those payments change. Get billId and scheduledDate from find_records.',
    input: {
      payments: z
        .array(
          z
            .object({
              billId: text,
              scheduledDate: isoDate.describe(
                "The payment's original scheduled date, even if it was moved.",
              ),
              action: z
                .enum(['set', 'skip', 'restore_amount', 'reset'])
                .describe(
                  'set: change only the amount, date, or note you pass. skip: $0, for a payment not made. restore_amount: back to the scheduled amount, keeping a moved date. reset: back to the scheduled date and amount.',
                ),
              amount: amount
                .optional()
                .describe('For set. The full amount charged.'),
              date: isoDate
                .optional()
                .describe('For set. The date it was actually charged.'),
              note: z.string().trim().optional().describe('For set or skip.'),
            })
            .strict(),
        )
        .min(1)
        .max(100),
    },
    edit:
      ({ payments }) =>
      (state, { find }) =>
        payments.reduce((current, payment) => {
          const { scheduledDate, action, date, note } = payment;
          const { id } = expectKind(find(payment.billId), 'bill');
          const { settings } = current;
          const bill = settings.recurringExpenses.find(
            (item) => item.id === id,
          ) as RecurringExpense;
          const schedule = getBillPayments(settings, bill);
          const scheduled = schedule.find(
            (item) => item.scheduledDate === scheduledDate,
          );
          if (!scheduled) {
            refuse(
              `"${bill.label}" has no payment scheduled ${scheduledDate}. Closest: ${listPayments(nearest(schedule, scheduledDate, (item) => item.scheduledDate))}.`,
            );
          }
          if (action === 'reset') {
            return saveBill(current, resetOccurrence(bill, scheduledDate));
          }
          if (action === 'restore_amount') {
            return saveBill(
              current,
              restoreOccurrenceAmount(bill, scheduledDate),
            );
          }
          const price = action === 'skip' ? 0 : payment.amount;
          if (price === undefined && date === undefined && note === undefined) {
            refuse('Pass an amount, date, or note to set.');
          }
          if (date && bill.deductIncomeSourceId) {
            refuse(
              `"${bill.label}" is charged on each paycheck of its income source, so its payments can't move to another date.`,
            );
          }
          const firstDate = bill.startDate as string;
          const lastMonth = bill.endMonth ?? '9999-12';
          if (date && (date < firstDate || date.slice(0, 7) > lastMonth)) {
            refuse(
              `"${bill.label}" runs from ${firstDate} to ${bill.endMonth ?? 'no end'}, so a payment can't move to ${date}.`,
            );
          }
          return saveBill(
            current,
            setOccurrence(bill, scheduledDate, {
              ...((price !== undefined || !date) && {
                amount: price ?? scheduled.amount,
              }),
              ...(date && { date }),
              ...(note !== undefined && { note }),
            }),
          );
        }, state),
  }),
  defineBranchEdit({
    name: 'set_paychecks',
    title: 'Set individual paychecks',
    description:
      'Record the actual amount of one or more scheduled paychecks or regular household payments. Pass the full amount received, or "scheduled" to go back to the normal rate. A deposit that arrives a day early or late still belongs to its scheduled payday. For a raise use save_income_rate_change, and for time off use incomePause on save_goal.',
    input: {
      paychecks: z
        .array(
          z
            .object({
              incomeSourceId: text,
              payday: isoDate.describe('The scheduled payday.'),
              amount: z.union([amount, z.literal('scheduled')]),
              confirmedZero: z
                .boolean()
                .default(false)
                .describe(
                  'Only after a refusal, and only if the user asked for this future paycheck itself to be $0.',
                ),
            })
            .strict(),
        )
        .min(1)
        .max(100),
    },
    edit:
      ({ paychecks }) =>
      (state, { find, asOfDate }) =>
        paychecks.reduce(
          (current, { payday, amount: received, ...paycheck }) => {
            const source = expectKind(
              find(paycheck.incomeSourceId),
              'income_source',
            );
            const { settings } = current;
            const schedule = getPaychecks(settings, source);
            const scheduled = schedule.find((item) => item.payday === payday);
            if (!scheduled) {
              refuse(
                `"${source.name}" has no payday on ${payday}. Closest: ${nearest(
                  schedule,
                  payday,
                  (item) => item.payday,
                )
                  .map((item) => item.payday)
                  .join(', ')}.`,
              );
            }
            if (scheduled.pausedByGoal) {
              refuse(
                `The goal "${scheduled.pausedByGoal}" pauses "${source.name}" on ${payday}. Change that goal's incomePause instead.`,
              );
            }
            if (
              received === 0 &&
              payday > asOfDate &&
              !paycheck.confirmedZero
            ) {
              refuse(
                `${payday} is a future payday. For a trip or time off, use save_goal with incomePause, which can pause chosen income between chosen dates. If the user asked for this paycheck itself to be $0, pass confirmedZero: true.`,
              );
            }
            return withSettings(
              current,
              setPaydayAmounts(settings, payday, [
                {
                  sourceId: source.id,
                  amount: received === 'scheduled' ? null : received,
                },
              ]),
            );
          },
          state,
        ),
  }),
  defineBranchEdit({
    name: 'save_one_time_income',
    title: 'Add or edit one-time income',
    description:
      'Money that is not part of a scheduled income source, such as interest, a refund, or a gift. Pass id to edit an entry. For a paycheck that was higher or lower than usual, use set_paychecks.',
    input: {
      entries: z
        .array(
          z
            .object({
              id: text.optional(),
              date: isoDate,
              label: text,
              amount: positiveAmount,
              confirmedSeparate,
            })
            .strict(),
        )
        .min(1)
        .max(100),
    },
    edit: ({ entries }) => {
      const drafts = entries.map((entry) => ({
        ...entry,
        newId: crypto.randomUUID(),
      }));
      return (state, { find }) =>
        drafts.reduce((current, { id, newId, ...draft }) => {
          const { confirmedSeparate: isSeparate, ...fields } = draft;
          const { settings } = current;
          if (id) {
            const income = expectKind(find(id), 'one_time_income');
            return withSettings(current, {
              oneTimeIncome: replaceRecord(settings.oneTimeIncome, {
                ...income,
                ...fields,
              }),
            });
          }
          const source = settings.incomeSources.find(
            (item) => !item.hidden && isSameName(item.name, fields.label),
          );
          const [paycheck] = source
            ? nearest(
                getPaychecks(settings, source),
                fields.date,
                (item) => item.payday,
              )
            : [];
          if (source && paycheck && !isSeparate) {
            refuse(
              `"${fields.label}" looks like the income source "${source.name}" (id ${source.id}), whose ${paycheck.payday} payment is $${paycheck.amount}. Use set_paychecks with the full amount received. If the user confirms it is separate, pass confirmedSeparate: true.`,
            );
          }
          const duplicate = settings.oneTimeIncome.find(
            (item) =>
              item.date === fields.date &&
              Math.abs(item.amount - fields.amount) < 0.005,
          );
          if (duplicate && !isSeparate) {
            refuse(
              `"${duplicate.label}" ${duplicate.date} $${duplicate.amount} is already recorded (id ${duplicate.id}). If the user confirms there were two, pass confirmedSeparate: true.`,
            );
          }
          return withSettings(current, {
            oneTimeIncome: [
              ...settings.oneTimeIncome,
              { ...fields, id: newId },
            ],
          });
        }, state);
    },
  }),
  defineBranchEdit({
    name: 'save_bill',
    title: 'Add or edit a repeating bill',
    description:
      'Create a repeating bill, subscription, or installment plan, or pass id to edit one. Editing changes the whole series, including past payments. For one payment use set_bill_payments, and for a change from a date onwards use change_bill_from_date.',
    input: {
      id: text.optional(),
      label: text.optional(),
      amount: positiveAmount.optional(),
      startDate: isoDate.optional().describe('Date of the first charge.'),
      dayOfMonth: z
        .number()
        .int()
        .min(0)
        .max(31)
        .optional()
        .describe(
          'Day it repeats each month. 0 is the last day. A new bill defaults to the day of startDate.',
        ),
      endMonth: yearMonth
        .nullable()
        .optional()
        .describe('Last month it is charged. null means ongoing.'),
      prorateFirstCharge: z.boolean().optional(),
      paidFrom: z.enum(['savings', 'pocket']).optional(),
      matchIncomeSourceId: text
        .nullable()
        .optional()
        .describe(
          'Charge it on every paycheck of this income source instead of monthly. null goes back to monthly.',
        ),
      rewriteHistory,
    },
    edit: (args) => {
      const newId = crypto.randomUUID();
      return (state, { find, asOfDate }) => {
        const { settings } = state;
        const current = args.id ? expectKind(find(args.id), 'bill') : undefined;
        const { label, amount: price, startDate } = args;
        if (!current)
          requireFields({ label, amount: price, startDate }, 'bill');
        const start = (startDate ?? current?.startDate) as string;
        const matchedSource = args.matchIncomeSourceId
          ? expectKind(find(args.matchIncomeSourceId), 'income_source').id
          : undefined;
        const paidFromPocket = args.paidFrom && args.paidFrom === 'pocket';
        const day =
          args.dayOfMonth ??
          current?.dayOfMonth ??
          Number((startDate as string).slice(8));
        const edited = normalizeRecurringExpense({
          ...current,
          id: current?.id ?? newId,
          label: (label ?? current?.label) as string,
          amount: (price ?? current?.amount) as number,
          startDate: start,
          startMonth: start.slice(0, 7),
          dayOfMonth: day === 31 ? 0 : day,
          endMonth:
            args.endMonth === undefined
              ? (current?.endMonth ?? null)
              : args.endMonth,
          prorateFirstMonth:
            args.prorateFirstCharge ?? current?.prorateFirstMonth,
          deductFromPocket:
            paidFromPocket ?? current?.deductFromPocket ?? false,
          deductIncomeSourceId:
            args.matchIncomeSourceId === undefined
              ? current?.deductIncomeSourceId
              : matchedSource,
        });
        if (edited.endMonth && edited.endMonth < edited.startMonth) {
          refuse(`"${edited.label}" would end before it starts.`);
        }
        const scheduledDates = new Set(
          getBillPayments(settings, edited).map((item) => item.scheduledDate),
        );
        const bill = {
          ...edited,
          occurrenceOverrides: (edited.occurrenceOverrides ?? []).filter(
            (override) => scheduledDates.has(override.scheduledDate),
          ),
        };
        if (
          current &&
          !args.rewriteHistory &&
          !isSame(
            getPastBillPayments(settings, current, asOfDate),
            getPastBillPayments(settings, bill, asOfDate),
          )
        ) {
          refuse(
            `This would change payments of "${current.label}" that are already in the past. To change it from a date onwards, use change_bill_from_date. If the user wants the past changed too, pass rewriteHistory: true.`,
          );
        }
        return saveBill(state, bill);
      };
    },
  }),
  defineBranchEdit({
    name: 'change_bill_from_date',
    title: 'Change a bill from a date onwards',
    description:
      'Change the price, day, funding, name, or end of a repeating bill from a date onwards. The current bill ends before that date and a new one takes over, so past payments stay as they were.',
    input: {
      billId: text,
      fromDate: isoDate.describe(
        'Payments scheduled on or after this date use the new terms.',
      ),
      label: text.optional(),
      amount: positiveAmount.optional(),
      dayOfMonth: z
        .number()
        .int()
        .min(0)
        .max(31)
        .optional()
        .describe('0 is the last day of the month.'),
      paidFrom: z.enum(['savings', 'pocket']).optional(),
      endMonth: yearMonth.nullable().optional().describe('null means ongoing.'),
    },
    edit: ({ fromDate, ...args }) => {
      const newId = crypto.randomUUID();
      return (state, { find }) => {
        const { settings } = state;
        const bill = expectKind(find(args.billId), 'bill');
        const isBefore = (date: string) => date < fromDate;
        const schedule = getBillPayments(settings, bill);
        const lastKept = schedule.findLast((item) =>
          isBefore(item.scheduledDate),
        );
        const firstReplaced = schedule.find(
          (item) => !isBefore(item.scheduledDate),
        );
        if (!lastKept || !firstReplaced) {
          refuse(
            `"${bill.label}" has no payments ${lastKept ? 'on or after' : 'before'} ${fromDate}. Use save_bill to edit it.`,
          );
        }
        const endMonth = lastKept.scheduledDate.slice(0, 7);
        if (firstReplaced.scheduledDate.slice(0, 7) === endMonth) {
          refuse(
            `"${bill.label}" has payments before and after ${fromDate} in ${endMonth}, and a bill can only end with a month. Use the first day of a month.`,
          );
        }
        const dayOfMonth =
          args.dayOfMonth === 31 ? 0 : (args.dayOfMonth ?? bill.dayOfMonth);
        const startDate = bill.deductIncomeSourceId
          ? fromDate
          : nextRecurringDateOnOrAfter(fromDate, dayOfMonth);
        const next = normalizeRecurringExpense({
          ...bill,
          id: newId,
          label: args.label ?? bill.label,
          amount: args.amount ?? bill.amount,
          dayOfMonth,
          startDate,
          startMonth: startDate.slice(0, 7),
          endMonth: args.endMonth === undefined ? bill.endMonth : args.endMonth,
          prorateFirstMonth: false,
          deductFromPocket: args.paidFrom
            ? args.paidFrom === 'pocket'
            : bill.deductFromPocket,
          occurrenceOverrides: bill.occurrenceOverrides?.filter(
            (override) => !isBefore(override.scheduledDate),
          ),
        });
        if (next.endMonth && next.endMonth < next.startMonth) {
          refuse(`The new terms would start after ${next.endMonth}.`);
        }
        const nextDates = new Set(
          getBillPayments(settings, next).map((item) => item.scheduledDate),
        );
        const lost = next.occurrenceOverrides?.filter(
          (override) => !nextDates.has(override.scheduledDate),
        );
        if (lost?.length) {
          refuse(
            `Payments scheduled ${lost.map((item) => item.scheduledDate).join(', ')} were edited individually and don't exist on the new schedule. Reset them with set_bill_payments first, or choose a later fromDate.`,
          );
        }
        const ended = {
          ...bill,
          endMonth,
          occurrenceOverrides: bill.occurrenceOverrides?.filter((override) =>
            isBefore(override.scheduledDate),
          ),
        };
        return withSettings(state, {
          recurringExpenses: [
            ...replaceRecord(settings.recurringExpenses, ended),
            next,
          ],
          goals: settings.goals.map((goal) =>
            goal.pausedExpenseIds.includes(bill.id)
              ? {
                  ...goal,
                  pausedExpenseIds: [...goal.pausedExpenseIds, newId],
                }
              : goal,
          ),
        });
      };
    },
  }),
  defineBranchEdit({
    name: 'save_goal',
    title: 'Add or edit a goal',
    description:
      'Plan a trip or big purchase, or pass id to edit a goal or savings purchase. The total leaves savings on startDate. A goal can also pause chosen income, pocket allowance, and bills. Only the fields you pass change. Check the returned projection to see exactly which paychecks stop.',
    input: {
      id: text.optional(),
      name: text.optional(),
      startDate: isoDate.optional(),
      endDate: isoDate.optional().describe('Defaults to startDate.'),
      items: goalItems
        .optional()
        .describe('The full cost breakdown. Replaces the current one.'),
      incomePause: z
        .object({
          incomeSourceIds: z
            .union([z.literal('all'), z.array(text).min(1)])
            .describe(
              'Which income stops. "all" includes household members paying the user back, so list ids unless everything stops.',
            ),
          from: isoDate
            .optional()
            .describe(
              "First payday that can be missed. Defaults to the goal's startDate. With pay a week behind, this is later than the trip.",
            ),
          resumesOn: isoDate
            .optional()
            .describe(
              'First payday that is paid again. On or after endDate. Defaults to the first payday after endDate.',
            ),
        })
        .strict()
        .nullable()
        .optional()
        .describe('null removes the pause.'),
      pausePocket: z
        .boolean()
        .optional()
        .describe('Stop the pocket allowance between startDate and endDate.'),
      pausedBillIds: z
        .array(text)
        .optional()
        .describe(
          'Bills that stop between startDate and endDate. Replaces the current list.',
        ),
    },
    edit: (args) => {
      const newId = crypto.randomUUID();
      const lineItems = args.items && toLineItems(args.items);
      return (state, { find }) => {
        const current = args.id ? expectKind(find(args.id), 'goal') : undefined;
        const { name, items, incomePause } = args;
        if (!current) {
          requireFields({ name, startDate: args.startDate, items }, 'goal');
        }
        const startDate = (args.startDate ?? current?.startDate) as string;
        const endDate = args.endDate ?? current?.endDate ?? startDate;
        const goal: SavingsGoal = {
          pauseIncome: false,
          ...current,
          id: current?.id ?? newId,
          name: (name ?? current?.name) as string,
          startDate,
          endDate,
          lineItems: (lineItems ??
            current?.lineItems) as SavingsGoal['lineItems'],
          pausePocket: args.pausePocket ?? current?.pausePocket ?? false,
          pausedExpenseIds:
            args.pausedBillIds?.map((id) => expectKind(find(id), 'bill').id) ??
            current?.pausedExpenseIds ??
            [],
          ...(incomePause !== undefined && {
            pauseIncome: incomePause !== null,
            pausedIncomeSourceIds:
              incomePause && incomePause.incomeSourceIds !== 'all'
                ? incomePause.incomeSourceIds.map(
                    (id) => expectKind(find(id), 'income_source').id,
                  )
                : undefined,
            incomePauseDate: incomePause?.from,
            incomeResumeDate: incomePause?.resumesOn,
          }),
        };
        if (goal.endDate < goal.startDate) {
          refuse(`"${goal.name}" would end before it starts.`);
        }
        if (goal.lineItems.every((item) => item.amount === 0)) {
          refuse(`"${goal.name}" needs a cost above $0.`);
        }
        if (goal.incomeResumeDate && goal.incomeResumeDate < goal.endDate) {
          refuse(
            `Income can't resume on ${goal.incomeResumeDate}, before "${goal.name}" ends on ${goal.endDate}.`,
          );
        }
        const lastPause = goal.incomeResumeDate ?? goal.endDate;
        if (goal.incomePauseDate && goal.incomePauseDate > lastPause) {
          refuse(
            `Income would pause on ${goal.incomePauseDate}, after it resumes on ${lastPause}. Set resumesOn.`,
          );
        }
        return withSettings(state, {
          goals: replaceRecord(state.settings.goals, goal),
        });
      };
    },
  }),
  defineBranchEdit({
    name: 'save_income_source',
    title: 'Add or edit an income source',
    description:
      'Create income that repeats, or pass id to edit its name, base amount, schedule, or last payday. Editing changes past paydays too. For a raise use save_income_rate_change, and for one paycheck use set_paychecks.',
    input: {
      id: text.optional(),
      name: text.optional(),
      amount: positiveAmount
        .optional()
        .describe('Take-home pay per period before any pay changes.'),
      payFrequency: z
        .enum(['weekly', 'biweekly', 'monthly', 'custom'])
        .optional(),
      payIntervalDays: z
        .number()
        .int()
        .positive()
        .optional()
        .describe('Days between paydays, for custom.'),
      firstPayday: isoDate.optional(),
      lastPayday: isoDate
        .nullable()
        .optional()
        .describe('Last day income can arrive. null removes it.'),
      ignoreLastPayday: z
        .boolean()
        .optional()
        .describe('Keep lastPayday saved but leave it out of projections.'),
      rewriteHistory,
    },
    edit: (args) => {
      const newId = crypto.randomUUID();
      return (state, { find, asOfDate }) => {
        const { settings } = state;
        const current = args.id
          ? expectKind(find(args.id), 'income_source')
          : undefined;
        const { name, amount: pay, payFrequency, firstPayday } = args;
        if (!current) {
          requireFields(
            { name, amount: pay, payFrequency, firstPayday },
            'income source',
          );
        }
        const source = normalizeIncomeSource({
          ...current,
          id: current?.id ?? newId,
          name: (name ?? current?.name) as string,
          amount: (pay ?? current?.amount) as number,
          payFrequency: (payFrequency ??
            current?.payFrequency) as IncomeSource['payFrequency'],
          firstPayday: (firstPayday ?? current?.firstPayday) as string,
          payInterval: args.payIntervalDays ?? current?.payInterval,
          rateChanges: current?.rateChanges ?? [],
          endsOn:
            args.lastPayday === undefined
              ? current?.endsOn
              : (args.lastPayday ?? undefined),
          endsOnIgnored:
            args.ignoreLastPayday ??
            (args.lastPayday ? false : current?.endsOnIgnored),
        });
        if (source.payFrequency === 'custom' && !source.payInterval) {
          refuse('A custom schedule needs payIntervalDays.');
        }
        const getPast = (item: IncomeSource) =>
          getPaychecks(settings, item).filter(
            ({ payday }) => payday <= asOfDate,
          );
        if (
          current &&
          !args.rewriteHistory &&
          !isSame(getPast(current), getPast(source))
        ) {
          refuse(
            `This would change paydays of "${current.name}" that are already in the past. For a new rate from a date onwards, use save_income_rate_change. If the user wants the past changed too, pass rewriteHistory: true.`,
          );
        }
        return saveIncomeSource(state, source);
      };
    },
  }),
  defineBranchEdit({
    name: 'save_income_rate_change',
    title: 'Add or edit a pay change',
    description:
      'Change what an income source pays from a date onwards, such as a raise or a what-if wage. Pass either netAmount or hourlyRate. Pass id to edit an existing change.',
    input: {
      incomeSourceId: text,
      id: text.optional(),
      effectiveDate: isoDate,
      netAmount: positiveAmount
        .optional()
        .describe('Take-home pay per period.'),
      hourlyRate: positiveAmount
        .optional()
        .describe(
          'Gross hourly wage. Take-home pay is estimated for 40 hours a week.',
        ),
    },
    edit: ({ netAmount, hourlyRate, effectiveDate, ...args }) => {
      const newId = crypto.randomUUID();
      return (state, { find }) => {
        const source = expectKind(find(args.incomeSourceId), 'income_source');
        const current = args.id
          ? expectKind(find(args.id), 'income_rate_change')
          : undefined;
        if (
          current &&
          !source.rateChanges.some(({ id }) => id === current.id)
        ) {
          refuse(`That pay change does not belong to "${source.name}".`);
        }
        const net = hourlyRate
          ? getHourlyNetAmount(source, hourlyRate)
          : netAmount;
        if (net === undefined || (hourlyRate && netAmount)) {
          refuse('Pass either netAmount or hourlyRate.');
        }
        return saveIncomeSource(state, {
          ...source,
          rateChanges: replaceRecord(source.rateChanges, {
            ...current,
            id: current?.id ?? newId,
            effectiveDate,
            amount: net,
            hourlyRate,
          }),
        });
      };
    },
  }),
  defineBranchEdit({
    name: 'set_pocket_for_period',
    title: 'Set the pocket allowance for one period',
    description:
      'Change the pocket allowance for the single period containing a date. Pass "scheduled" to undo it. This moves money between pocket and savings; it is not spending.',
    input: {
      periods: z
        .array(
          z
            .object({
              date: isoDate.describe('Any date in the period.'),
              amount: z.union([amount, z.literal('scheduled')]),
            })
            .strict(),
        )
        .min(1)
        .max(60),
    },
    edit:
      ({ periods }) =>
      (state) => {
        const { bounds } = getPocketSchedule(state);
        return {
          ...state,
          settings: periods.reduce((settings, { date, amount: allowance }) => {
            const period = bounds.find(
              ({ start, end }) => date >= start && date <= end,
            );
            if (!period) refuse(`No pocket period contains ${date}.`);
            return setPocketPeriodAmount(
              settings,
              period.start,
              allowance === 'scheduled' ? null : allowance,
            );
          }, state.settings),
        };
      },
  }),
  defineBranchEdit({
    name: 'set_pocket_from_date',
    title: 'Change the pocket allowance from a date onwards',
    description:
      'Schedule a new pocket allowance per period from a date onwards. Pass id to edit an existing change. The allowance before any change is pocketPerPeriod in update_settings.',
    input: {
      id: text.optional(),
      effectiveDate: isoDate,
      amount: positiveAmount,
    },
    edit: ({ id, ...change }) => {
      const newId = crypto.randomUUID();
      return (state, { find }) => {
        const changes = state.settings.pocketPerPeriodChanges;
        const current = id
          ? expectKind(find(id), 'pocket_allowance_change')
          : changes.find(
              ({ effectiveDate }) => effectiveDate === change.effectiveDate,
            );
        return withSettings(state, {
          pocketPerPeriodChanges: replaceRecord(changes, {
            id: current?.id ?? newId,
            ...change,
          }),
        });
      };
    },
  }),
  defineBranchEdit({
    name: 'update_settings',
    title: 'Update general settings',
    description:
      'Change the starting balance, the date the tracker starts, or how pocket periods work. These recalculate everything, so never use them to make a balance match the bank.',
    input: {
      startingBalance: z.number().finite().optional(),
      startDate: isoDate
        .optional()
        .describe('Also moves pocketStartDate unless you pass that too.'),
      pocketPerPeriod: amount
        .optional()
        .describe('Base allowance before any scheduled change.'),
      pocketFrequency: z
        .enum(['weekly', 'biweekly', 'monthly', 'custom'])
        .optional(),
      pocketIntervalDays: z.number().int().positive().optional(),
      pocketStartDate: isoDate
        .optional()
        .describe('First period, for a custom frequency.'),
      pocketMatchesIncomeSourceId: text
        .nullable()
        .optional()
        .describe(
          "Follow this income source's paydays. null uses pocketFrequency.",
        ),
    },
    edit:
      (args) =>
      (state, { find }) => {
        const { settings } = state;
        const source = args.pocketMatchesIncomeSourceId
          ? expectKind(find(args.pocketMatchesIncomeSourceId), 'income_source')
          : undefined;
        if (source?.hidden) {
          refuse(`"${source.name}" is hidden, so pocket can't follow it.`);
        }
        const pocketFrequency =
          args.pocketFrequency ?? settings.pocketFrequency;
        const pocketInterval =
          args.pocketIntervalDays ?? settings.pocketInterval;
        if (pocketFrequency === 'custom' && !pocketInterval) {
          refuse('A custom pocket frequency needs pocketIntervalDays.');
        }
        return withSettings(state, {
          startingBalance: args.startingBalance ?? settings.startingBalance,
          startDate: args.startDate ?? settings.startDate,
          pocketPerPeriod: args.pocketPerPeriod ?? settings.pocketPerPeriod,
          pocketFrequency,
          pocketInterval,
          pocketFirstPayday:
            args.pocketStartDate ??
            args.startDate ??
            settings.pocketFirstPayday,
          pocketIncomeSourceId:
            args.pocketMatchesIncomeSourceId === undefined
              ? settings.pocketIncomeSourceId
              : source?.id,
        });
      },
  }),
  defineBranchEdit({
    name: 'set_hidden',
    title: 'Hide or show records',
    description:
      'Hide records from every calculation without deleting them, or show them again. Works on goals, bills, income sources, pay changes, and one-time income. Hiding changes balances, so it is not a way to mark something paid or unpaid.',
    input: { ids: z.array(text).min(1), hidden: z.boolean() },
    edit:
      ({ ids, hidden }) =>
      (state, { find }) =>
        ids.reduce((current, id) => {
          const found = find(id);
          const { settings } = current;
          const hide = <T extends { id: string; hidden?: boolean }>(
            list: T[],
          ): T[] =>
            list.map((item) =>
              item.id === found.record.id ? { ...item, hidden } : item,
            );
          switch (found.kind) {
            case 'goal':
              return withSettings(current, { goals: hide(settings.goals) });
            case 'bill':
              return withSettings(current, {
                recurringExpenses: hide(settings.recurringExpenses),
              });
            case 'income_source':
              return withSettings(current, {
                incomeSources: hide(settings.incomeSources),
              });
            case 'income_rate_change':
              return withSettings(current, {
                incomeSources: settings.incomeSources.map((source) => ({
                  ...source,
                  rateChanges: hide(source.rateChanges),
                })),
              });
            case 'one_time_income':
              return withSettings(current, {
                oneTimeIncome: hide(settings.oneTimeIncome),
              });
            default:
              return refuse(
                `"${found.label}" is a ${found.kind}, which can't be hidden.`,
              );
          }
        }, state),
  }),
  defineBranchEdit({
    name: 'delete_records',
    title: 'Delete records',
    description:
      'Permanently delete records the user asked to remove: purchases, goals, whole bills, income sources, pay changes, one-time income, or pocket allowance changes. To cancel one bill payment use set_bill_payments with skip, and to stop a bill set its endMonth.',
    destructive: true,
    input: { ids: z.array(text).min(1) },
    edit:
      ({ ids }) =>
      (state, { find }) => {
        const deleted = new Set(ids.map((id) => find(id).record.id));
        const keep = <T extends { id: string }>(list: T[]) =>
          list.filter(({ id }) => !deleted.has(id));
        const { settings } = state;
        const incomeSources = keep(settings.incomeSources);
        if (settings.incomeSources.length > 0 && incomeSources.length === 0) {
          refuse('The tracker needs at least one income source.');
        }
        return {
          ...withSettings(state, {
            goals: keep(settings.goals),
            recurringExpenses: keep(settings.recurringExpenses),
            incomeSources: incomeSources.map((source) => ({
              ...source,
              rateChanges: keep(source.rateChanges),
            })),
            oneTimeIncome: keep(settings.oneTimeIncome),
            pocketPerPeriodChanges: keep(settings.pocketPerPeriodChanges),
          }),
          expenses: keep(state.expenses),
        };
      },
  }),
  defineBranchEdit({
    name: 'import_tracker',
    title: 'Replace a branch with a JSON copy',
    description:
      'Replace everything in the branches with a JSON copy from export_tracker or the website. Only for restoring a copy the user asked for. Preview it first.',
    destructive: true,
    input: {
      copy: z
        .object({
          expenses: z.array(
            z
              .object({ id: text, date: isoDate, label: z.string(), amount })
              .passthrough(),
          ),
          settings: z.object({ goals: z.array(z.unknown()) }).passthrough(),
          spentPerPeriod: z.array(z.number()).default([]),
        })
        .passthrough(),
    },
    edit:
      ({ copy }) =>
      () => ({
        expenses: copy.expenses,
        spentPerPeriod: copy.spentPerPeriod,
        settings: migrateSettings(copy.settings),
      }),
  }),
];
