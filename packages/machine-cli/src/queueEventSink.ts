import { createQueuePublisher } from '@wadeck-app/queue-sdk';
import { MACHINE_QUEUE_SOURCE, machineEventDeclarations, type MachineEvent, type MachineEventDeclaration, type MachineEventSink } from '@wadeck-app/machine-core';

// The adapter of the MachineEventSink port (machine-core/machineEvents.ts) to `@wadeck-app/queue-sdk`. The events are pushed in the background
// AFTER the change is saved; whatever the queue does (not installed, stopped, refusing, slow), the command that caused the event is not
// affected: the failure is one log line of the daemon, with the cause and what to do.

interface PublishOutcome {
  status: 'queued' | 'dispatched' | 'dropped' | 'unknown';
  reason?: string | undefined;
}
interface RegisterOutcome {
  status: 'registered' | 'rejected' | 'unsupported' | 'dropped' | 'unknown';
  problems?: { path: string; message: string }[] | undefined;
  reason?: string | undefined;
}

/** The part of the SDK publisher used here; tests inject a fake. */
export interface EventPublisher {
  publishAndWait(event: string, payload: unknown): Promise<PublishOutcome>;
  registerEvents(source: string, events: MachineEventDeclaration[]): Promise<RegisterOutcome>;
  flush?(): Promise<void>;
}

export interface QueueEventSinkOptions {
  /** One line of the daemon log (the failures, said once each). */
  log: (line: string) => void;
  /** Project directory sent with every event: the queue finds the subscribers from it. Default: the SDK's (the working directory of the daemon). */
  cwd?: string;
  /** Queue config dir (tests: a throwaway daemon). Default: the SDK's. */
  configDir?: string;
  /** Tests: the publisher to use. */
  publisher?: EventPublisher;
  /** Tests: builds the publisher at the first use (never before). Default: the queue SDK. */
  createPublisher?: (report: (line: string) => void) => EventPublisher;
}

export interface QueueEventSink extends MachineEventSink {
  /** Tells the queue which events machine publishes (replaces the previous declaration). Never rejects. */
  declareEvents(): Promise<void>;
  /** Waits for the pushes in flight: the daemon calls it when it stops. Never rejects. */
  flush(): Promise<void>;
}

const NO_REASON = 'the queue SDK gave no reason (run `queue status`, then `queue history`)';
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function createQueueEventSink(o: QueueEventSinkOptions): QueueEventSink {
  let publisher: EventPublisher | undefined = o.publisher;
  const pending = new Set<Promise<unknown>>();

  const getPublisher = (): EventPublisher => {
    publisher ??= (o.createPublisher ?? defaultPublisher(o))(o.log);
    return publisher;
  };

  const track = (work: Promise<unknown>): void => {
    pending.add(work);
    void work.finally(() => pending.delete(work));
  };

  const deliver = async (event: MachineEvent): Promise<void> => {
    let outcome: PublishOutcome;
    try {
      outcome = await getPublisher().publishAndWait(event.name, event.payload);
    } catch (e) {
      o.log(`queue event ${event.name} not delivered (it MAY be recorded: run \`queue history\`): the queue SDK failed unexpectedly: ${message(e)}`);
      return;
    }
    if (outcome.status === 'dropped') {
      o.log(`queue event ${event.name} not delivered: ${outcome.reason ?? NO_REASON}. The change itself was saved; nothing is replayed automatically`);
    } else if (outcome.status === 'unknown') {
      o.log(`queue event ${event.name} MAY be recorded: ${outcome.reason ?? 'the connection broke or timed out after it was sent'} (check \`queue history\`; it is not sent again)`);
    }
  };

  const declare = async (): Promise<void> => {
    let outcome: RegisterOutcome;
    try {
      outcome = await getPublisher().registerEvents(MACHINE_QUEUE_SOURCE, [...machineEventDeclarations]);
    } catch (e) {
      o.log(`queue event declaration not stored (it MAY be): ${message(e)}`);
      return;
    }
    if (outcome.status === 'registered') {
      return;
    }
    const problems = (outcome.problems ?? []).map((p) => `${p.path}: ${p.message}`).join('; ');
    const detail = problems !== '' ? problems : (outcome.reason ?? NO_REASON);
    if (outcome.status === 'rejected') {
      o.log(`queue event declaration not stored, the queue refused it (a bug in machine, please report it): ${detail}`);
    } else if (outcome.status === 'unsupported') {
      o.log(`queue event declaration not sent, the queue is too old for the event catalog (update queue-cli): ${detail}`);
    } else {
      o.log(`queue event declaration not stored (${outcome.status}): ${detail}`);
    }
  };

  return {
    emit(event) {
      // Never throws, never blocks: a failure of any kind is one log line.
      track(deliver(event));
    },
    declareEvents() {
      const started = declare();
      track(started);
      return started;
    },
    async flush() {
      await Promise.all([...pending]);
      if (publisher?.flush === undefined) {
        return;
      }
      try {
        await publisher.flush();
      } catch (e) {
        o.log(`flushing the queue SDK failed, events may be lost: ${message(e)}`);
      }
    },
  };
}

function defaultPublisher(o: QueueEventSinkOptions): (report: (line: string) => void) => EventPublisher {
  return (report) => {
    const sdk = createQueuePublisher({
      silent: true,
      ...(o.cwd !== undefined ? { cwd: o.cwd } : {}),
      ...(o.configDir !== undefined ? { configDir: o.configDir } : {}),
      // A failure of one push or of the declaration is already said by its outcome (deliver, declare): only the others (an option, the environment) are said here.
      onError: (failure) => {
        if (failure.event === undefined) {
          report(`queue SDK ${failure.kind}: ${failure.message}`);
        }
      },
      onWarning: (warning) => report(`queue SDK: ${warning}`),
    });
    return {
      publishAndWait: (event, payload) => sdk.publishAndWait(event, payload),
      registerEvents: (source, events) => sdk.registerEvents(source, events),
      flush: () => sdk.flush(),
    };
  };
}
