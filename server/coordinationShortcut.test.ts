import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildCoordinationShortcut,
  downloadCoordinationShortcut,
} from "../client/src/lib/coordinationShortcut";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("coordination desktop shortcuts", () => {
  it("uses a browser-opening HTML launcher for Windows and Linux", () => {
    const windows = buildCoordinationShortcut(
      "Sugar Bay USVI",
      "https://example.test/coordination/abc",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"
    );
    const linux = buildCoordinationShortcut(
      "Sugar Bay USVI",
      "https://example.test/coordination/abc",
      "Mozilla/5.0 (X11; Linux x86_64)"
    );

    expect(windows.filename).toBe("Sugar Bay USVI.html");
    expect(windows.mimeType).toBe("text/html;charset=utf-8");
    expect(windows.content).toContain(
      '<meta http-equiv="refresh" content="0;url=https://example.test/coordination/abc">'
    );
    expect(windows.content).toContain(
      '<a href="https://example.test/coordination/abc">open the coordination sheet</a>'
    );
    expect(linux.filename).toBe("Sugar Bay USVI.html");
  });

  it("keeps a native macOS Internet Location file", () => {
    const mac = buildCoordinationShortcut(
      "Sugar Bay USVI",
      "https://example.test/coordination/abc?a=1&b=<two>",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X)"
    );

    expect(mac.filename).toBe("Sugar Bay USVI.webloc");
    expect(mac.mimeType).toBe("application/xml;charset=utf-8");
    expect(mac.content).toContain(
      "<string>https://example.test/coordination/abc?a=1&amp;b=&lt;two&gt;</string>"
    );
  });

  it("escapes HTML attribute content and rejects non-web destinations", () => {
    const launcher = buildCoordinationShortcut(
      "Project",
      'https://example.test/sheet?a=1&b="quoted"',
      "Windows"
    );

    expect(launcher.content).toContain(
      'content="0;url=https://example.test/sheet?a=1&amp;b=&quot;quoted&quot;"'
    );
    expect(() =>
      buildCoordinationShortcut("Project", "javascript:alert(1)", "Windows")
    ).toThrow("Coordination launcher URLs must use HTTP or HTTPS.");
  });

  it("downloads the expected HTML MIME type and delays object URL cleanup", () => {
    vi.useFakeTimers();
    const anchor = {
      href: "",
      download: "",
      style: { display: "" },
      click: vi.fn(),
      remove: vi.fn(),
    } as unknown as HTMLAnchorElement;
    const appendChild = vi.fn();
    vi.stubGlobal("document", {
      createElement: vi.fn(() => anchor),
      body: { appendChild },
    });
    const createObjectURL = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:launcher-test");
    const revokeObjectURL = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => undefined);

    const launcher = buildCoordinationShortcut(
      "Project",
      "https://example.test/coordination/abc",
      "Windows"
    );
    downloadCoordinationShortcut(launcher);

    expect(createObjectURL).toHaveBeenCalledOnce();
    expect(createObjectURL.mock.calls[0]?.[0].type).toBe(
      "text/html;charset=utf-8"
    );
    expect(anchor.download).toBe("Project.html");
    expect(appendChild).toHaveBeenCalledWith(anchor);
    expect(anchor.click).toHaveBeenCalledOnce();
    expect(anchor.remove).toHaveBeenCalledOnce();
    expect(revokeObjectURL).not.toHaveBeenCalled();

    vi.advanceTimersByTime(59_999);
    expect(revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:launcher-test");
  });
});
