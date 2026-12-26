import { headers } from 'next/headers';
import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { readTracker, writeTracker } from '@/lib/tracker-data';
import type { BudgetWorkspace } from '@/types';

export async function GET() {
  const session = await auth.api.getSession({
    headers: await headers(),
  });
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  return NextResponse.json(await readTracker(session.user.id));
}

export async function PUT(request: Request) {
  const session = await auth.api.getSession({
    headers: await headers(),
  });
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const body = (await request.json()) as {
    revision?: number | null;
    data: BudgetWorkspace;
  };
  const revision =
    body.revision === undefined
      ? null
      : await writeTracker(session.user.id, body.revision, body.data);
  return revision === null
    ? NextResponse.json({ error: 'Tracker changed' }, { status: 409 })
    : NextResponse.json({ revision });
}
