import assert from 'node:assert/strict';
import { createTestTracker } from './tracker-fixture';

const { workspace, call, read, edit, refusal, readRow, state } =
  await createTestTracker();

const start = await read('get_overview');
assert.equal(start.revision, 1000);
assert.deepEqual(
  start.branches.map(({ name }: { name: string }) => name),
  ['Main', 'No Phone'],
);

const preview = await edit('add_purchases', {
  preview: true,
  purchases: [
    { date: '2026-06-14', label: 'Bread', amount: 4, paidFrom: 'pocket' },
  ],
});
assert.equal(preview.saved, false);
assert.equal(preview.branches[0].changes[0].change, 'added');
assert.deepEqual((await readRow()).workspace, workspace);

const added = await edit('add_purchases', {
  purchases: [
    { date: '2026-06-14', label: 'Bread', amount: 4, paidFrom: 'pocket' },
    {
      date: '2026-06-14',
      label: 'Desk',
      amount: 110,
      paidFrom: 'savings',
      items: [
        { label: 'Desk', amount: 100 },
        { label: 'Tax', amount: 10 },
      ],
    },
  ],
});
assert.equal(added.saved, true);
assert.deepEqual(added.branches[0].balanceNow, {
  before: start.branches[0].balances.combined,
  after: start.branches[0].balances.combined - 114,
});
const bread = (await state()).expenses.find(({ label }) => label === 'Bread');
const desk = (await state()).settings.goals.find(({ name }) => name === 'Desk');
assert.ok(bread && desk);
assert.equal(desk.lineItems.length, 2);
assert.ok((await state(1)).expenses.some(({ id }) => id === bread.id));
assert.deepEqual((await readRow('user-b')).workspace, workspace);

const stale = await call('add_purchases', {
  branches: ['Main'],
  revision: 1000,
  purchases: [
    { date: '2026-06-14', label: 'Eggs', amount: 6, paidFrom: 'pocket' },
  ],
});
assert.equal(stale.isError, true);
assert.match(stale.content.text ?? '', /changed since/);

assert.match(
  await refusal('edit_pocket_purchase', {
    branches: ['Main', 'Missing'],
    id: 'rice',
    amount: 1,
  }),
  /0 branches match "Missing"/,
);
assert.match(
  await refusal('add_purchases', {
    purchases: [
      { date: '2026-06-14', label: 'Bread', amount: 4, paidFrom: 'pocket' },
    ],
  }),
  /already recorded/,
);
assert.match(
  await refusal('add_purchases', {
    purchases: [
      { date: '2026-06-16', label: 'DISCORD', amount: 11, paidFrom: 'pocket' },
    ],
  }),
  /looks like the bill "Discord Nitro".*set_bill_payments/,
);
assert.match(
  await refusal('add_purchases', {
    purchases: [
      {
        date: '2026-06-14',
        label: 'Chair',
        amount: 90,
        paidFrom: 'savings',
        items: [{ label: 'Chair', amount: 80 }],
      },
    ],
  }),
  /add up to \$80\.00/,
);

await edit('edit_pocket_purchase', { id: 'rice', amount: 22.5 });
assert.equal((await state()).expenses[0].amount, 22.5);
assert.match(
  await refusal('edit_pocket_purchase', { id: 'rent', amount: 1 }),
  /is a bill/,
);

await edit('move_purchases', { ids: ['rice'], to: 'savings' });
assert.ok((await state()).settings.goals.some(({ id }) => id === 'rice'));
await edit('move_purchases', { ids: ['rice'], to: 'pocket' });
assert.deepEqual(
  (await state()).expenses.find(({ id }) => id === 'rice'),
  { id: 'rice', date: '2026-06-10', label: 'Rice', amount: 22.5 },
);

const getOverrides = async (id: string) =>
  (await state()).settings.recurringExpenses.find((bill) => bill.id === id)
    ?.occurrenceOverrides;
const setPayment = (payment: object) =>
  edit('set_bill_payments', { payments: [payment] });
const june = { billId: 'discord', scheduledDate: '2026-06-15' };
await setPayment({ ...june, action: 'skip', note: 'Not charged yet' });
assert.equal(
  (await getOverrides('discord'))?.find(
    ({ scheduledDate }) => scheduledDate === '2026-06-15',
  )?.amount,
  0,
);
await setPayment({ ...june, action: 'set', amount: 11, date: '2026-06-13' });
assert.deepEqual(
  (await getOverrides('discord'))?.find(
    ({ scheduledDate }) => scheduledDate === '2026-06-15',
  ),
  {
    scheduledDate: '2026-06-15',
    date: '2026-06-13',
    amount: 11,
    note: 'Not charged yet',
  },
);
await setPayment({ ...june, action: 'restore_amount' });
assert.deepEqual(
  (await getOverrides('discord'))?.find(
    ({ scheduledDate }) => scheduledDate === '2026-06-15',
  ),
  { scheduledDate: '2026-06-15', date: '2026-06-13' },
);
await setPayment({ ...june, action: 'reset' });
assert.equal((await getOverrides('discord'))?.length, 1);
assert.match(
  await refusal('set_bill_payments', {
    payments: [{ ...june, scheduledDate: '2026-06-14', action: 'skip' }],
  }),
  /no payment scheduled 2026-06-14\. Closest: 2026-06-15/,
);
assert.match(
  await refusal('set_bill_payments', {
    payments: [
      {
        billId: 'insurance',
        scheduledDate: '2026-06-05',
        action: 'set',
        date: '2026-06-06',
      },
    ],
  }),
  /charged on each paycheck/,
);

const setPaycheck = (paycheck: object) => ({
  paychecks: [{ incomeSourceId: 'apple', ...paycheck }],
});
await edit(
  'set_paychecks',
  setPaycheck({ payday: '2026-06-05', amount: 1017.42 }),
);
assert.equal((await state()).settings.paydayIncomeOverrides[0].amount, 1017.42);
await edit(
  'set_paychecks',
  setPaycheck({ payday: '2026-06-05', amount: 'scheduled' }),
);
assert.equal((await state()).settings.paydayIncomeOverrides.length, 0);
assert.match(
  await refusal(
    'set_paychecks',
    setPaycheck({ payday: '2026-06-06', amount: 900 }),
  ),
  /no payday on 2026-06-06\. Closest: 2026-06-05/,
);
assert.match(
  await refusal(
    'set_paychecks',
    setPaycheck({ payday: '2027-04-23', amount: 0 }),
  ),
  /incomePause/,
);

const pause = await edit('save_goal', {
  id: 'japan',
  incomePause: {
    incomeSourceIds: ['apple'],
    from: '2027-04-20',
    resumesOn: '2027-05-21',
  },
});
assert.deepEqual(
  pause.branches[0].projection.noLongerHappens.first.map(
    ({ date, label }: { date: string; label: string }) => [date, label],
  ),
  [
    ['2027-04-23', 'Apple $1000'],
    ['2027-04-23', 'Insurance $40'],
    ['2027-05-07', 'Apple $1000'],
    ['2027-05-07', 'Insurance $40'],
  ],
);
assert.match(
  await refusal(
    'set_paychecks',
    setPaycheck({ payday: '2027-05-07', amount: 500 }),
  ),
  /"Japan" pauses "Apple"/,
);
const household = await read('find_records', {
  search: 'household',
  from: '2027-04-01',
  to: '2027-05-31',
});
assert.equal(household.records.length, 1);
assert.deepEqual(household.records[0].branches, ['Main', 'No Phone']);
assert.ok(
  household.records[0].paychecks.every(
    ({ pausedByGoal }: { pausedByGoal?: string }) => !pausedByGoal,
  ),
);
assert.match(
  await refusal('save_goal', {
    id: 'japan',
    incomePause: { incomeSourceIds: 'all', resumesOn: '2027-05-01' },
  }),
  /can't resume/,
);
await edit('save_goal', { id: 'japan', incomePause: null, pausePocket: true });
const japan = (await state()).settings.goals.find(({ id }) => id === 'japan');
assert.equal(japan?.pauseIncome, false);
assert.equal(japan?.pausedIncomeSourceIds, undefined);
assert.equal(japan?.pausePocket, true);
assert.equal(japan?.lineItems[0].amount, 1200);

await edit('save_one_time_income', {
  entries: [{ date: '2026-06-12', label: 'Interest', amount: 3.21 }],
});
const interest = (await state()).settings.oneTimeIncome[0];
await edit('save_one_time_income', {
  entries: [{ ...interest, amount: 3.25 }],
});
assert.deepEqual((await state()).settings.oneTimeIncome, [
  { ...interest, amount: 3.25 },
]);
assert.match(
  await refusal('save_one_time_income', {
    entries: [{ date: '2026-06-05', label: 'Apple extra', amount: 0.42 }],
  }),
  /Use set_paychecks/,
);

assert.match(
  await refusal('save_bill', { id: 'discord', amount: 12 }),
  /change_bill_from_date/,
);
assert.match(await refusal('save_bill', { label: 'Gym' }), /needs amount/);
const beforeChange = await read('get_overview');
await edit('change_bill_from_date', {
  billId: 'discord',
  fromDate: '2026-07-15',
  amount: 12,
  paidFrom: 'pocket',
});
const afterChange = await read('get_overview');
assert.deepEqual(
  afterChange.branches[0].balances,
  beforeChange.branches[0].balances,
);
const [oldDiscord, newDiscord] = (
  await state()
).settings.recurringExpenses.filter(({ label }) => label === 'Discord Nitro');
assert.equal(oldDiscord.endMonth, '2026-06');
assert.deepEqual(oldDiscord.occurrenceOverrides, []);
assert.equal(newDiscord.startDate, '2026-07-15');
assert.equal(newDiscord.amount, 12);
assert.equal(newDiscord.deductFromPocket, true);
assert.equal(newDiscord.occurrenceOverrides?.[0].amount, 5);
assert.deepEqual(
  (await state()).settings.goals.find(({ id }) => id === 'japan')
    ?.pausedExpenseIds,
  ['discord', newDiscord.id],
);
assert.match(
  await refusal('change_bill_from_date', {
    billId: newDiscord.id,
    fromDate: '2026-09-01',
    dayOfMonth: 20,
  }),
  /2026-09-15 were edited individually/,
);

await edit('save_bill', {
  label: 'Gym',
  amount: 30,
  startDate: '2026-07-31',
  endMonth: '2026-12',
  paidFrom: 'pocket',
});
const gym = (await state()).settings.recurringExpenses.find(
  ({ label }) => label === 'Gym',
);
assert.equal(gym?.dayOfMonth, 0);
await edit('save_bill', { id: gym?.id, matchIncomeSourceId: 'household' });
assert.equal(
  (await state()).settings.recurringExpenses.find(({ id }) => id === gym?.id)
    ?.deductIncomeSourceId,
  'household',
);

assert.match(
  await refusal('save_income_source', { id: 'apple', amount: 1100 }),
  /save_income_rate_change/,
);
await edit('save_income_rate_change', {
  incomeSourceId: 'apple',
  effectiveDate: '2026-07-03',
  hourlyRate: 25,
});
const [raise] = (await state()).settings.incomeSources[0].rateChanges;
assert.equal(raise.hourlyRate, 25);
await edit('set_hidden', { ids: [raise.id, 'japan', 'rent'], hidden: true });
const hidden = (await state()).settings;
assert.equal(hidden.incomeSources[0].rateChanges[0].hidden, true);
assert.equal(hidden.goals.find(({ id }) => id === 'japan')?.hidden, true);
await edit('set_hidden', { ids: [raise.id, 'japan', 'rent'], hidden: false });
await edit('save_income_source', {
  name: 'Tutoring',
  amount: 50,
  payFrequency: 'custom',
  payIntervalDays: 10,
  firstPayday: '2026-07-01',
  lastPayday: '2026-12-31',
});
const tutoring = (await state()).settings.incomeSources[2];
assert.equal(tutoring.payInterval, 10);
await edit('save_income_source', { id: tutoring.id, ignoreLastPayday: true });
assert.equal((await state()).settings.incomeSources[2].endsOnIgnored, true);

await edit('set_pocket_for_period', {
  periods: [{ date: '2026-06-10', amount: 60 }],
});
assert.deepEqual(
  (await state()).settings.pocketAmountOverrides.map(({ date, amount }) => ({
    date,
    amount,
  })),
  [{ date: '2026-06-05', amount: 60 }],
);
await edit('set_pocket_for_period', {
  periods: [{ date: '2026-06-10', amount: 'scheduled' }],
});
assert.equal((await state()).settings.pocketAmountOverrides.length, 0);
await edit('set_pocket_from_date', {
  effectiveDate: '2026-08-01',
  amount: 120,
});
await edit('set_pocket_from_date', {
  effectiveDate: '2026-08-01',
  amount: 130,
});
const [allowance] = (await state()).settings.pocketPerPeriodChanges;
assert.equal(allowance.amount, 130);

await edit('update_settings', {
  startingBalance: 5100,
  pocketPerPeriod: 90,
  pocketMatchesIncomeSourceId: null,
  pocketFrequency: 'weekly',
  pocketStartDate: '2026-01-03',
});
const updated = (await state()).settings;
assert.equal(updated.startingBalance, 5100);
assert.equal(updated.pocketPerPeriod, 90);
assert.equal(updated.pocketIncomeSourceId, undefined);
assert.equal(updated.pocketFrequency, 'weekly');
assert.equal(updated.pocketFirstPayday, '2026-01-03');
await edit('update_settings', { pocketMatchesIncomeSourceId: 'household' });
await edit('set_hidden', { ids: ['household'], hidden: true });
assert.equal((await state()).settings.pocketIncomeSourceId, undefined);

const projection = await read('get_projection', {
  branch: 'Main',
  from: '2026-06-01',
  to: '2026-06-30',
});
assert.ok(projection.savings.length > 0 && projection.pocket.length > 0);

const copy = await read('export_tracker', { branch: 'Main', format: 'json' });
const { content } = await call('export_tracker', {
  branch: 'Main',
  format: 'xlsx',
  years: [2026],
});
assert.equal(
  Buffer.from(content.resource?.blob ?? '', 'base64').toString('latin1', 0, 2),
  'PK',
);
await edit('delete_records', {
  branches: ['Main'],
  ids: ['rice', 'rent', desk.id, tutoring.id, raise.id, allowance.id],
});
const trimmed = await state();
assert.ok(!trimmed.settings.recurringExpenses.some(({ id }) => id === 'rent'));
assert.equal(trimmed.settings.pocketPerPeriodChanges.length, 0);
assert.ok((await state(1)).expenses.some(({ id }) => id === 'rice'));
assert.match(
  await refusal('delete_records', {
    branches: ['Main'],
    ids: ['apple', 'household'],
  }),
  /at least one income source/,
);
await edit('import_tracker', { branches: ['Main'], copy });
assert.deepEqual(await state(), copy);

const branchEdit = async (name: string, args: object) =>
  read(name, { revision: (await readRow()).revision, ...args });
await branchEdit('create_branch', {
  name: 'Fresh',
  copyFrom: 'Main',
  startFrom: '2026-06-12',
});
const fresh = await state(2);
assert.equal(fresh.settings.startDate, '2026-06-12');
assert.deepEqual(
  fresh.expenses.map(({ label }) => label),
  ['Bread'],
);
await branchEdit('rename_branch', { branch: 'Fresh', name: 'Restart' });
await branchEdit('switch_branch', { branch: 'restart' });
assert.equal(
  (await readRow()).workspace.activeBranchId,
  (await readRow()).workspace.branches[2].id,
);
await branchEdit('delete_branch', { branch: 'Restart' });
assert.equal((await readRow()).workspace.activeBranchId, 'main');
await branchEdit('delete_branch', { branch: 'No Phone' });
const lastBranch = await call('delete_branch', {
  revision: (await readRow()).revision,
  branch: 'Main',
});
assert.match(lastBranch.content.text ?? '', /last branch/);
assert.deepEqual((await readRow('user-b')).workspace, workspace);
