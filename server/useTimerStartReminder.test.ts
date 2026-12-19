import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  useQuery: vi.fn(),
  warning: vi.fn(),
}));

vi.mock("@/lib/trpc", () => ({
  trpc: { timeEntries: { activeTimer: { useQuery: mocks.useQuery } } },
}));
vi.mock("sonner", () => ({ toast: { warning: mocks.warning } }));

import { useTimerStartReminder } from "../client/src/hooks/useTimerStartReminder";

const MINUTE = 60 * 1000;
const INITIAL_TIME = new Date("2026-01-12T12:00:00.000Z");

type QueryResult = {
  isSuccess: boolean;
  data?: unknown;
  refetch: () => Promise<{ isSuccess: boolean; data?: unknown }>;
};

type FakeDocument = {
  nodeType: number;
  activeElement: null;
  visibilityState: DocumentVisibilityState;
  defaultView: unknown;
  createElement: () => Record<string, unknown>;
  addEventListener: (type: string, listener: EventListenerOrEventListenerObject) => void;
  removeEventListener: (type: string, listener: EventListenerOrEventListenerObject) => void;
  listeners: Map<string, Set<EventListenerOrEventListenerObject>>;
};

let fakeDocument: FakeDocument;
let query: QueryResult;
let navigate: ReturnType<typeof vi.fn>;
let root: Root | undefined;

function createQuery(data: unknown = null): QueryResult {
  return {
    isSuccess: true,
    data,
    refetch: vi.fn(async () => ({ isSuccess: true, data })),
  };
}

function Harness() {
  useTimerStartReminder({ id: 42 }, navigate);
  return null;
}

function mountHook(): Promise<void> {
  const container = {
    nodeType: 1,
    nodeName: "DIV",
    tagName: "DIV",
    ownerDocument: fakeDocument,
    namespaceURI: "http://www.w3.org/1999/xhtml",
    firstChild: null,
    childNodes: [],
    addEventListener() {},
    removeEventListener() {},
    appendChild() {},
    insertBefore() {},
    removeChild() {},
  };
  root = createRoot(container as unknown as Element);
  return act(async () => {
    root!.render(React.createElement(Harness));
  });
}

async function rerenderHook(): Promise<void> {
  await act(async () => root!.render(React.createElement(Harness)));
}

async function advanceBy(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function unmount(): Promise<void> {
  if (!root) return;
  await act(async () => root!.unmount());
  root = undefined;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(INITIAL_TIME);
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

  const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  fakeDocument = {
    nodeType: 9,
    activeElement: null,
    visibilityState: "visible",
    defaultView: undefined,
    listeners,
    createElement: () => ({ style: {}, setAttribute() {}, removeAttribute() {}, appendChild() {} }),
    addEventListener(type, listener) {
      const registered = listeners.get(type) ?? new Set();
      registered.add(listener);
      listeners.set(type, registered);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
  };
  const fakeWindow = { event: undefined, HTMLIFrameElement: class HTMLIFrameElement {} };
  fakeDocument.defaultView = fakeWindow;
  Object.defineProperty(globalThis, "window", { configurable: true, value: fakeWindow });
  Object.defineProperty(globalThis, "document", { configurable: true, value: fakeDocument });

  query = createQuery(null);
  mocks.useQuery.mockReset().mockImplementation(() => query);
  mocks.warning.mockReset();
  navigate = vi.fn();
});

afterEach(async () => {
  await unmount();
  vi.clearAllTimers();
  vi.useRealTimers();
  Reflect.deleteProperty(globalThis, "window");
  Reflect.deleteProperty(globalThis, "document");
  Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
});

describe("useTimerStartReminder", () => {
  it("shows the first reminder after 15 minutes and links to Time Tracking", async () => {
    await mountHook();

    await advanceBy(15 * MINUTE - 1);
    expect(query.refetch).not.toHaveBeenCalled();
    expect(mocks.warning).not.toHaveBeenCalled();

    await advanceBy(1);
    expect(query.refetch).toHaveBeenCalledTimes(1);
    expect(mocks.warning).toHaveBeenCalledTimes(1);
    expect(mocks.warning).toHaveBeenCalledWith(
      "Start a project timer",
      expect.objectContaining({
        description: expect.stringContaining("No project timer is running"),
        action: expect.objectContaining({ label: "Open Time Tracking", onClick: expect.any(Function) }),
      }),
    );
    const options = mocks.warning.mock.calls[0][1];
    options.action.onClick();
    expect(navigate).toHaveBeenCalledWith("/time");
  });

  it("continues with one reminder every 15 minutes until a timer starts", async () => {
    await mountHook();

    await advanceBy(15 * MINUTE);
    expect(mocks.warning).toHaveBeenCalledTimes(1);

    await advanceBy(15 * MINUTE - 1);
    expect(mocks.warning).toHaveBeenCalledTimes(1);
    await advanceBy(1);
    expect(mocks.warning).toHaveBeenCalledTimes(2);
    expect(query.refetch).toHaveBeenCalledTimes(2);
  });

  it("suppresses reminders when the initial query reports an active timer", async () => {
    query = createQuery({ id: 9, userId: 42, projectId: 7 });
    await mountHook();

    await advanceBy(45 * MINUTE);
    expect(query.refetch).not.toHaveBeenCalled();
    expect(mocks.warning).not.toHaveBeenCalled();
  });

  it("still shows an overdue reminder when the first idle query succeeds late", async () => {
    query = { isSuccess: false, refetch: vi.fn() };
    await mountHook();
    await advanceBy(16 * MINUTE);
    expect(mocks.warning).not.toHaveBeenCalled();

    query = createQuery(null);
    await rerenderHook();
    await advanceBy(0);
    expect(query.refetch).toHaveBeenCalledTimes(1);
    expect(mocks.warning).toHaveBeenCalledTimes(1);
  });

  it("stops future reminders when the server confirms a running timer", async () => {
    const refetch = vi.fn()
      .mockResolvedValueOnce({ isSuccess: true, data: null })
      .mockResolvedValueOnce({ isSuccess: true, data: { id: 9, userId: 42 } });
    query = { isSuccess: true, data: null, refetch };
    await mountHook();
    await advanceBy(15 * MINUTE);
    expect(mocks.warning).toHaveBeenCalledTimes(1);
    await advanceBy(15 * MINUTE);
    expect(refetch).toHaveBeenCalledTimes(2);
    await advanceBy(30 * MINUTE);
    expect(mocks.warning).toHaveBeenCalledTimes(1);
    expect(refetch).toHaveBeenCalledTimes(2);
  });

  it("shows a due reminder when a background tab becomes visible", async () => {
    fakeDocument.visibilityState = "hidden";
    await mountHook();
    await advanceBy(16 * MINUTE);
    expect(query.refetch).not.toHaveBeenCalled();
    expect(mocks.warning).not.toHaveBeenCalled();

    fakeDocument.visibilityState = "visible";
    await act(async () => {
      for (const listener of fakeDocument.listeners.get("visibilitychange") ?? []) {
        if (typeof listener === "function") listener(new Event("visibilitychange"));
        else listener.handleEvent(new Event("visibilitychange"));
      }
    });
    expect(query.refetch).toHaveBeenCalledTimes(1);
    expect(mocks.warning).toHaveBeenCalledTimes(1);
  });

  it("waits for a failed delayed refetch and retries after the query error interval", async () => {
    const pending = deferred<{ isSuccess: boolean; data?: unknown }>();
    const refetch = vi.fn()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ isSuccess: true, data: null });
    query = { isSuccess: true, data: null, refetch };
    await mountHook();

    await advanceBy(15 * MINUTE);
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(mocks.warning).not.toHaveBeenCalled();

    await act(async () => {
      pending.resolve({ isSuccess: false });
      await pending.promise;
    });
    expect(mocks.warning).not.toHaveBeenCalled();

    await advanceBy(30 * 1000 - 1);
    expect(refetch).toHaveBeenCalledTimes(1);
    await advanceBy(1);
    expect(refetch).toHaveBeenCalledTimes(2);
    expect(mocks.warning).toHaveBeenCalledTimes(1);
  });

  it("cleans up scheduled checks and ignores an in-flight result after unmount", async () => {
    const pending = deferred<{ isSuccess: boolean; data?: unknown }>();
    const refetch = vi.fn(() => pending.promise);
    query = { isSuccess: true, data: null, refetch };
    await mountHook();
    expect(fakeDocument.listeners.get("visibilitychange")?.size).toBe(1);

    await advanceBy(15 * MINUTE);
    expect(refetch).toHaveBeenCalledTimes(1);
    await unmount();
    expect(fakeDocument.listeners.get("visibilitychange")?.size ?? 0).toBe(0);

    await act(async () => {
      pending.resolve({ isSuccess: true, data: null });
      await pending.promise;
    });
    expect(mocks.warning).not.toHaveBeenCalled();

    await advanceBy(30 * MINUTE);
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});
