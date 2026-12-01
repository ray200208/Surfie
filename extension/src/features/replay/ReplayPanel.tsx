import React, { useEffect, useRef, useState } from 'react';
import {
  Play,
  ShieldCheck,
  Zap,
  CircleDot,
  Square,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Loader2,
  Circle,
  Save,
  Trash2,
  Download,
  Upload,
  GripVertical,
  Pencil,
  Check,
  Clock,
} from 'lucide-react';
import { sendToActiveTab, type PandaMessage } from '../../shared/messages';
import { DAILY_BRIEFING_ID, getVaultState } from '../../shared/storage';
import type {
  DailyBriefingData,
  ExecutionLayer,
  LanguageCode,
  ScheduleKind,
  WorkflowRecipe,
  WorkflowSchedule,
  WorkflowStep,
} from '../../shared/types';
import { ReadAloudButton } from '../../sidepanel/ReadAloudButton';
import { VoiceInputButton } from '../../sidepanel/VoiceInputButton';
import {
  DAY_LABELS,
  clearPendingTrigger,
  deleteSchedule,
  formatCountdown,
  formatScheduleSummary,
  getPendingTrigger,
  getSchedules,
  saveSchedule,
  workflowHasEditableInputs,
  type PendingScheduleTrigger,
} from './scheduleEngine';
import {
  type StepStatus,
  type MessagingAppId,
  type ExecutionMode,
  MESSAGING_APPS,
  buildUniversalMessageSteps,
  openAppForExecution,
  focusTabWindow,
  restoreTabSnapshot,
  runDailyBriefing,
  sendStepToTab,
  buildRecipe,
  isHighStakesStep,
  isSensitiveStep,
  humanDelay,
  persistRecipe,
  removeRecipe,
  saveWorkflowOrder,
  getRecBuffer,
  setRecActive,
  watchRecBuffer,
  ensureStepPage,
  sendStepWithRetry,
  getActiveTab,
  pageKey,
} from './replayEngine';

interface ReplayPanelProps {
  language?: LanguageCode;
  onLayerChange: (layer: ExecutionLayer) => void;
  onReplayingChange?: (replaying: boolean) => void;
}

const RECORDED_ID = '__recorded__';
const QUICK_ID = '__quick__';
const VISIBLE_QUICK_APPS = MESSAGING_APPS.filter((a) =>
  ['gmail', 'linkedin', 'instagram', 'gchat'].includes(a.id)
);

export const ReplayPanel: React.FC<ReplayPanelProps> = ({
  language = 'EN',
  onLayerChange,
  onReplayingChange,
}) => {
  const [quickVoiceStatus, setQuickVoiceStatus] = useState<string | null>(null);
  const [workflows, setWorkflows] = useState<WorkflowRecipe[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [recordedSteps, setRecordedSteps] = useState<WorkflowStep[]>([]);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const [isReplaying, setIsReplaying] = useState(false);
  const [activeStepIndex, setActiveStepIndex] = useState<number | null>(null);
  const [stepStatuses, setStepStatuses] = useState<StepStatus[]>([]);
  const [pendingConfirm, setPendingConfirm] = useState<{
    step: WorkflowStep;
    expectedLabel: string;
  } | null>(null);
  const [replayResult, setReplayResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const [recipeName, setRecipeName] = useState('');
  const [liveCount, setLiveCount] = useState(0);
  const [liveSteps, setLiveSteps] = useState<WorkflowStep[]>([]);
  const [recordedStart, setRecordedStart] = useState<string | undefined>(undefined);
  const [stepOverrides, setStepOverrides] = useState<Record<number, string>>({});
  const [quickApp, setQuickApp] = useState<MessagingAppId>('gmail');
  const [quickTo, setQuickTo] = useState('');
  const [quickSubject, setQuickSubject] = useState('');
  const [quickMsg, setQuickMsg] = useState('');
  const [quickFile, setQuickFile] = useState('');
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickSteps, setQuickSteps] = useState<WorkflowStep[]>([]);
  const [runMode, setRunMode] = useState<ExecutionMode>('background');
  const [restoreAfter, setRestoreAfter] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null);
  const [schedules, setSchedules] = useState<WorkflowSchedule[]>([]);
  const [pendingTrigger, setPendingTrigger] = useState<PendingScheduleTrigger | null>(null);
  const [createSchedOpen, setCreateSchedOpen] = useState(false);
  const [showSchedules, setShowSchedules] = useState(false);
  const [schedSource, setSchedSource] = useState<'recipe' | 'quick_send'>('recipe');
  const [schedRecipeId, setSchedRecipeId] = useState<string>('');
  const [schedQuickApp, setSchedQuickApp] = useState<MessagingAppId>('gmail');
  const [schedQuickTo, setSchedQuickTo] = useState('');
  const [schedQuickSubject, setSchedQuickSubject] = useState('');
  const [schedQuickMsg, setSchedQuickMsg] = useState('');
  const [schedQuickFile, setSchedQuickFile] = useState('');
  const [schedKind, setSchedKind] = useState<ScheduleKind>('interval');
  const [schedHours, setSchedHours] = useState('02');
  const [schedMinutes, setSchedMinutes] = useState('00');
  const [schedTime, setSchedTime] = useState('09:00');
  const [schedDays, setSchedDays] = useState<number[]>([1, 5]);
  const [schedPrompt, setSchedPrompt] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [briefingLoading, setBriefingLoading] = useState(false);
  const [briefing, setBriefing] = useState<DailyBriefingData | null>(null);

  const abortRef = useRef(false);
  const confirmResolverRef = useRef<((ok: boolean) => void) | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    onLayerChange('LAYER_B_CACHED');
    getVaultState().then((vault) => {
      setWorkflows(vault.workflows);
    });
    getSchedules().then(setSchedules);
    getPendingTrigger().then((pt) => {
      if (pt) {
        setPendingTrigger(pt);
        setSelectedId(pt.workflowId);
      }
    });
    const onMsg = (msg: PandaMessage) => {
      if (msg?.type === 'SCHEDULE_TRIGGERED') {
        setPendingTrigger({
          scheduleId: '',
          workflowId: msg.payload.workflowId,
          workflowName: msg.payload.workflowName,
          triggeredAt: Date.now(),
        });
        setSelectedId(msg.payload.workflowId);
      } else if (msg?.type === 'SCHEDULE_PROGRESS') {
        setQuickSteps(msg.payload.steps);
        setSelectedId(QUICK_ID);
        setStepStatuses(msg.payload.statuses);
        setActiveStepIndex(msg.payload.activeStepIndex);
        setStatusNote(`Running scheduled: ${msg.payload.workflowName}`);
        if (msg.payload.result !== undefined) {
          setReplayResult(msg.payload.result);
        }
      }
    };
    chrome.runtime?.onMessage?.addListener(onMsg);
    return () => chrome.runtime?.onMessage?.removeListener(onMsg);
  }, [onLayerChange]);

  useEffect(() => {
    onReplayingChange?.(isReplaying);
    return () => onReplayingChange?.(false);
  }, [isReplaying, onReplayingChange]);

  useEffect(() => {
    setStepOverrides({});
    setStepStatuses([]);
    setReplayResult(null);
  }, [selectedId]);

  const activeSteps: WorkflowStep[] =
    selectedId === RECORDED_ID
      ? recordedSteps
      : selectedId === QUICK_ID
        ? quickSteps
        : workflows.find((w) => w.id === selectedId)?.steps ?? [];

  // Tick countdown timer every second while the schedules list is visible.
  useEffect(() => {
    if (!showSchedules) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [showSchedules]);

  // Recording buffer lives in chrome.storage so it survives navigations & tab switches.
  useEffect(() => {
    getRecBuffer().then((b) => {
      if (b.active) {
        setRecording(true);
        setLiveCount(b.steps.length);
        setLiveSteps(b.steps);
      }
    });
    return watchRecBuffer((b) => {
      setLiveCount(b.steps.length);
      setLiveSteps(b.steps);
    });
  }, []);

  const handleDelete = async (wf: WorkflowRecipe) => {
    if (isReplaying) return;
    if (!window.confirm(`Delete workflow "${wf.name}"?`)) return;
    const next = await removeRecipe(wf.id);
    setWorkflows(next);
    if (selectedId === wf.id) setSelectedId(null);
    setStepStatuses([]);
    setStatusNote(`Deleted "${wf.name}".`);
  };

  const handleToggleRecording = async () => {
    setStatusNote(null);
    try {
      if (!recording) {
        const startTab = await getActiveTab();
        await setRecActive(true, startTab?.url);
        setRecording(true);
        setLiveSteps([]);
        setRecordedSteps([]);
        setLiveCount(0);
        try {
          await sendToActiveTab({ type: 'PING_PAGE' });
          setStatusNote('Recording… you can click links, navigate and switch tabs freely.');
        } catch (err) {
          setStatusNote(
            `Recording started, but this tab can't be recorded yet: ${err instanceof Error ? err.message : 'unreachable'
            }`
          );
        }
      } else {
        const prev = await setRecActive(false);
        setRecording(false);
        const safe = (prev.steps ?? []).filter((s) => !isSensitiveStep(s));
        setRecordedSteps(safe);
        setRecordedStart(prev.startUrl);
        setLiveSteps([]);
        if (safe.length) setSelectedId(RECORDED_ID);
        setStatusNote(`Captured ${safe.length} step(s) locally.`);
      }
    } catch (err) {
      setRecording(false);
      setStatusNote(err instanceof Error ? err.message : 'Unable to reach active tab.');
    }
  };

  const waitForConfirmation = (step: WorkflowStep, expectedLabel: string) =>
    new Promise<boolean>((resolve) => {
      setPendingConfirm({ step, expectedLabel });
      confirmResolverRef.current = (ok) => {
        confirmResolverRef.current = null;
        setPendingConfirm(null);
        resolve(ok);
      };
    });

  const setStatusAt = (i: number, s: StepStatus) =>
    setStepStatuses((prev) => prev.map((p, idx) => (idx === i ? s : p)));

  const handleStartReplay = async () => {
    if (selectedId === DAILY_BRIEFING_ID) {
      await handleRunDailyBriefing();
      return;
    }
    const steps = activeSteps;
    if (!steps.length || isReplaying) return;

    // Validate starting URL before replay (stored on the workflow, not guessed)
    const wf = workflows.find((w) => w.id === selectedId);
    const firstStepUrl = selectedId === RECORDED_ID ? recordedStart ?? steps[0]?.url : wf?.startUrl ?? steps[0]?.url;
    if (firstStepUrl) {
      try {
        const tab = await getActiveTab();
        const currentUrl = tab?.url ?? '';
        if (pageKey(currentUrl) !== pageKey(firstStepUrl)) {
          setReplayResult({
            ok: false,
            msg: `Replay blocked. Expected starting URL: ${firstStepUrl} / Current URL: ${currentUrl}. Navigate to the starting page first, then replay.`,
          });
          return;
        }
      } catch (e) {
        // ignore, continue
      }
    }

    if (pendingTrigger && pendingTrigger.workflowId === selectedId) {
      setPendingTrigger(null);
      clearPendingTrigger();
    }

    abortRef.current = false;
    setIsReplaying(true);
    setReplayResult(null);
    setStepStatuses(steps.map(() => 'pending'));

    // Removed duplicate initialization block

    // Lock onto the starting tab so the user can freely switch tabs while replay continues.
    let lockedTabId = (await getActiveTab())?.id;

    let failed = false;
    for (let i = 0; i < steps.length; i++) {
      if (abortRef.current) break;
      const rawStep = steps[i];
      const ov = stepOverrides[i];
      const step: WorkflowStep =
        ov !== undefined && ov.trim() !== ''
          ? rawStep.action === 'fill'
            ? { ...rawStep, value: ov }
            : rawStep.action === 'upload'
              ? { ...rawStep, filePath: ov.trim(), value: ov.trim() }
              : rawStep.action === 'click'
                ? {
                  ...rawStep,
                  targetText: ov.trim(),
                  label: ov.trim(),
                  target: { ...(rawStep.target ?? { tag: '*' }), text: ov.trim() },
                }
                : rawStep
          : rawStep;
      setActiveStepIndex(i);

      if (isSensitiveStep(step)) {
        setStatusAt(i, 'skipped');
        continue;
      }

      // Skip redundant clicks on hidden <input type="file"> right before an `upload` step
      // (chrome.debugger injects the file directly without opening the OS file picker).
      const nextStep = steps[i + 1];
      if (
        step.action === 'click' &&
        nextStep?.action === 'upload' &&
        (step.target?.type === 'file' || (step.target?.tag === 'input' && step.label === 'input'))
      ) {
        setStatusAt(i, 'skipped');
        continue;
      }

      let confirmed = false;
      let expectedLabel: string | undefined;
      if (isHighStakesStep(step)) {
        expectedLabel = (step.label || step.target?.text || step.target?.ariaLabel || '').trim() || undefined;
        setStatusAt(i, 'awaiting');
        confirmed = await waitForConfirmation(step, expectedLabel || step.selector);
        if (!confirmed || abortRef.current) {
          setStatusAt(i, 'failed');
          abortRef.current = true;
          break;
        }
      }

      setStatusAt(i, 'running');
      const aborted = () => abortRef.current;
      try {
        // Follow navigations on the locked tab so switching tabs doesn't interrupt replay.
        lockedTabId = await ensureStepPage(step, aborted, lockedTabId);
        if (aborted()) break;
        let res =
          lockedTabId !== undefined
            ? await sendStepToTab(lockedTabId, step, confirmed, aborted, 12000, expectedLabel)
            : await sendStepWithRetry(step, confirmed, aborted, 10000, expectedLabel);

        // Content script may flag something as high-stakes that we didn't detect.
        if (res.status === 'requires_confirmation' && !confirmed) {
          const previewLabel = (res.matchedText || step.label || step.target?.text || '').trim();
          setStatusAt(i, 'awaiting');
          const ok = await waitForConfirmation(step, previewLabel || step.selector);
          if (!ok || abortRef.current) {
            setStatusAt(i, 'failed');
            abortRef.current = true;
            break;
          }
          setStatusAt(i, 'running');
          res =
            lockedTabId !== undefined
              ? await sendStepToTab(lockedTabId, step, true, aborted, 12000, previewLabel || undefined)
              : await sendStepWithRetry(step, true, aborted, 10000, previewLabel || undefined);
        }

        if (res.status === 'skipped_sensitive') {
          setStatusAt(i, 'skipped');
        } else if (!res.ok) {
          setStatusAt(i, 'failed');
          setReplayResult({
            ok: false,
            msg: `Step ${i + 1} failed: ${res.error ?? res.status} (${step.label || step.selector})`,
          });
          failed = true;
          break;
        } else {
          setStatusAt(i, 'completed');
        }
      } catch (err) {
        setStatusAt(i, 'failed');
        setReplayResult({ ok: false, msg: `Step ${i + 1} failed: ${err instanceof Error ? err.message : 'Replay failed.'}` });
        failed = true;
        break;
      }

      if (i < steps.length - 1) await humanDelay();
    }

    if (!failed) {
      setReplayResult(
        abortRef.current
          ? { ok: false, msg: 'Replay aborted.' }
          : { ok: true, msg: `Replayed ${steps.length} step(s) successfully.` }
      );
    }
    setIsReplaying(false);
    setActiveStepIndex(null);
  };

  const handleQuickSend = async () => {
    if (isReplaying || !quickTo.trim() || (!quickMsg.trim() && !quickFile.trim())) return;
    const app = MESSAGING_APPS.find((a) => a.id === quickApp)!;
    const steps = buildUniversalMessageSteps(quickApp, quickTo, quickMsg, quickSubject, quickFile);
    setQuickSteps(steps);
    setSelectedId(QUICK_ID);
    if (pendingTrigger && pendingTrigger.workflowId === selectedId) {
      setPendingTrigger(null);
      clearPendingTrigger();
    }

    abortRef.current = false;
    setIsReplaying(true);
    setReplayResult(null);
    setStepStatuses(steps.map(() => 'pending'));

    let targetTabId: number | null = null;
    let savedSnapshot: Awaited<ReturnType<typeof openAppForExecution>>['snapshot'] = null;
    try {
      setStatusNote(
        runMode === 'background'
          ? `Opening ${app.label} in background window…`
          : `Opening ${app.label} in current tab…`
      );
      const opened = await openAppForExecution(app.url, runMode, runMode === 'current' && restoreAfter);
      targetTabId = opened.tabId;
      savedSnapshot = opened.snapshot;
    } catch (err) {
      setReplayResult({ ok: false, msg: err instanceof Error ? err.message : `Failed to open ${app.label}.` });
      setIsReplaying(false);
      return;
    }

    let failed = false;
    for (let i = 0; i < steps.length; i++) {
      if (abortRef.current) break;
      const step = steps[i];
      setActiveStepIndex(i);

      let confirmed = false;
      let expectedLabel: string | undefined;
      if (isHighStakesStep(step)) {
        if (runMode === 'background') await focusTabWindow(targetTabId);
        expectedLabel = (step.label || step.target?.text || step.target?.ariaLabel || '').trim() || undefined;
        setStatusAt(i, 'awaiting');
        confirmed = await waitForConfirmation(step, expectedLabel || step.selector);
        if (!confirmed || abortRef.current) {
          setStatusAt(i, 'failed');
          abortRef.current = true;
          break;
        }
      }

      setStatusAt(i, 'running');
      const aborted = () => abortRef.current;
      try {
        let res = await sendStepToTab(targetTabId, step, confirmed, aborted, 12000, expectedLabel);
        if (res.status === 'requires_confirmation' && !confirmed) {
          if (runMode === 'background') await focusTabWindow(targetTabId);
          const previewLabel = (res.matchedText || step.label || step.target?.text || '').trim();
          setStatusAt(i, 'awaiting');
          const ok = await waitForConfirmation(step, previewLabel || step.selector);
          if (!ok || abortRef.current) {
            setStatusAt(i, 'failed');
            abortRef.current = true;
            break;
          }
          setStatusAt(i, 'running');
          res = await sendStepToTab(targetTabId, step, true, aborted, 12000, previewLabel || undefined);
        }
        if (!res.ok) {
          setStatusAt(i, 'failed');
          setReplayResult({ ok: false, msg: `Step ${i + 1} failed: ${res.error ?? res.status} (${step.label || step.selector})` });
          failed = true;
          break;
        }
        setStatusAt(i, 'completed');
      } catch (err) {
        setStatusAt(i, 'failed');
        setReplayResult({ ok: false, msg: `Step ${i + 1} failed: ${err instanceof Error ? err.message : 'Replay failed.'}` });
        failed = true;
        break;
      }
      if (i < steps.length - 1) await humanDelay();
    }

    if (!failed && !abortRef.current && savedSnapshot && targetTabId !== null) {
      setStatusNote('Restoring previous page (scroll, video timestamp, drafts)…');
      await humanDelay();
      await restoreTabSnapshot(targetTabId, savedSnapshot);
    }

    if (!failed) {
      setReplayResult(
        abortRef.current
          ? { ok: false, msg: 'Replay aborted.' }
          : {
              ok: true,
              msg: savedSnapshot
                ? `Sent via ${app.label} and restored your previous page.`
                : `Sent via ${app.label} (${steps.length} steps).`,
            }
      );
    }
    setIsReplaying(false);
    setActiveStepIndex(null);
  };

  const handleExportWorkflow = (wf: WorkflowRecipe) => {
    const blob = new Blob([JSON.stringify(wf, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${wf.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'workflow'}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setStatusNote(`Exported "${wf.name}" as JSON.`);
  };

  const handleImportWorkflow = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as Partial<WorkflowRecipe>;
      if (!parsed.name || !Array.isArray(parsed.steps) || !parsed.steps.length) {
        throw new Error('Invalid workflow JSON (missing name or steps).');
      }
      const imported: WorkflowRecipe = {
        id: `wf-${Date.now()}`,
        name: parsed.name,
        urlPattern: parsed.urlPattern || '*://*/*',
        startUrl: parsed.startUrl,
        createdAt: parsed.createdAt ?? Date.now(),
        steps: parsed.steps.filter((s) => !isSensitiveStep(s)),
      };
      const next = await persistRecipe(imported);
      setWorkflows(next);
      setSelectedId(imported.id);
      setStatusNote(`Imported "${imported.name}" (${imported.steps.length} steps).`);
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : 'Failed to import workflow JSON.');
    }
  };

  const handleRenameSave = async (wf: WorkflowRecipe) => {
    const trimmed = editingName.trim();
    setEditingId(null);
    if (!trimmed || trimmed === wf.name) return;
    const next = workflows.map((w) => (w.id === wf.id ? { ...w, name: trimmed } : w));
    setWorkflows(next);
    await saveWorkflowOrder(next);
    setStatusNote(`Renamed to "${trimmed}".`);
  };

  const handleDropWorkflow = async (targetIdx: number) => {
    if (dragIdx === null || dragIdx === targetIdx) {
      setDragIdx(null);
      setDragOverIdx(null);
      return;
    }
    const next = [...workflows];
    const [moved] = next.splice(dragIdx, 1);
    next.splice(targetIdx, 0, moved);
    setWorkflows(next);
    setDragIdx(null);
    setDragOverIdx(null);
    await saveWorkflowOrder(next);
  };

  const openScheduleForm = (wf?: WorkflowRecipe) => {
    setCreateSchedOpen(true);
    setShowSchedules(false);
    setSchedPrompt(false);
    if (wf) {
      setSchedSource('recipe');
      setSchedRecipeId(wf.id);
    } else if (workflows[0]) {
      setSchedRecipeId((prev) => prev || workflows[0].id);
    }
  };

  const handleSaveSchedule = async () => {
    const hh = Math.max(0, parseInt(schedHours, 10) || 0);
    const mm = Math.max(0, Math.min(59, parseInt(schedMinutes, 10) || 0));
    const totalMins = Math.max(1, hh * 60 + mm);
    let sched: WorkflowSchedule;
    if (schedSource === 'quick_send') {
      if (!schedQuickTo.trim()) return;
      const app = MESSAGING_APPS.find((a) => a.id === schedQuickApp)!;
      sched = {
        id: `sched-${Date.now()}`,
        source: 'quick_send',
        workflowId: `quick-${schedQuickApp}-${Date.now()}`,
        workflowName: `${app.label} → ${schedQuickTo.trim()}`,
        quickSend: {
          appId: schedQuickApp,
          recipient: schedQuickTo.trim(),
          message: schedQuickMsg.trim(),
          subject: schedQuickSubject.trim() || undefined,
          filePath: schedQuickFile.trim() || undefined,
        },
        kind: schedKind,
        intervalMinutes: schedKind === 'interval' ? totalMins : undefined,
        time: schedKind !== 'interval' ? schedTime : undefined,
        days: schedKind === 'weekly' ? (schedDays.length ? schedDays : [1, 5]) : undefined,
        promptForInput: schedPrompt,
        enabled: true,
      };
    } else {
      const wf = workflows.find((w) => w.id === schedRecipeId) ?? workflows[0];
      if (!wf) return;
      sched = {
        id: `sched-${Date.now()}`,
        source: 'recipe',
        workflowId: wf.id,
        workflowName: wf.name,
        kind: schedKind,
        intervalMinutes: schedKind === 'interval' ? totalMins : undefined,
        time: schedKind !== 'interval' ? schedTime : undefined,
        days: schedKind === 'weekly' ? (schedDays.length ? schedDays : [1, 5]) : undefined,
        promptForInput: schedPrompt,
        enabled: true,
      };
    }
    const next = await saveSchedule(sched);
    setSchedules(next);
    setCreateSchedOpen(false);
    setShowSchedules(true);
    setStatusNote(`Scheduled "${sched.workflowName}" (${formatScheduleSummary(sched)}).`);
  };

  const handleDeleteSchedule = async (id: string) => {
    const next = await deleteSchedule(id);
    setSchedules(next);
  };

  const handleRunDailyBriefing = async () => {
    if (briefingLoading || isReplaying) return;
    setBriefingLoading(true);
    setIsReplaying(true);
    setBriefing(null);
    setReplayResult(null);
    setStepStatuses(['pending', 'pending', 'pending']);
    setStatusNote('Starting Daily Briefing in background…');
    try {
      const data = await runDailyBriefing((msg, stepIdx) => {
        setStatusNote(msg);
        if (stepIdx !== undefined) {
          setActiveStepIndex(stepIdx);
          setStepStatuses([0, 1, 2].map((i) => (i < stepIdx ? 'completed' : i === stepIdx ? 'running' : 'pending')));
        }
      });
      setStepStatuses(['completed', 'completed', 'completed']);
      setBriefing(data);
      setStatusNote('Daily Briefing ready.');
      setReplayResult({ ok: true, msg: 'Daily Briefing completed (3 steps).' });
    } catch (err) {
      setReplayResult({ ok: false, msg: err instanceof Error ? err.message : 'Daily Briefing failed.' });
    }
    setActiveStepIndex(null);
    setIsReplaying(false);
    setBriefingLoading(false);
  };

  const handleAbort = () => {
    abortRef.current = true;
    confirmResolverRef.current?.(false);
  };

  const handleSave = async () => {
    const name = recipeName.trim();
    if (!name || !recordedSteps.length) return;
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const recipe = buildRecipe(name, recordedSteps, recordedStart ?? tab?.url);
      const next = await persistRecipe(recipe);
      setWorkflows(next);
      setSelectedId(recipe.id);
      setRecordedSteps([]);
      setRecipeName('');
      setStatusNote(`Saved "${name}" to local vault.`);
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : 'Failed to save workflow.');
    }
  };

  const statusIcon = (s: StepStatus | undefined) => {
    switch (s) {
      case 'running':
        return <Loader2 className="h-3.5 w-3.5 text-[#331E6D] animate-spin" />;
      case 'completed':
        return <CheckCircle2 className="h-3.5 w-3.5 text-[#059669]" />;
      case 'failed':
        return <XCircle className="h-3.5 w-3.5 text-[#DC2626]" />;
      case 'awaiting':
        return <AlertTriangle className="h-3.5 w-3.5 text-[#D97706]" />;
      case 'skipped':
        return <ShieldCheck className="h-3.5 w-3.5 text-[#64748B]" />;
      default:
        return <Circle className="h-3.5 w-3.5 text-[#CBD5E1]" />;
    }
  };

  const rowClass = (s: StepStatus | undefined, active: boolean) => {
    if (s === 'failed') return 'border-[#FCA5A5] bg-[#FEF2F2]';
    if (s === 'completed') return 'border-[#A7F3D0] bg-[#ECFDF5]/60';
    if (s === 'awaiting') return 'border-[#FCD34D] bg-[#FFFBEB]';
    if (active || s === 'running') return 'border-[#331E6D] bg-[#F3F0FF]/70';
    return 'border-[#E2E8F0] bg-[#F8F9FC]';
  };

  return (
    <div className="space-y-3.5">
      <div className="rounded-xl border border-[#E2E8F0] bg-white p-4 shadow-xs space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <span className="text-[10px] font-bold uppercase tracking-wider text-[#331E6D]">
              Automated Tasks
            </span>
            <h2 className="text-sm font-bold text-[#1E1B4B] mt-0.5">Saved Local Workflows</h2>
          </div>
          <div className="flex items-center gap-1.5">
            <input
              ref={importInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleImportWorkflow}
              className="hidden"
            />
            <button
              type="button"
              disabled={isReplaying}
              onClick={() => importInputRef.current?.click()}
              title="Import workflow JSON"
              className="inline-flex items-center gap-1 rounded-full border border-[#E2E8F0] bg-[#F8F9FC] px-2 py-0.5 text-[10px] font-bold text-[#331E6D] hover:bg-[#F3F0FF] cursor-pointer disabled:opacity-40"
            >
              <Upload className="h-3 w-3" /> Import
            </button>
            <span className="inline-flex items-center gap-1 rounded-full bg-[#ECFDF5] border border-[#A7F3D0] px-2 py-0.5 text-[10px] font-bold text-[#059669]">
              <Zap className="h-3 w-3" /> ₹0 Tokens
            </span>
          </div>
        </div>

        <div className="rounded-xl border border-[#E2E8F0] bg-[#F8F9FC] p-2.5 space-y-2">
          <button
            type="button"
            onClick={() => setQuickOpen((v) => !v)}
            className="w-full flex items-center justify-between text-[11px] font-bold text-[#331E6D] cursor-pointer"
          >
            <span>Quick Send Message (Any App • 0 Recordings)</span>
            <span className="text-[10px] text-[#64748B]">{quickOpen ? 'Hide' : 'Open'}</span>
          </button>
          {quickOpen && (
            <div className="space-y-1.5 pt-1">
              <select
                disabled={isReplaying}
                value={quickApp}
                onChange={(e) => setQuickApp(e.target.value as MessagingAppId)}
                className="w-full rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] text-[#1E1B4B] outline-none focus:border-[#331E6D]"
              >
                {VISIBLE_QUICK_APPS.map((a) => (
                  <option key={a.id} value={a.id}>{a.label}</option>
                ))}
              </select>
              <input
                type="text"
                disabled={isReplaying}
                value={quickTo}
                onChange={(e) => setQuickTo(e.target.value)}
                placeholder={quickApp === 'gmail' ? 'Recipient email (e.g. xyz@gmail.com)' : 'Recipient name (e.g. Madhu)'}
                className="w-full rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] text-[#1E1B4B] outline-none focus:border-[#331E6D]"
              />
              {quickApp === 'gmail' && (
                <input
                  type="text"
                  disabled={isReplaying}
                  value={quickSubject}
                  onChange={(e) => setQuickSubject(e.target.value)}
                  placeholder="Subject (optional)"
                  className="w-full rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] text-[#1E1B4B] outline-none focus:border-[#331E6D]"
                />
              )}
              <div className="space-y-1">
                <div className="flex items-start gap-1.5">
                  <textarea
                    rows={3}
                    disabled={isReplaying}
                    value={quickMsg}
                    onChange={(e) => setQuickMsg(e.target.value)}
                    placeholder="Message (supports multiple lines / paragraphs)"
                    className="flex-1 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] text-[#1E1B4B] outline-none focus:border-[#331E6D] resize-y"
                  />
                  <VoiceInputButton
                    language={language}
                    compact
                    onTranscript={(text) => setQuickMsg((prev) => (prev ? `${prev} ${text}` : text))}
                    onStatusChange={setQuickVoiceStatus}
                  />
                </div>
                {quickVoiceStatus && (
                  <p className="text-[10px] font-medium text-[#331E6D] px-0.5 truncate">
                    {quickVoiceStatus}
                  </p>
                )}
              </div>
              <input
                type="text"
                disabled={isReplaying}
                value={quickFile}
                onChange={(e) => setQuickFile(e.target.value)}
                placeholder="Attach local file path (optional, e.g. C:\path\file.pdf)"
                className="w-full rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] text-[#1E1B4B] outline-none focus:border-[#331E6D]"
              />
              <div className="flex gap-1 rounded-lg bg-[#F1F5F9] p-0.5 text-[10px] font-semibold">
                <button
                  type="button"
                  disabled={isReplaying}
                  onClick={() => setRunMode('background')}
                  className={`flex-1 rounded-md py-1 cursor-pointer transition-all ${
                    runMode === 'background' ? 'bg-white text-[#331E6D] shadow-xs font-bold' : 'text-[#475569]'
                  }`}
                >
                  Background (Multitask)
                </button>
                <button
                  type="button"
                  disabled={isReplaying}
                  onClick={() => setRunMode('current')}
                  className={`flex-1 rounded-md py-1 cursor-pointer transition-all ${
                    runMode === 'current' ? 'bg-white text-[#331E6D] shadow-xs font-bold' : 'text-[#475569]'
                  }`}
                >
                  Current Tab
                </button>
              </div>
              {runMode === 'current' && (
                <label className="flex items-center gap-1.5 text-[10px] text-[#475569] cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={isReplaying}
                    checked={restoreAfter}
                    onChange={(e) => setRestoreAfter(e.target.checked)}
                    className="rounded border-[#CBD5E1]"
                  />
                  <span>Return &amp; restore previous page (scroll, video time, drafts)</span>
                </label>
              )}
              <button
                type="button"
                disabled={isReplaying || !quickTo.trim() || (!quickMsg.trim() && !quickFile.trim())}
                onClick={handleQuickSend}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#331E6D] px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Play className="h-3 w-3" /> Send via {MESSAGING_APPS.find((a) => a.id === quickApp)?.label}
              </button>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={handleToggleRecording}
          disabled={isReplaying}
          className={`w-full inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold text-white shadow-sm cursor-pointer transition-all disabled:opacity-50 disabled:cursor-not-allowed ${recording ? 'bg-[#DC2626] hover:bg-[#B91C1C]' : 'pp-cta-gradient'
            }`}
        >
          {recording ? (
            <>
              <Square className="h-3.5 w-3.5 fill-current" /> Stop Recording ({liveCount} captured)
            </>
          ) : (
            <>
              <CircleDot className="h-3.5 w-3.5" /> Record Steps on Active Tab
            </>
          )}
        </button>

        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            disabled={isReplaying}
            onClick={() => {
              if (createSchedOpen) setCreateSchedOpen(false);
              else openScheduleForm();
            }}
            className={`inline-flex items-center justify-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11px] font-bold cursor-pointer transition-all disabled:opacity-40 ${
              createSchedOpen
                ? 'border-[#331E6D] bg-[#331E6D] text-white'
                : 'border-[#E2E8F0] bg-[#F8F9FC] text-[#331E6D] hover:bg-[#F3F0FF]'
            }`}
          >
            <Clock className="h-3.5 w-3.5" /> Create Schedule
          </button>
          <button
            type="button"
            disabled={isReplaying}
            onClick={() => {
              setShowSchedules((v) => !v);
              setCreateSchedOpen(false);
            }}
            className={`inline-flex items-center justify-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11px] font-bold cursor-pointer transition-all disabled:opacity-40 ${
              showSchedules
                ? 'border-[#331E6D] bg-[#331E6D] text-white'
                : 'border-[#E2E8F0] bg-[#F8F9FC] text-[#331E6D] hover:bg-[#F3F0FF]'
            }`}
          >
            <Clock className="h-3.5 w-3.5" /> Show Schedules ({schedules.length})
          </button>
        </div>

        {briefing && (
          <div className="rounded-xl border border-[#331E6D] bg-white p-3 shadow-sm space-y-2 text-[11px]">
            <div className="flex items-center justify-between">
              <span className="font-bold text-[#331E6D]">Daily Briefing</span>
              <button
                type="button"
                onClick={() => setBriefing(null)}
                className="text-[10px] font-semibold text-[#64748B] hover:text-[#1E1B4B] cursor-pointer"
              >
                Close
              </button>
            </div>
            <div className="space-y-1">
              <div className="font-bold text-[#1E1B4B]">1. Today&apos;s Schedule:</div>
              {briefing.schedule.length ? (
                <ul className="list-disc pl-4 text-[#475569] space-y-0.5">
                  {briefing.schedule.map((item, idx) => (
                    <li key={`cal-${idx}`}>{item}</li>
                  ))}
                </ul>
              ) : (
                <div className="text-[#64748B] pl-2">No events found for today.</div>
              )}
            </div>
            <div className="space-y-1">
              <div className="font-bold text-[#1E1B4B]">2. Weather Today:</div>
              <ul className="list-disc pl-4 text-[#475569] space-y-0.5">
                {briefing.weather.split('\n').filter(Boolean).map((line, idx) => (
                  <li key={`w-${idx}`}>{line}</li>
                ))}
              </ul>
            </div>
            <div className="space-y-1">
              <div className="font-bold text-[#1E1B4B]">3. Assignment Deadlines:</div>
              {briefing.deadlines.length ? (
                <ul className="list-disc pl-4 text-[#475569] space-y-0.5">
                  {briefing.deadlines.map((item, idx) => (
                    <li key={`dl-${idx}`}>{item}</li>
                  ))}
                </ul>
              ) : (
                <div className="text-[#64748B] pl-2">No pending assignments found.</div>
              )}
            </div>
          </div>
        )}

        {createSchedOpen && (
          <div className="rounded-xl border border-[#331E6D]/30 bg-[#F3F0FF]/50 p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold text-[#331E6D]">Create Schedule</span>
              <button
                type="button"
                onClick={() => setCreateSchedOpen(false)}
                className="text-[10px] text-[#64748B] hover:text-[#1E1B4B] cursor-pointer"
              >
                Close
              </button>
            </div>
            <div className="flex gap-1 rounded-lg bg-white p-0.5 text-[10px] font-semibold border border-[#E2E8F0]">
              <button
                type="button"
                onClick={() => setSchedSource('recipe')}
                className={`flex-1 rounded-md py-1 cursor-pointer ${
                  schedSource === 'recipe' ? 'bg-[#331E6D] text-white font-bold' : 'text-[#475569]'
                }`}
              >
                Saved Workflow
              </button>
              <button
                type="button"
                onClick={() => setSchedSource('quick_send')}
                className={`flex-1 rounded-md py-1 cursor-pointer ${
                  schedSource === 'quick_send' ? 'bg-[#331E6D] text-white font-bold' : 'text-[#475569]'
                }`}
              >
                Quick Send Message
              </button>
            </div>

            {schedSource === 'recipe' ? (
              <select
                value={schedRecipeId || workflows[0]?.id || ''}
                onChange={(e) => {
                  setSchedRecipeId(e.target.value);
                  const w = workflows.find((x) => x.id === e.target.value);
                  if (w) setSchedPrompt(workflowHasEditableInputs(w));
                }}
                className="w-full rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] text-[#1E1B4B] outline-none focus:border-[#331E6D]"
              >
                {workflows.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.steps.length} steps)
                  </option>
                ))}
              </select>
            ) : (
              <div className="space-y-1.5">
                <select
                  value={schedQuickApp}
                  onChange={(e) => setSchedQuickApp(e.target.value as MessagingAppId)}
                  className="w-full rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] text-[#1E1B4B] outline-none focus:border-[#331E6D]"
                >
                  {VISIBLE_QUICK_APPS.map((a) => (
                    <option key={a.id} value={a.id}>{a.label}</option>
                  ))}
                </select>
                <input
                  type="text"
                  value={schedQuickTo}
                  onChange={(e) => setSchedQuickTo(e.target.value)}
                  placeholder={schedQuickApp === 'gmail' ? 'Recipient email' : 'Recipient name'}
                  className="w-full rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] text-[#1E1B4B] outline-none focus:border-[#331E6D]"
                />
                {schedQuickApp === 'gmail' && (
                  <input
                    type="text"
                    value={schedQuickSubject}
                    onChange={(e) => setSchedQuickSubject(e.target.value)}
                    placeholder="Subject (optional)"
                    className="w-full rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] text-[#1E1B4B] outline-none focus:border-[#331E6D]"
                  />
                )}
                <textarea
                  rows={2}
                  value={schedQuickMsg}
                  onChange={(e) => setSchedQuickMsg(e.target.value)}
                  placeholder="Message (leave blank if prompting at trigger time)"
                  className="w-full rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] text-[#1E1B4B] outline-none focus:border-[#331E6D] resize-y"
                />
                <input
                  type="text"
                  value={schedQuickFile}
                  onChange={(e) => setSchedQuickFile(e.target.value)}
                  placeholder="Attach local file path (optional)"
                  className="w-full rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] text-[#1E1B4B] outline-none focus:border-[#331E6D]"
                />
              </div>
            )}

            <div className="flex gap-1 rounded-lg bg-white p-0.5 text-[10px] font-semibold border border-[#E2E8F0]">
              {(['interval', 'daily', 'weekly'] as ScheduleKind[]).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setSchedKind(k)}
                  className={`flex-1 rounded-md py-1 cursor-pointer ${
                    schedKind === k ? 'bg-[#331E6D] text-white font-bold' : 'text-[#475569]'
                  }`}
                >
                  {k === 'interval' ? 'Every HH:MM' : k === 'daily' ? 'Daily' : 'Weekly'}
                </button>
              ))}
            </div>
            {schedKind === 'interval' ? (
              <div className="flex items-center gap-1.5 text-[11px] text-[#1E1B4B]">
                <span>Repeat every</span>
                <input
                  type="number"
                  min="0"
                  max="99"
                  value={schedHours}
                  onChange={(e) => setSchedHours(e.target.value)}
                  placeholder="HH"
                  className="w-12 rounded-lg border border-[#E2E8F0] bg-white px-2 py-1 text-center font-mono text-[11px] outline-none focus:border-[#331E6D]"
                />
                <span className="font-bold">:</span>
                <input
                  type="number"
                  min="0"
                  max="59"
                  value={schedMinutes}
                  onChange={(e) => setSchedMinutes(e.target.value)}
                  placeholder="MM"
                  className="w-12 rounded-lg border border-[#E2E8F0] bg-white px-2 py-1 text-center font-mono text-[11px] outline-none focus:border-[#331E6D]"
                />
                <span className="text-[10px] text-[#64748B]">(hh : mm)</span>
              </div>
            ) : (
              <div className="space-y-1.5">
                <label className="flex items-center gap-2 text-[11px] text-[#1E1B4B]">
                  <span>Time</span>
                  <input
                    type="time"
                    value={schedTime}
                    onChange={(e) => setSchedTime(e.target.value)}
                    className="rounded-lg border border-[#E2E8F0] bg-white px-2 py-1 text-[11px] outline-none focus:border-[#331E6D]"
                  />
                </label>
                {schedKind === 'weekly' && (
                  <div className="flex gap-1 flex-wrap">
                    {DAY_LABELS.map((lbl, idx) => {
                      const active = schedDays.includes(idx);
                      return (
                        <button
                          key={lbl}
                          type="button"
                          onClick={() =>
                            setSchedDays((prev) =>
                              prev.includes(idx) ? prev.filter((d) => d !== idx) : [...prev, idx].sort()
                            )
                          }
                          className={`rounded-md px-2 py-0.5 text-[10px] font-semibold border cursor-pointer ${
                            active
                              ? 'border-[#331E6D] bg-[#331E6D] text-white'
                              : 'border-[#E2E8F0] bg-white text-[#475569]'
                          }`}
                        >
                          {lbl}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
            <label className="flex items-center gap-1.5 text-[10px] text-[#475569] cursor-pointer">
              <input
                type="checkbox"
                checked={schedPrompt}
                onChange={(e) => setSchedPrompt(e.target.checked)}
              />
              <span>Prompt me for message / file at scheduled time (unchecked = auto-run in background)</span>
            </label>
            <button
              type="button"
              disabled={schedSource === 'quick_send' ? !schedQuickTo.trim() : workflows.length === 0}
              onClick={handleSaveSchedule}
              className="w-full rounded-lg bg-[#331E6D] py-1.5 text-[11px] font-bold text-white cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Save Schedule
            </button>
          </div>
        )}

        {showSchedules && (
          <div className="rounded-xl border border-[#E2E8F0] bg-[#F8F9FC] p-2.5 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold uppercase tracking-wider text-[#331E6D]">
                Saved Schedules ({schedules.length})
              </span>
              <button
                type="button"
                onClick={() => setShowSchedules(false)}
                className="text-[10px] text-[#64748B] hover:text-[#1E1B4B] cursor-pointer"
              >
                Hide
              </button>
            </div>
            {schedules.length === 0 ? (
              <div className="text-[10px] text-[#64748B] py-1">No schedules created yet.</div>
            ) : (
              schedules.map((sc) => (
                <div
                  key={sc.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-[10px]"
                >
                  <div className="min-w-0">
                    <div className="font-bold text-[#1E1B4B] truncate">
                      {sc.workflowName}
                    </div>
                    <div className="text-[#64748B]">
                      {sc.source === 'quick_send' ? 'Quick Send' : 'Workflow'} • {formatScheduleSummary(sc)} •{' '}
                      {sc.promptForInput ? 'Prompt' : 'Auto-BG'}
                    </div>
                    <div className="mt-0.5 font-mono text-[10px] font-semibold text-[#331E6D]">
                      Next run in {formatCountdown(sc.nextRunAt, nowMs)}
                    </div>
                  </div>
                  <button
                    type="button"
                    title="Remove schedule"
                    onClick={() => handleDeleteSchedule(sc.id)}
                    className="rounded p-1 text-[#94A3B8] hover:bg-[#FEF2F2] hover:text-[#DC2626] cursor-pointer shrink-0"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        )}

        {statusNote && (
          <div className="rounded-lg border border-[#E2E8F0] bg-[#F8F9FC] px-3 py-2 text-[11px] font-medium text-[#331E6D]">
            {statusNote}
          </div>
        )}

        {recordedSteps.length > 0 && !recording && (
          <div
            onClick={() => !isReplaying && setSelectedId(RECORDED_ID)}
            className={`rounded-xl border p-3 space-y-2 cursor-pointer transition-all ${selectedId === RECORDED_ID ? 'border-[#331E6D] bg-[#F3F0FF]/50' : 'border-[#E2E8F0] bg-[#F8F9FC]'
              }`}
          >
            <div className="flex items-center justify-between">
              <div className="text-xs font-bold text-[#1E1B4B]">Unsaved Recording</div>
              <span className="rounded-md bg-white border border-[#E2E8F0] px-1.5 py-0.5 text-[10px] font-semibold text-[#475569]">
                {recordedSteps.length} steps
              </span>
            </div>
            <div className="flex gap-1.5" onClick={(e) => e.stopPropagation()}>
              <input
                type="text"
                value={recipeName}
                onChange={(e) => setRecipeName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleSave()}
                placeholder="Workflow name, e.g. Search on Amazon"
                className="flex-1 min-w-0 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-[11px] text-[#1E1B4B] outline-none focus:border-[#331E6D]"
              />
              <button
                type="button"
                onClick={handleSave}
                disabled={!recipeName.trim()}
                className="inline-flex items-center gap-1 rounded-lg bg-[#331E6D] px-2.5 py-1.5 text-[11px] font-bold text-white cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Save className="h-3 w-3" /> Save
              </button>
            </div>
          </div>
        )}

        <div className="space-y-2">
          {workflows.map((wf, idx) => (
            <div
              key={wf.id}
              draggable={!isReplaying && editingId !== wf.id}
              onDragStart={() => setDragIdx(idx)}
              onDragOver={(e) => {
                e.preventDefault();
                if (dragOverIdx !== idx) setDragOverIdx(idx);
              }}
              onDragLeave={() => {
                if (dragOverIdx === idx) setDragOverIdx(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                handleDropWorkflow(idx);
              }}
              onDragEnd={() => {
                setDragIdx(null);
                setDragOverIdx(null);
              }}
              onClick={() => !isReplaying && editingId !== wf.id && setSelectedId(wf.id)}
              className={`rounded-xl border p-3 cursor-pointer transition-all ${
                dragOverIdx === idx && dragIdx !== idx
                  ? 'border-[#331E6D] border-dashed bg-[#F3F0FF]/80'
                  : selectedId === wf.id
                    ? 'border-[#331E6D] bg-[#F3F0FF]/50'
                    : 'border-[#E2E8F0] bg-[#F8F9FC]'
              } ${dragIdx === idx ? 'opacity-50' : ''}`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0 flex-1">
                  <span
                    title="Drag to reorder"
                    className="text-[#94A3B8] hover:text-[#331E6D] cursor-grab active:cursor-grabbing shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <GripVertical className="h-3.5 w-3.5" />
                  </span>
                  {editingId === wf.id ? (
                    <div className="flex items-center gap-1 flex-1 min-w-0" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="text"
                        autoFocus
                        value={editingName}
                        onChange={(e) => setEditingName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') handleRenameSave(wf);
                          if (e.key === 'Escape') setEditingId(null);
                        }}
                        onBlur={() => handleRenameSave(wf)}
                        className="flex-1 min-w-0 rounded border border-[#331E6D] bg-white px-1.5 py-0.5 text-xs font-bold text-[#1E1B4B] outline-none"
                      />
                      <button
                        type="button"
                        title="Save name"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => handleRenameSave(wf)}
                        className="rounded p-1 text-[#059669] hover:bg-[#ECFDF5] cursor-pointer"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : (
                    <div className="text-xs font-bold text-[#1E1B4B] truncate">{wf.name}</div>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <span className="rounded-md bg-white border border-[#E2E8F0] px-1.5 py-0.5 text-[10px] font-semibold text-[#475569]">
                    {wf.steps.length} steps
                  </span>
                  <button
                    type="button"
                    title="Rename workflow"
                    disabled={isReplaying}
                    onClick={(e) => {
                      e.stopPropagation();
                      setEditingId(wf.id);
                      setEditingName(wf.name);
                    }}
                    className="rounded-md p-1 text-[#94A3B8] hover:bg-[#F3F0FF] hover:text-[#331E6D] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    title="Export workflow JSON"
                    disabled={isReplaying}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleExportWorkflow(wf);
                    }}
                    className="rounded-md p-1 text-[#94A3B8] hover:bg-[#F3F0FF] hover:text-[#331E6D] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <Download className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    title="Delete workflow"
                    disabled={isReplaying}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDelete(wf);
                    }}
                    className="rounded-md p-1 text-[#94A3B8] hover:bg-[#FEF2F2] hover:text-[#DC2626] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              <div className="mt-0.5 pl-5 font-mono text-[10px] text-[#64748B] truncate">{wf.urlPattern}</div>
            </div>
          ))}
        </div>

        {pendingTrigger && (
          <div className="rounded-xl border border-[#FCD34D] bg-[#FFFBEB] p-2.5 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold text-[#92400E]">
                Scheduled Run Due: {pendingTrigger.workflowName}
              </span>
              <button
                type="button"
                onClick={() => {
                  setPendingTrigger(null);
                  clearPendingTrigger();
                }}
                className="text-[10px] font-semibold text-[#92400E] underline cursor-pointer"
              >
                Dismiss
              </button>
            </div>
            <div className="text-[10px] text-[#B45309]">
              Enter your message / file below in Customize Before Replay, then click Run Replay.
            </div>
          </div>
        )}

        {recording && liveSteps.length > 0 && (
          <div className="space-y-1">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#DC2626]">
              Recording… {liveSteps.length} action(s)
            </div>
            {liveSteps.map((s, idx) => (
              <div key={`live-${idx}`} className="flex items-center gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8F9FC] px-2.5 py-1.5 text-[10px]">
                <span className="font-bold uppercase text-[#331E6D]">{s.action}</span>
                <span className="text-[#1E1B4B] truncate">{s.label || s.selector}{s.value && s.action !== 'check' ? ` → ${s.value}` : ''}</span>
              </div>
            ))}
          </div>
        )}

        {activeSteps.length > 0 && (() => {
          let seenTargetClick = false;
          const hasUploadStep = activeSteps.some((st) => st.action === 'upload');
          const customizable = activeSteps
            .map((s, idx) => {
              if (s.action === 'fill' && !isSensitiveStep(s)) {
                return { idx, kind: 'fill' as const, fieldLabel: s.label || 'Message / Text', defaultVal: s.value ?? '' };
              }
              if (s.action === 'upload') {
                return {
                  idx,
                  kind: 'upload' as const,
                  fieldLabel: s.label ? `File Path (${s.label})` : 'File Path (local)',
                  defaultVal: s.filePath ?? s.value ?? '',
                };
              }
              const isMessagingUrl = Boolean(s.url && /\/(messaging|messages|chat|dm)/i.test(s.url));
              const isPortalUrl = Boolean(s.url && /(lms|moodle|classroom|portal|assignment|course|submit)/i.test(s.url));
              const isGenericControl =
                /^(write a message|type a message|send|messaging|messages|close|attach|attach files|emoji|add or create|file|browse|upload|choose file|hand in|turn in|resubmit|submit|mark as done|classwork|stream|to-do|google apps|gmail|compose)$/i.test(
                  (s.label || '').trim()
                );
              if (
                s.action === 'click' &&
                !isHighStakesStep(s) &&
                s.target?.role !== 'textbox' &&
                !isGenericControl &&
                (Boolean(s.targetText) || (!seenTargetClick && (isMessagingUrl || isPortalUrl || hasUploadStep)))
              ) {
                seenTargetClick = true;
                return {
                  idx,
                  kind: 'click' as const,
                  fieldLabel: isMessagingUrl ? 'Recipient / User' : 'Assignment / Target Item',
                  defaultVal: s.targetText || s.label || s.target?.text || '',
                };
              }
              return null;
            })
            .filter((x): x is NonNullable<typeof x> => x !== null);

          return (
            <div className="space-y-2">
              {selectedId !== QUICK_ID && customizable.length > 0 && (
                <div className="rounded-xl border border-[#E2E8F0] bg-[#F8F9FC] p-2.5 space-y-2">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-[#331E6D]">
                    Customize Before Replay
                  </div>
                  {customizable.map((item) => (
                    <label key={`ov-${item.idx}`} className="block space-y-0.5">
                      <span className="text-[10px] font-semibold text-[#475569]">{item.fieldLabel}</span>
                      {item.kind === 'fill' ? (
                        <textarea
                          rows={2}
                          disabled={isReplaying}
                          value={stepOverrides[item.idx] ?? item.defaultVal}
                          onChange={(e) =>
                            setStepOverrides((prev) => ({ ...prev, [item.idx]: e.target.value }))
                          }
                          placeholder="Enter text / paragraph to type…"
                          className="w-full rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] text-[#1E1B4B] outline-none focus:border-[#331E6D] disabled:opacity-60 resize-y"
                        />
                      ) : (
                        <input
                          type="text"
                          disabled={isReplaying}
                          value={stepOverrides[item.idx] ?? item.defaultVal}
                          onChange={(e) =>
                            setStepOverrides((prev) => ({ ...prev, [item.idx]: e.target.value }))
                          }
                          placeholder={
                            item.kind === 'upload'
                              ? 'Enter local file path, e.g. C:\\path\\to\\file.pdf'
                              : 'Enter target item / assignment / user name…'
                          }
                          className="w-full rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] text-[#1E1B4B] outline-none focus:border-[#331E6D] disabled:opacity-60"
                        />
                      )}
                    </label>
                  ))}
                </div>
              )}

              <div className="space-y-1">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[#64748B]">
                  Steps to Replay ({activeSteps.length})
                </div>
                {activeSteps.map((s, idx) => {
                  const st = stepStatuses[idx];
                  return (
                    <div
                      key={`${s.selector}-${idx}`}
                      className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[10px] transition-all ${rowClass(
                        st,
                        activeStepIndex === idx
                      )}`}
                    >
                      {statusIcon(st)}
                      <span className="font-bold uppercase text-[#331E6D]">{s.action}</span>
                      <span className="text-[#1E1B4B] truncate">
                        {s.label || s.selector}
                        {s.action === 'fill' && (stepOverrides[idx] ?? s.value) ? `: ${stepOverrides[idx] ?? s.value}` : ''}
                      </span>
                      {isHighStakesStep(s) && (
                        <span className="ml-auto rounded bg-[#FEF3C7] px-1 text-[9px] font-bold text-[#B45309]">
                          GATED
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })()}

        {pendingConfirm && (
          <div className="rounded-xl border border-[#FCD34D] bg-[#FFFBEB] p-3 space-y-2">
            <div className="flex items-start justify-between gap-2 text-[11px] text-[#92400E]">
              <div className="flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 text-[#D97706] shrink-0 mt-0.5" />
                <span>
                  <strong>High-stakes action:</strong> “{pendingConfirm.expectedLabel}”. This may
                  submit data or place an order. Surfie will re-verify this button right before clicking.
                </span>
              </div>
              <ReadAloudButton
                text={`Safety Gate confirmation required. High-stakes action: ${pendingConfirm.expectedLabel}. Confirm to execute or cancel to stop.`}
                language={language}
                compact
              />
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => confirmResolverRef.current?.(true)}
                className="flex-1 rounded-lg bg-[#059669] hover:bg-[#047857] px-2 py-1.5 text-[11px] font-bold text-white cursor-pointer"
              >
                Confirm Execution
              </button>
              <button
                type="button"
                onClick={() => confirmResolverRef.current?.(false)}
                className="flex-1 rounded-lg border border-[#E2E8F0] bg-white px-2 py-1.5 text-[11px] font-bold text-[#475569] cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {replayResult && !isReplaying && (
          <div
            className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-[11px] font-medium ${replayResult.ok
              ? 'border-[#A7F3D0] bg-[#ECFDF5] text-[#065F46]'
              : 'border-[#FCA5A5] bg-[#FEF2F2] text-[#B91C1C]'
              }`}
          >
            <span className="min-w-0 flex-1">{replayResult.msg}</span>
            <ReadAloudButton text={replayResult.msg} language={language} compact />
          </div>
        )}

        <div className="rounded-xl border border-[#A7F3D0] bg-[#ECFDF5]/60 p-3 flex items-start gap-2 text-[11px] text-[#065F46]">
          <ShieldCheck className="h-4 w-4 text-[#059669] shrink-0 mt-0.5" />
          <span>
            <strong>Safety Gate Enforced:</strong> <code className="font-mono">REPLAY_STEP</code> skips passwords and
            blocks final Submit clicks unless <code className="font-mono">confirmed: true</code>.
          </span>
        </div>

        {isReplaying ? (
          <button
            type="button"
            onClick={handleAbort}
            className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#DC2626] hover:bg-[#B91C1C] px-3 py-2 text-xs font-bold text-white cursor-pointer"
          >
            <Square className="h-3.5 w-3.5 fill-current" /> Abort / Stop Replay
          </button>
        ) : (
          <button
            type="button"
            onClick={handleStartReplay}
            disabled={!activeSteps.length || recording}
            className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl pp-cta-gradient px-3 py-2 text-xs font-bold text-white shadow-sm cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Play className="h-3.5 w-3.5" /> Run Replay ({activeSteps.length} steps)
          </button>
        )}
      </div>
    </div>
  );
};
