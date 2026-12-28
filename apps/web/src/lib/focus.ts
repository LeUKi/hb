/** What had the focus is gone, or is on its way out: the keyboard is nowhere. */
export function focusLost() {
  const at = document.activeElement;
  return !at || at === document.body || at.closest("[inert]") !== null;
}
