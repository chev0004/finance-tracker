import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from 'react';
import { authClient } from '@/lib/auth-client';
import {
  getPaydayEditRowsForDate,
  getPeriodIndexWithBounds,
} from '@/lib/budget-calculations';
import { BUDGET_STORAGE_KEY } from '@/lib/budget-constants';
import {
  clearMissingIncomeLinks,
  expenseToGoal,
  goalToExpense,
  normalizeRecurringExpense,
  restoreOccurrenceAmount,
  setOccurrence,
  setPaydayAmounts,
  setPocketPeriodAmount,
  startStateFrom,
} from '@/lib/budget-edits';
import {
  DEFAULT_BRANCH_NAME,
  DEFAULT_SETTINGS,
  makeBranch,
  makeBudgetState,
  migrateSettings,
  normalizeIncomeSource,
  parseStoredWorkspace,
  uniqueBranchName,
  withCurrentBranchState,
} from '@/lib/budget-state';
import { analyzeBudget } from '@/lib/budget-timeline';
import type { StoredTracker } from '@/lib/tracker-data';
import { getLocalDateString } from '@/lib/utils';
import type {
  BudgetBranch,
  BudgetSettings,
  BudgetState,
  BudgetWorkspace,
  Expense,
  IncomeSource,
  OneTimeIncome,
  RecurringExpense,
  SavingsGoal,
} from '@/types';

export type SyncProblem = 'load' | 'save' | 'conflict';

function readLocalBudget(): unknown {
  try {
    return JSON.parse(localStorage.getItem(BUDGET_STORAGE_KEY) ?? 'null');
  } catch {
    return null;
  }
}

function getSnapshot(
  activeBranchId: string,
  branches: BudgetBranch[],
  state: BudgetState,
): string {
  return JSON.stringify([
    activeBranchId,
    branches,
    state.expenses,
    state.spentPerPeriod,
    state.settings,
  ]);
}

export function useBudget() {
  const { data: session, isPending: isSessionPending } =
    authClient.useSession();
  const [isLoaded, setIsLoaded] = useState(false);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [spentPerPeriod, setSpentPerPeriod] = useState<number[]>([]);
  const [settings, setSettings] = useState<BudgetSettings>(DEFAULT_SETTINGS);
  const [branches, setBranches] = useState<BudgetBranch[]>([]);
  const [activeBranchId, setActiveBranchId] = useState('');
  const [needsStartDatePrompt, setNeedsStartDatePrompt] = useState(false);
  const [isMutating, startMutation] = useTransition();
  const [syncProblem, setSyncProblem] = useState<SyncProblem | null>(null);
  const [saveAttempt, setSaveAttempt] = useState(0);
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveQueueRef = useRef(Promise.resolve());
  const revisionRef = useRef<number | null>(null);
  const savedSnapshotRef = useRef('');
  const snapshotRef = useRef('');
  const userId = session?.user.id;

  const applyStored = useCallback((raw: unknown) => {
    const parsed = parseStoredWorkspace(raw);
    setBranches(parsed.branches);
    setActiveBranchId(parsed.activeBranchId);
    setExpenses(parsed.activeState.expenses);
    setSpentPerPeriod(parsed.activeState.spentPerPeriod);
    setSettings(parsed.activeState.settings);
    setNeedsStartDatePrompt(parsed.needsStartDatePrompt);
    return getSnapshot(
      parsed.activeBranchId,
      parsed.branches,
      parsed.activeState,
    );
  }, []);

  const applyCloud = useCallback(
    (stored: StoredTracker) => {
      revisionRef.current = stored.revision;
      savedSnapshotRef.current = applyStored(stored.data);
      snapshotRef.current = savedSnapshotRef.current;
    },
    [applyStored],
  );

  const loadCloud = useCallback(async () => {
    const res = await fetch('/api/budget').catch(() => null);
    if (!res?.ok) {
      setSyncProblem('load');
      return;
    }
    const stored = (await res.json()) as StoredTracker | null;
    if (stored) {
      applyCloud(stored);
    } else {
      applyStored(readLocalBudget());
    }
    setSyncProblem(null);
    setIsLoaded(true);
  }, [applyCloud, applyStored]);

  useEffect(() => {
    if (isSessionPending) return;
    if (userId) {
      setIsLoaded(false);
      revisionRef.current = null;
      savedSnapshotRef.current = '';
      loadCloud();
    } else {
      applyStored(readLocalBudget());
      setIsLoaded(true);
    }
  }, [userId, isSessionPending, loadCloud, applyStored]);

  useEffect(() => {
    if (!isLoaded || !userId) return;
    const refresh = async () => {
      if (document.visibilityState !== 'visible') return;
      const res = await fetch('/api/budget').catch(() => null);
      const stored = res?.ok
        ? ((await res.json()) as StoredTracker | null)
        : null;
      if (
        stored &&
        stored.revision > (revisionRef.current ?? 0) &&
        snapshotRef.current === savedSnapshotRef.current
      ) {
        applyCloud(stored);
      }
    };
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  }, [isLoaded, userId, applyCloud]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: saveAttempt retries a failed save
  useEffect(() => {
    if (!isLoaded || isSessionPending) return;
    const activeState = makeBudgetState(expenses, spentPerPeriod, settings);
    const workspace: BudgetWorkspace = {
      activeBranchId,
      branches: withCurrentBranchState(branches, activeBranchId, activeState),
    };
    if (userId) {
      const snapshot = getSnapshot(activeBranchId, branches, activeState);
      snapshotRef.current = snapshot;
      if (snapshot === savedSnapshotRef.current || syncProblem === 'conflict')
        return;
      const save = async () => {
        const res = await fetch('/api/budget', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            revision: revisionRef.current,
            data: workspace,
          }),
        }).catch(() => null);
        if (res?.ok) {
          revisionRef.current = (await res.json()).revision;
          setSyncProblem(null);
          return;
        }
        savedSnapshotRef.current = '';
        setSyncProblem(res?.status === 409 ? 'conflict' : 'save');
      };
      saveTimeoutRef.current = setTimeout(() => {
        savedSnapshotRef.current = snapshot;
        saveQueueRef.current = saveQueueRef.current.then(save);
      }, 500);
    } else {
      try {
        localStorage.setItem(BUDGET_STORAGE_KEY, JSON.stringify(workspace));
      } catch {}
    }
    return () => {
      if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
    };
  }, [
    expenses,
    spentPerPeriod,
    settings,
    branches,
    activeBranchId,
    isLoaded,
    isSessionPending,
    userId,
    saveAttempt,
  ]);

  const resolveSyncProblem = useCallback(() => {
    if (syncProblem === 'save') setSaveAttempt((attempt) => attempt + 1);
    else loadCloud();
  }, [syncProblem, loadCloud]);

  const today = getLocalDateString();
  const analysis = useMemo(
    () => analyzeBudget({ expenses, spentPerPeriod, settings }, today),
    [expenses, spentPerPeriod, settings, today],
  );
  const { paydays, pocketPeriodBounds } = analysis;

  useEffect(() => {
    const linked = clearMissingIncomeLinks(settings);
    if (linked !== settings) setSettings(linked);
  }, [settings]);

  useEffect(() => {
    if (!isLoaded) return;
    if (spentPerPeriod.length !== paydays.length) {
      setSpentPerPeriod(paydays.map(() => 0));
    }
  }, [paydays.length, isLoaded, spentPerPeriod.length, paydays]);

  const addExpense = useCallback(
    (date: string, label: string, amount: number) => {
      if (!date || !label || Number.isNaN(amount) || amount <= 0) return false;
      const periodIdx = getPeriodIndexWithBounds(date, pocketPeriodBounds);
      setExpenses((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          date,
          label,
          amount,
          weekIdx: periodIdx ?? undefined,
        },
      ]);
      return true;
    },
    [pocketPeriodBounds],
  );

  const removeExpense = useCallback((id: string) => {
    setExpenses((prev) => prev.filter((e) => e.id !== id));
  }, []);

  const updateExpense = useCallback(
    (expense: Expense) => {
      if (
        !expense.date ||
        !expense.label?.trim() ||
        Number.isNaN(expense.amount) ||
        expense.amount <= 0
      ) {
        return;
      }
      const periodIdx = getPeriodIndexWithBounds(
        expense.date,
        pocketPeriodBounds,
      );
      const trimmed = expense.label.trim();
      setExpenses((prev) =>
        prev.map((e) =>
          e.id === expense.id
            ? {
                ...e,
                date: expense.date,
                label: trimmed,
                amount: expense.amount,
                weekIdx: periodIdx ?? undefined,
              }
            : e,
        ),
      );
    },
    [pocketPeriodBounds],
  );

  const moveExpenseToGoal = useCallback((expense: Expense) => {
    const goal = expenseToGoal(expense);
    startMutation(() => {
      setExpenses((prev) => prev.filter((item) => item.id !== expense.id));
      setSettings((prev) => ({ ...prev, goals: [...prev.goals, goal] }));
    });
  }, []);

  const updateSettings = useCallback((patch: Partial<BudgetSettings>) => {
    startMutation(() => {
      setSettings((prev) => ({ ...prev, ...patch }));
    });
  }, []);

  const addGoal = useCallback((goal: SavingsGoal) => {
    startMutation(() => {
      setSettings((prev) => ({
        ...prev,
        goals: [...prev.goals, goal],
      }));
    });
  }, []);

  const updateGoal = useCallback((goal: SavingsGoal) => {
    startMutation(() => {
      setSettings((prev) => ({
        ...prev,
        goals: prev.goals.map((g) => (g.id === goal.id ? goal : g)),
      }));
    });
  }, []);

  const removeGoal = useCallback((id: string) => {
    startMutation(() => {
      setSettings((prev) => ({
        ...prev,
        goals: prev.goals.filter((g) => g.id !== id),
      }));
    });
  }, []);

  const moveGoalToExpense = useCallback(
    (goal: SavingsGoal) => {
      const expense: Expense = {
        ...goalToExpense(goal),
        weekIdx:
          getPeriodIndexWithBounds(goal.startDate, pocketPeriodBounds) ??
          undefined,
      };
      startMutation(() => {
        setSettings((prev) => ({
          ...prev,
          goals: prev.goals.filter((item) => item.id !== goal.id),
        }));
        setExpenses((prev) => [...prev, expense]);
      });
    },
    [pocketPeriodBounds],
  );

  const toggleGoalHidden = useCallback((id: string) => {
    startMutation(() => {
      setSettings((prev) => ({
        ...prev,
        goals: prev.goals.map((g) =>
          g.id === id ? { ...g, hidden: !g.hidden } : g,
        ),
      }));
    });
  }, []);

  const addRecurringExpense = useCallback(
    (expense: Omit<RecurringExpense, 'id'>) => {
      startMutation(() => {
        setSettings((prev) => ({
          ...prev,
          recurringExpenses: [
            ...prev.recurringExpenses,
            normalizeRecurringExpense({
              ...expense,
              id: crypto.randomUUID(),
            }),
          ],
        }));
      });
    },
    [],
  );

  const updateRecurringExpense = useCallback((expense: RecurringExpense) => {
    startMutation(() => {
      setSettings((prev) => ({
        ...prev,
        recurringExpenses: prev.recurringExpenses.map((e) =>
          e.id === expense.id ? normalizeRecurringExpense(expense) : e,
        ),
      }));
    });
  }, []);

  const removeRecurringExpense = useCallback((id: string) => {
    startMutation(() => {
      setSettings((prev) => ({
        ...prev,
        recurringExpenses: prev.recurringExpenses.filter((e) => e.id !== id),
        recurringExpenseSkips: (prev.recurringExpenseSkips ?? []).filter(
          (s) => s.recurringExpenseId !== id,
        ),
      }));
    });
  }, []);

  const toggleRecurringExpenseHidden = useCallback((id: string) => {
    startMutation(() => {
      setSettings((prev) => ({
        ...prev,
        recurringExpenses: prev.recurringExpenses.map((e) =>
          e.id === id ? { ...e, hidden: !e.hidden } : e,
        ),
      }));
    });
  }, []);

  const addRecurringExpenseSkip = useCallback(
    (
      recurringExpenseId: string,
      date: string,
      note: string,
      amount = 0,
    ): { success: boolean; error?: string } => {
      if (
        !settings.recurringExpenses.some(
          (expense) => expense.id === recurringExpenseId,
        )
      ) {
        return { success: false, error: 'Could not adjust recurring expense.' };
      }
      startMutation(() => {
        setSettings((prev) => ({
          ...prev,
          recurringExpenses: prev.recurringExpenses.map((expense) =>
            expense.id === recurringExpenseId
              ? setOccurrence(expense, date, { amount, note: note.trim() })
              : expense,
          ),
        }));
      });
      return { success: true };
    },
    [settings.recurringExpenses],
  );

  const removeRecurringExpenseSkip = useCallback(
    (recurringExpenseId: string, date: string) => {
      startMutation(() => {
        setSettings((prev) => ({
          ...prev,
          recurringExpenses: prev.recurringExpenses.map((expense) =>
            expense.id === recurringExpenseId
              ? restoreOccurrenceAmount(expense, date)
              : expense,
          ),
        }));
      });
    },
    [],
  );

  const getPaydayEditRowsForDateCallback = useCallback(
    (date: string) => getPaydayEditRowsForDate(settings, date),
    [settings],
  );

  const applyPaydayIncomeAmounts = useCallback(
    (date: string, amounts: { sourceId: string; amount: number | null }[]) => {
      startMutation(() => {
        setSettings((prev) => setPaydayAmounts(prev, date, amounts));
      });
    },
    [],
  );

  const applyPocketAmountForPayday = useCallback(
    (date: string, amount: number): { success: boolean; error?: string } => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return { success: false, error: 'Invalid pocket period' };
      }
      startMutation(() => {
        setSettings((prev) =>
          setPocketPeriodAmount(prev, date, Math.max(0, amount)),
        );
      });
      return { success: true };
    },
    [],
  );

  const resetPocketAmountForPayday = useCallback((date: string) => {
    startMutation(() => {
      setSettings((prev) => setPocketPeriodAmount(prev, date, null));
    });
  }, []);

  const addIncomeSource = useCallback((source: Omit<IncomeSource, 'id'>) => {
    startMutation(() => {
      setSettings((prev) => ({
        ...prev,
        incomeSources: [
          ...prev.incomeSources,
          normalizeIncomeSource({
            ...source,
            id: crypto.randomUUID(),
          } as IncomeSource),
        ],
      }));
    });
  }, []);

  const updateIncomeSource = useCallback((source: IncomeSource) => {
    startMutation(() => {
      setSettings((prev) => ({
        ...prev,
        incomeSources: prev.incomeSources.map((s) =>
          s.id === source.id ? normalizeIncomeSource(source) : s,
        ),
      }));
    });
  }, []);

  const removeIncomeSource = useCallback((id: string) => {
    startMutation(() => {
      setSettings((prev) => ({
        ...prev,
        incomeSources: prev.incomeSources.filter((s) => s.id !== id),
      }));
    });
  }, []);

  const switchBranch = useCallback(
    (id: string) => {
      if (id === activeBranchId) return;
      const target = branches.find((branch) => branch.id === id);
      if (!target) return;
      startMutation(() => {
        const currentState = makeBudgetState(
          expenses,
          spentPerPeriod,
          settings,
        );
        setBranches((prev) =>
          withCurrentBranchState(prev, activeBranchId, currentState),
        );
        setActiveBranchId(target.id);
        setExpenses(target.state.expenses);
        setSpentPerPeriod(target.state.spentPerPeriod);
        setSettings(target.state.settings);
        setNeedsStartDatePrompt(false);
      });
    },
    [activeBranchId, branches, expenses, settings, spentPerPeriod],
  );

  const createBranch = useCallback(
    (name: string) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      startMutation(() => {
        const currentState = makeBudgetState(
          expenses,
          spentPerPeriod,
          settings,
        );
        const branch = makeBranch(trimmed, currentState);
        setBranches((prev) => [
          ...withCurrentBranchState(prev, activeBranchId, currentState),
          branch,
        ]);
        setActiveBranchId(branch.id);
      });
    },
    [activeBranchId, expenses, settings, spentPerPeriod],
  );

  const branchFromSavingsPoint = useCallback(
    (rawDate: string, savingsBalance: number) => {
      if (!rawDate) return;
      startMutation(() => {
        const currentState = makeBudgetState(
          expenses,
          spentPerPeriod,
          settings,
        );
        const nextState = startStateFrom(currentState, rawDate, savingsBalance);
        const branchName = uniqueBranchName(branches, `From ${rawDate}`);
        const branch = makeBranch(branchName, nextState);
        setBranches((prev) => [
          ...withCurrentBranchState(prev, activeBranchId, currentState),
          branch,
        ]);
        setActiveBranchId(branch.id);
        setExpenses(nextState.expenses);
        setSpentPerPeriod(nextState.spentPerPeriod);
        setSettings(nextState.settings);
        setNeedsStartDatePrompt(false);
      });
    },
    [activeBranchId, branches, expenses, settings, spentPerPeriod],
  );

  const renameBranch = useCallback((id: string, name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    startMutation(() => {
      setBranches((prev) =>
        prev.map((branch) =>
          branch.id === id
            ? { ...branch, name: trimmed, updatedAt: new Date().toISOString() }
            : branch,
        ),
      );
    });
  }, []);

  const deleteBranch = useCallback(
    (id: string) => {
      if (branches.length <= 1) return;
      const nextBranch = branches.find((branch) => branch.id !== id);
      if (!nextBranch) return;
      startMutation(() => {
        const currentState = makeBudgetState(
          expenses,
          spentPerPeriod,
          settings,
        );
        setBranches((prev) =>
          withCurrentBranchState(prev, activeBranchId, currentState).filter(
            (branch) => branch.id !== id,
          ),
        );
        if (id === activeBranchId) {
          setActiveBranchId(nextBranch.id);
          setExpenses(nextBranch.state.expenses);
          setSpentPerPeriod(nextBranch.state.spentPerPeriod);
          setSettings(nextBranch.state.settings);
          setNeedsStartDatePrompt(false);
        }
      });
    },
    [activeBranchId, branches, expenses, settings, spentPerPeriod],
  );

  const importState = useCallback(
    (state: BudgetState) => {
      startMutation(() => {
        const nextState = makeBudgetState(
          state.expenses,
          state.spentPerPeriod,
          migrateSettings(state.settings as unknown as Record<string, unknown>),
        );
        setExpenses(state.expenses);
        setSpentPerPeriod(state.spentPerPeriod);
        setSettings(nextState.settings);
        if (activeBranchId) {
          setBranches((prev) =>
            withCurrentBranchState(prev, activeBranchId, nextState),
          );
        } else {
          const branch = makeBranch(DEFAULT_BRANCH_NAME, nextState);
          setActiveBranchId(branch.id);
          setBranches([branch]);
        }
      });
    },
    [activeBranchId],
  );

  const addOneTimeIncome = useCallback((item: Omit<OneTimeIncome, 'id'>) => {
    startMutation(() => {
      setSettings((prev) => ({
        ...prev,
        oneTimeIncome: [
          ...prev.oneTimeIncome,
          { ...item, id: crypto.randomUUID() },
        ],
      }));
    });
  }, []);

  const updateOneTimeIncome = useCallback((item: OneTimeIncome) => {
    startMutation(() => {
      setSettings((prev) => ({
        ...prev,
        oneTimeIncome: prev.oneTimeIncome.map((o) =>
          o.id === item.id ? item : o,
        ),
      }));
    });
  }, []);

  const removeOneTimeIncome = useCallback((id: string) => {
    startMutation(() => {
      setSettings((prev) => ({
        ...prev,
        oneTimeIncome: prev.oneTimeIncome.filter((o) => o.id !== id),
      }));
    });
  }, []);

  const toggleOneTimeIncomeHidden = useCallback((id: string) => {
    startMutation(() => {
      setSettings((prev) => ({
        ...prev,
        oneTimeIncome: prev.oneTimeIncome.map((o) =>
          o.id === id ? { ...o, hidden: !o.hidden } : o,
        ),
      }));
    });
  }, []);

  const toggleIncomeSourceHidden = useCallback((id: string) => {
    startMutation(() => {
      setSettings((prev) => ({
        ...prev,
        incomeSources: prev.incomeSources.map((s) =>
          s.id === id ? { ...s, hidden: !s.hidden } : s,
        ),
      }));
    });
  }, []);

  return {
    isLoaded,
    isMutating,
    needsStartDatePrompt,
    expenses,
    spentPerPeriod,
    settings,
    branches,
    activeBranchId,
    ...analysis,
    syncProblem,
    resolveSyncProblem,
    addExpense,
    removeExpense,
    updateExpense,
    moveExpenseToGoal,
    updateSettings,
    addGoal,
    updateGoal,
    removeGoal,
    moveGoalToExpense,
    toggleGoalHidden,
    addRecurringExpense,
    updateRecurringExpense,
    removeRecurringExpense,
    toggleRecurringExpenseHidden,
    addRecurringExpenseSkip,
    removeRecurringExpenseSkip,
    getPaydayEditRowsForDate: getPaydayEditRowsForDateCallback,
    applyPaydayIncomeAmounts,
    applyPocketAmountForPayday,
    resetPocketAmountForPayday,
    addIncomeSource,
    updateIncomeSource,
    removeIncomeSource,
    toggleIncomeSourceHidden,
    switchBranch,
    createBranch,
    branchFromSavingsPoint,
    renameBranch,
    deleteBranch,
    importState,
    addOneTimeIncome,
    updateOneTimeIncome,
    removeOneTimeIncome,
    toggleOneTimeIncomeHidden,
  };
}
