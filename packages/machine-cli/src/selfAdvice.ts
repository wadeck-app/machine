// `resolveTrustedPeer` refuses this machine as a PEER: the sentence after "that is this machine" is the fix of the command that was typed.

export type SelfAdvice = (selfName: string) => string;

export const SELF_ADVICE = {
  allow: (name) => `To allow a command on it, run:\n  machine admin allow ${name} -- <command>\nor use the Allowed page of the app`,
  connect: () => 'Its connection settings describe how to reach a peer: name a peer (see `machine list`)',
  refresh: () => 'The policy installed on this machine is the one it enforces: `machine allowed` lists it. Name another machine to read its policy (see `machine list`)',
  wake: () => 'There is nothing to wake here: name a peer (see `machine list`)',
  requests: () => 'To see its requests, run `machine requests` without a machine name',
  explainPattern: () => '--explain-pattern takes a peer (it gives the default shell of that peer): leave the name out to use the shell of this machine',
  peerOnly: () => 'Name a peer (see `machine list`)',
} satisfies Record<string, SelfAdvice>;

export const selfMachineMessage = (selfName: string, advice: SelfAdvice): string => `that is this machine. ${advice(selfName)}`;
