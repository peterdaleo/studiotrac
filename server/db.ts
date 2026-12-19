import { requireOrganizationId } from "./organizationScope";
import { assertDatabaseSchemaReady } from "./databaseSchema";
import { eq, desc, asc, and, sql, lte, gte, gt, ne, isNull, isNotNull, or, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import { createPool } from "mysql2";
import { createHash } from "node:crypto";
import type { AnyMySqlColumn } from "drizzle-orm/mysql-core";
import { TRPCError } from "@trpc/server";
import { nanoid } from "nanoid";
import {
  InsertUser, users,
  organizations, InsertOrganization, Organization,
  projects, InsertProject, Project,
  tasks, InsertTask, Task,
  teamMembers, InsertTeamMember, TeamMember,
  projectNotes, InsertProjectNote,
  notifications, InsertNotification,
  projectFiles, InsertProjectFile,
  emailPreferences, InsertEmailPreference,
  emailLog, InsertEmailLogEntry,
  clientShareTokens, InsertClientShareToken,
  invoices, InsertInvoice,
  consultantContracts, InsertConsultantContract,
  consultantPayments, InsertConsultantPayment,
  timeEntries, InsertTimeEntry,
  teamAbsences, InsertTeamAbsence,
  billingDepartmentEmails, InsertBillingDepartmentEmail,
  waitlistSignups, InsertWaitlistSignup, WaitlistSignup,
  subscriptions, InsertSubscription, Subscription,
  projectTeamMembers, InsertProjectTeamMember, ProjectTeamMember,
  projectBillingPhases, projectSubBudgets, InsertProjectSubBudget,
} from "../drizzle/schema";
import { getSubBudgetCapContribution, type ProjectSubBudgetSummary, type SubBudgetItem, type SubBudgetOption } from "../shared/subBudgets";
import {
  applyPublicKickoffItemUpdates,
  buildKickoffFollowupDescription,
  doesKickoffShareTokenCoverProject,
  KICKOFF_FOLLOWUP_TASK_MARKER,
  KICKOFF_FOLLOWUP_TASK_TITLE,
  normalizeKickoffChecklist,
  type KickoffChecklistRecord,
  type KickoffChecklistItemState,
  type KickoffProjectType,
} from "../shared/kickoffChecklist";
import { getLocalUploadKey, getLocalUploadUrl } from "./_core/protectedUploadRoute";
import { TASK_ASSIGNMENT_NOTIFICATION_TITLE } from "../shared/taskNotifications";
import { getClientCoordinationPath } from "../shared/clientPortalCoordination";
import {
  applyProjectBillingUpdate,
  buildUserBillingRateMap,
  getAllProjectsBudgetSummary as getAllProjectsBudgetSummaryFromBilling,
  getProjectBudgetContext,
  listProjectBillingPhases,
  normalizeBillingTerms,
  seedInitialBillingPhase,
} from "./projectBilling";

export { listProjectBillingPhases };

export type ProjectUpdateInput = Partial<InsertProject> & {
  billingChangeDate?: Date | null;
  billingChangeNotes?: string | null;
};

let _db: ReturnType<typeof drizzle> | null = null;
let _schemaReady: Promise<void> | null = null;

function isMissingTableError(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const maybeError = error as { code?: string; message?: string };
  return (
    maybeError.code === "ER_NO_SUCH_TABLE" ||
    maybeError.code === "ER_BAD_FIELD_ERROR" ||
    maybeError.message?.includes("doesn't exist") === true ||
    maybeError.message?.includes("Unknown column") === true
  );
}

/** Validate existing metadata only. Schema changes/backfills require a separate reviewed migration. */
export async function getDb() {
  if (!_db && process.env.DATABASE_URL) {
    try {
      const pool = createPool({
        uri: process.env.DATABASE_URL,
        connectionLimit: 25,
        waitForConnections: true,
        queueLimit: 0,
        supportBigNumbers: true,
      });
      _db = drizzle(pool);
    } catch {
      // Never echo a connection URL or driver error containing credentials.
      throw new Error("Database connection configuration is invalid.");
    }
  }
  if (_db) {
    // Keep rejection cached too: no request may bypass failed readiness checks.
    // Concurrent callers share one read-only validation per process.
    if (!_schemaReady) _schemaReady = assertDatabaseSchemaReady(_db);
    await _schemaReady;
  }
  return _db;
}

async function getDbOrThrow() {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  return db;
}

// ── Organizations ─────────────────────────────────────────────────
export async function createOrganization(data: InsertOrganization): Promise<{ id: number }> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(organizations).values(data);
  return { id: result[0].insertId };
}
export async function getOrganization(id: number): Promise<Organization | undefined> {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(organizations).where(eq(organizations.id, id)).limit(1);
  return result[0];
}
export async function getOrganizationBySlug(slug: string): Promise<Organization | undefined> {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(organizations).where(eq(organizations.slug, slug)).limit(1);
  return result[0];
}
export async function updateOrganization(id: number, data: Partial<InsertOrganization>): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(organizations).set(data).where(eq(organizations.id, id));
}
export async function updateOrganizationStripeCustomerId(orgId: number, stripeCustomerId: string): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(organizations).set({ stripeCustomerId }).where(eq(organizations.id, orgId));
}
export async function getOrganizationByStripeCustomerId(stripeCustomerId: string): Promise<Organization | undefined> {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(organizations).where(eq(organizations.stripeCustomerId, stripeCustomerId)).limit(1);
  return result[0];
}

// ── Users ──────────────────────────────────────────────────────────
export async function upsertUser(user: InsertUser): Promise<void> {
  if (!user.openId) throw new Error("User openId is required for upsert");
  const db = await getDb();
  if (!db) { console.warn("[Database] Cannot upsert user: database not available"); return; }
  try {
    const values: InsertUser = { openId: user.openId };
    const updateSet: Record<string, unknown> = {};
    const textFields = ["name", "email", "loginMethod"] as const;
    type TextField = (typeof textFields)[number];
    const assignNullable = (field: TextField) => {
      const value = user[field];
      if (value === undefined) return;
      const normalized = value ?? null;
      values[field] = normalized;
      updateSet[field] = normalized;
    };
    textFields.forEach(assignNullable);
    if (user.lastSignedIn !== undefined) { values.lastSignedIn = user.lastSignedIn; updateSet.lastSignedIn = user.lastSignedIn; }
    if (user.role !== undefined) { values.role = user.role; updateSet.role = user.role; }
    if (user.passwordHash !== undefined) { values.passwordHash = user.passwordHash; updateSet.passwordHash = user.passwordHash; }
    if (user.organizationId !== undefined) { values.organizationId = user.organizationId; updateSet.organizationId = user.organizationId; }
    if (user.orgRole !== undefined) { values.orgRole = user.orgRole; updateSet.orgRole = user.orgRole; }
    if (!values.lastSignedIn) values.lastSignedIn = new Date();
    if (Object.keys(updateSet).length === 0) updateSet.lastSignedIn = new Date();
    await db.insert(users).values(values).onDuplicateKeyUpdate({ set: updateSet });
  } catch (error) { console.error("[Database] Failed to upsert user:", error); throw error; }
}

export async function getUserByOpenId(openId: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(users).where(eq(users.openId, openId)).limit(1);
  return result.length > 0 ? result[0] : undefined;
}

export async function getUserByEmail(email: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(users).where(eq(users.email, email)).limit(1);
  return result.length > 0 ? result[0] : undefined;
}
// Existing-account row lock serializes signup email checks without modifying any row.
// Both signup paths use this lock, including while an invite is consumed. Existing users
// are never overwritten; the current-read duplicate check remains authoritative.
export async function assertSignupEmailAvailable(tx: any, email: string) {
  await tx.select({ id: users.id }).from(users).orderBy(asc(users.id)).limit(1).for("update");
  const [existing] = await tx.select({ id: users.id }).from(users)
    .where(sql`lower(${users.email}) = ${email}`).limit(1).for("update");
  if (existing) throw new Error("EMAIL_ALREADY_EXISTS");
}

/** Insert-only signup; unlike upsertUser, key collisions can never update an existing account. */
export async function createUserForSignup(user: InsertUser) {
  if (!user.openId || !user.email || !user.organizationId || user.organizationId <= 0) {
    throw new Error("Signup requires an email, openId, and organization");
  }
  const database = await getDbOrThrow();
  return database.transaction(async tx => {
    await assertSignupEmailAvailable(tx, user.email!.trim().toLowerCase());
    await tx.insert(users).values(user);
    const [created] = await tx.select().from(users).where(eq(users.openId, user.openId!)).limit(1);
    if (!created) throw new Error("Signup account could not be loaded after insertion");
    return created;
  });
}
/** Lock and consume an invite while creating its account; failure rolls back the new row. */
export async function createInvitedUserForSignup(user: InsertUser, invite: { teamMemberId: number; teamMemberUpdatedAt: number }) {
  requireOrganizationId(user.organizationId);
  if (!user.email || !user.openId) throw new Error("Invalid invited account");
  const email = user.email.trim().toLowerCase();
  const database = await getDbOrThrow();
  return database.transaction(async tx => {
    const [member] = await tx.select().from(teamMembers).where(eq(teamMembers.id, invite.teamMemberId)).limit(1).for("update");
    if (!member || !member.isActive || member.userId != null || member.organizationId !== user.organizationId ||
      member.updatedAt.getTime() !== invite.teamMemberUpdatedAt || (member.email ?? "").trim().toLowerCase() !== email) {
      throw new Error("INVITATION_NO_LONGER_VALID");
    }
    await assertSignupEmailAvailable(tx, email);
    await tx.insert(users).values({ ...user, email });
    const [created] = await tx.select().from(users).where(eq(users.openId, user.openId!)).limit(1);
    if (!created) throw new Error("Invited account could not be loaded");
    await tx.update(teamMembers).set({ userId: created.id, email, ...(user.name ? { name: user.name } : {}) })
      .where(and(eq(teamMembers.id, member.id), eq(teamMembers.organizationId, user.organizationId!), isNull(teamMembers.userId)));
    return created;
  });
}

// ── Team Members ───────────────────────────────────────────────────
export async function listTeamMembers(orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) return [];
  const conditions = [eq(teamMembers.isActive, true)];
  if (orgId) conditions.push(eq(teamMembers.organizationId, orgId));
  return db.select().from(teamMembers).where(and(...conditions)).orderBy(asc(teamMembers.name));
}

export async function getTeamMember(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(teamMembers).where(eq(teamMembers.id, id)).limit(1);
  return result[0];
}

export async function createTeamMember(data: InsertTeamMember, orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const values = orgId ? { ...data, organizationId: orgId } : data;
  const result = await db.insert(teamMembers).values(values);
  return { id: result[0].insertId };
}

export async function updateTeamMember(id: number, data: Partial<InsertTeamMember>) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(teamMembers).set(data).where(eq(teamMembers.id, id));
}

export async function deleteTeamMember(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(teamMembers).set({ isActive: false }).where(eq(teamMembers.id, id));
}

export async function removeFromOrganization(userId: number, orgId: number) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(users).set({ organizationId: null, orgRole: "member" }).where(and(eq(users.id, userId), eq(users.organizationId, orgId)));
}

export async function updateUserRole(userId: number, role: "user" | "pm" | "admin", orgId: number) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(users).set({ role }).where(and(eq(users.id, userId), eq(users.organizationId, orgId)));
}

export async function updateUserPassword(userId: number, passwordHash: string, orgId: number) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(users).set({ passwordHash }).where(and(eq(users.id, userId), eq(users.organizationId, orgId)));
}

export async function listUsers(orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) return [];
  // A matching email or stale team-member link is not organization membership.
  return db.select({ id: users.id, openId: users.openId, name: users.name, email: users.email, role: users.role, loginMethod: users.loginMethod, createdAt: users.createdAt, organizationId: users.organizationId, orgRole: users.orgRole })
    .from(users).where(eq(users.organizationId, orgId)).orderBy(asc(users.name));
}
export async function getUserById(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(users).where(eq(users.id, id)).limit(1);
  return result[0];
}

export async function inviteTeamMember(data: { name: string; email: string; title?: string; role?: "user" | "pm" | "admin" }, orgId?: number | null) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  if (!orgId || !Number.isInteger(orgId) || orgId <= 0) throw new Error("Invitations require an organization");
  const normalizedEmail = data.email.trim().toLowerCase();
  // Create a team member record as a placeholder for the invited user
  const result = await db.insert(teamMembers).values({
    name: data.name,
    email: normalizedEmail,
    title: data.title ?? null,
    isActive: true,
    organizationId: orgId,
  });
  return { id: result[0].insertId };
}

export async function linkUserToInvitedTeamMember(data: { teamMemberId: number; userId: number; email: string; organizationId: number; name?: string }) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const normalizedEmail = data.email.trim().toLowerCase();
  if (!Number.isInteger(data.organizationId) || data.organizationId <= 0) return false;
  const result = await db.select().from(teamMembers).where(eq(teamMembers.id, data.teamMemberId)).limit(1);
  const member = result[0];
  if (!member) return false;
  if (!member.isActive || member.organizationId !== data.organizationId || (member.userId != null && member.userId !== data.userId)) return false;
  if ((member.email ?? "").trim().toLowerCase() !== normalizedEmail) return false;
  const [user] = await db.select({ id: users.id, email: users.email, organizationId: users.organizationId })
    .from(users).where(eq(users.id, data.userId)).limit(1);
  if (!user || user.organizationId !== data.organizationId || (user.email ?? "").trim().toLowerCase() !== normalizedEmail) return false;
  const update: Partial<InsertTeamMember> = {
    userId: data.userId,
    email: normalizedEmail,
  };

  if (data.name?.trim()) {
    update.name = data.name.trim();
  }

  const updated = await db.update(teamMembers).set(update).where(and(
    eq(teamMembers.id, data.teamMemberId),
    eq(teamMembers.organizationId, data.organizationId),
    isNull(teamMembers.userId),
    eq(teamMembers.isActive, true),
  ));
  return (updated[0] as { affectedRows?: number }).affectedRows !== 0;
}

// ── Team Absences ──────────────────────────────────────────────────
export async function listTeamAbsences(filters?: { teamMemberId?: number; startDate?: Date; endDate?: Date }, orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) return [];
  const conditions = [];
  if (orgId) conditions.push(eq(teamAbsences.organizationId, orgId));
  if (filters?.teamMemberId) conditions.push(eq(teamAbsences.teamMemberId, filters.teamMemberId));
  if (filters?.startDate) conditions.push(gte(teamAbsences.endDate, filters.startDate));
  if (filters?.endDate) conditions.push(lte(teamAbsences.startDate, filters.endDate));

  const where = conditions.length > 0 ? and(...conditions) : undefined;

  try {
    return await db
      .select({
        id: teamAbsences.id,
        teamMemberId: teamAbsences.teamMemberId,
        absenceType: teamAbsences.absenceType,
        startDate: teamAbsences.startDate,
        endDate: teamAbsences.endDate,
        startTimeMinutes: teamAbsences.startTimeMinutes,
        endTimeMinutes: teamAbsences.endTimeMinutes,
        notes: teamAbsences.notes,
        approvalStatus: teamAbsences.approvalStatus,
        createdById: teamAbsences.createdById,
        createdAt: teamAbsences.createdAt,
        updatedAt: teamAbsences.updatedAt,
        teamMemberName: teamMembers.name,
        teamMemberTitle: teamMembers.title,
        teamMemberAvatarColor: teamMembers.avatarColor,
        teamMemberIsActive: teamMembers.isActive,
      })
      .from(teamAbsences)
      .innerJoin(teamMembers, and(eq(teamAbsences.teamMemberId, teamMembers.id), eq(teamAbsences.organizationId, teamMembers.organizationId)))
      .where(where)
      .orderBy(asc(teamAbsences.startDate), asc(teamMembers.name));
  } catch (error) {
    if (isMissingTableError(error)) {
      console.warn("[Database] team_absences table not found yet; returning empty absence list");
      return [];
    }
    throw error;
  }
}

export async function getTeamAbsence(id: number) {
  const db = await getDb();
  if (!db) return undefined;

  try {
    const result = await db
      .select({
        id: teamAbsences.id,
        teamMemberId: teamAbsences.teamMemberId,
        absenceType: teamAbsences.absenceType,
        startDate: teamAbsences.startDate,
        endDate: teamAbsences.endDate,
        startTimeMinutes: teamAbsences.startTimeMinutes,
        endTimeMinutes: teamAbsences.endTimeMinutes,
        notes: teamAbsences.notes,
        approvalStatus: teamAbsences.approvalStatus,
        createdById: teamAbsences.createdById,
        createdAt: teamAbsences.createdAt,
        updatedAt: teamAbsences.updatedAt,
        teamMemberName: teamMembers.name,
        teamMemberTitle: teamMembers.title,
        teamMemberAvatarColor: teamMembers.avatarColor,
        teamMemberIsActive: teamMembers.isActive,
      })
      .from(teamAbsences)
      .innerJoin(teamMembers, and(eq(teamAbsences.teamMemberId, teamMembers.id), eq(teamAbsences.organizationId, teamMembers.organizationId)))
      .where(eq(teamAbsences.id, id))
      .limit(1);

    return result[0];
  } catch (error) {
    if (isMissingTableError(error)) {
      console.warn("[Database] team_absences table not found yet; returning no absence record");
      return undefined;
    }
    throw error;
  }
}

export async function createTeamAbsence(data: InsertTeamAbsence, orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  try {
    const values = orgId ? { ...data, organizationId: orgId } : data;
    const result = await db.insert(teamAbsences).values(values);
    return { id: result[0].insertId };
  } catch (error) {
    if (isMissingTableError(error)) {
      throw new Error("The team absences table has not been created yet. Please run the provided SQL in Railway first.");
    }
    throw error;
  }
}

export async function updateTeamAbsence(id: number, data: Partial<InsertTeamAbsence>) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  try {
    await db.update(teamAbsences).set(data).where(eq(teamAbsences.id, id));
  } catch (error) {
    if (isMissingTableError(error)) {
      throw new Error("The team absences table has not been created yet. Please run the provided SQL in Railway first.");
    }
    throw error;
  }
}

export async function deleteTeamAbsence(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  try {
    await db.delete(teamAbsences).where(eq(teamAbsences.id, id));
  } catch (error) {
    if (isMissingTableError(error)) {
      throw new Error("The team absences table has not been created yet. Please run the provided SQL in Railway first.");
    }
    throw error;
  }
}

// ── Projects ───────────────────────────────────────────────────────
export async function listProjects(filters?: { status?: string; phase?: string; managerId?: number }, orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) return [];
  const conditions = [];
  if (orgId) conditions.push(eq(projects.organizationId, orgId));
  if (filters?.status) conditions.push(eq(projects.status, filters.status as any));
  if (filters?.phase) conditions.push(eq(projects.phase, filters.phase as any));
  if (filters?.managerId) conditions.push(eq(projects.projectManagerId, filters.managerId));
  const where = conditions.length > 0 ? and(...conditions) : undefined;
  const rows = await db.select().from(projects).where(where).orderBy(desc(projects.updatedAt));
  // Attach unpaid invoice count per project
  if (rows.length === 0) return rows.map(r => ({ ...r, unpaidInvoiceCount: 0 }));
  const projectIds = rows.map(r => r.id);
  const unpaidCounts = await db.select({
    projectId: invoices.projectId,
    cnt: sql<number>`count(*)`,
  }).from(invoices)
    .where(and(
      inArray(invoices.projectId, projectIds),
      eq(invoices.organizationId, orgId),
      ne(invoices.status, 'paid'),
      ne(invoices.status, 'draft'),
    ))
    .groupBy(invoices.projectId);
  const unpaidMap = new Map(unpaidCounts.map(r => [r.projectId, Number(r.cnt)]));

  // Project Team is the current assignment source. Prefer its newest PM role
  // when returning cards, while falling back to the legacy project field for
  // older projects that have no Project Team entry yet.
  const pmAssignments = await db.select({
    projectId: projectTeamMembers.projectId,
    teamMemberId: projectTeamMembers.teamMemberId,
  })
    .from(projectTeamMembers)
    .where(and(
      inArray(projectTeamMembers.projectId, projectIds),
      eq(projectTeamMembers.role, "pm"),
    ))
    .orderBy(desc(projectTeamMembers.createdAt), desc(projectTeamMembers.id));
  const primaryPmByProject = new Map<number, number>();
  for (const assignment of pmAssignments) {
    if (!primaryPmByProject.has(assignment.projectId)) {
      primaryPmByProject.set(assignment.projectId, assignment.teamMemberId);
    }
  }

  return rows.map(r => ({
    ...r,
    projectManagerId: primaryPmByProject.get(r.id) ?? r.projectManagerId,
    unpaidInvoiceCount: unpaidMap.get(r.id) ?? 0,
  }));
}

export async function getProject(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(projects).where(eq(projects.id, id)).limit(1);
  const project = result[0];
  if (!project) return undefined;

  // Sent and overdue invoices remain unpaid, even when invoicing has reached
  // the full contract fee. Exclude drafts because they have not been issued.
  const [unpaid] = await db.select({
    count: sql<number>`count(*)`,
  }).from(invoices).where(and(
    eq(invoices.projectId, id),
    ne(invoices.status, "paid"),
    ne(invoices.status, "draft"),
  ));

  const [teamPm] = await db.select({ teamMemberId: projectTeamMembers.teamMemberId })
    .from(projectTeamMembers)
    .where(and(
      eq(projectTeamMembers.projectId, id),
      eq(projectTeamMembers.role, "pm"),
    ))
    .orderBy(desc(projectTeamMembers.createdAt), desc(projectTeamMembers.id))
    .limit(1);

  return {
    ...project,
    projectManagerId: teamPm?.teamMemberId ?? project.projectManagerId,
    unpaidInvoiceCount: Number(unpaid?.count ?? 0),
  };
}

function organizationCondition(column: AnyMySqlColumn, orgId: number | null | undefined) {
  requireOrganizationId(orgId);
  return eq(column, orgId);
}

type ProjectScopeDb = Pick<ReturnType<typeof drizzle>, "select">;

async function requireOwnedProject(db: ProjectScopeDb, projectId: number, orgId: number | null | undefined) {
  const [project] = await db.select({ id: projects.id, organizationId: projects.organizationId, billingType: projects.billingType, contractedFee: projects.contractedFee, notToExceedCents: projects.notToExceedCents })
    .from(projects)
    .where(and(eq(projects.id, projectId), organizationCondition(projects.organizationId, orgId)))
    .limit(1);
  if (!project) throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
  return project;
}

async function validateSubBudgetAssignment(
  db: ProjectScopeDb,
  projectId: number,
  subBudgetId: number | null | undefined,
  orgId: number | null | undefined,
) {
  await requireOwnedProject(db, projectId, orgId);
  if (subBudgetId == null) return;
  const [budget] = await db.select({ id: projectSubBudgets.id })
    .from(projectSubBudgets)
    .where(and(
      eq(projectSubBudgets.id, subBudgetId),
      eq(projectSubBudgets.projectId, projectId),
      organizationCondition(projectSubBudgets.organizationId, orgId),
    ))
    .limit(1).for("update");
  if (!budget) throw new TRPCError({ code: "BAD_REQUEST", message: "Sub-budget does not belong to this project and organization" });
}

export async function assertProjectInOrganization(projectId: number, orgId: number | null | undefined) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
  return requireOwnedProject(db, projectId, orgId);
}

export async function listProjectSubBudgetOptions(projectId: number, orgId: number | null | undefined): Promise<SubBudgetOption[]> {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) return [];
  await requireOwnedProject(db, projectId, orgId);
  return db.select({ id: projectSubBudgets.id, name: projectSubBudgets.name, phase: projectSubBudgets.phase, status: projectSubBudgets.status })
    .from(projectSubBudgets)
    .where(and(eq(projectSubBudgets.projectId, projectId), organizationCondition(projectSubBudgets.organizationId, orgId)))
    .orderBy(asc(projectSubBudgets.name), asc(projectSubBudgets.id));
}

export async function listProjectSubBudgets(projectId: number, orgId: number | null | undefined): Promise<ProjectSubBudgetSummary> {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) return { items: [], originalBudgetCents: 0, approvedAdditionsCents: 0, approvedBudgetCents: 0 };
  const project = await requireOwnedProject(db, projectId, orgId);
  const subBudgets = await db.select().from(projectSubBudgets)
    .where(and(eq(projectSubBudgets.projectId, projectId), organizationCondition(projectSubBudgets.organizationId, orgId)))
    .orderBy(asc(projectSubBudgets.name), asc(projectSubBudgets.id));

  const [rates, entries, contracts] = await Promise.all([
    buildUserBillingRateMap(db, orgId),
    db.select({ subBudgetId: timeEntries.subBudgetId, userId: timeEntries.userId, durationMinutes: timeEntries.durationMinutes, billable: timeEntries.billable })
      .from(timeEntries).where(and(eq(timeEntries.projectId, projectId), sql`${timeEntries.endTime} IS NOT NULL`)),
    db.select({ subBudgetId: consultantContracts.subBudgetId, contractAmount: consultantContracts.contractAmount })
      .from(consultantContracts).where(eq(consultantContracts.projectId, projectId)),
  ]);
  const actuals = new Map<number, Pick<SubBudgetItem, "laborCostCents" | "billableValueCents" | "consultantCostCents" | "totalMinutes" | "billableMinutes">>();
  for (const entry of entries) {
    if (entry.subBudgetId == null) continue;
    const prior = actuals.get(entry.subBudgetId) ?? { laborCostCents: 0, billableValueCents: 0, consultantCostCents: 0, totalMinutes: 0, billableMinutes: 0 };
    const minutes = entry.durationMinutes ?? 0;
    const amount = Math.round((minutes / 60) * (rates.get(entry.userId) ?? 0));
    actuals.set(entry.subBudgetId, {
      ...prior,
      laborCostCents: prior.laborCostCents + amount,
      billableValueCents: prior.billableValueCents + (entry.billable ? amount : 0),
      totalMinutes: prior.totalMinutes + minutes,
      billableMinutes: prior.billableMinutes + (entry.billable ? minutes : 0),
    });
  }
  for (const contract of contracts) {
    if (contract.subBudgetId == null) continue;
    const prior = actuals.get(contract.subBudgetId) ?? { laborCostCents: 0, billableValueCents: 0, consultantCostCents: 0, totalMinutes: 0, billableMinutes: 0 };
    actuals.set(contract.subBudgetId, { ...prior, consultantCostCents: prior.consultantCostCents + (contract.contractAmount ?? 0) });
  }

  const originalBudgetCents = project.billingType === "hourly" ? project.notToExceedCents ?? 0 : project.contractedFee ?? 0;
  const items: SubBudgetItem[] = subBudgets.map((budget) => {
    const cost = actuals.get(budget.id) ?? { laborCostCents: 0, billableValueCents: 0, consultantCostCents: 0, totalMinutes: 0, billableMinutes: 0 };
    const actualCents = cost.laborCostCents + cost.consultantCostCents;
    return {
      ...budget,
      phase: budget.phase as SubBudgetItem["phase"],
      kind: budget.kind as SubBudgetItem["kind"],
      status: budget.status as SubBudgetItem["status"],
      trackingMode: budget.trackingMode as SubBudgetItem["trackingMode"],
      notToExceedCents: budget.notToExceedCents ?? null,
      baseBudgetCents: originalBudgetCents,
      ...cost,
      actualCents,
      remainingCents: budget.trackingMode === "hourly"
        ? budget.kind === "approved_addition"
          ? (budget.notToExceedCents ?? 0) - cost.billableValueCents
          : originalBudgetCents - actualCents
        : budget.budgetCents - actualCents,
    };
  });
  const approvedAdditionsCents = items.reduce((sum, item) => sum + getSubBudgetCapContribution(item), 0);
  const approvedBudgetCents = project.billingType === "hourly" && originalBudgetCents === 0
    ? 0 : originalBudgetCents + approvedAdditionsCents;
  return { items, originalBudgetCents, approvedAdditionsCents, approvedBudgetCents };
}

export async function createProjectSubBudget(data: Omit<InsertProjectSubBudget, "organizationId" | "status">, orgId: number | null | undefined) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await requireOwnedProject(db, data.projectId, orgId);
  if (data.trackingMode === "fixed_amount" && data.notToExceedCents != null) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "NTE applies only to hourly sub-budgets" });
  }
  const result = await db.insert(projectSubBudgets).values({
    ...data,
    trackingMode: data.trackingMode ?? "fixed_amount",
    notToExceedCents: data.trackingMode === "hourly" ? data.notToExceedCents ?? null : null,
    status: "approved",
    organizationId: orgId ?? null,
  });
  return { id: result[0].insertId };
}

export async function updateProjectSubBudget(id: number, data: Partial<Omit<InsertProjectSubBudget, "id" | "organizationId" | "projectId" | "status">>, orgId: number | null | undefined) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(projectSubBudgets)
      .where(and(eq(projectSubBudgets.id, id), organizationCondition(projectSubBudgets.organizationId, orgId)))
      .limit(1).for("update");
    if (!current) throw new TRPCError({ code: "NOT_FOUND", message: "Sub-budget not found" });
    await requireOwnedProject(tx, current.projectId, orgId);
    const nextMode = data.trackingMode ?? current.trackingMode;
    if (nextMode === "fixed_amount" && data.notToExceedCents != null) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "NTE applies only to hourly sub-budgets" });
    }
    // Allowlist mutable fields so a stale caller cannot accidentally approve a legacy proposal.
    const patch = {
      name: data.name,
      phase: data.phase,
      description: data.description,
      budgetCents: data.budgetCents,
      kind: data.kind,
      trackingMode: data.trackingMode,
      notToExceedCents: data.trackingMode === "fixed_amount" ? null : data.notToExceedCents,
    };
    if (Object.values(patch).some((value) => value !== undefined)) {
      await tx.update(projectSubBudgets).set(patch).where(eq(projectSubBudgets.id, id));
    }
    return { success: true };
  });
}

export async function deleteProjectSubBudget(id: number, orgId: number | null | undefined) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(projectSubBudgets)
      .where(and(eq(projectSubBudgets.id, id), organizationCondition(projectSubBudgets.organizationId, orgId)))
      .limit(1).for("update");
    if (!current) throw new TRPCError({ code: "NOT_FOUND", message: "Sub-budget not found" });
    await requireOwnedProject(tx, current.projectId, orgId);
    const [timeCost, consultantCost] = await Promise.all([
      tx.select({ count: sql<number>`count(*)` }).from(timeEntries).where(eq(timeEntries.subBudgetId, id)),
      tx.select({ count: sql<number>`count(*)` }).from(consultantContracts).where(eq(consultantContracts.subBudgetId, id)),
    ]);
    if (Number(timeCost[0]?.count ?? 0) + Number(consultantCost[0]?.count ?? 0) > 0) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Cannot delete a sub-budget with attributed time or consultant costs" });
    }
    await tx.delete(projectSubBudgets).where(eq(projectSubBudgets.id, id));
    return { success: true };
  });
}

export async function createProject(data: InsertProject, orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const terms = normalizeBillingTerms({
    billingType: data.billingType,
    contractedFee: data.contractedFee,
    hourlyRateCents: data.hourlyRateCents,
    notToExceedCents: data.notToExceedCents,
    revenueTargetCents: data.revenueTargetCents,
  });
  const checklist = normalizeKickoffChecklist(data.kickoffChecklist);
  const values = {
    ...data,
    ...terms,
    kickoffChecklist: checklist,
    ...(orgId ? { organizationId: orgId } : {}),
  };

  // Keep the legacy creation-time Project Manager field and the newer project
  // team list in sync. The transaction prevents a project from being created
  // without its selected PM assignment if either write fails.
  return db.transaction(async (tx) => {
    const result = await tx.insert(projects).values(values);
    const projectId = result[0].insertId;

    if (data.projectManagerId !== null && data.projectManagerId !== undefined) {
      await tx.insert(projectTeamMembers).values({
        projectId,
        teamMemberId: data.projectManagerId,
        role: "pm",
      });
    }
    const description = buildKickoffFollowupDescription(checklist, data.projectType);
    if (description) {
      const taskResult = await tx.insert(tasks).values({
        organizationId: orgId,
        projectId,
        assigneeId: data.projectManagerId ?? null,
        title: KICKOFF_FOLLOWUP_TASK_TITLE,
        description,
        status: "todo",
        priority: 5,
        sortOrder: 0,
        startDate: new Date(),
      });
      await createTaskAssignmentNotification(tx, { id: taskResult[0].insertId, title: KICKOFF_FOLLOWUP_TASK_TITLE, projectId }, data.projectManagerId, orgId);
    }
    try {
      await seedInitialBillingPhase(
        tx as any,
        projectId,
        orgId ?? data.organizationId,
        terms,
        data.startDate ?? new Date(),
      );
    } catch (error) {
      console.warn("[Database] Could not seed billing phase on create:", error);
    }

    return { id: projectId };
  });
}

export async function updateProject(id: number, data: ProjectUpdateInput) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  return db.transaction(async (tx) => {
    const billingFieldsChanged = (
      data.billingType !== undefined ||
      data.contractedFee !== undefined ||
      data.hourlyRateCents !== undefined ||
      data.notToExceedCents !== undefined ||
      data.revenueTargetCents !== undefined
    );
    let nextData = { ...data };
    if (billingFieldsChanged) {
      const [current] = await tx.select().from(projects).where(eq(projects.id, id)).limit(1);
      if (current) {
        const billingPatch = await applyProjectBillingUpdate(tx as any, id, current, {
          billingType: data.billingType as any,
          contractedFee: data.contractedFee,
          hourlyRateCents: data.hourlyRateCents,
          notToExceedCents: data.notToExceedCents,
          revenueTargetCents: data.revenueTargetCents,
          billingChangeDate: (data as any).billingChangeDate ?? null,
          billingChangeNotes: (data as any).billingChangeNotes ?? null,
        });
        nextData = { ...nextData, ...billingPatch };
      }
    }
    delete (nextData as any).billingChangeDate;
    delete (nextData as any).billingChangeNotes;
    await tx.update(projects).set(nextData).where(eq(projects.id, id));

    // The card's primary PM is stored on projects, while the Details panel
    // displays project_team_members. Keep a directly selected manager present
    // in both places without disturbing any additional PM team assignments.
    if (data.projectManagerId !== null && data.projectManagerId !== undefined) {
      const existingPm = await tx.select({ id: projectTeamMembers.id })
        .from(projectTeamMembers)
        .where(and(
          eq(projectTeamMembers.projectId, id),
          eq(projectTeamMembers.teamMemberId, data.projectManagerId),
          eq(projectTeamMembers.role, "pm"),
        ))
        .limit(1);
      if (existingPm.length > 0) await tx.delete(projectTeamMembers).where(eq(projectTeamMembers.id, existingPm[0].id));
      // The newest PM assignment is primary in project details. Reinsert an
      // existing selection so explicit manager changes follow that same rule.
      await tx.insert(projectTeamMembers).values({ projectId: id, teamMemberId: data.projectManagerId, role: "pm" });
    }
    if (data.projectManagerId !== undefined) await updateKickoffTaskAssignee(tx, id);
  });
}

async function getEffectiveProjectManagerId(tx: any, projectId: number, fallback: number | null) {
  const [assignment] = await tx.select({ teamMemberId: projectTeamMembers.teamMemberId })
    .from(projectTeamMembers)
    .where(and(eq(projectTeamMembers.projectId, projectId), eq(projectTeamMembers.role, "pm")))
    .orderBy(desc(projectTeamMembers.createdAt), desc(projectTeamMembers.id))
    .limit(1);
  return assignment?.teamMemberId ?? fallback;
}

async function updateKickoffTaskAssignee(tx: any, projectId: number) {
  const [project] = await tx.select({ organizationId: projects.organizationId, projectManagerId: projects.projectManagerId }).from(projects)
    .where(eq(projects.id, projectId)).limit(1);
  if (project?.organizationId == null) return;
  const assigneeId = await getEffectiveProjectManagerId(tx, projectId, project.projectManagerId);
  const generatedTasks: (typeof tasks.$inferSelect)[] = await tx.select().from(tasks)
    .where(and(eq(tasks.projectId, projectId), eq(tasks.organizationId, project.organizationId)))
    .for("update");
  for (const task of generatedTasks) {
    if (task.status === "done" || !task.description?.startsWith(KICKOFF_FOLLOWUP_TASK_MARKER) || task.assigneeId === assigneeId) continue;
    await tx.update(tasks).set({ assigneeId })
      .where(and(eq(tasks.id, task.id), eq(tasks.organizationId, project.organizationId)));
    await createTaskAssignmentNotification(tx, { id: task.id, title: task.title, projectId }, assigneeId, project.organizationId);
  }
}

export async function saveProjectKickoffChecklist(
  projectId: number,
  projectType: KickoffProjectType | null,
  checklist: KickoffChecklistRecord,
  orgId: number | null | undefined,
  existingTransaction?: any,
) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  const persist = async (tx: any) => {
    const [project] = await tx.select({ id: projects.id, projectManagerId: projects.projectManagerId })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.organizationId, orgId)))
      .limit(1)
      .for("update");
    if (!project) throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
    const projectManagerId = await getEffectiveProjectManagerId(tx, projectId, project.projectManagerId);

    await tx.update(projects)
      .set({ projectType, kickoffChecklist: checklist })
      .where(and(eq(projects.id, projectId), eq(projects.organizationId, orgId)));

    const description = buildKickoffFollowupDescription(checklist, projectType);
    const projectTasks: (typeof tasks.$inferSelect)[] = await tx.select().from(tasks)
      .where(and(eq(tasks.projectId, projectId), eq(tasks.organizationId, orgId)))
      .for("update");
    const generatedTasks = projectTasks.filter(task =>
      task.description?.startsWith(KICKOFF_FOLLOWUP_TASK_MARKER),
    );
    const activeGeneratedTasks = generatedTasks.filter(task => task.status !== "done");

    if (!description) {
      for (const task of activeGeneratedTasks) {
        await tx.update(tasks).set({ status: "done", completedAt: new Date() })
          .where(and(eq(tasks.id, task.id), eq(tasks.organizationId, orgId)));
      }
      return { success: true, followUpTaskId: null };
    }

    const [activeTask, ...duplicateActiveTasks] = activeGeneratedTasks;
    if (activeTask) {
      await tx.update(tasks).set({ description, assigneeId: projectManagerId })
        .where(and(eq(tasks.id, activeTask.id), eq(tasks.organizationId, orgId)));
      if (activeTask.assigneeId !== projectManagerId && projectManagerId != null) {
        await createTaskAssignmentNotification(
          tx,
          { id: activeTask.id, title: activeTask.title, projectId },
          projectManagerId,
          orgId,
        );
      }
      for (const duplicate of duplicateActiveTasks) {
        await tx.update(tasks).set({ status: "done", completedAt: new Date() })
          .where(and(eq(tasks.id, duplicate.id), eq(tasks.organizationId, orgId)));
      }
      return { success: true, followUpTaskId: activeTask.id };
    }

    const result = await tx.insert(tasks).values({
      organizationId: orgId,
      projectId,
      assigneeId: projectManagerId,
      title: KICKOFF_FOLLOWUP_TASK_TITLE,
      description,
      status: "todo",
      priority: 5,
      sortOrder: 0,
      startDate: new Date(),
    });
    const followUpTaskId = result[0].insertId;
    await createTaskAssignmentNotification(
      tx,
      { id: followUpTaskId, title: KICKOFF_FOLLOWUP_TASK_TITLE, projectId },
      projectManagerId,
      orgId,
    );
    return { success: true, followUpTaskId };
  };
  return existingTransaction ? persist(existingTransaction) : db.transaction(persist);
}

export async function savePublicProjectKickoffItemUpdates(
  token: string,
  projectId: number,
  updates: Record<string, Partial<KickoffChecklistItemState>>,
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  return db.transaction(async (tx) => {
    const now = new Date();
    const [shareToken] = await tx.select().from(clientShareTokens)
      .where(and(
        eq(clientShareTokens.token, token),
        eq(clientShareTokens.isActive, true),
        or(isNull(clientShareTokens.expiresAt), gt(clientShareTokens.expiresAt, now)),
      ))
      .limit(1)
      .for("update");
    if (!shareToken || shareToken.organizationId == null) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Checklist link is invalid or expired" });
    }

    const [project] = await tx.select().from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.organizationId, shareToken.organizationId)))
      .limit(1)
      .for("update");
    const tokenCoversProject = project && doesKickoffShareTokenCoverProject(shareToken, project);
    if (!project || !tokenCoversProject) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Project not found for this checklist link" });
    }

    const projectType = project.projectType as KickoffProjectType | null;
    const patchResult = applyPublicKickoffItemUpdates(project.kickoffChecklist, projectType, updates);
    if (!patchResult.ok) {
      const message = patchResult.reason === "text"
        ? "Checklist text exceeds the 1000-character limit"
        : patchResult.reason === "waiver"
          ? "Add a reason for every item marked Waived / N/A"
          : "Checklist item update is invalid or unavailable";
      throw new TRPCError({ code: "BAD_REQUEST", message });
    }
    return saveProjectKickoffChecklist(projectId, projectType, patchResult.checklist, shareToken.organizationId, tx);
  });
}

export async function deleteProject(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.transaction(async (tx) => {
    const [project] = await tx.select({ id: projects.id, organizationId: projects.organizationId }).from(projects)
      .where(eq(projects.id, id))
      .limit(1).for("update");
    if (!project) throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
    const taskScope = project.organizationId == null
      ? and(eq(tasks.projectId, id), isNull(tasks.organizationId))
      : and(eq(tasks.projectId, id), eq(tasks.organizationId, project.organizationId));
    const projectTasks = await tx.select({ id: tasks.id }).from(tasks)
      .where(taskScope)
      .for("update");
    if (project.organizationId != null && project.organizationId > 0) {
      await deleteTaskAssignmentNotifications(tx, projectTasks.map((task) => task.id), project.organizationId);
    }
    await tx.delete(tasks).where(eq(tasks.projectId, id));
  });
  console.log(`[deleteProject] Deleting project ${id}`);
  // Disable FK checks to handle any implicit constraints from drizzle-kit migrations
  await db.execute(sql`SET FOREIGN_KEY_CHECKS = 0`);
  try {
    // Each delete is wrapped in try/catch to skip missing tables
    const safeDel = async (fn: () => Promise<any>, label: string) => {
      try { await fn(); } catch (e: any) {
        const cause = e?.cause;
        console.warn(`[deleteProject] ${label} failed: code=${e?.code || cause?.code} errno=${e?.errno || cause?.errno} sqlState=${e?.sqlState || cause?.sqlState} msg=${e?.message}`);
        // For child table cleanup, skip ALL errors — the important delete is projects at the end
        // This handles: missing tables, FK constraints, connection issues on individual tables
      }
    };
    await safeDel(() => db.delete(tasks).where(eq(tasks.projectId, id)), 'tasks');
    await safeDel(() => db.delete(projectNotes).where(eq(projectNotes.projectId, id)), 'projectNotes');
    await safeDel(() => db.delete(projectFiles).where(eq(projectFiles.projectId, id)), 'projectFiles');
    await safeDel(async () => {
      console.log(`[deleteProject] Attempting raw SQL delete from invoices for project ${id}`);
      await db.execute(sql`DELETE FROM invoices WHERE projectId = ${id}`);
      console.log(`[deleteProject] Raw SQL invoices delete succeeded`);
    }, 'invoices');
    await safeDel(() => db.delete(clientShareTokens).where(eq(clientShareTokens.projectId, id)), 'clientShareTokens');
    await safeDel(() => db.delete(notifications).where(eq(notifications.relatedProjectId, id)), 'notifications');
    // Delete consultant payments for all consultants on this project
    try {
      const projectConsultants = await db.select({ id: consultantContracts.id }).from(consultantContracts).where(eq(consultantContracts.projectId, id));
      for (const c of projectConsultants) {
        await safeDel(() => db.delete(consultantPayments).where(eq(consultantPayments.consultantId, c.id)), 'consultantPayments');
      }
      await safeDel(() => db.delete(consultantContracts).where(eq(consultantContracts.projectId, id)), 'consultantContracts');
    } catch (e: any) {
      console.warn(`[deleteProject] consultant cleanup failed:`, e?.message);
    }
    await safeDel(() => db.delete(timeEntries).where(eq(timeEntries.projectId, id)), 'timeEntries');
    await safeDel(() => db.delete(projectBillingPhases).where(eq(projectBillingPhases.projectId, id)), 'projectBillingPhases');
    await safeDel(() => db.delete(projectSubBudgets).where(eq(projectSubBudgets.projectId, id)), 'projectSubBudgets');
    // Final delete of the project itself — use raw SQL as fallback if Drizzle ORM fails
    try {
      await db.delete(projects).where(eq(projects.id, id));
    } catch (e: any) {
      console.warn(`[deleteProject] ORM delete failed, trying raw SQL:`, e?.message);
      await db.execute(sql`DELETE FROM projects WHERE id = ${id}`);
    }
    console.log(`[deleteProject] Successfully deleted project ${id}`);
  } finally {
    await db.execute(sql`SET FOREIGN_KEY_CHECKS = 1`);
  }
}

// ── Tasks ──────────────────────────────────────────────────────────
export async function listTasks(filters?: { projectId?: number; assigneeId?: number; status?: string }, orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) return [];
  const conditions = [];
  if (orgId) conditions.push(eq(tasks.organizationId, orgId));
  if (filters?.projectId) conditions.push(eq(tasks.projectId, filters.projectId));
  if (filters?.assigneeId) conditions.push(eq(tasks.assigneeId, filters.assigneeId));
  if (filters?.status) conditions.push(eq(tasks.status, filters.status as any));
  const where = conditions.length > 0 ? and(...conditions) : undefined;
  return db.select().from(tasks).where(where).orderBy(asc(tasks.sortOrder), asc(tasks.priority));
}

export async function getTask(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(tasks).where(eq(tasks.id, id)).limit(1);
  return result[0];
}

async function deleteTaskAssignmentNotifications(tx: any, taskIds: number[], orgId: number) {
  if (taskIds.length === 0) return;
  await tx.delete(notifications).where(and(
    eq(notifications.organizationId, orgId),
    eq(notifications.type, "general"),
    eq(notifications.title, TASK_ASSIGNMENT_NOTIFICATION_TITLE),
    isNotNull(notifications.userId),
    inArray(notifications.relatedTaskId, taskIds),
  ));
}

async function requireTaskProject(tx: any, projectId: number, orgId: number) {
  const [project] = await tx.select({ id: projects.id }).from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.organizationId, orgId)))
    .limit(1).for("update");
  if (!project) throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
}

async function requireTaskAssigneeMember(tx: any, assigneeId: number, orgId: number) {
  const [member] = await tx.select({ id: teamMembers.id, userId: teamMembers.userId })
    .from(teamMembers)
    .where(and(eq(teamMembers.id, assigneeId), eq(teamMembers.organizationId, orgId)))
    .limit(1).for("update");
  if (!member) throw new TRPCError({ code: "NOT_FOUND", message: "Team member not found" });
  return member;
}

async function createTaskAssignmentNotification(
  tx: any,
  task: { id: number; title: string; projectId: number },
  assigneeId: number | null | undefined,
  orgId: number,
) {
  if (assigneeId == null) return;
  const member = await requireTaskAssigneeMember(tx, assigneeId, orgId);
  if (member.userId == null) return;
  const [assignee] = await tx.select({ id: users.id }).from(users)
    .where(and(eq(users.id, member.userId), eq(users.organizationId, orgId)))
    .limit(1).for("update");
  const [activeMember] = await tx.select({ id: teamMembers.id }).from(teamMembers)
    .where(and(eq(teamMembers.id, assigneeId), eq(teamMembers.organizationId, orgId), eq(teamMembers.isActive, true)))
    .limit(1).for("update");
  if (!assignee || !activeMember) return;
  await tx.insert(notifications).values({
    organizationId: orgId,
    userId: assignee.id,
    type: "general",
    title: TASK_ASSIGNMENT_NOTIFICATION_TITLE,
    message: `You have been assigned to "${task.title}".`,
    relatedTaskId: task.id,
    relatedProjectId: task.projectId,
  });
}

export async function createTask(data: InsertTask, orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  // The form defaults to today; retain a server-side fallback for every create path.
  const taskData = { ...data, startDate: data.startDate ?? new Date() };
  return db.transaction(async (tx) => {
    await requireTaskProject(tx, taskData.projectId, orgId);
    if (taskData.assigneeId != null) await requireTaskAssigneeMember(tx, taskData.assigneeId, orgId);
    const result = await tx.insert(tasks).values({ ...taskData, organizationId: orgId });
    const id = result[0].insertId;
    await createTaskAssignmentNotification(tx, { id, title: taskData.title, projectId: taskData.projectId }, taskData.assigneeId, orgId);
    return { id };
  });
}
export async function updateTask(id: number, data: Partial<InsertTask>, orgId: number | null | undefined) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  return db.transaction(async (tx) => {
    const [target] = await tx.select({ projectId: tasks.projectId }).from(tasks)
      .where(and(eq(tasks.id, id), eq(tasks.organizationId, orgId)))
      .limit(1);
    if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "Task not found" });
    // Match create/delete lock order; re-read the task after locking its project.
    await requireTaskProject(tx, target.projectId, orgId);
    const [current] = await tx.select().from(tasks)
      .where(and(eq(tasks.id, id), eq(tasks.organizationId, orgId)))
      .limit(1).for("update");
    if (!current || current.projectId !== target.projectId) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Task not found" });
    }
    const { id: _ignoredId, organizationId: _ignoredOrg, projectId: _ignoredProject, ...patch } = data;
    const assignmentChanged = patch.assigneeId !== undefined && patch.assigneeId !== current.assigneeId;
    if (patch.assigneeId != null) await requireTaskAssigneeMember(tx, patch.assigneeId, orgId);
    await tx.update(tasks).set(patch).where(and(eq(tasks.id, id), eq(tasks.organizationId, orgId)));
    if (assignmentChanged && patch.assigneeId != null) {
      await createTaskAssignmentNotification(tx, { id, title: data.title ?? current.title, projectId: current.projectId }, patch.assigneeId, orgId);
    }
  });
}
export async function deleteTask(id: number, orgId: number | null | undefined) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  return db.transaction(async (tx) => {
    const [task] = await tx.select({ id: tasks.id }).from(tasks)
      .where(and(eq(tasks.id, id), eq(tasks.organizationId, orgId)))
      .limit(1).for("update");
    if (!task) throw new TRPCError({ code: "NOT_FOUND", message: "Task not found" });
    await deleteTaskAssignmentNotifications(tx, [id], orgId);
    await tx.delete(tasks).where(and(eq(tasks.id, id), eq(tasks.organizationId, orgId)));
  });
}

export async function reorderTasks(taskOrders: { id: number; sortOrder: number }[]) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  for (const t of taskOrders) {
    await db.update(tasks).set({ sortOrder: t.sortOrder }).where(eq(tasks.id, t.id));
  }
}

export async function purgeArchivedTasks(orgId: number) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.transaction(async (tx) => {
    const archivedTasks = await tx.select({ id: tasks.id }).from(tasks)
      .where(and(eq(tasks.status, "done"), eq(tasks.organizationId, orgId)))
      .for("update");
    await deleteTaskAssignmentNotifications(tx, archivedTasks.map((task) => task.id), orgId);
    await tx.delete(tasks).where(and(eq(tasks.status, "done"), eq(tasks.organizationId, orgId)));
  });
}

export async function requestProjectDeletion(id: number, requestedById: number, orgId: number) {
  requireOrganizationId(orgId);
  const db = await getDbOrThrow();
  return db.transaction(async (tx) => {
    const [project] = await tx.select({ id: projects.id, deletionRequestedAt: projects.deletionRequestedAt })
      .from(projects)
      .where(and(eq(projects.id, id), eq(projects.organizationId, orgId)))
      .limit(1)
      .for("update");
    if (!project) throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
    if (project.deletionRequestedAt) {
      throw new TRPCError({ code: "CONFLICT", message: "A deletion request is already pending for this project" });
    }
    await tx.update(projects).set({
      deletionRequestedAt: new Date(),
      deletionRequestedById: requestedById,
    }).where(eq(projects.id, id));
    return { success: true };
  });
}

export async function listProjectDeletionRequests(orgId: number) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) return [];
  return db.select({
    id: projects.id,
    name: projects.name,
    clientName: projects.clientName,
    deletionRequestedAt: projects.deletionRequestedAt,
    requesterName: users.name,
  })
    .from(projects)
    .leftJoin(users, eq(projects.deletionRequestedById, users.id))
    .where(and(eq(projects.organizationId, orgId), isNotNull(projects.deletionRequestedAt)))
    .orderBy(desc(projects.deletionRequestedAt));
}

export async function dismissProjectDeletionRequest(id: number, orgId: number) {
  requireOrganizationId(orgId);
  const db = await getDbOrThrow();
  return db.transaction(async (tx) => {
    const [project] = await tx.select({ id: projects.id, deletionRequestedAt: projects.deletionRequestedAt })
      .from(projects)
      .where(and(eq(projects.id, id), eq(projects.organizationId, orgId)))
      .limit(1)
      .for("update");
    if (!project) throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
    if (!project.deletionRequestedAt) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "There is no pending deletion request" });
    }
    await tx.update(projects).set({ deletionRequestedAt: null, deletionRequestedById: null })
      .where(eq(projects.id, id));
    return { success: true };
  });
}

export async function purgeArchivedProjects(orgId: number) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  // Get all completed project IDs for this org
  const completedProjects = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.status, "completed"), eq(projects.organizationId, orgId), isNull(projects.deletionRequestedAt)));
  await db.execute(sql`SET FOREIGN_KEY_CHECKS = 0`);
  try {
    for (const p of completedProjects) {
      const id = p.id;
      const safeDel = async (fn: () => Promise<any>) => { try { await fn(); } catch {} };
      await db.transaction(async (tx) => {
        const projectTasks = await tx.select({ id: tasks.id }).from(tasks)
          .where(and(eq(tasks.projectId, id), eq(tasks.organizationId, orgId)))
          .for("update");
        await deleteTaskAssignmentNotifications(tx, projectTasks.map((task) => task.id), orgId);
        await tx.delete(tasks).where(and(eq(tasks.projectId, id), eq(tasks.organizationId, orgId)));
      });
      await safeDel(() => db.delete(projectNotes).where(eq(projectNotes.projectId, id)));
      await safeDel(() => db.delete(projectFiles).where(eq(projectFiles.projectId, id)));
      await safeDel(() => db.execute(sql`DELETE FROM invoices WHERE projectId = ${id}`));
      await safeDel(() => db.delete(clientShareTokens).where(eq(clientShareTokens.projectId, id)));
      await safeDel(() => db.delete(notifications).where(eq(notifications.relatedProjectId, id)));
      const consultants = await db.select({ id: consultantContracts.id }).from(consultantContracts).where(eq(consultantContracts.projectId, id)).catch(() => []);
      for (const c of consultants) {
        await safeDel(() => db.delete(consultantPayments).where(eq(consultantPayments.consultantId, c.id)));
      }
      await safeDel(() => db.delete(consultantContracts).where(eq(consultantContracts.projectId, id)));
      await safeDel(() => db.delete(timeEntries).where(eq(timeEntries.projectId, id)));
      await safeDel(() => db.delete(projectBillingPhases).where(eq(projectBillingPhases.projectId, id)));
      await safeDel(() => db.delete(projectSubBudgets).where(eq(projectSubBudgets.projectId, id)));
      await safeDel(() => db.delete(projects).where(eq(projects.id, id)));
    }
  } finally {
    await db.execute(sql`SET FOREIGN_KEY_CHECKS = 1`);
  }
}

// ── Project Notes ──────────────────────────────────────────────────
export async function listProjectNotes(projectId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(projectNotes).where(eq(projectNotes.projectId, projectId)).orderBy(desc(projectNotes.createdAt));
}

export async function createProjectNote(data: InsertProjectNote) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(projectNotes).values(data);
  return { id: result[0].insertId };
}

export async function updateProjectNote(id: number, data: Partial<InsertProjectNote>) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(projectNotes).set(data).where(eq(projectNotes.id, id));
}

export async function deleteProjectNote(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.delete(projectNotes).where(eq(projectNotes.id, id));
}

// ── Notifications ──────────────────────────────────────────────────
export async function listNotifications(userId?: number, limit = 50, orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) return [];
  const conditions = [];
  if (orgId) conditions.push(eq(notifications.organizationId, orgId));
  if (userId) conditions.push(or(eq(notifications.userId, userId), isNull(notifications.userId)));
  else conditions.push(isNull(notifications.userId));
  return db.select().from(notifications).where(and(...conditions)).orderBy(desc(notifications.createdAt)).limit(limit);
}
export async function createNotification(data: InsertNotification, orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const values = orgId ? { ...data, organizationId: orgId } : data;
  const result = await db.insert(notifications).values(values);
  return { id: result[0].insertId };
}

export async function markNotificationRead(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(notifications).set({ isRead: true }).where(eq(notifications.id, id));
}

export async function markAllNotificationsRead(userId: number, orgId: number) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const conditions = [eq(notifications.isRead, false), eq(notifications.organizationId, orgId)];
  if (userId) conditions.push(or(eq(notifications.userId, userId), isNull(notifications.userId))!);
  await db.update(notifications).set({ isRead: true }).where(and(...conditions));
}

export async function getUnreadNotificationCount(userId: number, orgId: number) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) return 0;
  const conditions = [eq(notifications.isRead, false), eq(notifications.organizationId, orgId)];
  if (userId) conditions.push(or(eq(notifications.userId, userId), isNull(notifications.userId))!);
  const result = await db.select({ count: sql<number>`count(*)` }).from(notifications).where(and(...conditions));
  return result[0]?.count ?? 0;
}

// ── Project Files ─────────────────────────────────────────────────
type EmailPreferenceSettings = Pick<Partial<InsertEmailPreference>, "deadlineAlerts" | "overdueAlerts" | "statusChangeAlerts" | "alertDaysBefore">;
const emailPreferenceSettingKeys = ["deadlineAlerts", "overdueAlerts", "statusChangeAlerts", "alertDaysBefore"] as const;
export function buildEmailPreferenceUpdateValues(data: EmailPreferenceSettings): EmailPreferenceSettings {
  return Object.fromEntries(emailPreferenceSettingKeys
    .filter(key => data[key] !== undefined)
    .map(key => [key, data[key]])) as EmailPreferenceSettings;
}
export function buildEmailPreferenceInsertValues(userId: number, data: EmailPreferenceSettings) {
  return { userId, ...buildEmailPreferenceUpdateValues(data) };
}
export function filterProjectFileRows<T extends { organizationId: number | null; isClientVisible: boolean; url: string }>(
  files: T[], organizationId: number, clientVisibleOnly = false,
): T[] {
  return files.filter(file =>
    (file.organizationId == null || file.organizationId === organizationId) &&
    (!clientVisibleOnly || file.isClientVisible === true) &&
    getLocalUploadKey(file.url) !== null,
  );
}

export async function listProjectFiles(projectId: number, organizationId: number) {
  const db = await getDb();
  if (!db) return [];
  const files = await db.select().from(projectFiles).where(and(
    eq(projectFiles.projectId, projectId),
    or(isNull(projectFiles.organizationId), eq(projectFiles.organizationId, organizationId)),
  )).orderBy(desc(projectFiles.createdAt));
  return filterProjectFileRows(files, organizationId);
}

export async function createProjectFile(data: InsertProjectFile) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(projectFiles).values(data);
  return { id: result[0].insertId };
}

export async function deleteProjectFile(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const file = await db.select().from(projectFiles).where(eq(projectFiles.id, id)).limit(1);
  await db.delete(projectFiles).where(eq(projectFiles.id, id));
  // Only unlink files whose metadata contains the exact canonical local URL.
  const key = file[0] ? getLocalUploadKey(file[0].url) : null;
  if (key && getLocalUploadUrl(key) === file[0]?.url) {
    const fs = await import("fs");
    const path = await import("path");
    const uploadDir = process.env.UPLOAD_DIR || path.default.resolve(process.cwd(), "uploads");
    try {
      const root = await fs.promises.realpath(uploadDir);
      const filePath = path.default.resolve(root, key);
      const resolvedPath = await fs.promises.realpath(filePath);
      const relativePath = path.default.relative(root, resolvedPath);
      if (relativePath && relativePath !== ".." && !relativePath.startsWith(`..${path.default.sep}`) && !path.default.isAbsolute(relativePath)) {
        await fs.promises.unlink(filePath);
      }
    } catch (e) {
      // File may already be missing (e.g., after redeploy); ignore
    }
  }
  return file[0];
}

export async function getProjectFileCount(projectId: number, organizationId: number) {
  return (await listProjectFiles(projectId, organizationId)).length;
}

// ── Email Preferences ─────────────────────────────────────────────
export async function getEmailPreferences(userId: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(emailPreferences).where(eq(emailPreferences.userId, userId)).limit(1);
  return result[0];
}

export async function upsertEmailPreferences(userId: number, data: Pick<Partial<InsertEmailPreference>, "deadlineAlerts" | "overdueAlerts" | "statusChangeAlerts" | "alertDaysBefore">) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const values = buildEmailPreferenceUpdateValues(data);
  const existing = await db.select().from(emailPreferences).where(eq(emailPreferences.userId, userId)).limit(1);
  if (existing.length > 0) {
    await db.update(emailPreferences).set(values).where(eq(emailPreferences.userId, userId));
    return { id: existing[0]!.id };
  } else {
    const result = await db.insert(emailPreferences).values(buildEmailPreferenceInsertValues(userId, values));
    return { id: result[0].insertId };
  }
}

// ── Email Log ─────────────────────────────────────────────────────
export async function logEmail(data: InsertEmailLogEntry) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(emailLog).values(data);
  return { id: result[0].insertId };
}

export async function listEmailLog(limit = 50) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(emailLog).orderBy(desc(emailLog.sentAt)).limit(limit);
}

// ── Deadline Check (for email notifications) ──────────────────────
export async function getUpcomingDeadlineTasks(daysAhead: number) {
  const db = await getDb();
  if (!db) return [];
  const now = new Date();
  const future = new Date(now.getTime() + daysAhead * 86400000);
  return db.select().from(tasks)
    .where(and(
      ne(tasks.status, 'done'),
      lte(tasks.deadline, future),
      gte(tasks.deadline, now)
    ))
    .orderBy(asc(tasks.deadline));
}

export async function getOverdueTasks() {
  const db = await getDb();
  if (!db) return [];
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return db.select().from(tasks)
    .where(and(ne(tasks.status, 'done'), lte(tasks.deadline, today)))
    .orderBy(asc(tasks.deadline));
}

export async function getUpcomingDeadlineProjects(daysAhead: number) {
  const db = await getDb();
  if (!db) return [];
  const now = new Date();
  const future = new Date(now.getTime() + daysAhead * 86400000);
  return db.select().from(projects)
    .where(and(
      ne(projects.status, 'completed'),
      lte(projects.deadline, future),
      gte(projects.deadline, now)
    ))
    .orderBy(asc(projects.deadline));
}

// ── Gantt Data ────────────────────────────────────────────────────
export async function getGanttData(orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) return { projects: [], tasks: [], members: [] };
  const pConds = [ne(projects.status, 'completed')];
  const tConds = [ne(tasks.status, 'done')];
  if (orgId) { pConds.push(eq(projects.organizationId, orgId)); tConds.push(eq(tasks.organizationId, orgId)); }
  const allProjects = await db.select().from(projects).where(and(...pConds)).orderBy(asc(projects.startDate));
  const allTasks = await db.select().from(tasks).where(and(...tConds)).orderBy(asc(tasks.deadline));
  const visibleProjectIds = new Set(allProjects.map((project) => project.id));
  const assignedMemberIds = Array.from(new Set(allTasks
    .filter((task) => task.assigneeId != null && visibleProjectIds.has(task.projectId))
    .map((task) => task.assigneeId!)));
  const memberActivityCondition = assignedMemberIds.length > 0
    ? or(eq(teamMembers.isActive, true), inArray(teamMembers.id, assignedMemberIds))
    : eq(teamMembers.isActive, true);
  const mConds = [memberActivityCondition];
  if (orgId) mConds.push(eq(teamMembers.organizationId, orgId));
  const allMembers = await db.select().from(teamMembers).where(and(...mConds));
  return { projects: allProjects, tasks: allTasks, members: allMembers };
}

// ── Invoices ──────────────────────────────────────────────────────
export async function listInvoices(projectId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(invoices).where(eq(invoices.projectId, projectId)).orderBy(desc(invoices.invoiceDate));
}

export async function createInvoice(data: InsertInvoice, orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const values = orgId ? { ...data, organizationId: orgId } : data;
  const result = await db.insert(invoices).values(values);
  // Recalculate project invoiced amount
  await recalcProjectInvoiced(data.projectId);
  return { id: result[0].insertId };
}

export async function updateInvoice(id: number, data: Partial<InsertInvoice>) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  // Get the invoice to know its projectId
  const existing = await db.select().from(invoices).where(eq(invoices.id, id)).limit(1);
  await db.update(invoices).set(data).where(eq(invoices.id, id));
  if (existing[0]) await recalcProjectInvoiced(existing[0].projectId);
}

export async function deleteInvoice(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const existing = await db.select().from(invoices).where(eq(invoices.id, id)).limit(1);
  await db.delete(invoices).where(eq(invoices.id, id));
  if (existing[0]) await recalcProjectInvoiced(existing[0].projectId);
}

async function recalcProjectInvoiced(projectId: number) {
  const db = await getDb();
  if (!db) return;
  // invoicedAmount = total of all non-draft invoices (sent + paid + overdue)
  const result = await db.select({
    total: sql<number>`COALESCE(SUM(CASE WHEN status != 'draft' THEN amount ELSE 0 END), 0)`,
  }).from(invoices).where(eq(invoices.projectId, projectId));
  const totalInvoiced = Number(result[0]?.total ?? 0);
  await db.update(projects).set({ invoicedAmount: totalInvoiced }).where(eq(projects.id, projectId));
}

// ── Financial Overview ────────────────────────────────────────────
export async function getFinancialOverview(orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) return { projects: [], totals: { contracted: 0, invoiced: 0, outstanding: 0, paid: 0, consultantPaid: 0, netIncome: 0 } };
  const pWhere = orgId ? eq(projects.organizationId, orgId) : undefined;
  const allProjects = await db.select().from(projects).where(pWhere).orderBy(desc(projects.updatedAt));
  const allInvoices = await db.select().from(invoices).where(eq(invoices.organizationId, orgId)).orderBy(desc(invoices.invoiceDate));
  const allContracts = await db.select().from(consultantContracts).where(or(eq(consultantContracts.organizationId, orgId), isNull(consultantContracts.organizationId)));
  const allPayments = await db.select().from(consultantPayments);
  
  let totalContracted = 0;
  let totalInvoiced = 0;
  let totalPaid = 0;
  let totalConsultantPaid = 0;
  
  const projectFinancials = allProjects.map(p => {
    const projectInvoices = allInvoices.filter(i => i.projectId === p.id);
    const invoicedTotal = projectInvoices.reduce((sum, i) => sum + i.amount, 0);
    const paidTotal = projectInvoices.filter(i => i.status === 'paid').reduce((sum, i) => sum + i.amount, 0);
    
    // Calculate consultant costs for this project
    const projectContracts = allContracts.filter(c => c.projectId === p.id);
    let projectConsultantPaid = 0;
    let projectConsultantContracted = 0;
    for (const c of projectContracts) {
      projectConsultantContracted += c.contractAmount;
      const payments = allPayments.filter(pay => pay.consultantId === c.id);
      projectConsultantPaid += payments.reduce((sum, pay) => sum + pay.amount, 0);
    }
    
    if ((p.billingType ?? 'fixed_fee') !== 'hourly') {
      totalContracted += p.contractedFee;
    }
    totalInvoiced += invoicedTotal;
    totalPaid += paidTotal;
    totalConsultantPaid += projectConsultantPaid;
    
    return {
      ...p,
      invoiceCount: projectInvoices.length,
      totalInvoiced: invoicedTotal,
      totalPaid: paidTotal,
      outstanding: invoicedTotal - paidTotal,
      consultantContracted: projectConsultantContracted,
      consultantPaid: projectConsultantPaid,
      netIncome: paidTotal - projectConsultantPaid,
      consultantCount: projectContracts.length,
    };
  });
  
  return {
    projects: projectFinancials,
    totals: {
      contracted: totalContracted,
      invoiced: totalInvoiced,
      outstanding: totalInvoiced - totalPaid,
      paid: totalPaid,
      consultantPaid: totalConsultantPaid,
      netIncome: totalPaid - totalConsultantPaid,
    },
  };
}

// ── Export Data Helpers ──────────────────────────────────────────
export async function getExportProjectsSummary(orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) return [];
  const pWhere = orgId ? eq(projects.organizationId, orgId) : undefined;
  const allProjects = await db.select().from(projects).where(pWhere).orderBy(asc(projects.name));
  const allMembers = await db.select().from(teamMembers).where(eq(teamMembers.organizationId, orgId));
  return allProjects.map(p => {
    const manager = allMembers.find(m => m.id === p.projectManagerId);
    return {
      name: p.name,
      client: p.clientName || '',
      manager: manager?.name || 'Unassigned',
      status: p.status,
      phase: p.phase,
      completion: p.completionPercentage,
      startDate: p.startDate?.toISOString().split('T')[0] || '',
      deadline: p.deadline?.toISOString().split('T')[0] || '',
      billingType: p.billingType ?? 'fixed_fee',
      contractedFee: (p.contractedFee / 100).toFixed(2),
      invoicedAmount: (p.invoicedAmount / 100).toFixed(2),
    };
  });
}

export async function getExportTasksList(orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) return [];
  const tWhere = orgId ? eq(tasks.organizationId, orgId) : undefined;
  const allTasks = await db.select().from(tasks).where(tWhere).orderBy(asc(tasks.priority));
  const allMembers = await db.select().from(teamMembers).where(eq(teamMembers.organizationId, orgId));
  const allProjects = await db.select().from(projects).where(eq(projects.organizationId, orgId));
  return allTasks.map(t => {
    const assignee = allMembers.find(m => m.id === t.assigneeId);
    const project = allProjects.find(p => p.id === t.projectId);
    return {
      title: t.title,
      project: project?.name || '',
      assignee: assignee?.name || 'Unassigned',
      status: t.status,
      priority: t.priority,
      deadline: t.deadline?.toISOString().split('T')[0] || '',
      completedAt: t.completedAt?.toISOString().split('T')[0] || '',
    };
  });
}

export async function getExportTeamWorkload(orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) return [];
  const mConds = [eq(teamMembers.isActive, true)];
  if (orgId) mConds.push(eq(teamMembers.organizationId, orgId));
  const allMembers = await db.select().from(teamMembers).where(and(...mConds));
  const tWhere = orgId ? eq(tasks.organizationId, orgId) : undefined;
  const allTasks = await db.select().from(tasks).where(tWhere);
  return allMembers.map(m => {
    const memberTasks = allTasks.filter(t => t.assigneeId === m.id);
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const completed = memberTasks.filter(t => t.status === 'done').length;
    const overdue = memberTasks.filter(t => t.status !== 'done' && t.deadline != null && new Date(t.deadline) < today).length;
    const inProgress = memberTasks.filter(t => t.status === 'in_progress').length;
    return {
      name: m.name,
      title: m.title || '',
      email: m.email || '',
      totalTasks: memberTasks.length,
      completed,
      inProgress,
      overdue,
      completionRate: memberTasks.length > 0 ? ((completed / memberTasks.length) * 100).toFixed(1) : '0.0',
    };
  });
}

// ── Dashboard Stats ────────────────────────────────────────────────
export async function getDashboardStats(orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) return { totalProjects: 0, onTrack: 0, delayed: 0, onHold: 0, completed: 0, totalTasks: 0, overdueTasks: 0, completedTasks: 0 };
  const projectWhere = orgId ? eq(projects.organizationId, orgId) : undefined;
  const taskWhere = orgId ? eq(tasks.organizationId, orgId) : undefined;
  const projectStats = await db.select({
    total: sql<number>`count(*)`,
    onTrack: sql<number>`sum(case when status = 'on_track' and completionPercentage < 100 then 1 else 0 end)`,
    delayed: sql<number>`sum(case when status = 'delayed' and completionPercentage < 100 then 1 else 0 end)`,
    onHold: sql<number>`sum(case when status = 'on_hold' and completionPercentage < 100 then 1 else 0 end)`,
    completed: sql<number>`sum(case when status = 'completed' then 1 else 0 end)`,
    pendingCloseout: sql<number>`sum(case when status != 'completed' and completionPercentage >= 100 then 1 else 0 end)`,
  }).from(projects).where(projectWhere);
  const taskStats = await db.select({
    total: sql<number>`count(*)`,
    overdue: sql<number>`sum(case when status != 'done' and deadline is not null and deadline < curdate() then 1 else 0 end)`,
    completed: sql<number>`sum(case when status = 'done' then 1 else 0 end)`,
  }).from(tasks).where(taskWhere);

  return {
    totalProjects: Number(projectStats[0]?.total ?? 0),
    onTrack: Number(projectStats[0]?.onTrack ?? 0),
    delayed: Number(projectStats[0]?.delayed ?? 0),
    onHold: Number(projectStats[0]?.onHold ?? 0),
    completed: Number(projectStats[0]?.completed ?? 0),
    pendingCloseout: Number(projectStats[0]?.pendingCloseout ?? 0),
    totalTasks: Number(taskStats[0]?.total ?? 0),
    overdueTasks: Number(taskStats[0]?.overdue ?? 0),
    completedTasks: Number(taskStats[0]?.completed ?? 0),
  };
}

// ── Team Stats ─────────────────────────────────────────────────────
export async function getTeamMemberStats(memberId: number) {
  const db = await getDb();
  if (!db) return { assignedTasks: 0, completedTasks: 0, overdueTasks: 0, activeProjects: 0 };

  const taskResult = await db.select({
    assigned: sql<number>`count(*)`,
    completed: sql<number>`sum(case when status = 'done' then 1 else 0 end)`,
    overdue: sql<number>`sum(case when status != 'done' and deadline is not null and deadline < curdate() then 1 else 0 end)`,
  }).from(tasks).where(eq(tasks.assigneeId, memberId));

  const projectResult = await db.select({
    count: sql<number>`count(distinct projectId)`,
  }).from(tasks).where(and(eq(tasks.assigneeId, memberId), ne(tasks.status, "done")));

  return {
    assignedTasks: Number(taskResult[0]?.assigned ?? 0),
    completedTasks: Number(taskResult[0]?.completed ?? 0),
    overdueTasks: Number(taskResult[0]?.overdue ?? 0),
    activeProjects: Number(projectResult[0]?.count ?? 0),
  };
}

// ── Client Share Tokens ──────────────────────────────────────────
export async function createShareToken(data: InsertClientShareToken) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(clientShareTokens).values(data);
  return { id: result[0].insertId };
}
export async function listShareTokens(projectId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(clientShareTokens).where(eq(clientShareTokens.projectId, projectId)).orderBy(desc(clientShareTokens.createdAt));
}
export async function listClientShareTokens(clientName: string, organizationId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(clientShareTokens)
    .where(and(eq(clientShareTokens.clientName, clientName), eq(clientShareTokens.organizationId, organizationId)))
    .orderBy(desc(clientShareTokens.createdAt));
}
export async function getShareToken(token: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(clientShareTokens).where(and(eq(clientShareTokens.token, token), eq(clientShareTokens.isActive, true))).limit(1);
  if (!result[0]) return undefined;
  // Check expiration
  if (result[0].expiresAt && result[0].expiresAt < new Date()) return undefined;
  return result[0];
}
export async function revokeShareToken(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(clientShareTokens).set({ isActive: false }).where(eq(clientShareTokens.id, id));
}
export async function reenableShareToken(id: number, organizationId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const now = new Date();
  const updated = await db.update(clientShareTokens).set({ isActive: true }).where(and(
    eq(clientShareTokens.id, id),
    eq(clientShareTokens.organizationId, organizationId),
    eq(clientShareTokens.isActive, false),
    or(isNull(clientShareTokens.expiresAt), gt(clientShareTokens.expiresAt, now)),
  ));
  return Number((updated[0] as { affectedRows?: number } | undefined)?.affectedRows ?? 0) > 0;
}
export async function getPublicClientData(clientName: string, organizationId: number) {
  const db = await getDb();
  if (!db) return null;
  // Get all active (non-completed) projects for this client in this org
  const clientProjects = await db.select().from(projects)
    .where(and(eq(projects.clientName, clientName), eq(projects.organizationId, organizationId)))
    .orderBy(asc(projects.name));
  if (!clientProjects.length) return null;
  // For each project, get client-visible notes and files
  const projectsData = await Promise.all(clientProjects.map(async (project) => {
    const visibleNotes = await db.select().from(projectNotes)
      .where(and(eq(projectNotes.projectId, project.id), eq(projectNotes.isClientVisible, true)))
      .orderBy(desc(projectNotes.createdAt));
    const files = await db.select().from(projectFiles)
      .where(and(
        eq(projectFiles.projectId, project.id),
        eq(projectFiles.isClientVisible, true),
        or(isNull(projectFiles.organizationId), eq(projectFiles.organizationId, organizationId)),
      ))
      .orderBy(desc(projectFiles.createdAt));
    let managerName = null;
    if (project.projectManagerId) {
      const manager = await db.select().from(teamMembers).where(eq(teamMembers.id, project.projectManagerId)).limit(1);
      managerName = manager[0]?.name ?? null;
    }
    const coordinationSheet = await getCoordinationSheetByProject(project.id);
    return {
      project: {
        id: project.id,
        name: project.name,
        clientName: project.clientName,
        address: project.address,
        status: project.status,
        phase: project.phase,
        completionPercentage: project.completionPercentage,
        startDate: project.startDate,
        deadline: project.deadline,
        billing25: project.billing25,
        billing50: project.billing50,
        billing75: project.billing75,
        billing100: project.billing100,
        billingOk: project.billingOk,
        description: project.description,
        projectType: project.projectType,
        kickoffChecklist: project.kickoffChecklist ? normalizeKickoffChecklist(project.kickoffChecklist) : null,
        driveFolderUrl: project.clientPortalFolderVisible ? project.driveFolderUrl : null,
        clientCoordinationPath: getClientCoordinationPath(coordinationSheet),
        managerName,
      },
      notes: visibleNotes,
      files: filterProjectFileRows(files, organizationId, true),
    };
  }));
  return { clientName, projects: projectsData };
}

export async function getPublicProjectData(projectId: number) {
  const db = await getDb();
  if (!db) return null;
  const project = await db.select().from(projects).where(eq(projects.id, projectId)).limit(1);
  if (!project[0] || project[0].organizationId == null) return null;
  // Get client-visible notes only
  const visibleNotes = await db.select().from(projectNotes).where(and(eq(projectNotes.projectId, projectId), eq(projectNotes.isClientVisible, true))).orderBy(desc(projectNotes.createdAt));
  // Get files
  const files = await db.select().from(projectFiles)
    .where(and(
      eq(projectFiles.projectId, projectId),
      eq(projectFiles.isClientVisible, true),
      or(isNull(projectFiles.organizationId), eq(projectFiles.organizationId, project[0].organizationId)),
    ))
    .orderBy(desc(projectFiles.createdAt));
  // Get project manager name
  let managerName = null;
  if (project[0].projectManagerId) {
    const manager = await db.select().from(teamMembers).where(eq(teamMembers.id, project[0].projectManagerId)).limit(1);
    managerName = manager[0]?.name ?? null;
  }
  const coordinationSheet = await getCoordinationSheetByProject(projectId);
  return {
    project: {
      id: project[0].id,
      name: project[0].name,
      clientName: project[0].clientName,
      address: project[0].address,
      status: project[0].status,
      phase: project[0].phase,
      completionPercentage: project[0].completionPercentage,
      startDate: project[0].startDate,
      deadline: project[0].deadline,
      billing25: project[0].billing25,
      billing50: project[0].billing50,
      billing75: project[0].billing75,
      billing100: project[0].billing100,
      billingOk: project[0].billingOk,
      description: project[0].description,
      projectType: project[0].projectType,
      kickoffChecklist: project[0].kickoffChecklist ? normalizeKickoffChecklist(project[0].kickoffChecklist) : null,
      driveFolderUrl: project[0].clientPortalFolderVisible ? project[0].driveFolderUrl : null,
      clientCoordinationPath: getClientCoordinationPath(coordinationSheet),
      managerName,
    },
    notes: visibleNotes,
      files: filterProjectFileRows(files, project[0].organizationId, true),
  };
}

// ── Consultant Contracts ──────────────────────────────────────────
export async function listConsultantContracts(projectId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(consultantContracts).where(eq(consultantContracts.projectId, projectId)).orderBy(asc(consultantContracts.discipline));
}

export async function createConsultantContract(data: InsertConsultantContract, orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  return db.transaction(async (tx) => {
    await validateSubBudgetAssignment(tx, data.projectId, data.subBudgetId, orgId ?? data.organizationId);
    const result = await tx.insert(consultantContracts).values({ ...data, organizationId: orgId ?? data.organizationId ?? null });
    return { id: result[0].insertId };
  });
}

export async function updateConsultantContract(id: number, data: Partial<InsertConsultantContract>, orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.transaction(async (tx) => {
    const [current] = await tx.select().from(consultantContracts)
      .where(and(eq(consultantContracts.id, id), or(eq(consultantContracts.organizationId, orgId), isNull(consultantContracts.organizationId))))
      .limit(1).for("update");
    if (!current) throw new TRPCError({ code: "NOT_FOUND", message: "Consultant contract not found" });
    // A legacy null org stamp is authorized only by its CURRENT owning project, never by a requested replacement.
    await requireOwnedProject(tx, current.projectId, orgId);
    const projectId = data.projectId ?? current.projectId;
    const subBudgetId = data.subBudgetId === undefined ? current.subBudgetId : data.subBudgetId;
    await validateSubBudgetAssignment(tx, projectId, subBudgetId, orgId);
    await tx.update(consultantContracts).set({ ...data, ...(data.projectId !== undefined ? { organizationId: orgId ?? null } : {}) })
      .where(and(eq(consultantContracts.id, id), or(eq(consultantContracts.organizationId, orgId), isNull(consultantContracts.organizationId))));
  });
}

export async function deleteConsultantContract(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.delete(consultantPayments).where(eq(consultantPayments.consultantId, id));
  await db.delete(consultantContracts).where(eq(consultantContracts.id, id));
}

// ── Consultant Payments ──────────────────────────────────────────
export async function listConsultantPayments(consultantId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(consultantPayments).where(eq(consultantPayments.consultantId, consultantId)).orderBy(desc(consultantPayments.paymentDate));
}

export async function createConsultantPayment(data: InsertConsultantPayment) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(consultantPayments).values(data);
  return { id: result[0].insertId };
}

export async function deleteConsultantPayment(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.delete(consultantPayments).where(eq(consultantPayments.id, id));
}

// ── Net Income Calculation ──────────────────────────────────────
export async function getProjectNetIncome(projectId: number) {
  const db = await getDb();
  if (!db) return { feesCollected: 0, consultantPaymentsTotal: 0, netIncome: 0, consultants: [] as any[] };

  // Run all three queries in parallel instead of sequentially
  const [paidInvoices, contracts, allPayments] = await Promise.all([
    db.select().from(invoices).where(and(eq(invoices.projectId, projectId), eq(invoices.status, 'paid'))),
    db.select().from(consultantContracts).where(eq(consultantContracts.projectId, projectId)),
    // Fetch all payments for this project's contracts in one query using a subquery
    db.select({ consultantId: consultantPayments.consultantId, amount: consultantPayments.amount, id: consultantPayments.id, paidDate: consultantPayments.paymentDate, notes: consultantPayments.notes })
      .from(consultantPayments)
      .innerJoin(consultantContracts, eq(consultantPayments.consultantId, consultantContracts.id))
      .where(eq(consultantContracts.projectId, projectId)),
  ]);

  const feesCollected = paidInvoices.reduce((sum, i) => sum + i.amount, 0);

  // Group payments by consultantId in memory
  const paymentsByConsultant = new Map<number, typeof allPayments>();
  for (const p of allPayments) {
    const list = paymentsByConsultant.get(p.consultantId) ?? [];
    list.push(p);
    paymentsByConsultant.set(p.consultantId, list);
  }

  let consultantPaymentsTotal = 0;
  const consultantsWithPayments = contracts.map(contract => {
    const payments = paymentsByConsultant.get(contract.id) ?? [];
    const totalPaid = payments.reduce((sum, p) => sum + p.amount, 0);
    consultantPaymentsTotal += totalPaid;
    return {
      ...contract,
      payments,
      totalPaid,
      remaining: contract.contractAmount - totalPaid,
    };
  });

  return {
    feesCollected,
    consultantPaymentsTotal,
    netIncome: feesCollected - consultantPaymentsTotal,
    consultants: consultantsWithPayments,
  };
}

export async function getStudioNetIncome(orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) return { totalFeesCollected: 0, totalConsultantPayments: 0, totalNetIncome: 0, projectBreakdown: [] as any[] };
  const pWhere = orgId ? eq(projects.organizationId, orgId) : undefined;
  const allProjects = await db.select().from(projects).where(pWhere);
  const allInvoices = await db.select().from(invoices).where(eq(invoices.organizationId, orgId));
  const allContracts = await db.select().from(consultantContracts).where(or(eq(consultantContracts.organizationId, orgId), isNull(consultantContracts.organizationId)));
  const allPayments = await db.select().from(consultantPayments);
  
  let totalFeesCollected = 0;
  let totalConsultantPayments = 0;
  const projectBreakdown = [];
  
  for (const p of allProjects) {
    const paidInvoices = allInvoices.filter(i => i.projectId === p.id && i.status === 'paid');
    const feesCollected = paidInvoices.reduce((sum, i) => sum + i.amount, 0);
    
    const projectContracts = allContracts.filter(c => c.projectId === p.id);
    let consultantPaid = 0;
    let totalContractValue = 0;
    for (const c of projectContracts) {
      totalContractValue += c.contractAmount;
      const payments = allPayments.filter(pay => pay.consultantId === c.id);
      consultantPaid += payments.reduce((sum, pay) => sum + pay.amount, 0);
    }
    
    totalFeesCollected += feesCollected;
    totalConsultantPayments += consultantPaid;
    
    projectBreakdown.push({
      id: p.id,
      name: p.name,
      feesCollected,
      consultantPaid,
      totalContractValue,
      netIncome: feesCollected - consultantPaid,
      consultantCount: projectContracts.length,
    });
  }
  
  return {
    totalFeesCollected,
    totalConsultantPayments,
    totalNetIncome: totalFeesCollected - totalConsultantPayments,
    projectBreakdown,
  };
}

// ── Time Entries ──────────────────────────────────────────────────
export async function listTimeEntries(filters?: { userId?: number; projectId?: number; startDate?: Date; endDate?: Date; billable?: boolean }, orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) return [];
  const conditions = [];
  if (orgId) conditions.push(eq(timeEntries.organizationId, orgId));
  if (filters?.userId) conditions.push(eq(timeEntries.userId, filters.userId));
  if (filters?.projectId) conditions.push(eq(timeEntries.projectId, filters.projectId));
  if (filters?.startDate) conditions.push(gte(timeEntries.startTime, filters.startDate));
  if (filters?.endDate) conditions.push(lte(timeEntries.startTime, filters.endDate));
  if (filters?.billable !== undefined) conditions.push(eq(timeEntries.billable, filters.billable));
  const where = conditions.length > 0 ? and(...conditions) : undefined;
  return db.select().from(timeEntries).where(where).orderBy(desc(timeEntries.startTime));
}
export async function createTimeEntry(data: InsertTimeEntry, orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  return db.transaction(async (tx) => {
    await validateSubBudgetAssignment(tx, data.projectId, data.subBudgetId, orgId ?? data.organizationId);
    const values = { ...data, organizationId: orgId ?? data.organizationId ?? null };
    const result = await tx.insert(timeEntries).values(values);
    return { id: result[0].insertId };
  });
}

export async function updateTimeEntry(id: number, data: Partial<InsertTimeEntry>, orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.transaction(async (tx) => {
    const [current] = await tx.select().from(timeEntries)
      .where(and(eq(timeEntries.id, id), eq(timeEntries.organizationId, orgId)))
      .limit(1).for("update");
    if (!current) throw new TRPCError({ code: "NOT_FOUND", message: "Time entry not found" });
    const projectId = data.projectId ?? current.projectId;
    const subBudgetId = data.subBudgetId === undefined ? current.subBudgetId : data.subBudgetId;
    await validateSubBudgetAssignment(tx, projectId, subBudgetId, orgId);
    await tx.update(timeEntries).set({ ...data, ...(data.projectId !== undefined ? { organizationId: orgId ?? null } : {}) })
      .where(and(eq(timeEntries.id, id), eq(timeEntries.organizationId, orgId)));
  });
}

export async function deleteTimeEntry(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.delete(timeEntries).where(eq(timeEntries.id, id));
}

export async function getActiveTimer(userId: number, orgId: number) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db
    .select()
    .from(timeEntries)
    .where(and(eq(timeEntries.userId, userId), eq(timeEntries.organizationId, orgId), isNull(timeEntries.endTime)))
    .orderBy(desc(timeEntries.startTime), desc(timeEntries.id))
    .limit(1);
  return result[0];
}

export async function stopActiveTimer(userId: number, timerId: number | undefined, orgId: number) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  const conditions = [eq(timeEntries.userId, userId), eq(timeEntries.organizationId, orgId), isNull(timeEntries.endTime)];
  if (timerId !== undefined) conditions.push(eq(timeEntries.id, timerId));

  const activeEntries = await db
    .select()
    .from(timeEntries)
    .where(and(...conditions))
    .orderBy(desc(timeEntries.startTime), desc(timeEntries.id));

  if (!activeEntries.length) return null;

  const endTime = new Date();

  for (const entry of activeEntries) {
    const durationMinutes = Math.max(0, Math.round((endTime.getTime() - entry.startTime.getTime()) / 60000));
    await db.update(timeEntries).set({ endTime, durationMinutes }).where(eq(timeEntries.id, entry.id));
  }

  const latestEntry = activeEntries[0];
  const latestDurationMinutes = Math.max(0, Math.round((endTime.getTime() - latestEntry.startTime.getTime()) / 60000));

  return {
    id: latestEntry.id,
    durationMinutes: latestDurationMinutes,
    stoppedCount: activeEntries.length,
  };
}

// ── Time Analytics ────────────────────────────────────────────────
export async function getProjectTimeBreakdown(projectId: number, orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) return { totalMinutes: 0, billableMinutes: 0, byMember: [] as any[], byPhase: [] as any[], estimatedHours: 0 };
  
  const projectWhere = orgId
    ? and(eq(projects.id, projectId), eq(projects.organizationId, orgId))
    : eq(projects.id, projectId);
  const project = await db.select().from(projects).where(projectWhere).limit(1);
  if (!project[0]) return { totalMinutes: 0, billableMinutes: 0, byMember: [] as any[], byPhase: [] as any[], estimatedHours: 0 };

  const entryConds = [eq(timeEntries.projectId, projectId), sql`${timeEntries.endTime} IS NOT NULL`];
  if (orgId) entryConds.push(eq(timeEntries.organizationId, orgId));
  const entries = await db.select().from(timeEntries).where(and(...entryConds));
  const members = await db.select().from(teamMembers).where(orgId ? eq(teamMembers.organizationId, orgId) : undefined);
  
  // Build userId (users.id) -> teamMember lookup for correct member resolution
  const allUsers = await db.select({ id: users.id, email: users.email, name: users.name }).from(users).where(orgId ? eq(users.organizationId, orgId) : undefined);
  const userIdToMember = new Map<number, typeof members[0]>();
  for (const m of members) {
    if (m.userId) {
      userIdToMember.set(m.userId, m);
    }
  }
  // Fallback: match by email or name for members with no userId
  for (const u of allUsers) {
    if (userIdToMember.has(u.id)) continue;
    const byEmail = u.email ? members.find(m => !m.userId && m.email && m.email.toLowerCase() === u.email!.toLowerCase()) : undefined;
    if (byEmail) { userIdToMember.set(u.id, byEmail); continue; }
    const byName = u.name ? members.find(m => !m.userId && !m.email && m.name.toLowerCase() === u.name!.toLowerCase()) : undefined;
    if (byName) { userIdToMember.set(u.id, byName); }
  }

  const totalMinutes = entries.reduce((s, e) => s + e.durationMinutes, 0);
  const billableMinutes = entries.filter(e => e.billable).reduce((s, e) => s + e.durationMinutes, 0);
  
  // By member
  const memberMap = new Map<number, { name: string; minutes: number; billableMinutes: number }>();
  for (const e of entries) {
    const m = userIdToMember.get(e.userId);
    if (!memberMap.has(e.userId)) memberMap.set(e.userId, { name: m?.name || 'Unknown', minutes: 0, billableMinutes: 0 });
    const rec = memberMap.get(e.userId)!;
    rec.minutes += e.durationMinutes;
    if (e.billable) rec.billableMinutes += e.durationMinutes;
  }
  
  // By phase
  const phaseMap = new Map<string, number>();
  for (const e of entries) {
    const phase = e.phase || 'unassigned';
    phaseMap.set(phase, (phaseMap.get(phase) || 0) + e.durationMinutes);
  }
  
  return {
    totalMinutes,
    billableMinutes,
    estimatedHours: project[0]?.estimatedHours || 0,
    byMember: Array.from(memberMap.entries())
      .map(([id, data]) => ({ userId: id, ...data }))
      .sort((a, b) => b.minutes - a.minutes || a.name.localeCompare(b.name)),
    byPhase: Array.from(phaseMap.entries()).map(([phase, minutes]) => ({ phase, minutes })),
  };
}

export async function getProjectLaborCost(projectId: number) {
  const db = await getDb();
  if (!db) return { totalLaborCost: 0, billableLaborCost: 0 };
  
  const project = await getProject(projectId);
  const orgId = project?.organizationId;
  requireOrganizationId(orgId);
  const entries = await db.select().from(timeEntries).where(and(eq(timeEntries.projectId, projectId), sql`${timeEntries.endTime} IS NOT NULL`));
  const members = await db.select().from(teamMembers).where(eq(teamMembers.organizationId, orgId));
  
  // Build lookup: users.id -> teamMember (via userId link, email fallback, or name fallback)
  const allUsers = await db.select({ id: users.id, email: users.email, name: users.name }).from(users).where(eq(users.organizationId, orgId));
  const userIdToMember = new Map<number, typeof members[0]>();
  for (const m of members) {
    if (m.userId) {
      userIdToMember.set(m.userId, m);
    }
  }
  // Fallback: match by email or name for members with no userId
  for (const u of allUsers) {
    if (userIdToMember.has(u.id)) continue;
    const byEmail = u.email ? members.find(m => !m.userId && m.email && m.email.toLowerCase() === u.email!.toLowerCase()) : undefined;
    if (byEmail) { userIdToMember.set(u.id, byEmail); continue; }
    const byName = u.name ? members.find(m => !m.userId && !m.email && m.name.toLowerCase() === u.name!.toLowerCase()) : undefined;
    if (byName) { userIdToMember.set(u.id, byName); }
  }

  let totalLaborCost = 0;
  let billableLaborCost = 0;
  for (const e of entries) {
    const m = userIdToMember.get(e.userId);
    const hourlyRate = m?.billingRate || 0; // cents per hour
    const cost = Math.round((e.durationMinutes / 60) * hourlyRate);
    totalLaborCost += cost;
    if (e.billable) billableLaborCost += cost;
  }
  
  return { totalLaborCost, billableLaborCost };
}

export async function getProjectBurnRate(projectId: number) {
  const db = await getDb();
  const empty = {
    budgetConsumedPercent: 0,
    timelineElapsedPercent: 0,
    laborCost: 0,
    consultantCost: 0,
    contractedFee: 0,
    originalContractedFee: 0,
    approvedAdditionsCents: 0,
    approvedBudgetCents: 0,
    billingType: "hourly" as const,
    hourlyRateCents: 0,
    notToExceedCents: 0,
    revenueTargetCents: 0,
    billableLaborCost: 0,
    totalMinutes: 0,
    billableMinutes: 0,
    budgetHealth: null as Awaited<ReturnType<typeof getProjectBudgetContext>>["budgetHealth"] | null,
    billingPhases: [] as Awaited<ReturnType<typeof getProjectBudgetContext>>["phases"],
  };
  if (!db) return empty;

  const context = await getProjectBudgetContext(projectId);
  if (!context.project) return empty;

  const start = context.project.startDate ? new Date(context.project.startDate).getTime() : Date.now();
  const end = context.project.deadline ? new Date(context.project.deadline).getTime() : Date.now();
  const now = Date.now();
  const totalDuration = end - start || 1;
  const elapsed = now - start;
  const timelineElapsedPercent = Math.min(100, Math.max(0, Math.round((elapsed / totalDuration) * 100)));

  return {
    budgetConsumedPercent: context.budgetHealth.consumedPercent ?? 0,
    timelineElapsedPercent,
    laborCost: context.costs.laborCost,
    consultantCost: context.costs.consultantCost,
    contractedFee: context.project.billingType === "fixed_fee" ? context.approvedBudgetCents : context.project.contractedFee || 0,
    originalContractedFee: context.project.contractedFee || 0,
    approvedAdditionsCents: context.approvedAdditionsCents,
    approvedBudgetCents: context.approvedBudgetCents,
    billingType: context.budgetHealth.currentBillingType,
    hourlyRateCents: context.project.hourlyRateCents || 0,
    notToExceedCents: context.project.billingType === "hourly" ? context.approvedBudgetCents : context.project.notToExceedCents || 0,
    revenueTargetCents: context.project.revenueTargetCents || 0,
    billableLaborCost: context.costs.billableLaborCost,
    totalMinutes: context.costs.totalMinutes,
    billableMinutes: context.costs.billableMinutes,
    budgetHealth: context.budgetHealth,
    billingPhases: context.phases,
  };
}

export async function getFirmUtilization(startDate?: Date, endDate?: Date, orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) return { members: [] as any[], firmBillableHours: 0, firmTotalHours: 0, firmUtilizationRate: 0 };
  const mConds = [eq(teamMembers.isActive, true)];
  if (orgId) mConds.push(eq(teamMembers.organizationId, orgId));
  const members = await db.select().from(teamMembers).where(and(...mConds));
  const conditions = [sql`${timeEntries.endTime} IS NOT NULL`];
  if (orgId) conditions.push(eq(timeEntries.organizationId, orgId));
  if (startDate) conditions.push(gte(timeEntries.startTime, startDate));
  if (endDate) conditions.push(lte(timeEntries.startTime, endDate));
  const entries = await db.select().from(timeEntries).where(and(...conditions));

  // Build email -> users.id and name -> users.id maps as fallback for team members whose userId is NULL
  const allUsers = await db.select({ id: users.id, email: users.email, name: users.name }).from(users).where(eq(users.organizationId, orgId));
  const emailToUserId = new Map<string, number>();
  const nameToUserId = new Map<string, number>();
  for (const u of allUsers) {
    if (u.email) emailToUserId.set(u.email.toLowerCase(), u.id);
    if (u.name) nameToUserId.set(u.name.toLowerCase(), u.id);
  }
  
  let firmBillableMinutes = 0;
  let firmTotalMinutes = 0;
  
  const memberStats = members.map(m => {
    // Match by userId first; fall back to email lookup; then name lookup as last resort
    const memberUserId = m.userId
      ?? (m.email ? emailToUserId.get(m.email.toLowerCase()) : undefined)
      ?? nameToUserId.get(m.name.toLowerCase());
    const memberEntries = entries.filter(e => memberUserId !== undefined && e.userId === memberUserId);
    const totalMinutes = memberEntries.reduce((s, e) => s + e.durationMinutes, 0);
    const billableMinutes = memberEntries.filter(e => e.billable).reduce((s, e) => s + e.durationMinutes, 0);
    firmBillableMinutes += billableMinutes;
    firmTotalMinutes += totalMinutes;
    
    return {
      id: m.id,
      name: m.name,
      title: m.title,
      billingRate: m.billingRate,
      weeklyCapacity: m.weeklyCapacityHours,
      totalHours: Math.round(totalMinutes / 60 * 10) / 10,
      billableHours: Math.round(billableMinutes / 60 * 10) / 10,
      utilizationRate: totalMinutes > 0 ? Math.round((billableMinutes / totalMinutes) * 100) : 0,
      laborCost: Math.round((totalMinutes / 60) * m.billingRate),
    };
  });
  
  return {
    members: memberStats,
    firmBillableHours: Math.round(firmBillableMinutes / 60 * 10) / 10,
    firmTotalHours: Math.round(firmTotalMinutes / 60 * 10) / 10,
    firmUtilizationRate: firmTotalMinutes > 0 ? Math.round((firmBillableMinutes / firmTotalMinutes) * 100) : 0,
  };
}

export async function getTrueProfitability(orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) return { projects: [] as any[], firmTotal: { feesCollected: 0, laborCost: 0, consultantCost: 0, netProfit: 0 } };
  const pWhere = orgId ? eq(projects.organizationId, orgId) : undefined;
  const allProjects = await db.select().from(projects).where(pWhere);
  const allInvoices = await db.select().from(invoices).where(eq(invoices.organizationId, orgId));
  const allContracts = await db.select().from(consultantContracts).where(or(eq(consultantContracts.organizationId, orgId), isNull(consultantContracts.organizationId)));
  const allPayments = await db.select().from(consultantPayments);
  const allEntries = await db.select().from(timeEntries).where(and(eq(timeEntries.organizationId, orgId), sql`${timeEntries.endTime} IS NOT NULL`));
  const allMembers = await db.select().from(teamMembers).where(eq(teamMembers.organizationId, orgId));
  
  // Build userId (users.id) -> teamMember lookup for correct billing rate resolution
  const allUsers = await db.select({ id: users.id, email: users.email, name: users.name }).from(users).where(eq(users.organizationId, orgId));
  const userIdToMember = new Map<number, typeof allMembers[0]>();
  for (const m of allMembers) {
    if (m.userId) {
      userIdToMember.set(m.userId, m);
    }
  }
  // Fallback: match by email or name for members with no userId
  for (const u of allUsers) {
    if (userIdToMember.has(u.id)) continue;
    const byEmail = u.email ? allMembers.find(m => !m.userId && m.email && m.email.toLowerCase() === u.email!.toLowerCase()) : undefined;
    if (byEmail) { userIdToMember.set(u.id, byEmail); continue; }
    const byName = u.name ? allMembers.find(m => !m.userId && !m.email && m.name.toLowerCase() === u.name!.toLowerCase()) : undefined;
    if (byName) { userIdToMember.set(u.id, byName); }
  }

  let firmFeesCollected = 0;
  let firmLaborCost = 0;
  let firmConsultantCost = 0;
  
  const projectProfitability = allProjects.map(p => {
    const paidInvoices = allInvoices.filter(i => i.projectId === p.id && i.status === 'paid');
    const feesCollected = paidInvoices.reduce((s, i) => s + i.amount, 0);
    
    const projectContracts = allContracts.filter(c => c.projectId === p.id);
    let consultantCost = 0;
    for (const c of projectContracts) {
      const payments = allPayments.filter(pay => pay.consultantId === c.id);
      consultantCost += payments.reduce((s, pay) => s + pay.amount, 0);
    }
    
    const projectEntries = allEntries.filter(e => e.projectId === p.id);
    let laborCost = 0;
    for (const e of projectEntries) {
      const m = userIdToMember.get(e.userId);
      laborCost += Math.round((e.durationMinutes / 60) * (m?.billingRate || 0));
    }
    
    firmFeesCollected += feesCollected;
    firmLaborCost += laborCost;
    firmConsultantCost += consultantCost;
    
    return {
      id: p.id,
      name: p.name,
      billingType: p.billingType ?? 'fixed_fee',
      contractedFee: p.contractedFee,
      feesCollected,
      laborCost,
      consultantCost,
      totalCost: laborCost + consultantCost,
      netProfit: feesCollected - laborCost - consultantCost,
      profitMargin: feesCollected > 0 ? Math.round(((feesCollected - laborCost - consultantCost) / feesCollected) * 100) : 0,
    };
  });
  
  return {
    projects: projectProfitability,
    firmTotal: {
      feesCollected: firmFeesCollected,
      laborCost: firmLaborCost,
      consultantCost: firmConsultantCost,
      netProfit: firmFeesCollected - firmLaborCost - firmConsultantCost,
    },
  };
}

export async function getTimesheetData(userId: number, weekStart: Date, orgId: number) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) return { entries: [] as any[], dailyTotals: {} as Record<string, number>, weekTotal: 0 };
  
  const weekEnd = new Date(weekStart.getTime() + 7 * 86400000);
  const entries = await db.select().from(timeEntries).where(and(
    eq(timeEntries.userId, userId), eq(timeEntries.organizationId, orgId),
    gte(timeEntries.startTime, weekStart),
    lte(timeEntries.startTime, weekEnd),
    sql`${timeEntries.endTime} IS NOT NULL`
  )).orderBy(asc(timeEntries.startTime));
  
  const allProjects = await db.select().from(projects).where(eq(projects.organizationId, orgId));
  const allTasks = await db.select().from(tasks).where(eq(tasks.organizationId, orgId));
  
  const dailyTotals: Record<string, number> = {};
  let weekTotal = 0;
  
  const enrichedEntries = entries.map(e => {
    const dayKey = e.startTime.toISOString().split('T')[0];
    dailyTotals[dayKey] = (dailyTotals[dayKey] || 0) + e.durationMinutes;
    weekTotal += e.durationMinutes;
    
    const project = allProjects.find(p => p.id === e.projectId);
    const task = e.taskId ? allTasks.find(t => t.id === e.taskId) : undefined;
    
    return {
      ...e,
      projectName: project?.name || 'Unknown',
      taskTitle: task?.title || undefined,
    };
  });
  
  return { entries: enrichedEntries, dailyTotals, weekTotal };
}

export async function seedDemoData() {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  // Check if data already exists
  const existingProjects = await db.select({ count: sql<number>`count(*)` }).from(projects);
  if (Number(existingProjects[0]?.count) > 0) return { seeded: false, message: "Data already exists" };

  // Seed team members
  const memberColors = ["#6366f1", "#ec4899", "#f59e0b", "#10b981", "#8b5cf6", "#ef4444"];
  const memberData: InsertTeamMember[] = [
    { name: "Sarah Chen", email: "sarah@studio.com", title: "Principal Architect", avatarColor: memberColors[0], billingRate: 28500, weeklyCapacityHours: 40 },
    { name: "Marcus Rivera", email: "marcus@studio.com", title: "Senior Designer", avatarColor: memberColors[1], billingRate: 22000, weeklyCapacityHours: 40 },
    { name: "Emily Park", email: "emily@studio.com", title: "Project Architect", avatarColor: memberColors[2], billingRate: 19500, weeklyCapacityHours: 40 },
    { name: "James Wilson", email: "james@studio.com", title: "Design Lead", avatarColor: memberColors[3], billingRate: 24000, weeklyCapacityHours: 40 },
    { name: "Aisha Patel", email: "aisha@studio.com", title: "Junior Architect", avatarColor: memberColors[4], billingRate: 14000, weeklyCapacityHours: 40 },
    { name: "David Kim", email: "david@studio.com", title: "Intern Architect", avatarColor: memberColors[5], billingRate: 9500, weeklyCapacityHours: 40 },
  ];
  for (const m of memberData) await db.insert(teamMembers).values(m);

  const members = await db.select().from(teamMembers);

  // Seed projects
  const now = new Date();
  const projectData: InsertProject[] = [
    { name: "Riverside Cultural Center", clientName: "City of Portland", address: "450 NW Waterfront Dr, Portland, OR", projectManagerId: members[0]?.id, status: "on_track", phase: "construction_documents", completionPercentage: 68, startDate: new Date(now.getTime() - 120 * 86400000), deadline: new Date(now.getTime() + 90 * 86400000), billing25: true, billing50: true, billing75: false, billing100: false, billingOk: true, description: "A 45,000 sq ft cultural center featuring exhibition galleries, performance spaces, and community rooms with river-facing terraces.", contractedFee: 285000000, invoicedAmount: 142500000 },
    { name: "Meridian Tower Residences", clientName: "Apex Development Group", address: "1200 S Michigan Ave, Chicago, IL", projectManagerId: members[2]?.id, status: "on_track", phase: "design_development", completionPercentage: 42, startDate: new Date(now.getTime() - 60 * 86400000), deadline: new Date(now.getTime() + 180 * 86400000), billing25: true, billing50: false, billing75: false, billing100: false, billingOk: true, description: "A 32-story luxury residential tower with ground-floor retail, rooftop amenities, and a distinctive crystalline facade.", contractedFee: 520000000, invoicedAmount: 130000000 },
    { name: "Greenleaf Elementary Renovation", clientName: "Unified School District", address: "789 Oak Street, Sacramento, CA", projectManagerId: members[0]?.id, status: "delayed", phase: "construction_administration", completionPercentage: 82, startDate: new Date(now.getTime() - 200 * 86400000), deadline: new Date(now.getTime() + 30 * 86400000), billing25: true, billing50: true, billing75: true, billing100: false, billingOk: false, description: "Complete renovation of a 1960s elementary school including seismic retrofitting, new HVAC, and modernized learning spaces." },
    { name: "Harbor View Office Complex", clientName: "Maritime Holdings LLC", address: "2100 Harbor Blvd, San Diego, CA", projectManagerId: members[3]?.id, status: "on_hold", phase: "schematic_design", completionPercentage: 18, startDate: new Date(now.getTime() - 30 * 86400000), deadline: new Date(now.getTime() + 300 * 86400000), billing25: false, billing50: false, billing75: false, billing100: false, billingOk: true, description: "A three-building waterfront office campus with shared courtyards, underground parking, and LEED Platinum certification target." },
    { name: "Artisan Loft Conversion", clientName: "Heritage Realty Partners", address: "55 Franklin St, Brooklyn, NY", projectManagerId: members[2]?.id, status: "on_track", phase: "bidding_negotiation", completionPercentage: 75, startDate: new Date(now.getTime() - 150 * 86400000), deadline: new Date(now.getTime() + 60 * 86400000), billing25: true, billing50: true, billing75: true, billing100: false, billingOk: true, description: "Adaptive reuse of a historic warehouse into 24 luxury loft residences preserving original timber and masonry elements." },
    { name: "Summit Medical Pavilion", clientName: "Regional Health Network", address: "3400 University Pkwy, Austin, TX", projectManagerId: members[3]?.id, status: "on_track", phase: "schematic_design", completionPercentage: 25, startDate: new Date(now.getTime() - 45 * 86400000), deadline: new Date(now.getTime() + 240 * 86400000), billing25: true, billing50: false, billing75: false, billing100: false, billingOk: true, description: "A 60,000 sq ft outpatient medical pavilion with imaging center, surgical suites, and healing garden." },
    { name: "Cascade Winery Estate", clientName: "Cascade Vineyards Inc", address: "1800 Vineyard Rd, Napa, CA", projectManagerId: members[0]?.id, status: "on_track", phase: "pre_design", completionPercentage: 8, startDate: new Date(now.getTime() - 10 * 86400000), deadline: new Date(now.getTime() + 365 * 86400000), billing25: false, billing50: false, billing75: false, billing100: false, billingOk: true, description: "A boutique winery with tasting room, barrel cave, event pavilion, and guest cottages nestled in the hillside." },
    { name: "Metro Transit Hub", clientName: "Metro Transit Authority", address: "100 Central Station, Denver, CO", projectManagerId: members[2]?.id, status: "completed", phase: "post_occupancy", completionPercentage: 100, startDate: new Date(now.getTime() - 400 * 86400000), deadline: new Date(now.getTime() - 30 * 86400000), billing25: true, billing50: true, billing75: true, billing100: true, billingOk: true, description: "A multimodal transit hub connecting light rail, bus rapid transit, and bicycle infrastructure with retail concourse." },
  ];
  for (const p of projectData) await db.insert(projects).values(p);

  const allProjects = await db.select().from(projects);

  // Seed invoices for demo projects
  const invoiceData: InsertInvoice[] = [
    { projectId: allProjects[0]!.id, amount: 71250000, description: "25% Schematic Design milestone", invoiceNumber: "INV-2025-001", status: "paid", invoiceDate: new Date(now.getTime() - 90 * 86400000), paidDate: new Date(now.getTime() - 75 * 86400000) },
    { projectId: allProjects[0]!.id, amount: 71250000, description: "50% Design Development milestone", invoiceNumber: "INV-2025-002", status: "paid", invoiceDate: new Date(now.getTime() - 45 * 86400000), paidDate: new Date(now.getTime() - 30 * 86400000) },
    { projectId: allProjects[0]!.id, amount: 71250000, description: "75% Construction Documents milestone", invoiceNumber: "INV-2025-003", status: "sent", invoiceDate: new Date(now.getTime() - 5 * 86400000), dueDate: new Date(now.getTime() + 25 * 86400000) },
    { projectId: allProjects[1]!.id, amount: 130000000, description: "25% Schematic Design milestone", invoiceNumber: "INV-2025-004", status: "paid", invoiceDate: new Date(now.getTime() - 30 * 86400000), paidDate: new Date(now.getTime() - 15 * 86400000) },
    { projectId: allProjects[1]!.id, amount: 130000000, description: "50% Design Development milestone", invoiceNumber: "INV-2025-005", status: "draft", invoiceDate: new Date(now.getTime()) },
    { projectId: allProjects[4]!.id, amount: 56250000, description: "25% milestone", invoiceNumber: "INV-2025-006", status: "paid", invoiceDate: new Date(now.getTime() - 100 * 86400000), paidDate: new Date(now.getTime() - 85 * 86400000) },
    { projectId: allProjects[4]!.id, amount: 56250000, description: "50% milestone", invoiceNumber: "INV-2025-007", status: "paid", invoiceDate: new Date(now.getTime() - 60 * 86400000), paidDate: new Date(now.getTime() - 45 * 86400000) },
    { projectId: allProjects[4]!.id, amount: 56250000, description: "75% milestone", invoiceNumber: "INV-2025-008", status: "sent", invoiceDate: new Date(now.getTime() - 10 * 86400000), dueDate: new Date(now.getTime() + 20 * 86400000) },
  ];
  for (const inv of invoiceData) await db.insert(invoices).values(inv);

  // Seed tasks
  const taskData: InsertTask[] = [
    // Riverside Cultural Center tasks
    { projectId: allProjects[0]!.id, assigneeId: members[0]?.id, title: "Finalize structural engineering coordination", status: "in_progress", priority: 3, sortOrder: 0, deadline: new Date(now.getTime() + 14 * 86400000) },
    { projectId: allProjects[0]!.id, assigneeId: members[1]?.id, title: "Complete MEP clash detection review", status: "todo", priority: 5, sortOrder: 1, deadline: new Date(now.getTime() + 21 * 86400000) },
    { projectId: allProjects[0]!.id, assigneeId: members[4]?.id, title: "Update curtain wall detail drawings", status: "in_progress", priority: 7, sortOrder: 2, deadline: new Date(now.getTime() + 10 * 86400000) },
    { projectId: allProjects[0]!.id, assigneeId: members[0]?.id, title: "Submit ADA compliance documentation", status: "todo", priority: 2, sortOrder: 3, deadline: new Date(now.getTime() + 7 * 86400000) },
    { projectId: allProjects[0]!.id, assigneeId: members[5]?.id, title: "Prepare material specification schedule", status: "done", priority: 8, sortOrder: 4, completedAt: new Date(now.getTime() - 3 * 86400000) },
    // Meridian Tower tasks
    { projectId: allProjects[1]!.id, assigneeId: members[2]?.id, title: "Develop facade system alternatives study", status: "in_progress", priority: 4, sortOrder: 0, deadline: new Date(now.getTime() + 28 * 86400000) },
    { projectId: allProjects[1]!.id, assigneeId: members[1]?.id, title: "Complete unit type floor plan layouts", status: "todo", priority: 6, sortOrder: 1, deadline: new Date(now.getTime() + 35 * 86400000) },
    { projectId: allProjects[1]!.id, assigneeId: members[3]?.id, title: "Coordinate with landscape architect", status: "todo", priority: 12, sortOrder: 2, deadline: new Date(now.getTime() + 42 * 86400000) },
    // Greenleaf Elementary tasks (some overdue)
    { projectId: allProjects[2]!.id, assigneeId: members[0]?.id, title: "Review contractor RFI responses", status: "overdue", priority: 1, sortOrder: 0, deadline: new Date(now.getTime() - 5 * 86400000) },
    { projectId: allProjects[2]!.id, assigneeId: members[4]?.id, title: "Process change order #14 — seismic bracing", status: "overdue", priority: 2, sortOrder: 1, deadline: new Date(now.getTime() - 2 * 86400000) },
    { projectId: allProjects[2]!.id, assigneeId: members[2]?.id, title: "Conduct site observation visit", status: "in_progress", priority: 3, sortOrder: 2, deadline: new Date(now.getTime() + 3 * 86400000) },
    // Harbor View tasks
    { projectId: allProjects[3]!.id, assigneeId: members[3]?.id, title: "Prepare massing study options", status: "todo", priority: 5, sortOrder: 0, deadline: new Date(now.getTime() + 60 * 86400000) },
    { projectId: allProjects[3]!.id, assigneeId: members[1]?.id, title: "Research waterfront zoning requirements", status: "done", priority: 4, sortOrder: 1, completedAt: new Date(now.getTime() - 10 * 86400000) },
    // Artisan Loft tasks
    { projectId: allProjects[4]!.id, assigneeId: members[2]?.id, title: "Prepare bid package documentation", status: "in_progress", priority: 2, sortOrder: 0, deadline: new Date(now.getTime() + 14 * 86400000) },
    { projectId: allProjects[4]!.id, assigneeId: members[4]?.id, title: "Review historic preservation compliance", status: "todo", priority: 6, sortOrder: 1, deadline: new Date(now.getTime() + 21 * 86400000) },
    // Summit Medical tasks
    { projectId: allProjects[5]!.id, assigneeId: members[3]?.id, title: "Complete programming analysis report", status: "in_progress", priority: 3, sortOrder: 0, deadline: new Date(now.getTime() + 30 * 86400000) },
    { projectId: allProjects[5]!.id, assigneeId: members[5]?.id, title: "Develop site analysis diagrams", status: "todo", priority: 8, sortOrder: 1, deadline: new Date(now.getTime() + 45 * 86400000) },
    // Cascade Winery tasks
    { projectId: allProjects[6]!.id, assigneeId: members[0]?.id, title: "Conduct initial site survey and analysis", status: "todo", priority: 5, sortOrder: 0, deadline: new Date(now.getTime() + 30 * 86400000) },
    { projectId: allProjects[6]!.id, assigneeId: members[1]?.id, title: "Research local building codes and regulations", status: "todo", priority: 7, sortOrder: 1, deadline: new Date(now.getTime() + 45 * 86400000) },
  ];
  for (const t of taskData) await db.insert(tasks).values(t);

  // Seed notifications
  const notifData: InsertNotification[] = [
    { type: "task_overdue", title: "Overdue: Review contractor RFI responses", message: "Task on Greenleaf Elementary Renovation is 5 days past deadline.", relatedProjectId: allProjects[2]?.id },
    { type: "task_overdue", title: "Overdue: Process change order #14", message: "Task on Greenleaf Elementary Renovation is 2 days past deadline.", relatedProjectId: allProjects[2]?.id },
    { type: "deadline_approaching", title: "Deadline approaching: Riverside Cultural Center", message: "ADA compliance documentation is due in 7 days.", relatedProjectId: allProjects[0]?.id },
    { type: "status_change", title: "Project status changed to Delayed", message: "Greenleaf Elementary Renovation has been marked as Delayed.", relatedProjectId: allProjects[2]?.id },
    { type: "general", title: "Welcome to studioTrac", message: "Your architectural project management workspace is ready. Start by reviewing your active projects." },
  ];
  for (const n of notifData) await db.insert(notifications).values(n);

  // Seed notes
  const noteData: InsertProjectNote[] = [
    { projectId: allProjects[0]!.id, content: "Client requested additional gallery space on Level 2. Need to coordinate with structural engineer for revised beam layout.", isClientVisible: false },
    { projectId: allProjects[0]!.id, content: "River terrace design approved by planning commission. Proceeding with detailed construction documents.", isClientVisible: true },
    { projectId: allProjects[2]!.id, content: "Contractor flagged unexpected asbestos in east wing ceiling tiles. Abatement will add 2-3 weeks to schedule.", isClientVisible: false },
    { projectId: allProjects[2]!.id, content: "School board meeting scheduled for May 15 to review progress. Prepare updated renderings.", isClientVisible: true },
    { projectId: allProjects[4]!.id, content: "Historic preservation board approved facade restoration plan with minor conditions. See attached letter.", isClientVisible: true },
  ];
  for (const n of noteData) await db.insert(projectNotes).values(n);

  // Seed consultant contracts
  const consultantData: InsertConsultantContract[] = [
    { projectId: allProjects[0]!.id, name: "Thornton Engineering", discipline: "Structural Engineer", contractAmount: 42000000, status: "active", notes: "Full structural design and CA services" },
    { projectId: allProjects[0]!.id, name: "Arup MEP", discipline: "MEP Engineer", contractAmount: 38000000, status: "active", notes: "Mechanical, electrical, plumbing design" },
    { projectId: allProjects[0]!.id, name: "Olin Studio", discipline: "Landscape Architect", contractAmount: 18000000, status: "active", notes: "River terrace and site landscape" },
    { projectId: allProjects[1]!.id, name: "DeSimone Consulting", discipline: "Structural Engineer", contractAmount: 65000000, status: "active", notes: "High-rise structural system" },
    { projectId: allProjects[1]!.id, name: "WSP Group", discipline: "MEP Engineer", contractAmount: 52000000, status: "active" },
    { projectId: allProjects[1]!.id, name: "Front Inc", discipline: "Facade Consultant", contractAmount: 28000000, status: "pending", notes: "Crystalline facade engineering" },
    { projectId: allProjects[2]!.id, name: "Miyamoto International", discipline: "Structural Engineer", contractAmount: 22000000, status: "completed", notes: "Seismic retrofit design" },
    { projectId: allProjects[4]!.id, name: "Silman Associates", discipline: "Structural Engineer", contractAmount: 15000000, status: "active", notes: "Historic structure assessment" },
    { projectId: allProjects[5]!.id, name: "BR+A Consulting", discipline: "MEP Engineer", contractAmount: 35000000, status: "active", notes: "Medical-grade HVAC and systems" },
  ];
  for (const c of consultantData) await db.insert(consultantContracts).values(c);

  const allConsultants = await db.select().from(consultantContracts);

  // Seed consultant payments
  const paymentData: InsertConsultantPayment[] = [
    { consultantId: allConsultants[0]!.id, amount: 10500000, paymentDate: new Date(now.getTime() - 90 * 86400000), notes: "25% milestone - SD completion" },
    { consultantId: allConsultants[0]!.id, amount: 10500000, paymentDate: new Date(now.getTime() - 45 * 86400000), notes: "50% milestone - DD completion" },
    { consultantId: allConsultants[1]!.id, amount: 9500000, paymentDate: new Date(now.getTime() - 85 * 86400000), notes: "25% milestone" },
    { consultantId: allConsultants[1]!.id, amount: 9500000, paymentDate: new Date(now.getTime() - 40 * 86400000), notes: "50% milestone" },
    { consultantId: allConsultants[2]!.id, amount: 9000000, paymentDate: new Date(now.getTime() - 60 * 86400000), notes: "50% milestone - planting plan" },
    { consultantId: allConsultants[3]!.id, amount: 16250000, paymentDate: new Date(now.getTime() - 30 * 86400000), notes: "25% milestone - foundation design" },
    { consultantId: allConsultants[4]!.id, amount: 13000000, paymentDate: new Date(now.getTime() - 25 * 86400000), notes: "25% milestone" },
    { consultantId: allConsultants[6]!.id, amount: 11000000, paymentDate: new Date(now.getTime() - 120 * 86400000), notes: "50% milestone" },
    { consultantId: allConsultants[6]!.id, amount: 11000000, paymentDate: new Date(now.getTime() - 60 * 86400000), notes: "100% milestone - final" },
  ];
  for (const p of paymentData) await db.insert(consultantPayments).values(p);

  // Update projects with estimated hours
  const estimatedHoursMap: Record<number, number> = {
    0: 1200, 1: 2400, 2: 800, 3: 1600, 4: 600, 5: 1000, 6: 1500, 7: 900,
  };
  for (let i = 0; i < allProjects.length; i++) {
    if (estimatedHoursMap[i] !== undefined) {
      await db.update(projects).set({ estimatedHours: estimatedHoursMap[i] }).where(eq(projects.id, allProjects[i]!.id));
    }
  }

  // Seed time entries
  const timeData: InsertTimeEntry[] = [];
  const phases = ['schematic_design', 'design_development', 'construction_documents', 'construction_administration', 'pre_design', 'bidding_negotiation'] as const;
  
  // Generate realistic time entries for the past 30 days
  for (let dayOffset = 30; dayOffset >= 0; dayOffset--) {
    const day = new Date(now.getTime() - dayOffset * 86400000);
    const dayOfWeek = day.getDay();
    if (dayOfWeek === 0 || dayOfWeek === 6) continue; // Skip weekends
    
    // Each team member logs 2-4 entries per day
    for (let mi = 0; mi < Math.min(members.length, 6); mi++) {
      const member = members[mi]!;
      const entriesPerDay = 2 + (mi % 3);
      for (let ei = 0; ei < entriesPerDay; ei++) {
        const projectIdx = (mi + ei + dayOffset) % allProjects.length;
        const project = allProjects[projectIdx]!;
        const startHour = 8 + ei * 2 + Math.floor(Math.random() * 2);
        const durationMins = 45 + Math.floor(Math.random() * 135); // 45-180 mins
        const startTime = new Date(day);
        startTime.setHours(startHour, Math.floor(Math.random() * 60), 0, 0);
        const endTime = new Date(startTime.getTime() + durationMins * 60000);
        
        timeData.push({
          userId: member.id,
          projectId: project.id,
          taskId: undefined,
          description: `Work on ${project.name}`,
          startTime,
          endTime,
          durationMinutes: durationMins,
          billable: Math.random() > 0.15, // 85% billable
          phase: phases[projectIdx % phases.length],
        });
      }
    }
  }
  for (const t of timeData) await db.insert(timeEntries).values(t);

  return { seeded: true, message: "Demo data seeded successfully" };
}


export async function getTeamMemberTimeLog(
  teamMemberId: number,
  startDate?: Date,
  endDate?: Date,
  projectId?: number,
  orgId?: number | null,
) {
  requireOrganizationId(orgId);
  const db = await getDb();
  const empty = {
    member: null as { id: number; name: string; title: string | null } | null,
    entries: [] as any[],
    totals: { totalMinutes: 0, billableMinutes: 0, totalHours: 0, billableHours: 0 },
  };
  if (!db) return empty;

  const memberConditions = [eq(teamMembers.id, teamMemberId)];
  if (orgId) memberConditions.push(eq(teamMembers.organizationId, orgId));
  const [member] = await db.select().from(teamMembers).where(and(...memberConditions)).limit(1);
  if (!member) return empty;

  // Match the Team Report's member-to-user fallback behavior so a member's
  // drill-down always represents the same time records as their report row.
  const allUsers = await db.select({ id: users.id, email: users.email, name: users.name }).from(users).where(eq(users.organizationId, orgId));
  const emailToUserId = new Map<string, number>();
  const nameToUserId = new Map<string, number>();
  for (const user of allUsers) {
    if (user.email) emailToUserId.set(user.email.toLowerCase(), user.id);
    if (user.name) nameToUserId.set(user.name.toLowerCase(), user.id);
  }
  const memberUserId = member.userId
    ?? (member.email ? emailToUserId.get(member.email.toLowerCase()) : undefined)
    ?? nameToUserId.get(member.name.toLowerCase());

  const response = { ...empty, member: { id: member.id, name: member.name, title: member.title } };
  if (memberUserId === undefined) return response;

  const conditions = [
    eq(timeEntries.userId, memberUserId),
    sql`${timeEntries.endTime} IS NOT NULL`,
  ];
  if (orgId) conditions.push(eq(timeEntries.organizationId, orgId));
  if (startDate) conditions.push(gte(timeEntries.startTime, startDate));
  if (endDate) conditions.push(lte(timeEntries.startTime, endDate));
  if (projectId) conditions.push(eq(timeEntries.projectId, projectId));
  const entries = await db.select().from(timeEntries).where(and(...conditions)).orderBy(desc(timeEntries.startTime));

  const projectIds = Array.from(new Set(entries.map(entry => entry.projectId)));
  const projectRows = projectIds.length > 0
    ? await db.select({ id: projects.id, name: projects.name }).from(projects).where(inArray(projects.id, projectIds))
    : [];
  const projectNames = new Map(projectRows.map(project => [project.id, project.name]));
  const totalMinutes = entries.reduce((sum, entry) => sum + entry.durationMinutes, 0);
  const billableMinutes = entries.filter(entry => entry.billable).reduce((sum, entry) => sum + entry.durationMinutes, 0);

  return {
    member: response.member,
    entries: entries.map(entry => ({
      id: entry.id,
      date: entry.startTime,
      projectId: entry.projectId,
      projectName: projectNames.get(entry.projectId) ?? "Unknown project",
      phase: entry.phase,
      description: entry.description,
      durationMinutes: entry.durationMinutes,
      billable: entry.billable,
    })),
    totals: {
      totalMinutes,
      billableMinutes,
      totalHours: Math.round((totalMinutes / 60) * 100) / 100,
      billableHours: Math.round((billableMinutes / 60) * 100) / 100,
    },
  };
}

export async function getTeamTimeReport(startDate?: Date, endDate?: Date, orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) return { rows: [] as any[], members: [] as any[], projects: [] as any[] };
  const mConds = [eq(teamMembers.isActive, true)];
  if (orgId) mConds.push(eq(teamMembers.organizationId, orgId));
  const members = await db.select().from(teamMembers).where(and(...mConds)).orderBy(asc(teamMembers.name));
  const pConds = orgId ? [eq(projects.organizationId, orgId)] : [];
  const allProjects = await db.select({ id: projects.id, name: projects.name }).from(projects).where(pConds.length > 0 ? and(...pConds) : undefined).orderBy(asc(projects.name));
  const conditions = [sql`${timeEntries.endTime} IS NOT NULL`];
  if (orgId) conditions.push(eq(timeEntries.organizationId, orgId));
  if (startDate) conditions.push(gte(timeEntries.startTime, startDate));
  if (endDate) conditions.push(lte(timeEntries.startTime, endDate));
  const entries = await db.select().from(timeEntries).where(and(...conditions));

  // Build email -> users.id and name -> users.id maps as fallback for team members whose userId is NULL
  // (e.g. the account owner who was migrated without going through the invite flow)
  const allUsers = await db.select({ id: users.id, email: users.email, name: users.name }).from(users).where(eq(users.organizationId, orgId));
  const emailToUserId = new Map<string, number>();
  const nameToUserId = new Map<string, number>();
  for (const u of allUsers) {
    if (u.email) emailToUserId.set(u.email.toLowerCase(), u.id);
    if (u.name) nameToUserId.set(u.name.toLowerCase(), u.id);
  }
  // Build a member -> project -> hours map
  const rows = members.map(m => {
    // Match by userId first; fall back to email lookup; then name lookup as last resort
    const memberUserId = m.userId
      ?? (m.email ? emailToUserId.get(m.email.toLowerCase()) : undefined)
      ?? nameToUserId.get(m.name.toLowerCase());
    const memberEntries = entries.filter(e => memberUserId !== undefined && e.userId === memberUserId);
    const totalMinutes = memberEntries.reduce((s, e) => s + e.durationMinutes, 0);
    const billableMinutes = memberEntries.filter(e => e.billable).reduce((s, e) => s + e.durationMinutes, 0);

    const projectBreakdown: Record<number, { total: number; billable: number }> = {};
    for (const e of memberEntries) {
      if (!projectBreakdown[e.projectId]) projectBreakdown[e.projectId] = { total: 0, billable: 0 };
      projectBreakdown[e.projectId].total += e.durationMinutes;
      if (e.billable) projectBreakdown[e.projectId].billable += e.durationMinutes;
    }

    return {
      memberId: m.id,
      memberName: m.name,
      title: m.title,
      billingRate: m.billingRate,
      totalHours: Math.round(totalMinutes / 60 * 100) / 100,
      billableHours: Math.round(billableMinutes / 60 * 100) / 100,
      laborCost: Math.round((totalMinutes / 60) * m.billingRate),
      projectBreakdown: Object.entries(projectBreakdown).map(([pid, data]) => ({
        projectId: parseInt(pid),
        totalHours: Math.round(data.total / 60 * 100) / 100,
        billableHours: Math.round(data.billable / 60 * 100) / 100,
      })),
    };
  });

  return {
    rows,
    members: members.map(m => ({ id: m.id, name: m.name })),
    projects: allProjects,
  };
}

// ── Billing Department Emails ─────────────────────────────────────
export async function listBillingDepartmentEmails(orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) return [];
  try {
    const where = orgId ? eq(billingDepartmentEmails.organizationId, orgId) : undefined;
    return await db.select().from(billingDepartmentEmails).where(where).orderBy(asc(billingDepartmentEmails.id));
  } catch (error) {
    if (isMissingTableError(error)) {
      console.warn("[Database] billing_department_emails table not found yet; returning empty list");
      return [];
    }
    throw error;
  }
}
export async function addBillingDepartmentEmail(emailAddress: string, orgId?: number | null) {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  try {
    const result = await db.insert(billingDepartmentEmails).values({ emailAddress, ...(orgId ? { organizationId: orgId } : {}) });
    return { id: result[0].insertId };
  } catch (error) {
    if (isMissingTableError(error)) {
      throw new Error("The billing_department_emails table has not been created yet. Please run the provided SQL in Railway first.");
    }
    throw error;
  }
}

export async function removeBillingDepartmentEmail(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.delete(billingDepartmentEmails).where(eq(billingDepartmentEmails.id, id));
}

// ── Budget Summary (batch, all projects) ─────────────────────────
/**
 * Returns a lightweight budget summary for every project in one pass.
 * Used by the Projects list page to render BudgetBar without N+1 queries.
 */
export async function getAllProjectsBudgetSummary(orgId?: number | null) {
  requireOrganizationId(orgId);
  return getAllProjectsBudgetSummaryFromBilling(orgId);
}

// ── Waitlist Signups ───────────────────────────────────────────────

export async function createWaitlistSignup(data: InsertWaitlistSignup): Promise<{ success: true; created: boolean }> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  // GET_LOCK is connection-scoped; pin one pool connection for lock, check, insert, and release.
  // Hashing keeps the lock name within MySQL's 64-character limit without exposing email addresses.
  type WaitlistConnection = {
    execute(query: string, values?: unknown[]): Promise<[unknown, unknown]>;
    beginTransaction(): Promise<void>;
    commit(): Promise<void>;
    rollback(): Promise<void>;
    release(): void;
    destroy(): void;
  };
  const pool = db.$client as unknown as { promise(): { getConnection(): Promise<WaitlistConnection> } };
  const connection = await pool.promise().getConnection();
  const normalizedEmail = data.email.trim().toLowerCase();
  const lockSuffix = createHash("sha256").update(normalizedEmail).digest("hex").slice(0, 48);
  const lockName = `studiotrac:wl:${lockSuffix}`;
  let lockAcquired = false;
  let lockAttempted = false;
  let lockResponseReceived = false;
  let transactionStarted = false;
  let connectionReusable = true;
  let operationError: unknown;
  let cleanupError = false;
  let created = false;

  try {
    lockAttempted = true;
    const [lockRows] = await connection.execute("SELECT GET_LOCK(?, 10) AS acquired", [lockName]) as [Array<{ acquired: number | null }>, unknown];
    lockResponseReceived = true;
    if (lockRows[0]?.acquired !== 1) throw new Error("Could not acquire waitlist signup lock");
    lockAcquired = true;

    transactionStarted = true;
    await connection.beginTransaction();
    const [existingRows] = await connection.execute(
      "SELECT id FROM waitlist_signups WHERE LOWER(TRIM(email)) = ? LIMIT 1",
      [normalizedEmail],
    ) as [Array<{ id: number }>, unknown];

    if (existingRows.length > 0) {
      await connection.rollback();
      transactionStarted = false;
    } else {
      await connection.execute(
        "INSERT INTO waitlist_signups (name, email, firmName, firmSize) VALUES (?, ?, ?, ?)",
        [data.name, data.email, data.firmName, data.firmSize],
      );
      await connection.commit();
      transactionStarted = false;
      created = true;
    }
  } catch (error) {
    operationError = error;
    // If the GET_LOCK response was lost, the server may still own the lock on this session.
    if (lockAttempted && !lockResponseReceived) connectionReusable = false;
    if (transactionStarted) {
      try {
        await connection.rollback();
        transactionStarted = false;
      } catch {
        connectionReusable = false;
      }
    }
  } finally {
    if (lockAcquired) {
      try {
        const [releaseRows] = await connection.execute("SELECT RELEASE_LOCK(?) AS released", [lockName]) as [Array<{ released: number | null }>, unknown];
        if (releaseRows[0]?.released !== 1) {
          cleanupError = true;
          connectionReusable = false;
        }
      } catch {
        cleanupError = true;
        connectionReusable = false;
      }
    }
    if (connectionReusable) connection.release();
    else connection.destroy();
  }

  if (operationError) throw operationError;
  if (cleanupError) throw new Error("Unable to safely release waitlist signup lock");
  return { success: true, created };
}

export async function listWaitlistSignups(): Promise<WaitlistSignup[]> {
  const db = await getDb();
  if (!db) { console.warn("[Database] Cannot list waitlist signups: database not available"); return []; }
  return db.select().from(waitlistSignups).orderBy(desc(waitlistSignups.createdAt));
}

export async function countWaitlistSignups(): Promise<number> {
  const db = await getDb();
  if (!db) { console.warn("[Database] Cannot count waitlist signups: database not available"); return 0; }
  const [row] = await db.select({ count: sql<number>`count(*)` }).from(waitlistSignups);
  return row?.count ?? 0;
}

export async function deleteWaitlistSignup(id: number): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.delete(waitlistSignups).where(eq(waitlistSignups.id, id));
}

// ── Subscriptions ──────────────────────────────────────────────────
export async function updateUserStripeCustomerId(userId: number, stripeCustomerId: string) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(users).set({ stripeCustomerId }).where(eq(users.id, userId));
}

export async function getUserStripeCustomerId(userId: number): Promise<string | null> {
  const db = await getDb();
  if (!db) return null;
  const result = await db.select({ stripeCustomerId: users.stripeCustomerId }).from(users).where(eq(users.id, userId)).limit(1);
  return result.length > 0 ? (result[0].stripeCustomerId ?? null) : null;
}

export async function getUserByStripeCustomerId(stripeCustomerId: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(users).where(eq(users.stripeCustomerId, stripeCustomerId)).limit(1);
  return result.length > 0 ? result[0] : undefined;
}

export async function getActiveSubscription(userId: number): Promise<Subscription | undefined> {
  const db = await getDb();
  if (!db) return undefined;
  try {
    const result = await db
      .select()
      .from(subscriptions)
      .where(and(
        eq(subscriptions.userId, userId),
        ne(subscriptions.status, "canceled"),
      ))
      .orderBy(desc(subscriptions.createdAt))
      .limit(1);
    return result[0];
  } catch (error) {
    if (isMissingTableError(error)) {
      console.warn("[Database] subscriptions table not found yet; returning undefined");
      return undefined;
    }
    throw error;
  }
}

export async function getActiveSubscriptionByOrg(orgId: number): Promise<Subscription | undefined> {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) return undefined;
  try {
    const result = await db
      .select()
      .from(subscriptions)
      .where(and(
        eq(subscriptions.organizationId, orgId),
        ne(subscriptions.status, "canceled"),
      ))
      .orderBy(desc(subscriptions.createdAt))
      .limit(1);
    return result[0];
  } catch (error) {
    if (isMissingTableError(error)) {
      console.warn("[Database] subscriptions table not found yet; returning undefined");
      return undefined;
    }
    throw error;
  }
}

export async function upsertSubscription(data: {
  organizationId?: number | null;
  userId: number;
  stripeSubscriptionId: string;
  stripeCustomerId: string;
  stripePriceId: string;
  plan: "starter" | "professional" | "enterprise";
  status: "active" | "canceled" | "past_due" | "incomplete" | "trialing" | "unpaid";
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  canceledAt: Date | null;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  // Check if subscription already exists
  const existing = await db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.stripeSubscriptionId, data.stripeSubscriptionId))
    .limit(1);

  if (existing.length > 0) {
    await db.update(subscriptions).set({
      stripePriceId: data.stripePriceId,
      plan: data.plan,
      status: data.status,
      currentPeriodStart: data.currentPeriodStart,
      currentPeriodEnd: data.currentPeriodEnd,
      cancelAtPeriodEnd: data.cancelAtPeriodEnd,
      canceledAt: data.canceledAt,
    }).where(eq(subscriptions.stripeSubscriptionId, data.stripeSubscriptionId));
  } else {
    await db.insert(subscriptions).values(data);
  }
}

export async function updateSubscriptionStatus(stripeSubscriptionId: string, status: "active" | "canceled" | "past_due" | "incomplete" | "trialing" | "unpaid") {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(subscriptions).set({ status }).where(eq(subscriptions.stripeSubscriptionId, stripeSubscriptionId));
}

export async function updateSubscriptionCancelAtPeriodEnd(stripeSubscriptionId: string, cancelAtPeriodEnd: boolean) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(subscriptions).set({
    cancelAtPeriodEnd,
    canceledAt: cancelAtPeriodEnd ? new Date() : null,
  }).where(eq(subscriptions.stripeSubscriptionId, stripeSubscriptionId));
}

export async function updateSubscriptionPlan(stripeSubscriptionId: string, plan: "starter" | "professional" | "enterprise", stripePriceId: string) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(subscriptions).set({ plan, stripePriceId }).where(eq(subscriptions.stripeSubscriptionId, stripeSubscriptionId));
}

/**
 * Returns true if the organization has at least one superAdmin owner.
 * Used to grant enterprise-level limits to all members of a superAdmin-owned org.
 */
export async function orgHasSuperAdminOwner(orgId: number): Promise<boolean> {
  requireOrganizationId(orgId);
  const db = await getDb();
  if (!db) return false;
  try {
    const result = await db
      .select({ id: users.id })
      .from(users)
      .where(and(
        eq(users.organizationId, orgId),
        eq(users.orgRole, "owner"),
        eq(users.isSuperAdmin, true),
      ))
      .limit(1);
    return result.length > 0;
  } catch (error) {
    if (isMissingTableError(error)) return false;
    throw error;
  }
}

/**
 * Returns all currently-running timers (endTime IS NULL) for an organization.
 * Used to show the "active timer" indicator on team member cards.
 */
export async function getAllActiveTimers(organizationId: number): Promise<{ userId: number; projectId: number; startTime: Date }[]> {
  const db = await getDb();
  if (!db) return [];
  try {
    const result = await db
      .select({
        userId: timeEntries.userId,
        projectId: timeEntries.projectId,
        startTime: timeEntries.startTime,
      })
      .from(timeEntries)
      .where(and(
        eq(timeEntries.organizationId, organizationId),
        isNull(timeEntries.endTime),
      ));
    return result;
  } catch (error) {
    if (isMissingTableError(error)) return [];
    throw error;
  }
}

// ══════════════════════════════════════════════════════════════════
// ── Coordination Sheets ──────────────────────────────────────────
// ══════════════════════════════════════════════════════════════════
import {
  coordinationSheets, InsertCoordinationSheet, CoordinationSheet,
  coordinationItems, InsertCoordinationItem, CoordinationItem,
  coordinationAttachments, CoordinationAttachment, InsertCoordinationAttachment,
  coordinationSubscribers, InsertCoordinationSubscriber, CoordinationSubscriber,
  coordinationSheetViews,
} from "../drizzle/schema";

// ── Sheet CRUD ──────────────────────────────────────────────────

export async function createCoordinationSheet(data: InsertCoordinationSheet): Promise<CoordinationSheet | null> {
  try {
    const db = await getDbOrThrow();
    const [result] = await db.insert(coordinationSheets).values(data).$returningId();
    const [sheet] = await db.select().from(coordinationSheets).where(eq(coordinationSheets.id, result.id));
    return sheet ?? null;
  } catch (error) {
    if (isMissingTableError(error)) return null;
    throw error;
  }
}

export async function updateCoordinationSheet(id: number, data: Partial<Pick<InsertCoordinationSheet, "sharedFolderUrl" | "projectName" | "isActive" | "collaboratorToken">>): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(coordinationSheets).set(data).where(eq(coordinationSheets.id, id));
}

export async function getCoordinationSheetByToken(token: string): Promise<CoordinationSheet | null> {
  try {
    const db = await getDbOrThrow();
    const [sheet] = await db.select().from(coordinationSheets).where(eq(coordinationSheets.token, token));
    return sheet ?? null;
  } catch (error) {
    if (isMissingTableError(error)) return null;
    throw error;
  }
}

export async function getCoordinationSheetByClientToken(clientToken: string): Promise<CoordinationSheet | null> {
  try {
    const db = await getDbOrThrow();
    const [sheet] = await db.select().from(coordinationSheets).where(eq(coordinationSheets.clientToken, clientToken));
    return sheet ?? null;
  } catch (error) {
    if (isMissingTableError(error)) return null;
    throw error;
  }
}

export async function getCoordinationSheetByCollaboratorToken(collaboratorToken: string): Promise<CoordinationSheet | null> {
  try {
    const db = await getDbOrThrow();
    const [sheet] = await db.select().from(coordinationSheets).where(eq(coordinationSheets.collaboratorToken, collaboratorToken));
    return sheet ?? null;
  } catch (error) {
    if (isMissingTableError(error)) return null;
    throw error;
  }
}

/** Lazily creates the additive collaborator capability for sheets created before this feature. */
export async function ensureCoordinationCollaboratorToken(sheetId: number): Promise<CoordinationSheet | null> {
  const db = await getDbOrThrow();
  await db.update(coordinationSheets)
    .set({ collaboratorToken: nanoid(24) })
    .where(and(eq(coordinationSheets.id, sheetId), isNull(coordinationSheets.collaboratorToken)));
  const [sheet] = await db.select().from(coordinationSheets).where(eq(coordinationSheets.id, sheetId));
  return sheet ?? null;
}

/** Lazily creates the client-only capability for sheets created before client views existed. */
export async function ensureCoordinationClientToken(sheetId: number): Promise<CoordinationSheet | null> {
  const db = await getDbOrThrow();
  await db.update(coordinationSheets)
    .set({ clientToken: nanoid(24) })
    .where(and(eq(coordinationSheets.id, sheetId), isNull(coordinationSheets.clientToken)));
  const [sheet] = await db.select().from(coordinationSheets).where(eq(coordinationSheets.id, sheetId));
  return sheet ?? null;
}

// Look up a sheet by either the main token or the client token (for public mutations)
export async function getCoordinationSheetByAnyToken(token: string): Promise<CoordinationSheet | null> {
  try {
    const db = await getDbOrThrow();
    const [byToken] = await db.select().from(coordinationSheets).where(eq(coordinationSheets.token, token));
    if (byToken) return byToken;
    const [byClientToken] = await db.select().from(coordinationSheets).where(eq(coordinationSheets.clientToken, token));
    return byClientToken ?? null;
  } catch (error) {
    if (isMissingTableError(error)) return null;
    throw error;
  }
}

export async function getCoordinationSheetByProject(projectId: number): Promise<CoordinationSheet | null> {
  try {
    const db = await getDbOrThrow();
    const [sheet] = await db.select().from(coordinationSheets)
      .where(and(eq(coordinationSheets.projectId, projectId), eq(coordinationSheets.isActive, true)));
    if (!sheet) return null;
    return sheet.clientToken ? sheet : await ensureCoordinationClientToken(sheet.id);
  } catch (error) {
    if (isMissingTableError(error)) return null;
    throw error;
  }
}

export async function deleteCoordinationSheet(id: number): Promise<void> {
  try {
    const db = await getDbOrThrow();
    // Delete all related data
    const items = await db.select({ id: coordinationItems.id }).from(coordinationItems)
      .where(eq(coordinationItems.sheetId, id));
    if (items.length > 0) {
      const itemIds = items.map(i => i.id);
      await db.delete(coordinationAttachments).where(inArray(coordinationAttachments.itemId, itemIds));
    }
    await db.delete(coordinationItems).where(eq(coordinationItems.sheetId, id));
    await db.delete(coordinationSubscribers).where(eq(coordinationSubscribers.sheetId, id));
    await db.delete(coordinationSheets).where(eq(coordinationSheets.id, id));
  } catch (error) {
    if (isMissingTableError(error)) return;
    throw error;
  }
}

export async function getCoordinationSheetAttachmentKeys(sheetId: number): Promise<string[]> {
  try {
    const db = await getDbOrThrow();
    const items = await db.select({ id: coordinationItems.id }).from(coordinationItems)
      .where(eq(coordinationItems.sheetId, sheetId));
    if (items.length === 0) return [];
    const itemIds = items.map(i => i.id);
    const attachments = await db.select({ fileKey: coordinationAttachments.fileKey })
      .from(coordinationAttachments)
      .where(and(
        inArray(coordinationAttachments.itemId, itemIds),
        eq(coordinationAttachments.type, "image"),
      ));
    return attachments.map(a => a.fileKey).filter((k): k is string => k != null);
  } catch (error) {
    if (isMissingTableError(error)) return [];
    throw error;
  }
}

// ── Items CRUD ──────────────────────────────────────────────────

export async function listCoordinationItems(sheetId: number): Promise<CoordinationItem[]> {
  try {
    const db = await getDbOrThrow();
    return db.select().from(coordinationItems)
      .where(eq(coordinationItems.sheetId, sheetId))
      .orderBy(desc(coordinationItems.pinnedAt), asc(coordinationItems.createdAt));
  } catch (error) {
    if (isMissingTableError(error)) return [];
    throw error;
  }
}

export async function createCoordinationItem(data: InsertCoordinationItem): Promise<CoordinationItem | null> {
  try {
    const db = await getDbOrThrow();
    const [result] = await db.insert(coordinationItems).values(data).$returningId();
    const [item] = await db.select().from(coordinationItems).where(eq(coordinationItems.id, result.id));
    return item ?? null;
  } catch (error) {
    if (isMissingTableError(error)) return null;
    throw error;
  }
}

export async function updateCoordinationItem(id: number, data: Partial<Pick<CoordinationItem, "content" | "isUrgent" | "isAddressed" | "visibility" | "isCollaboratorVisible">>): Promise<CoordinationItem | null> {
  try {
    const db = await getDbOrThrow();
    await db.update(coordinationItems).set({ ...data, editedAt: new Date() }).where(eq(coordinationItems.id, id));
    const [item] = await db.select().from(coordinationItems).where(eq(coordinationItems.id, id));
    return item ?? null;
  } catch (error) {
    if (isMissingTableError(error)) return null;
    throw error;
  }
}

export async function deleteCoordinationItem(id: number): Promise<void> {
  try {
    const db = await getDbOrThrow();
    // Delete attachments for this item and all replies
    const replies = await db.select({ id: coordinationItems.id }).from(coordinationItems)
      .where(eq(coordinationItems.parentId, id));
    const allIds = [id, ...replies.map(r => r.id)];
    await db.delete(coordinationAttachments).where(inArray(coordinationAttachments.itemId, allIds));
    await db.delete(coordinationItems).where(inArray(coordinationItems.id, allIds));
  } catch (error) {
    if (isMissingTableError(error)) return;
    throw error;
  }
}

// ── Attachments ─────────────────────────────────────────────────

export async function listCoordinationAttachments(itemIds: number[]): Promise<CoordinationAttachment[]> {
  try {
    if (itemIds.length === 0) return [];
    const db = await getDbOrThrow();
    return db.select().from(coordinationAttachments)
      .where(inArray(coordinationAttachments.itemId, itemIds));
  } catch (error) {
    if (isMissingTableError(error)) return [];
    throw error;
  }
}

export async function createCoordinationAttachment(data: InsertCoordinationAttachment): Promise<CoordinationAttachment | null> {
  try {
    const db = await getDbOrThrow();
    const [result] = await db.insert(coordinationAttachments).values(data).$returningId();
    const [attachment] = await db.select().from(coordinationAttachments).where(eq(coordinationAttachments.id, result.id));
    return attachment ?? null;
  } catch (error) {
    if (isMissingTableError(error)) return null;
    throw error;
  }
}

export async function deleteCoordinationAttachment(id: number): Promise<void> {
  try {
    const db = await getDbOrThrow();
    await db.delete(coordinationAttachments).where(eq(coordinationAttachments.id, id));
  } catch (error) {
    if (isMissingTableError(error)) return;
    throw error;
  }
}

// ── Subscribers ─────────────────────────────────────────────────

export async function listCoordinationSubscribers(sheetId: number): Promise<CoordinationSubscriber[]> {
  try {
    const db = await getDbOrThrow();
    return db.select().from(coordinationSubscribers)
      .where(eq(coordinationSubscribers.sheetId, sheetId));
  } catch (error) {
    if (isMissingTableError(error)) return [];
    throw error;
  }
}

export async function resolveCoordinationSubscriberAudience(
  subscriber: Pick<CoordinationSubscriber, "audience" | "email">,
  organizationId: number | null,
): Promise<CoordinationSubscriber["audience"]> {
  if (subscriber.audience !== "collaborator" || !organizationId || !subscriber.email) return subscriber.audience;
  const db = await getDb();
  if (!db) return subscriber.audience;
  const [member] = await db.select({ id: users.id }).from(users)
    .where(and(eq(users.organizationId, organizationId), eq(users.email, subscriber.email)))
    .limit(1);
  return member ? "team" : "collaborator";
}

export async function addCoordinationSubscriber(data: InsertCoordinationSubscriber): Promise<CoordinationSubscriber | null> {
  try {
    const db = await getDbOrThrow();
    const audience = data.audience ?? "collaborator";
    // Keep client subscriptions separate; a known firm contact must not be downgraded to collaborator.
    if (data.email) {
      const [existing] = await db.select().from(coordinationSubscribers)
        .where(and(
          eq(coordinationSubscribers.sheetId, data.sheetId),
          eq(coordinationSubscribers.email, data.email),
          audience === "client" ? eq(coordinationSubscribers.audience, "client") : ne(coordinationSubscribers.audience, "client"),
        ));
      if (existing) {
        if (audience === "team" && existing.audience !== "team") {
          await db.update(coordinationSubscribers).set({ audience: "team" }).where(eq(coordinationSubscribers.id, existing.id));
          return { ...existing, audience: "team" };
        }
        return existing;
      }
    }
    if (data.phone) {
      const [existing] = await db.select().from(coordinationSubscribers)
        .where(and(
          eq(coordinationSubscribers.sheetId, data.sheetId),
          eq(coordinationSubscribers.phone, data.phone),
          audience === "client" ? eq(coordinationSubscribers.audience, "client") : ne(coordinationSubscribers.audience, "client"),
        ));
      if (existing) {
        if (audience === "team" && existing.audience !== "team") {
          await db.update(coordinationSubscribers).set({ audience: "team" }).where(eq(coordinationSubscribers.id, existing.id));
          return { ...existing, audience: "team" };
        }
        return existing;
      }
    }
    const [result] = await db.insert(coordinationSubscribers).values({ ...data, audience }).$returningId();
    const [sub] = await db.select().from(coordinationSubscribers).where(eq(coordinationSubscribers.id, result.id));
    return sub ?? null;
  } catch (error) {
    if (isMissingTableError(error)) return null;
    throw error;
  }
}

export async function removeCoordinationSubscriber(sheetId: number, emailOrPhone: string, audience: "client" | "collaborator"): Promise<void> {
  try {
    const db = await getDbOrThrow();
    // Try to delete by email first, then by phone
    const isPhone = emailOrPhone.startsWith("+") || /^\d/.test(emailOrPhone);
    if (isPhone) {
      await db.delete(coordinationSubscribers)
        .where(and(
          eq(coordinationSubscribers.sheetId, sheetId),
          eq(coordinationSubscribers.phone, emailOrPhone),
          audience === "client" ? eq(coordinationSubscribers.audience, "client") : ne(coordinationSubscribers.audience, "client"),
        ));
    } else {
      await db.delete(coordinationSubscribers)
        .where(and(
          eq(coordinationSubscribers.sheetId, sheetId),
          eq(coordinationSubscribers.email, emailOrPhone),
          audience === "client" ? eq(coordinationSubscribers.audience, "client") : ne(coordinationSubscribers.audience, "client"),
        ));
    }
  } catch (error) {
    if (isMissingTableError(error)) return;
    throw error;
  }
}

// ── Notifications & Rate Limiting ───────────────────────────────

export async function listUnnotifiedCoordinationItems(sheetId: number): Promise<CoordinationItem[]> {
  try {
    const db = await getDbOrThrow();
    return db.select().from(coordinationItems)
      .where(and(
        eq(coordinationItems.sheetId, sheetId),
        eq(coordinationItems.isNotified, false)
      ));
  } catch (error) {
    if (isMissingTableError(error)) return [];
    throw error;
  }
}

export async function markCoordinationItemsAsNotified(itemIds: number[]): Promise<void> {
  if (itemIds.length === 0) return;
  try {
    const db = await getDbOrThrow();
    await db.update(coordinationItems)
      .set({ isNotified: true })
      .where(inArray(coordinationItems.id, itemIds));
  } catch (error) {
    if (isMissingTableError(error)) return;
    throw error;
  }
}

export async function updateSubscriberLastNotified(subscriberId: number): Promise<void> {
  try {
    const db = await getDbOrThrow();
    await db.update(coordinationSubscribers)
      .set({ lastNotifiedAt: new Date() })
      .where(eq(coordinationSubscribers.id, subscriberId));
  } catch (error) {
    if (isMissingTableError(error)) return;
    throw error;
  }
}

// Returns all active coordination sheets that have at least one unnotified item
export async function listSheetsWithUnnotifiedItems(): Promise<CoordinationSheet[]> {
  try {
    const db = await getDbOrThrow();
    // Get distinct sheetIds that have unnotified items
    const rows = await db.selectDistinct({ sheetId: coordinationItems.sheetId })
      .from(coordinationItems)
      .where(eq(coordinationItems.isNotified, false));
    if (rows.length === 0) return [];
    const sheetIds = rows.map(r => r.sheetId);
    return db.select().from(coordinationSheets)
      .where(and(
        inArray(coordinationSheets.id, sheetIds),
        eq(coordinationSheets.isActive, true)
      ));
  } catch (error) {
    if (isMissingTableError(error)) return [];
    throw error;
  }
}

// ── Sheet View Tracking (unread badge) ──────────────────────────
export async function markCoordinationSheetViewed(sheetId: number, userId: number): Promise<void> {
  try {
    const db = await getDbOrThrow();
    await db.execute(
      sql`INSERT INTO coordination_sheet_views (sheetId, userId, lastViewedAt)
          VALUES (${sheetId}, ${userId}, NOW())
          ON DUPLICATE KEY UPDATE lastViewedAt = NOW()`
    );
  } catch (error) {
    if (isMissingTableError(error)) return;
    throw error;
  }
}

export async function getCoordinationUnreadCount(sheetId: number, userId: number): Promise<number> {
  try {
    const db = await getDbOrThrow();
    const rows = await db.execute(
      sql`SELECT COUNT(*) as cnt FROM coordination_items ci
          WHERE ci.sheetId = ${sheetId}
            AND ci.createdAt > COALESCE(
              (SELECT lastViewedAt FROM coordination_sheet_views WHERE sheetId = ${sheetId} AND userId = ${userId}),
              '1970-01-01'
            )`
    );
    const row = (rows as any)[0]?.[0];
    return Number(row?.cnt ?? 0);
  } catch (error) {
    if (isMissingTableError(error)) return 0;
    return 0;
  }
}

// ── Project Team Members ─────────────────────────────────────────
export async function listProjectTeamMembers(projectId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select({
    id: projectTeamMembers.id,
    projectId: projectTeamMembers.projectId,
    teamMemberId: projectTeamMembers.teamMemberId,
    role: projectTeamMembers.role,
    createdAt: projectTeamMembers.createdAt,
    teamMemberName: teamMembers.name,
  })
    .from(projectTeamMembers)
    .leftJoin(teamMembers, eq(projectTeamMembers.teamMemberId, teamMembers.id))
    .where(eq(projectTeamMembers.projectId, projectId))
    .orderBy(asc(projectTeamMembers.createdAt));
}

export async function listProjectCoordinationNotificationUserIds(projectId: number, organizationId: number): Promise<number[]> {
  const db = await getDb();
  if (!db) return [];
  const rows = await db.select({ userId: users.id })
    .from(projectTeamMembers)
    .innerJoin(teamMembers, eq(projectTeamMembers.teamMemberId, teamMembers.id))
    .innerJoin(users, eq(teamMembers.userId, users.id))
    .where(and(
      eq(projectTeamMembers.projectId, projectId),
      eq(teamMembers.organizationId, organizationId),
      eq(teamMembers.isActive, true),
      eq(users.organizationId, organizationId),
    ));
  const userIds = rows.map(row => row.userId);
  return userIds.filter((userId, index) => userIds.indexOf(userId) === index);
}

export async function listProjectsForTeamMember(teamMemberId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(projectTeamMembers).where(eq(projectTeamMembers.teamMemberId, teamMemberId)).orderBy(desc(projectTeamMembers.createdAt));
}

export async function addProjectTeamMember(data: { projectId: number; teamMemberId: number; role: "designer" | "pm" | "production" }) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  return db.transaction(async (tx) => {
    const [project] = await tx.select({ id: projects.id }).from(projects)
      .where(eq(projects.id, data.projectId)).limit(1).for("update");
    if (!project) throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
    const existing = await tx.select().from(projectTeamMembers).where(
      and(
        eq(projectTeamMembers.projectId, data.projectId),
        eq(projectTeamMembers.teamMemberId, data.teamMemberId),
        eq(projectTeamMembers.role, data.role),
      )
    ).limit(1);

    if (existing.length > 0 && data.role === "pm") {
      await tx.delete(projectTeamMembers).where(eq(projectTeamMembers.id, existing[0].id));
    }
    const id = existing.length > 0 && data.role !== "pm"
      ? existing[0].id
      : (await tx.insert(projectTeamMembers).values(data))[0].insertId;

    // Adding a PM in the Project Team panel explicitly selects that member as
    // the project's card-level primary PM as well.
    if (data.role === "pm") {
      await tx.update(projects)
        .set({ projectManagerId: data.teamMemberId })
        .where(eq(projects.id, data.projectId));
      await updateKickoffTaskAssignee(tx, data.projectId);
    }

    return { id };
  });
}

export async function removeProjectTeamMember(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  return db.transaction(async (tx) => {
    const [initialAssignment] = await tx.select().from(projectTeamMembers)
      .where(eq(projectTeamMembers.id, id))
      .limit(1);
    if (!initialAssignment) return;
    const [project] = await tx.select({ projectManagerId: projects.projectManagerId })
      .from(projects)
      .where(eq(projects.id, initialAssignment.projectId))
      .limit(1)
      .for("update");
    const [assignment] = await tx.select().from(projectTeamMembers)
      .where(eq(projectTeamMembers.id, id))
      .limit(1)
      .for("update");
    if (!assignment) return;

    await tx.delete(projectTeamMembers).where(eq(projectTeamMembers.id, id));

    if (assignment.role === "pm" && project) {
      const fallback = project.projectManagerId === assignment.teamMemberId ? null : project.projectManagerId;
      const nextPm = await getEffectiveProjectManagerId(tx, assignment.projectId, fallback);
      await tx.update(projects).set({ projectManagerId: nextPm }).where(eq(projects.id, assignment.projectId));
      await updateKickoffTaskAssignee(tx, assignment.projectId);
    }
  });
}

export async function getProjectTeamAvgRate(projectId: number): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  // Get unique team member IDs assigned to this project
  const assignments = await db.select({ teamMemberId: projectTeamMembers.teamMemberId })
    .from(projectTeamMembers)
    .where(eq(projectTeamMembers.projectId, projectId));
  if (assignments.length === 0) return 0;
  const memberIds = Array.from(new Set(assignments.map(a => a.teamMemberId)));
  const members = await db.select({ billingRate: teamMembers.billingRate })
    .from(teamMembers)
    .where(inArray(teamMembers.id, memberIds));
  const rates = members.map(m => m.billingRate).filter(r => r > 0);
  if (rates.length === 0) return 0;
  return Math.round(rates.reduce((sum, r) => sum + r, 0) / rates.length);
}

export async function pinCoordinationItem(itemId: number): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(coordinationItems).set({ pinnedAt: new Date() }).where(eq(coordinationItems.id, itemId));
}

export async function unpinCoordinationItem(itemId: number): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(coordinationItems).set({ pinnedAt: null }).where(eq(coordinationItems.id, itemId));
}
