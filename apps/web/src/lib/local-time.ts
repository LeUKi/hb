// datetime-local's value and the time it is, in this device's zone: the
// deadline, 定时开放 and a 判定器's 时间 params.

/** datetime-local's value for a time ("2026-12-28T20:00"). */
export function localInput(at: number) {
  const date = new Date(at - new Date(at).getTimezoneOffset() * 60_000);
  return date.toISOString().slice(0, 16);
}

/** The time datetime-local's value is, in ms; null while it is not all typed. */
export function localTime(value: string) {
  const at = new Date(value).getTime();
  return Number.isNaN(at) ? null : at;
}
