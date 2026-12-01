// The report of a failed admin action (decision 125) is posted to `/admin-action-failed`: it is not a signed document. The stubs of the flow tests keep it apart from `sent`, so that
// "nothing was posted" keeps its meaning (nothing signed, nothing delivered) and the reports can be read on their own.

const reports: Array<{ path: string; body: unknown }> = [];

/** True when `path` is the audit report: it was kept, the stub answers ok and records nothing else. */
export function recordAuditReport(path: string, body: unknown): boolean {
  if (path !== '/admin-action-failed') {
    return false;
  }
  reports.push({ path, body });
  return true;
}

/** The reports since the last call, oldest first. */
export function takeAuditReports(): Array<{ path: string; body: unknown }> {
  return reports.splice(0);
}
