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

function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function requireWebUrl(url: string): string {
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Coordination launcher URLs must use HTTP or HTTPS.");
  }
  return url;
}

export function buildCoordinationShortcut(
  projectName: string,
  url: string,
  userAgent: string
): CoordinationShortcutFile {
  const targetUrl = requireWebUrl(url);
  const name =
    projectName.replace(/[^\w\s-]/g, "").trim() || "Coordination Sheet";
  const ua = userAgent.toLowerCase();
  const isMac =
    ua.includes("mac") && !ua.includes("iphone") && !ua.includes("ipad");

  if (isMac) {
    const content = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n\t<key>URL</key>\n\t<string>${escapeXmlText(targetUrl)}</string>\n</dict>\n</plist>`;
    return {
      filename: `${name}.webloc`,
      content,
      mimeType: "application/xml;charset=utf-8",
    };
  }

  const escapedUrl = escapeHtmlAttribute(targetUrl);
  const escapedName = escapeHtmlAttribute(name);
  const content = [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    `<meta http-equiv="refresh" content="0;url=${escapedUrl}">`,
    `<title>${escapedName} - Coordination Sheet</title>`,
    "</head>",
    "<body>",
    `<p>Opening ${escapedName}. If it does not open automatically, <a href="${escapedUrl}">open the coordination sheet</a>.</p>`,
    "</body>",
    "</html>",
  ].join("\r\n");

  return {
    filename: `${name}.html`,
    content,
    mimeType: "text/html;charset=utf-8",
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
  setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
}
