import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { BudgetState, BudgetWorkspace } from '@/types';

export const TODAY = '2026-06-15';

const state: BudgetState = {
  expenses: [
    { id: 'rice', date: '2026-06-10', label: 'Rice', amount: 20 },
    { id: 'old-lunch', date: '2026-01-08', label: 'Lunch', amount: 15 },
  ],
  spentPerPeriod: [],
  settings: {
    startingBalance: 5000,
    startDate: '2026-01-02',
    pocketPerPeriod: 100,
    pocketPerPeriodChanges: [],
    pocketFrequency: 'biweekly',
    pocketFirstPayday: '2026-01-02',
    pocketIncomeSourceId: 'apple',
    goals: [
      {
        id: 'japan',
        name: 'Japan',
        startDate: '2027-04-10',
        endDate: '2027-05-08',
        lineItems: [{ id: 'flights', label: 'Flights', amount: 1200 }],
        pauseIncome: false,
        pausePocket: false,
        pausedExpenseIds: ['discord'],
      },
    ],
    recurringExpenses: [
      {
        id: 'rent',
        label: 'Rent',
        amount: 800,
        dayOfMonth: 1,
        startDate: '2026-02-01',
        startMonth: '2026-02',
        endMonth: null,
        prorateFirstMonth: false,
        occurrenceOverrides: [],
        deductFromPocket: false,
      },
      {
        id: 'discord',
        label: 'Discord Nitro',
        amount: 10,
        dayOfMonth: 15,
        startDate: '2026-01-15',
        startMonth: '2026-01',
        endMonth: null,
        prorateFirstMonth: false,
        occurrenceOverrides: [
          { scheduledDate: '2026-09-15', amount: 5, note: 'Promo' },
        ],
        deductFromPocket: false,
      },
      {
        id: 'insurance',
        label: 'Insurance',
        amount: 40,
        dayOfMonth: 1,
        startDate: '2026-01-02',
        startMonth: '2026-01',
        endMonth: null,
        prorateFirstMonth: false,
        occurrenceOverrides: [],
        deductFromPocket: false,
        deductIncomeSourceId: 'apple',
      },
    ],
    recurringExpenseSkips: [],
    incomeSources: [
      {
        id: 'apple',
        name: 'Apple',
        amount: 1000,
        payFrequency: 'biweekly',
        firstPayday: '2026-01-02',
        rateChanges: [],
      },
      {
        id: 'household',
        name: 'Household',
        amount: 300,
        payFrequency: 'monthly',
        firstPayday: '2026-01-20',
        rateChanges: [],
      },
    ],
    oneTimeIncome: [],
    paydayIncomeOverrides: [],
    pocketAmountOverrides: [],
  },
};

const createdAt = '2026-01-01T00:00:00.000Z';

export async function createTestTracker() {
  const directory = await mkdtemp(join(tmpdir(), 'finance-tracker-test-'));
  process.env.DATABASE_URL = `file:${join(directory, 'tracker.db')}`;
  const database = createClient({ url: process.env.DATABASE_URL });
  await database.execute(`CREATE TABLE budget (
    user_id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`);
  const workspace: BudgetWorkspace = {
    activeBranchId: 'main',
    branches: ['Main', 'No Phone'].map((name) => ({
      id: name === 'Main' ? 'main' : 'no-phone',
      name,
      state: structuredClone(state),
      createdAt,
      updatedAt: createdAt,
    })),
  };
  for (const userId of ['user-a', 'user-b']) {
    await database.execute({
      sql: 'INSERT INTO budget (user_id, data, updated_at) VALUES (?, ?, ?)',
      args: [userId, JSON.stringify(workspace), 1000],
    });
  }

  const { createTrackerMcpServer } = await import('@/lib/mcp/server');
  const connect = async (scopes: string[]) => {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const send = clientSide.send.bind(clientSide);
    clientSide.send = (message, options) =>
      send(message, {
        ...options,
        authInfo: {
          token: 'test',
          clientId: 'test',
          scopes,
          extra: { userId: 'user-a' },
        },
      });
    const client = new Client({ name: 'tracker-test', version: '1.0.0' });
    await createTrackerMcpServer().connect(serverSide);
    await client.connect(clientSide);
    return client;
  };
  const client = await connect(['tracker:read', 'tracker:write']);

  const call = async (name: string, args: object = {}) => {
    const result = await client.callTool({
      name,
      arguments: { asOfDate: TODAY, ...args },
    });
    const [content] = result.content as {
      text?: string;
      resource?: { blob: string };
    }[];
    return { isError: result.isError === true, content };
  };
  // biome-ignore lint/suspicious/noExplicitAny: tool results are checked by assertions
  const read = async (name: string, args: object = {}): Promise<any> => {
    const { isError, content } = await call(name, args);
    if (isError) throw new Error(`${name}: ${content.text}`);
    return JSON.parse(content.text ?? '');
  };
  const readRow = async (userId = 'user-a') => {
    const { rows } = await database.execute({
      sql: 'SELECT data, updated_at FROM budget WHERE user_id = ?',
      args: [userId],
    });
    return {
      revision: Number(rows[0].updated_at),
      workspace: JSON.parse(String(rows[0].data)) as BudgetWorkspace,
    };
  };
  const both = ['Main', 'No Phone'];
  return {
    workspace,
    client,
    connect,
    call,
    read,
    readRow,
    edit: async (name: string, args: object) =>
      read(name, {
        branches: both,
        revision: (await readRow()).revision,
        ...args,
      }),
    refusal: async (name: string, args: object) => {
      const before = await readRow();
      const { isError, content } = await call(name, {
        branches: both,
        revision: before.revision,
        ...args,
      });
      const after = await readRow();
      if (!isError) throw new Error(`${name} was not refused: ${content.text}`);
      if (JSON.stringify(before) !== JSON.stringify(after))
        throw new Error(`${name} saved data after refusing`);
      return content.text ?? '';
    },
    state: async (branch = 0) =>
      (await readRow()).workspace.branches[branch].state,
  };
}
