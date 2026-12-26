import { AlertTriangle } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import type { SyncProblem } from '@/hooks/useBudget';

const MESSAGES: Record<
  SyncProblem,
  { title: string; description: string; action: string }
> = {
  load: {
    title: "Couldn't load your tracker",
    description: 'Your saved data is untouched.',
    action: 'Try again',
  },
  save: {
    title: "Couldn't save your last change",
    description: 'Keep this tab open and try again.',
    action: 'Save again',
  },
  conflict: {
    title: 'The tracker was updated somewhere else',
    description:
      "Your last change wasn't saved. Load the latest version, then make it again.",
    action: 'Load latest',
  },
};

export function SyncAlert({
  problem,
  onResolve,
}: {
  problem: SyncProblem;
  onResolve: () => void;
}) {
  const { title, description, action } = MESSAGES[problem];
  return (
    <Alert variant="destructive">
      <AlertTriangle className="h-4 w-4" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <p>{description}</p>
        <Button type="button" variant="outline" size="sm" onClick={onResolve}>
          {action}
        </Button>
      </AlertDescription>
    </Alert>
  );
}
