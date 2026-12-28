/**
 * Opens `url` in a small window over this one, at its right, so what this
 * page says of it stays in sight. A phone makes it a tab. False when the
 * browser let none open: a link then goes its own way, to a new tab.
 */
export function openSmallWindow(url: string) {
  const width = 460;
  const { availLeft = 0, availTop = 0 } = screen as Screen & {
    availLeft?: number;
    availTop?: number;
  };
  const height = Math.min(800, screen.availHeight - 40);
  const right = Math.min(
    window.screenX + window.outerWidth - 16,
    availLeft + screen.availWidth,
  );
  const left = Math.max(availLeft, right - width);
  const top = Math.min(
    Math.max(availTop, window.screenY + 60),
    availTop + screen.availHeight - height,
  );
  const opened = window.open(
    url,
    "_blank",
    `popup,width=${width},height=${height},left=${left},top=${top}`,
  );
  if (!opened) return false;
  // As noopener, which would not say whether it opened.
  opened.opener = null;
  return true;
}
