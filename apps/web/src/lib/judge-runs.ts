import type { JudgeRunHook } from "@hb/contracts";

/**
 * What a run nobody submitted for is called (docs/judge-hooks-design.md
 * §1): wake() and the 红包's own timer 定时更新, a backend's by its site.
 * `people`: told to its sender, someone's own timer is not the 红包's.
 */
export function runLabel(
  { hook, host }: { hook?: JudgeRunHook; host?: string },
  people = false,
) {
  switch (hook) {
    case "onUserTimer":
      return people ? "玩家自己的定时更新" : "定时更新";
    case "onHongbaoRaise":
      return "加注后更新";
    case "onHongbaoEnd":
      return "结束时更新";
    case "onBackendEvent":
      return `由 ${host} 更新`;
    default:
      return "定时更新";
  }
}
