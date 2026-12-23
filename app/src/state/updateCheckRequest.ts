// The tray's "Check for updates" opens Settings, whose row then does the check.
let requested = false;

export function requestUpdateCheck(): void { requested = true; }

/** True once per request. */
export function takeUpdateCheckRequest(): boolean {
  const was = requested;
  requested = false;
  return was;
}
