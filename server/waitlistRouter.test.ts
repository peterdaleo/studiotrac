import { beforeEach, describe, expect, it, vi } from "vitest";

const dbMocks = vi.hoisted(() => ({ createWaitlistSignup: vi.fn() }));
vi.mock("./db", () => dbMocks);

import { appRouter } from "./routers";

const caller = appRouter.createCaller({
  req: {} as any,
  res: {} as any,
  user: null as any,
  organizationId: null,
});

const baseSignup = { name: "Sample User", email: "sample@example.test" };
const routeCases = [
  { route: "signup", invoke: (input: typeof baseSignup) => caller.waitlist.signup(input) },
  { route: "join", invoke: (input: typeof baseSignup) => caller.waitlist.join(input) },
] as const;

describe("waitlist public routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbMocks.createWaitlistSignup.mockResolvedValue({ success: true, created: true });
  });

  it.each(routeCases)("$route accepts omitted firm fields and stores empty strings", async ({ invoke }) => {
    await expect(invoke(baseSignup)).resolves.toEqual({ success: true, created: true });
    expect(dbMocks.createWaitlistSignup).toHaveBeenCalledOnce();
    expect(dbMocks.createWaitlistSignup).toHaveBeenCalledWith({
      ...baseSignup,
      firmName: "",
      firmSize: "",
    });
  });

  it.each(routeCases)("$route rejects invalid email before persistence", async ({ invoke }) => {
    await expect(invoke({ ...baseSignup, email: "invalid-email" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(dbMocks.createWaitlistSignup).not.toHaveBeenCalled();
  });
});
