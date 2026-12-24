// The sentence the admin reads before signing for a candidate that chose to manage its own allow list (policy-mode-exposure.md, decisions 68, 135). BROWSER-SAFE copy of
// machine-core `localModeApprovalNotice` (the terminal prints that one): approveFlow.test.ts compares the two, so they cannot drift.

/** `name` is the candidate name as the module backend sanitized it. */
export const LOCAL_MODE_NOTICE = (name: string): string =>
  `"${name}" will manage its own allow list (policy mode local). Policies you sign for it will be refused there, and you will not be able to allow commands for it from here: its owner allows them on that machine (\`machine policy allow\`; \`machine requests --full\` there lists what waits).`;
