import { z } from 'zod';
import { isValidIsoDate } from '@/lib/budget-calculations';
import { type BranchEdit, editBranches } from '@/lib/tracker-operations';
import { TrackerDataError } from '@/lib/tracker-records';
import { getLocalDateString } from '@/lib/utils';

export type Tool = {
  name: string;
  title: string;
  description: string;
  scope: 'tracker:read' | 'tracker:write';
  destructive?: boolean;
  input: z.ZodRawShape;
  run: (args: never, userId: string) => Promise<unknown>;
};

export function defineTool<Shape extends z.ZodRawShape>(
  tool: Omit<Tool, 'input' | 'run'> & {
    input: Shape;
    run: (
      args: z.output<z.ZodObject<Shape>>,
      userId: string,
    ) => Promise<unknown>;
  },
): Tool {
  return tool;
}

export const isoDate = z
  .string()
  .refine(
    (value) =>
      isValidIsoDate(value) &&
      new Date(`${value}T00:00:00Z`).toJSON()?.slice(0, 10) === value,
    'Use a real date as YYYY-MM-DD',
  );
export const yearMonth = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use a month as YYYY-MM');
export const text = z.string().trim().min(1);
export const positiveAmount = z.number().finite().positive();
export const amount = z.number().finite().nonnegative();

export const asOfDateInput = isoDate
  .optional()
  .describe("Today's date where the user is. Defaults to the server's date.");

export const editInput = {
  revision: z
    .number()
    .int()
    .describe(
      'The revision returned by your latest read or edit. The edit is rejected if the tracker has changed since then.',
    ),
  preview: z
    .boolean()
    .default(false)
    .describe('true returns the exact changes without saving them.'),
  asOfDate: asOfDateInput,
};

export function getEditOptions(args: {
  revision: number;
  preview: boolean;
  asOfDate?: string;
}) {
  return { ...args, asOfDate: args.asOfDate ?? getLocalDateString() };
}

const branchEditInput = {
  branches: z
    .array(text)
    .min(1)
    .describe(
      'Names or ids of every branch to change. Either all of them are saved or none are.',
    ),
  ...editInput,
};

export function defineBranchEdit<Shape extends z.ZodRawShape>(
  tool: Omit<Tool, 'input' | 'run' | 'scope'> & {
    input: Shape;
    edit: (args: z.output<z.ZodObject<Shape>>) => BranchEdit;
  },
): Tool {
  const { edit, ...definition } = tool;
  return {
    ...definition,
    scope: 'tracker:write',
    input: { ...tool.input, ...branchEditInput },
    run: (
      args: z.output<z.ZodObject<Shape>> &
        z.output<z.ZodObject<typeof branchEditInput>>,
      userId,
    ) =>
      editBranches(
        userId,
        { ...getEditOptions(args), branches: args.branches },
        edit(args),
      ),
  };
}

export function refuse(message: string): never {
  throw new TrackerDataError(`${message} Nothing was saved.`);
}
