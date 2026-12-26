import { and, eq } from 'drizzle-orm';
import { budget } from '@/db/schema';
import { db } from '@/lib/db';
import type { BudgetState, BudgetWorkspace } from '@/types';

export type StoredTracker = {
  revision: number;
  data: BudgetState | BudgetWorkspace;
};

export async function readTracker(
  userId: string,
): Promise<StoredTracker | null> {
  const [row] = await db
    .select({ data: budget.data, updatedAt: budget.updatedAt })
    .from(budget)
    .where(eq(budget.userId, userId))
    .limit(1);
  return row
    ? { revision: row.updatedAt.getTime(), data: JSON.parse(row.data) }
    : null;
}

export async function writeTracker(
  userId: string,
  revision: number | null,
  workspace: BudgetWorkspace,
): Promise<number | null> {
  const data = JSON.stringify(workspace);
  const updatedAt = new Date(Math.max(Date.now(), (revision ?? 0) + 1));
  const saved =
    revision === null
      ? await db
          .insert(budget)
          .values({ userId, data, updatedAt })
          .onConflictDoNothing()
          .returning({ userId: budget.userId })
      : await db
          .update(budget)
          .set({ data, updatedAt })
          .where(
            and(
              eq(budget.userId, userId),
              eq(budget.updatedAt, new Date(revision)),
            ),
          )
          .returning({ userId: budget.userId });
  return saved.length > 0 ? updatedAt.getTime() : null;
}
