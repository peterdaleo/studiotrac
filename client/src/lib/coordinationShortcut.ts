export interface CoordinationShortcutFile {
  filename: string;
  content: string;
  mimeType: string;
}

function escapeXmlText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function buildCoordinationShortcut(
  projectName: string,
  url: string,
  userAgent: string
): CoordinationShortcutFile {
  const name =
    projectName.replace(/[^\w\s-]/g, "").trim() || "Coordination Sheet";
  const ua = userAgent.toLowerCase();
  const isMac =
    ua.includes("mac") && !ua.includes("iphone") && !ua.includes("ipad");

  if (isMac) {
    const content = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n\t<key>URL</key>\n\t<string>${escapeXmlText(url)}</string>\n</dict>\n</plist>`;
    return {
      filename: `${name}.webloc`,
      content,
      mimeType: "application/xml;charset=utf-8",
    };
  }

  return {
    filename: `${name}.url`,
    content: `[InternetShortcut]\r\nURL=${url}\r\n`,
    mimeType: "text/plain;charset=utf-8",
  };
}

export function downloadCoordinationShortcut(
  shortcut: CoordinationShortcutFile
): void {
  const blob = new Blob([shortcut.content], { type: shortcut.mimeType });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = shortcut.filename;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();

  // Keep the Blob URL alive while the browser finishes consuming the download.
  setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
}
