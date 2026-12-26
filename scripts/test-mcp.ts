import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DEFAULT_SETTINGS } from '@/lib/budget-state';
import { mirrorToolSecuritySchemes } from '@/lib/mcp/server';
import { createTestTracker } from './tracker-fixture';

const TOOL_FOR_WEBSITE_ACTION: Record<string, string> = {
  addExpense: 'add_purchases',
  removeExpense: 'delete_records',
  updateExpense: 'edit_pocket_purchase',
  moveExpenseToGoal: 'move_purchases',
  updateSettings: 'update_settings',
  addGoal: 'save_goal',
  updateGoal: 'save_goal',
  removeGoal: 'delete_records',
  moveGoalToExpense: 'move_purchases',
  toggleGoalHidden: 'set_hidden',
  addRecurringExpense: 'save_bill',
  updateRecurringExpense: 'save_bill',
  removeRecurringExpense: 'delete_records',
  toggleRecurringExpenseHidden: 'set_hidden',
  addRecurringExpenseSkip: 'set_bill_payments',
  removeRecurringExpenseSkip: 'set_bill_payments',
  getPaydayEditRows: 'find_records',
  applyPaydayIncomeAmounts: 'set_paychecks',
  applyPocketAmountForPayday: 'set_pocket_for_period',
  resetPocketAmountForPayday: 'set_pocket_for_period',
  addIncomeSource: 'save_income_source',
  updateIncomeSource: 'save_income_source',
  removeIncomeSource: 'delete_records',
  toggleIncomeSourceHidden: 'set_hidden',
  switchBranch: 'switch_branch',
  createBranch: 'create_branch',
  branchFromSavingsPoint: 'create_branch',
  renameBranch: 'rename_branch',
  deleteBranch: 'delete_branch',
  importState: 'import_tracker',
  addOneTimeIncome: 'save_one_time_income',
  updateOneTimeIncome: 'save_one_time_income',
  removeOneTimeIncome: 'delete_records',
  toggleOneTimeIncomeHidden: 'set_hidden',
};

const TOOL_FOR_SETTING: Record<keyof typeof DEFAULT_SETTINGS, string> = {
  startingBalance: 'update_settings',
  startDate: 'update_settings',
  pocketPerPeriod: 'update_settings',
  pocketFrequency: 'update_settings',
  pocketFirstPayday: 'update_settings',
  pocketInterval: 'update_settings',
  pocketIncomeSourceId: 'update_settings',
  pocketPerPeriodChanges: 'set_pocket_from_date',
  pocketAmountOverrides: 'set_pocket_for_period',
  goals: 'save_goal',
  recurringExpenses: 'save_bill',
  recurringExpenseSkips: 'set_bill_payments',
  incomeSources: 'save_income_source',
  oneTimeIncome: 'save_one_time_income',
  paydayIncomeOverrides: 'set_paychecks',
};

const { client, connect } = await createTestTracker();
const { tools } = await client.listTools();
const names = new Set(tools.map(({ name }) => name));

const hook = await readFile('src/hooks/useBudget.ts', 'utf8');
const returned = hook.slice(hook.lastIndexOf('  return {'));
const websiteActions = [...returned.matchAll(/^ {4}(\w+),$/gm)]
  .map(([, name]) => name)
  .filter((name) => new RegExp(`const ${name} = useCallback`).test(hook))
  .filter((name) => name !== 'resolveSyncProblem');
assert.ok(websiteActions.length > 30);
for (const action of websiteActions) {
  assert.ok(
    names.has(TOOL_FOR_WEBSITE_ACTION[action]),
    `The website action ${action} has no MCP tool`,
  );
}
for (const setting of Object.keys(DEFAULT_SETTINGS)) {
  assert.ok(
    names.has(TOOL_FOR_SETTING[setting as keyof typeof DEFAULT_SETTINGS]),
    `The setting ${setting} has no MCP tool`,
  );
}

for (const { name, inputSchema, annotations } of tools) {
  assert.ok(!('userId' in (inputSchema.properties ?? {})));
  assert.equal(inputSchema.additionalProperties, false);
  if (!annotations?.readOnlyHint) {
    assert.ok(
      inputSchema.required?.includes('revision'),
      `${name} can save without a revision`,
    );
  }
}
assert.match(client.getInstructions() ?? '', /get_overview/);

const payload = { result: { tools: tools.map((tool) => ({ ...tool })) } };
mirrorToolSecuritySchemes(payload);
assert.deepEqual(
  (
    payload.result.tools.find(({ name }) => name === 'add_purchases') as {
      securitySchemes?: unknown;
    }
  )?.securitySchemes,
  [{ type: 'oauth2', scopes: ['tracker:write'] }],
);

const readOnly = await connect(['tracker:read']);
const overview = await readOnly.callTool({
  name: 'get_overview',
  arguments: {},
});
assert.ok(!overview.isError);
const refused = await readOnly.callTool({
  name: 'delete_branch',
  arguments: { branch: 'Main', revision: 1000 },
});
assert.equal(refused.isError, true);
