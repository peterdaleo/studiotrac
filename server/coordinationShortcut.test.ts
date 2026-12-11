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
  it("uses the native shortcut extension for macOS and Windows/Linux", () => {
    const mac = buildCoordinationShortcut(
      "Sugar Bay USVI",
      "https://example.test/coordination/abc",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X)"
    );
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

    expect(mac.filename).toBe("Sugar Bay USVI.webloc");
    expect(mac.content).toContain("<key>URL</key>");
    expect(mac.mimeType).toBe("application/xml;charset=utf-8");
    expect(windows).toEqual({
      filename: "Sugar Bay USVI.url",
      content:
        "[InternetShortcut]\r\nURL=https://example.test/coordination/abc\r\n",
      mimeType: "text/plain;charset=utf-8",
    });
    expect(linux.filename).toBe("Sugar Bay USVI.url");
  });

  it("escapes XML entities in macOS shortcut URLs", () => {
    const mac = buildCoordinationShortcut(
      "Sugar Bay USVI",
      "https://example.test/sheet?a=1&b=<two>",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X)"
    );

    expect(mac.content).toContain(
      "<string>https://example.test/sheet?a=1&amp;b=&lt;two&gt;</string>"
    );
  });

  it("preserves the shortcut filename and delays object URL revocation", () => {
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
      .mockReturnValue("blob:shortcut-test");
    const revokeObjectURL = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => undefined);

    downloadCoordinationShortcut({
      filename: "Sugar Bay USVI.url",
      content: "[InternetShortcut]\r\nURL=https://example.test\r\n",
      mimeType: "text/plain;charset=utf-8",
    });

    expect(createObjectURL).toHaveBeenCalledOnce();
    expect(createObjectURL.mock.calls[0]?.[0].type).toBe(
      "text/plain;charset=utf-8"
    );
    expect(anchor.download).toBe("Sugar Bay USVI.url");
    expect(appendChild).toHaveBeenCalledWith(anchor);
    expect(anchor.click).toHaveBeenCalledOnce();
    expect(anchor.remove).toHaveBeenCalledOnce();
    expect(revokeObjectURL).not.toHaveBeenCalled();

    vi.advanceTimersByTime(59_999);
    expect(revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:shortcut-test");
  });
});
