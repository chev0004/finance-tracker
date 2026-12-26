import { addDays, format, parseISO } from 'date-fns';
import { z } from 'zod';
import { analyzeBudget } from '@/lib/budget-timeline';
import { buildBudgetXlsx } from '@/lib/exportBudget';
import {
  asOfDateInput,
  defineTool,
  isoDate,
  text,
  yearMonth,
} from '@/lib/mcp/tool';
import {
  findBranches,
  getYearEnd,
  loadWorkspace,
  roundAmounts,
} from '@/lib/tracker-operations';
import {
  getBillPayments,
  getPaychecks,
  listRecords,
  RECORD_KINDS,
  type TrackerRecord,
} from '@/lib/tracker-records';
import { getLocalDateString } from '@/lib/utils';
import type { BudgetBranch } from '@/types';

const shiftDate = (date: string, days: number) =>
  format(addDays(parseISO(date), days), 'yyyy-MM-dd');

function getOccurrences(
  branch: BudgetBranch,
  item: TrackerRecord,
  from: string,
  to: string,
) {
  const { settings } = branch.state;
  if (item.kind === 'bill') {
    return {
      payments: getBillPayments(settings, item.record).filter(
        ({ scheduledDate, date }) =>
          (scheduledDate >= from && scheduledDate <= to) ||
          (date >= from && date <= to),
      ),
    };
  }
  if (item.kind === 'income_source') {
    return {
      paychecks: getPaychecks(settings, item.record).filter(
        ({ payday }) => payday >= from && payday <= to,
      ),
    };
  }
  return {};
}

function describeRecord(item: TrackerRecord) {
  if (item.kind === 'bill') {
    const { occurrenceOverrides, ...bill } = item.record;
    return { ...bill, editedPayments: occurrenceOverrides?.length ?? 0 };
  }
  return item.record;
}

export const readTools = [
  defineTool({
    name: 'get_overview',
    title: 'Tracker overview',
    description:
      'Start here. Returns the revision needed for edits, every branch, the exact balances the dashboard shows, monthly figures, year-end projection, general settings, and warnings. Never work out balances yourself.',
    scope: 'tracker:read',
    input: {
      branches: z
        .array(text)
        .optional()
        .describe('Branch names or ids. Defaults to every branch.'),
      asOfDate: asOfDateInput,
    },
    run: async ({ branches, asOfDate = getLocalDateString() }, userId) => {
      const { revision, workspace } = await loadWorkspace(userId);
      const selected = branches
        ? findBranches(workspace, branches)
        : workspace.branches;
      return {
        revision,
        asOfDate,
        branches: selected.map((branch) => {
          const { settings } = branch.state;
          const analysis = analyzeBudget(branch.state, asOfDate);
          const records = listRecords(branch.state);
          return {
            id: branch.id,
            name: branch.name,
            openOnWebsite: branch.id === workspace.activeBranchId,
            balances: {
              savings: analysis.currentSavings,
              pocket: analysis.currentPocketBalance,
              combined: analysis.currentCombinedBalance,
            },
            yearEnd: getYearEnd(analysis, asOfDate.slice(0, 4)),
            monthly: roundAmounts({
              income: analysis.monthlyIncome,
              incomeAfterPocket: analysis.monthlySavings,
              averageNetSavings: analysis.monthlyNetSavings,
            }),
            settings: {
              startingBalance: settings.startingBalance,
              startDate: settings.startDate,
              pocketPerPeriod: settings.pocketPerPeriod,
              pocketPerPeriodNow: analysis.effectivePocketPerPeriod,
              pocketFrequency: settings.pocketFrequency,
              pocketIntervalDays: settings.pocketInterval,
              pocketStartDate: settings.pocketFirstPayday,
              pocketMatchesIncomeSourceId: settings.pocketIncomeSourceId,
            },
            recordCounts: Object.fromEntries(
              RECORD_KINDS.map((kind) => [
                kind,
                records.filter((item) => item.kind === kind).length,
              ]),
            ),
            warnings: analysis.validation.errors.map(({ message }) => message),
          };
        }),
      };
    },
  }),
  defineTool({
    name: 'find_records',
    title: 'Find records',
    description:
      'Find purchases, goals, bills, income sources, pay changes, one-time income, and pocket allowance changes, with their ids. Bills include each payment and income sources include each paycheck in the date window. Always search before editing or adding, because the record often exists already. A record that is identical in several branches is listed once with all their names. Hidden records are included and marked hidden.',
    scope: 'tracker:read',
    input: {
      branches: z
        .array(text)
        .optional()
        .describe('Branch names or ids. Defaults to every branch.'),
      search: text
        .optional()
        .describe('Part of the name, such as "discord" or "apple".'),
      kinds: z.array(z.enum(RECORD_KINDS)).optional(),
      from: isoDate.optional(),
      to: isoDate.optional(),
      asOfDate: asOfDateInput,
      limit: z.number().int().min(1).max(200).default(50),
    },
    run: async (
      { branches, search, kinds, from, to, limit, ...args },
      userId,
    ) => {
      const { revision, workspace } = await loadWorkspace(userId);
      const asOfDate = args.asOfDate ?? getLocalDateString();
      const windowStart = from ?? shiftDate(to ?? asOfDate, -35);
      const windowEnd = to ?? shiftDate(from ?? asOfDate, 35);
      const wanted = search?.toLowerCase();
      const isInWindow = (item: TrackerRecord) => {
        if (item.kind === 'bill' || item.kind === 'income_source') return true;
        const end = item.kind === 'goal' ? item.record.endDate : item.date;
        return (!from || end >= from) && (!to || item.date <= to);
      };
      const isNameMatch = (item: TrackerRecord) =>
        !wanted ||
        item.label.toLowerCase().includes(wanted) ||
        (item.kind === 'goal' &&
          item.record.lineItems.some(({ label }) =>
            label.toLowerCase().includes(wanted),
          ));

      const found = new Map<
        string,
        { date: string; branches: string[]; result: object }
      >();
      const selected = branches
        ? findBranches(workspace, branches)
        : workspace.branches;
      for (const branch of selected) {
        for (const item of listRecords(branch.state)) {
          if (kinds && !kinds.includes(item.kind)) continue;
          if (!isNameMatch(item) || !isInWindow(item)) continue;
          const result = {
            kind: item.kind,
            ...(item.kind === 'income_rate_change' && {
              incomeSource: item.label,
            }),
            ...describeRecord(item),
            ...getOccurrences(branch, item, windowStart, windowEnd),
          };
          const key = JSON.stringify(result);
          const existing = found.get(key);
          if (existing) existing.branches.push(branch.name);
          else
            found.set(key, {
              date: item.date,
              branches: [branch.name],
              result,
            });
        }
      }
      const records = [...found.values()].sort((a, b) =>
        b.date.localeCompare(a.date),
      );
      return {
        revision,
        paymentWindow: { from: windowStart, to: windowEnd },
        total: records.length,
        records: records.slice(0, limit).map(({ branches: names, result }) => ({
          branches: names,
          ...result,
        })),
      };
    },
  }),
  defineTool({
    name: 'get_projection',
    title: 'Projection for a date range',
    description:
      'The savings and pocket charts as data for one branch: each dated balance with what caused it, each pocket period with its spending, whether each goal is affordable, and warnings. Defaults to the next 60 days.',
    scope: 'tracker:read',
    input: {
      branch: text,
      from: isoDate.optional(),
      to: isoDate.optional(),
      asOfDate: asOfDateInput,
    },
    run: async ({ branch: name, from, to, ...args }, userId) => {
      const { revision, workspace } = await loadWorkspace(userId);
      const [branch] = findBranches(workspace, [name]);
      const asOfDate = args.asOfDate ?? getLocalDateString();
      const start = from ?? asOfDate;
      const end = to ?? shiftDate(start, 60);
      const analysis = analyzeBudget(branch.state, asOfDate);
      const { goals } = branch.state.settings;
      return {
        revision,
        branch: branch.name,
        from: start,
        to: end,
        savings: analysis.savingsTimeline
          .filter(({ rawDate }) => rawDate >= start && rawDate <= end)
          .map(({ rawDate, balance, events }) => ({
            date: rawDate,
            ...roundAmounts({ balance }),
            events: events.map(({ label, delta }) => ({
              label,
              ...roundAmounts({ amount: delta }),
            })),
          })),
        pocket: analysis.pocketTimeline
          .filter(
            ({ weekStart, weekEnd }) => weekEnd >= start && weekStart <= end,
          )
          .map((period) => ({
            start: period.weekStart,
            end: period.weekEnd,
            ...roundAmounts({
              scheduledAllowance: period.scheduledPocket,
              allowance: period.pocketAllocated,
              spent: period.spent,
              paidFromSavings: period.overage,
              left: period.balance,
            }),
            items: period.expenseItems,
          })),
        goals: analysis.goalStats.map(
          ({ goalId, totalCost, preBalance, postBalance, ...status }) => ({
            goalId,
            name: goals.find(({ id }) => id === goalId)?.name,
            ...roundAmounts({
              totalCost,
              savingsBefore: preBalance,
              savingsAfter: postBalance,
            }),
            ...status,
          }),
        ),
        warnings: analysis.validation.errors.map(({ message }) => message),
      };
    },
  }),
  defineTool({
    name: 'export_tracker',
    title: 'Export a branch',
    description:
      "Export one branch as the website's JSON copy or XLSX spreadsheet. The result is large, so use find_records or get_projection to answer questions.",
    scope: 'tracker:read',
    input: {
      branch: text,
      format: z.enum(['json', 'xlsx']),
      years: z
        .array(z.number().int())
        .optional()
        .describe('XLSX only. Limits the export to these years.'),
      fromMonth: yearMonth.optional().describe('XLSX only.'),
      toMonth: yearMonth.optional().describe('XLSX only.'),
      asOfDate: asOfDateInput,
    },
    run: async (
      { branch: name, format: type, years, fromMonth, toMonth, ...args },
      userId,
    ) => {
      const { workspace } = await loadWorkspace(userId);
      const [branch] = findBranches(workspace, [name]);
      if (type === 'json') return branch.state;
      const today = args.asOfDate ?? getLocalDateString();
      const analysis = analyzeBudget(branch.state, today);
      const yearEnd = getYearEnd(analysis, today.slice(0, 4));
      const dateRanges = [
        ...(years ?? []).map((year) => ({
          startDate: `${year}-01-01`,
          endDate: `${year}-12-31`,
        })),
        ...(fromMonth || toMonth
          ? [
              {
                startDate: `${fromMonth ?? '0000-01'}-01`,
                endDate: `${toMonth ?? '9999-12'}-31`,
              },
            ]
          : []),
      ];
      const file = await buildBudgetXlsx(
        {
          ...branch.state,
          ...analysis,
          today,
          combinedBalance: analysis.currentCombinedBalance,
          eoyBalance: yearEnd.savings,
          eoyCombined: yearEnd.combined,
          validationErrors: analysis.validation.errors,
        },
        { dateRanges },
      );
      return {
        file: Buffer.from(file).toString('base64'),
        fileName: `budget-${today}.xlsx`,
      };
    },
  }),
];
