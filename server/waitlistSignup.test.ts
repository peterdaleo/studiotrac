import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  validate: vi.fn(),
  createPool: vi.fn(),
  drizzle: vi.fn(),
  getConnection: vi.fn(),
  pool: { promise: vi.fn() },
}));

vi.mock("./databaseSchema", () => ({ assertDatabaseSchemaReady: mocks.validate }));
vi.mock("mysql2", () => ({ createPool: mocks.createPool }));
vi.mock("drizzle-orm/mysql2", () => ({ drizzle: mocks.drizzle }));

type Signup = { name: string; email: string; firmName: string; firmSize: string };
type SignupRow = Signup & { id: number };

type Backend = {
  rows: SignupRow[];
  nextId: number;
  newConnection: () => Record<string, ReturnType<typeof vi.fn>>;
  failOn: string | null;
  releaseResult: number;
};

let backend: Backend;
const signup: Signup = {
  name: "Ada Example",
  email: "ada@example.test",
  firmName: "Example Studio",
  firmSize: "2-10",
};

function makeBackend(): Backend {
  const state: Backend = {
    rows: [],
    nextId: 1,
    failOn: null,
    releaseResult: 1,
    newConnection: () => ({}),
  };
  let lockOwner: object | null = null;
  const waiters: Array<() => void> = [];

  state.newConnection = () => {
    const owner = {};
    const execute = vi.fn(async (query: string, values: unknown[] = []) => {
      if (state.failOn === query.split(" ")[0]) throw new Error("synthetic query failure");
      if (query.includes("GET_LOCK")) {
        while (lockOwner !== null) await new Promise<void>(resolve => waiters.push(resolve));
        lockOwner = owner;
        return [[{ acquired: 1 }], undefined];
      }
      if (query.includes("RELEASE_LOCK")) {
        if (lockOwner === owner) {
          lockOwner = null;
          waiters.shift()?.();
        }
        return [[{ released: state.releaseResult }], undefined];
      }
      if (query.startsWith("SELECT id FROM waitlist_signups")) {
        const email = String(values[0]);
        return [state.rows.filter(row => row.email.trim().toLowerCase() === email).map(({ id }) => ({ id })), undefined];
      }
      if (query.startsWith("INSERT INTO waitlist_signups")) {
        const [name, email, firmName, firmSize] = values as string[];
        state.rows.push({ id: state.nextId++, name, email, firmName, firmSize });
        return [[{ insertId: state.nextId - 1, affectedRows: 1 }], undefined];
      }
      throw new Error(`Unexpected query: ${query}`);
    });
    return {
      execute,
      beginTransaction: vi.fn(async () => undefined),
      commit: vi.fn(async () => undefined),
      rollback: vi.fn(async () => undefined),
      release: vi.fn(),
      destroy: vi.fn(),
    };
  };
  return state;
}

async function loadDb() {
  vi.resetModules();
  return import("./db");
}

beforeEach(() => {
  vi.clearAllMocks();
  backend = makeBackend();
  mocks.createPool.mockReturnValue({});
  mocks.drizzle.mockReturnValue({ $client: mocks.pool });
  mocks.pool.promise.mockReturnValue({ getConnection: mocks.getConnection });
  mocks.getConnection.mockImplementation(async () => backend.newConnection());
  mocks.validate.mockResolvedValue(undefined);
  vi.stubEnv("DATABASE_URL", "mysql://unit-test.invalid/waitlist");
});
afterEach(() => vi.unstubAllEnvs());

describe("waitlist signup persistence", () => {
  it("commits a newly inserted row and reports created=true", async () => {
    const connection = backend.newConnection();
    mocks.getConnection.mockResolvedValueOnce(connection);

    const db = await loadDb();
    await expect(db.createWaitlistSignup(signup)).resolves.toEqual({ success: true, created: true });
    expect(backend.rows).toHaveLength(1);
    expect(connection.commit).toHaveBeenCalledOnce();
    expect(connection.execute.mock.calls.map(([query]) => query)).toEqual([
      "SELECT GET_LOCK(?, 10) AS acquired",
      "SELECT id FROM waitlist_signups WHERE LOWER(TRIM(email)) = ? LIMIT 1",
      "INSERT INTO waitlist_signups (name, email, firmName, firmSize) VALUES (?, ?, ?, ?)",
      "SELECT RELEASE_LOCK(?) AS released",
    ]);
    expect(connection.release).toHaveBeenCalledOnce();
    expect(connection.destroy).not.toHaveBeenCalled();
  });

  it("returns created=false for an existing email without modifying the row", async () => {
    backend.rows.push({ id: 42, ...signup });
    const connection = backend.newConnection();
    mocks.getConnection.mockResolvedValueOnce(connection);

    const db = await loadDb();
    await expect(db.createWaitlistSignup({ ...signup, name: "Changed Name" })).resolves.toEqual({ success: true, created: false });
    expect(backend.rows).toEqual([{ id: 42, ...signup }]);
    expect(connection.rollback).toHaveBeenCalledOnce();
    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.release).toHaveBeenCalledOnce();
  });

  it("serializes concurrent requests for the same email on their pinned connections", async () => {
    const db = await loadDb();
    const results = await Promise.all([
      db.createWaitlistSignup(signup),
      db.createWaitlistSignup({ ...signup, email: "ADA@example.test" }),
    ]);
    expect(results.map(result => result.created).sort()).toEqual([false, true]);
    expect(backend.rows).toHaveLength(1);
    expect(mocks.getConnection).toHaveBeenCalledTimes(2);
  });

  it("throws on database query failure and releases the lock and connection", async () => {
    backend.failOn = "INSERT";
    const connection = backend.newConnection();
    mocks.getConnection.mockResolvedValueOnce(connection);

    const db = await loadDb();
    await expect(db.createWaitlistSignup(signup)).rejects.toThrow("synthetic query failure");
    expect(connection.rollback).toHaveBeenCalledOnce();
    expect(connection.execute.mock.calls.at(-1)?.[0]).toBe("SELECT RELEASE_LOCK(?) AS released");
    expect(connection.release).toHaveBeenCalledOnce();
  });

  it("destroys a connection if the GET_LOCK result is ambiguous", async () => {
    backend.failOn = "SELECT";
    const connection = backend.newConnection();
    mocks.getConnection.mockResolvedValueOnce(connection);

    const db = await loadDb();
    await expect(db.createWaitlistSignup(signup)).rejects.toThrow("synthetic query failure");
    expect(connection.destroy).toHaveBeenCalledOnce();
    expect(connection.release).not.toHaveBeenCalled();
  });

  it("destroys rather than pools a connection when the named lock cannot be safely released", async () => {
    backend.releaseResult = 0;
    const connection = backend.newConnection();
    mocks.getConnection.mockResolvedValueOnce(connection);

    const db = await loadDb();
    await expect(db.createWaitlistSignup(signup)).rejects.toThrow("Unable to safely release waitlist signup lock");
    expect(connection.destroy).toHaveBeenCalledOnce();
    expect(connection.release).not.toHaveBeenCalled();
  });

  it("throws rather than reporting success when no database is configured", async () => {
    vi.stubEnv("DATABASE_URL", "");
    const db = await loadDb();
    await expect(db.createWaitlistSignup(signup)).rejects.toThrow("Database not available");
    expect(mocks.getConnection).not.toHaveBeenCalled();
  });
});
