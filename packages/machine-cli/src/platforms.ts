// The platforms machine runs on (decision 39 matrix): a product statement, not a packaging one (release 2 of the removal of the Go launchers
// ships no native package). One list for the shim (ci/templates/bin-machine.cjs, checked by packaging/shim.test.ts) and for `self-check`.
export const SUPPORTED_PLATFORMS: readonly string[] = ['win32-x64', 'darwin-arm64', 'linux-x64'];

/** `os-arch` key: arm64 stays arm64, any other arch counts as x64 (the list decides whether it is supported). */
export function platformKey(platform: string, arch: string): string {
  return `${platform}-${arch === 'arm64' ? 'arm64' : 'x64'}`;
}
