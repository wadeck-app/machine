// The scenario `activity-several`: the Activity page with one row of every outcome the backend (src/backend/activity.ts) produces, long texts included. Made-up data only.
// The shape is the `ActivityPageData` of dsl-lib-machine (the answer of GET /api/modules/machine/activity). BROWSER-SAFE: no import.

export interface ActivityRowSeed {
  key: string;
  ts: string;
  whenText: string;
  direction: 'sent' | 'received';
  directionText: string;
  fromText: string;
  toText: string;
  shell: string;
  command: string;
  outcome: string;
  resultText: string;
  tone: 'success' | 'warning' | 'danger' | 'neutral';
  exitText: string;
  exitTone: 'ok' | 'fail' | 'none';
  exitTitle: string;
  ranText: string;
  ranDerived: boolean;
  ranTitle: string;
  waitedText: string;
  detailText: string;
  verified: boolean;
}

export interface ActivityPageSeed {
  machine: { uuid: string; name: string };
  rows: ActivityRowSeed[];
  total: number;
  totalExact: boolean;
  page: number;
  pageSize: number;
  pageCount: number;
  pageSizes: number[];
  counts: { sent: number; received: number };
  machines: string[];
  outcomes: string[];
  emptyMessage: string;
  chainText: string;
  notes: string[];
}

const NO_RUN = { exitText: '-', exitTone: 'none', exitTitle: 'No command ran', ranText: '-', ranDerived: false, ranTitle: 'No command ran', waitedText: '-' } as const;

export function activitySeveralSeed(nowMs: number): ActivityPageSeed {
  let n = 0;
  const make = (over: Partial<ActivityRowSeed>): ActivityRowSeed => {
    n++;
    const ts = new Date(nowMs - n * 7 * 60_000).toISOString();
    return {
      key: `${over.direction ?? 'sent'}-seed${n}-${ts}`,
      ts,
      whenText: `${n * 7} min ago`,
      direction: 'sent',
      directionText: 'Sent',
      fromText: 'desktop',
      toText: 'thinkcentre',
      shell: 'sh',
      command: 'echo hello',
      outcome: 'ran',
      resultText: 'ran',
      tone: 'success',
      exitText: '0',
      exitTone: 'ok',
      exitTitle: 'Exit code 0: success',
      ranText: '312 ms',
      ranDerived: false,
      ranTitle: 'Run time of the command on the target',
      waitedText: '-',
      detailText: '',
      verified: true,
      ...over,
    };
  };
  const received = { direction: 'received', directionText: 'Received', fromText: 'mac-m2', toText: 'desktop' } as const;
  const rows: ActivityRowSeed[] = [
    make({ command: 'git status' }),
    make({ command: 'ls /nonexistent', tone: 'warning', exitText: '1', exitTone: 'fail', exitTitle: 'Exit code 1: the command failed', ranText: '45 ms' }),
    make({ ...received, command: 'whoami', outcome: 'refused', resultText: 'refused (not-listed)', tone: 'warning', ...NO_RUN, detailText: 'command cut in the log, UNVERIFIED: after a break of the audit chain' }),
    make({ ...received, command: 'df -h /srv/data', outcome: 'refused', resultText: 'refused (rate-limited)', tone: 'warning', ...NO_RUN }),
    make({ command: 'systemctl restart nginx', outcome: 'denied', resultText: 'denied', tone: 'warning', ...NO_RUN, waitedText: '2 min 10 s' }),
    make({ command: 'sleep 3600', outcome: 'deadline', resultText: 'deadline', tone: 'warning', ...NO_RUN, waitedText: '10 min' }),
    make({ command: 'sleep 600', outcome: 'timeout', resultText: 'timeout', tone: 'warning', ...NO_RUN }),
    make({ command: 'uptime', outcome: 'connection-lost', resultText: 'connection-lost', tone: 'danger', ...NO_RUN }),
    make({
      command: 'git pull',
      outcome: 'error',
      resultText: 'error (the peer thinkcentre did not answer within 30 s: its daemon is stopped or the network between the two machines is down, start it with `machine daemon start` on thinkcentre)',
      tone: 'danger',
      ...NO_RUN,
    }),
    make({ ...received, command: 'cat /var/log/syslog', exitText: '0', ranText: '1.2 s', waitedText: '45 s' }),
    make({
      command: 'docker run --rm -v /srv/data:/data -e MODE=production backup-tool:2026.11.3 --verify --retention-days 30 --target nightly-backup',
      ranText: '12.4 s',
    }),
    make({
      direction: 'received',
      directionText: 'Admin',
      fromText: 'desktop',
      toText: 'mac-m2',
      command: 'git <name>',
      outcome: 'admin-failed',
      resultText: 'admin failed (not-signable)',
      tone: 'danger',
      ...NO_RUN,
      detailText: 'Allow on mac-m2 failed at derive: sh "git <name>": token 2 is not a valid fixed word [not-signable] (reported by the page)',
    }),
  ];
  const sent = rows.filter((r) => r.direction === 'sent').length;
  return {
    machine: { uuid: '11111111-1111-4111-8111-111111111111', name: 'desktop' },
    rows,
    total: rows.length,
    totalExact: true,
    page: 1,
    pageSize: 25,
    pageCount: 1,
    pageSizes: [25, 50, 100],
    counts: { sent, received: rows.length - sent },
    machines: ['mac-m2', 'thinkcentre'],
    outcomes: ['ran', 'refused', 'denied', 'deadline', 'timeout', 'connection-lost', 'error', 'admin-failed'],
    emptyMessage: 'No entry matches these filters',
    chainText: '',
    notes: [],
  };
}
