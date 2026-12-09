// Shared conversation run-status classification (status enum values are unverified; mapping kept as-is).
export const isTerminalReason = (r) => [1, 2, 3, 6, 11].includes(r);

export function isExcludedSummary(s) {
  if (!s || typeof s !== 'object') return false;
  if (s.trajectoryType === 23 || s.trajectoryMetadata?.trajectoryType === 23 || s.trajectoryType === 'TRAJECTORY_TYPE_BACKGROUND') return true;
  if (s.annotations?.archived === true || s.archived === true) return true;
  if (s.killed === true || s.annotations?.killed === true) return true;
  return false;
}

export function classifyStatus(s) {
  if (!s || typeof s !== 'object' || isExcludedSummary(s)) return null;

  const raw = s.status ?? s.runStatus;
  const termReason = s.executorMetadata?.terminationReason ?? s.latestExecutorTerminationReason ?? s.terminationReason;

  if (
    (Array.isArray(s.waitingSteps) && s.waitingSteps.length > 0) ||
    s.waitingForUser === true ||
    s.hasPendingApproval === true ||
    s.pendingApproval === true ||
    raw === 'CASCADE_RUN_STATUS_WAITING_FOR_USER' ||
    raw === 'WAITING_FOR_USER'
  ) return 'waiting';

  if (
    s.isStopping === true ||
    raw === 3 ||
    raw === 'CASCADE_RUN_STATUS_STOPPING' ||
    raw === 'STOPPING'
  ) return 'stopping';

  if (
    s.isRunning === true ||
    raw === 2 ||
    raw === 4 ||
    raw === 'CASCADE_RUN_STATUS_RUNNING' ||
    raw === 'RUNNING' ||
    (raw === 1 && !isTerminalReason(termReason) && Boolean(s.notFullyIdle)) ||
    Boolean(s.hasRunningSubagents || s.hasActiveChildren)
  ) return 'running';

  return null;
}

// message-edit style busy check helper.
export function isBusyStatus(s) {
  const c = classifyStatus(s);
  return c === 'running' || c === 'waiting' || c === 'stopping';
}
