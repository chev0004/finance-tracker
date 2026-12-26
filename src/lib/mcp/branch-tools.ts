import { startStateFrom } from '@/lib/budget-edits';
import { makeBranch } from '@/lib/budget-state';
import { getSavingsTimeline } from '@/lib/budget-timeline';
import {
  defineTool,
  editInput,
  getEditOptions,
  isoDate,
  refuse,
  text,
} from '@/lib/mcp/tool';
import {
  type EditOptions,
  editWorkspace,
  findBranches,
} from '@/lib/tracker-operations';
import type { BudgetWorkspace } from '@/types';

async function editBranchList(
  userId: string,
  options: EditOptions,
  edit: (workspace: BudgetWorkspace) => BudgetWorkspace,
) {
  const { workspace, ...result } = await editWorkspace(userId, options, edit);
  return {
    ...result,
    branches: workspace.branches.map(({ id, name }) => ({
      id,
      name,
      openOnWebsite: id === workspace.activeBranchId,
    })),
  };
}

function refuseUsedName({ branches }: BudgetWorkspace, name: string) {
  if (
    branches.some((branch) => branch.name.toLowerCase() === name.toLowerCase())
  ) {
    refuse(`A branch named "${name}" already exists.`);
  }
}

export const branchTools = [
  defineTool({
    name: 'create_branch',
    title: 'Create a branch',
    description:
      'Copy a branch to try out a different plan. Records keep the same ids, so later edits can cover both. The website stays on its current branch; use switch_branch to open the new one.',
    scope: 'tracker:write',
    input: {
      name: text,
      copyFrom: text.describe('Name or id of the branch to copy.'),
      startFrom: isoDate
        .optional()
        .describe(
          'Start the copy fresh from this date with the savings projected for it, dropping earlier pocket purchases. Leave out for a full copy.',
        ),
      ...editInput,
    },
    run: ({ name, copyFrom, startFrom, ...options }, userId) =>
      editBranchList(userId, getEditOptions(options), (workspace) => {
        refuseUsedName(workspace, name);
        const [{ state }] = findBranches(workspace, [copyFrom]);
        if (!startFrom) {
          return {
            ...workspace,
            branches: [...workspace.branches, makeBranch(name, state)],
          };
        }
        const point = getSavingsTimeline(state).findLast(
          ({ rawDate }) => rawDate <= startFrom,
        );
        if (!point) refuse(`"${copyFrom}" starts after ${startFrom}.`);
        return {
          ...workspace,
          branches: [
            ...workspace.branches,
            makeBranch(name, startStateFrom(state, startFrom, point.balance)),
          ],
        };
      }),
  }),
  defineTool({
    name: 'rename_branch',
    title: 'Rename a branch',
    description: 'Change the name of a branch.',
    scope: 'tracker:write',
    input: { branch: text, name: text, ...editInput },
    run: ({ branch: current, name, ...options }, userId) =>
      editBranchList(userId, getEditOptions(options), (workspace) => {
        const [{ id }] = findBranches(workspace, [current]);
        refuseUsedName(
          {
            ...workspace,
            branches: workspace.branches.filter((branch) => branch.id !== id),
          },
          name,
        );
        return {
          ...workspace,
          branches: workspace.branches.map((branch) =>
            branch.id === id
              ? { ...branch, name, updatedAt: new Date().toISOString() }
              : branch,
          ),
        };
      }),
  }),
  defineTool({
    name: 'delete_branch',
    title: 'Delete a branch',
    description:
      'Permanently delete a branch and everything in it. The last branch cannot be deleted.',
    scope: 'tracker:write',
    destructive: true,
    input: { branch: text, ...editInput },
    run: ({ branch: name, ...options }, userId) =>
      editBranchList(userId, getEditOptions(options), (workspace) => {
        const [{ id }] = findBranches(workspace, [name]);
        const branches = workspace.branches.filter(
          (branch) => branch.id !== id,
        );
        if (branches.length === 0) refuse("The last branch can't be deleted.");
        return {
          branches,
          activeBranchId:
            id === workspace.activeBranchId
              ? branches[0].id
              : workspace.activeBranchId,
        };
      }),
  }),
  defineTool({
    name: 'switch_branch',
    title: 'Switch the branch open on the website',
    description:
      'Choose which branch the website shows. Edits here never depend on it, because they name their branches.',
    scope: 'tracker:write',
    input: { branch: text, ...editInput },
    run: ({ branch: name, ...options }, userId) =>
      editBranchList(userId, getEditOptions(options), (workspace) => ({
        ...workspace,
        activeBranchId: findBranches(workspace, [name])[0].id,
      })),
  }),
];
