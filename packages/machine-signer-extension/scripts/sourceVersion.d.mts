export const SOURCE_DIRS: string[];
export function computeSourceVersion(repoRoot: string, options?: { git?: (args: string[]) => string }): string;
