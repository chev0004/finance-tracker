import { clearMissingIncomeLinks } from '@/lib/budget-edits';
import { parseStoredWorkspace } from '@/lib/budget-state';
import { analyzeBudget } from '@/lib/budget-timeline';
import { readTracker, writeTracker } from '@/lib/tracker-data';
import {
  findRecord,
  getChanges,
  getProjectionChanges,
  TrackerDataError,
  type TrackerRecord,
} from '@/lib/tracker-records';
import type { BudgetBranch, BudgetState, BudgetWorkspace } from '@/types';

export async function loadWorkspace(userId: string) {
  const stored = await readTracker(userId);
  if (!stored) throw new TrackerDataError('No cloud tracker data found.');
  const { branches, activeBranchId } = parseStoredWorkspace(stored.data);
  return {
    revision: stored.revision,
    workspace: { branches, activeBranchId } satisfies BudgetWorkspace,
  };
}

export function findBranches(
  { branches }: BudgetWorkspace,
  names: string[],
): BudgetBranch[] {
  return names.map((name) => {
    const wanted = name.trim().toLowerCase();
    const matches = branches.filter(
      (branch) => branch.id === name || branch.name.toLowerCase() === wanted,
    );
    if (matches.length === 1) return matches[0];
    throw new TrackerDataError(
      `${matches.length} branches match "${name}". Branches: ${branches
        .map((branch) => `"${branch.name}" (${branch.id})`)
        .join(', ')}.`,
    );
  });
}

export function getYearEnd(
  analysis: ReturnType<typeof analyzeBudget>,
  year: string,
) {
  const yearEnd = `${year}-12-31`;
  const savings =
    analysis.savingsTimeline.findLast((point) => point.rawDate <= yearEnd)
      ?.balance ?? 0;
  const pocket =
    analysis.pocketTimeline.findLast((point) => point.rawDate <= yearEnd)
      ?.balance ?? 0;
  return roundAmounts({ savings, pocket, combined: savings + pocket });
}

export function roundAmounts<T extends Record<string, number>>(amounts: T): T {
  return Object.fromEntries(
    Object.entries(amounts).map(([key, value]) => [
      key,
      Math.round(value * 100) / 100,
    ]),
  ) as T;
}

export type EditOptions = {
  revision: number;
  preview: boolean;
  asOfDate: string;
};

export async function editWorkspace(
  userId: string,
  { revision, preview }: EditOptions,
  edit: (workspace: BudgetWorkspace) => BudgetWorkspace,
) {
  const current = await loadWorkspace(userId);
  const conflict = () =>
    new TrackerDataError(
      'The tracker changed since the revision you passed, so nothing was saved. An earlier call of yours may have saved it. Read the tracker again, check whether the change is already there, then retry with the new revision if it is still needed.',
    );
  if (current.revision !== revision) throw conflict();
  const updated = edit(current.workspace);
  if (preview) return { saved: false, revision, workspace: updated };
  const savedRevision = await writeTracker(userId, revision, updated);
  if (savedRevision === null) throw conflict();
  return { saved: true, revision: savedRevision, workspace: updated };
}

export type BranchEdit = (
  state: BudgetState,
  context: { find: (id: string) => TrackerRecord; asOfDate: string },
) => BudgetState;

export async function editBranches(
  userId: string,
  options: EditOptions & { branches: string[] },
  edit: BranchEdit,
) {
  const { asOfDate } = options;
  let reports: unknown[] = [];
  const { saved, revision } = await editWorkspace(
    userId,
    options,
    (workspace) => {
      const targets = findBranches(workspace, options.branches);
      const edited = new Map(
        targets.map((branch) => {
          const updated = edit(branch.state, {
            find: (id) => findRecord(workspace.branches, branch, id),
            asOfDate,
          });
          const state = {
            ...updated,
            settings: clearMissingIncomeLinks(updated.settings),
          };
          return [branch.id, state] as const;
        }),
      );
      reports = targets.map((branch) => {
        const state = edited.get(branch.id) as BudgetState;
        const before = analyzeBudget(branch.state, asOfDate);
        const after = analyzeBudget(state, asOfDate);
        const year = asOfDate.slice(0, 4);
        return {
          branch: branch.name,
          changes: getChanges(branch.state, state),
          projection: getProjectionChanges(branch.state, state),
          balanceNow: {
            before: before.currentCombinedBalance,
            after: after.currentCombinedBalance,
          },
          balanceAtYearEnd: {
            before: getYearEnd(before, year).combined,
            after: getYearEnd(after, year).combined,
          },
          warnings: after.validation.errors.map(({ message }) => message),
        };
      });
      const updatedAt = new Date().toISOString();
      return {
        ...workspace,
        branches: workspace.branches.map((branch) => {
          const state = edited.get(branch.id);
          return state ? { ...branch, state, updatedAt } : branch;
        }),
      };
    },
  );
  return { saved, revision, branches: reports };
}
