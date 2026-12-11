import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getClientCoordinationPath } from "../shared/clientPortalCoordination";
import { REQUIRED_DATABASE_SCHEMA } from "./databaseSchema";

const dbSource = readFileSync(new URL("./db.ts", import.meta.url), "utf8");
const routerSource = readFileSync(new URL("./routers.ts", import.meta.url), "utf8");
const projectViewSource = readFileSync(new URL("../client/src/pages/ProjectDetail.tsx", import.meta.url), "utf8");
const portalSource = readFileSync(new URL("../client/src/pages/ClientPortal.tsx", import.meta.url), "utf8");
const schemaSource = readFileSync(new URL("../drizzle/schema.ts", import.meta.url), "utf8");

describe("client portal coordination visibility", () => {
  it("returns no route when there is no active sheet or client-only token", () => {
    expect(getClientCoordinationPath(null)).toBeNull();
    expect(getClientCoordinationPath(undefined)).toBeNull();
    expect(getClientCoordinationPath({ isActive: false, clientToken: "client-capability" })).toBeNull();
    expect(getClientCoordinationPath({ isActive: true, clientToken: null })).toBeNull();
  });

  it("uses only the dedicated client token route for an active sheet", () => {
    expect(getClientCoordinationPath({ isActive: true, clientToken: "client token" }))
      .toBe("/coordination/client/client%20token");
  });

  it("returns coordination paths for active sheets in both public portal response shapes", () => {
    expect(dbSource.match(/const coordinationSheet = await getCoordinationSheetByProject\(project(?:\[0\])?\.id\)/g))
      .toHaveLength(1);
    expect(dbSource).toContain("const coordinationSheet = await getCoordinationSheetByProject(projectId)");
    expect(dbSource.match(/clientCoordinationPath: getClientCoordinationPath\(coordinationSheet\)/g))
      .toHaveLength(2);
    expect(dbSource).toContain("return sheet.clientToken ? sheet : await ensureCoordinationClientToken(sheet.id)");
    expect(dbSource).toContain("ensureCoordinationClientToken(sheetId: number)");
  });

  it("keeps the client-token response free of team/collaborator tokens and shared-folder links", () => {
    expect(routerSource).toContain("sharedFolderUrl: _sharedFolderUrl");
    expect(routerSource).toContain("clientToken: _clientToken");
    expect(routerSource).toContain("collaboratorToken: _collaboratorToken");
    expect(routerSource).toContain("const clientItems = allItems.filter(i => i.visibility === \"client\")");
  });

  it("keeps project-level client-visible notes and files filtered by their existing visibility flags", () => {
    expect(dbSource.match(/eq\(projectNotes\.isClientVisible, true\)/g)).toHaveLength(2);
    expect(dbSource.match(/eq\(projectFiles\.isClientVisible, true\)/g)).toHaveLength(2);
    expect(projectViewSource).toContain("Client visible");
    expect(projectViewSource).toContain("Internal only");
  });

  it("retires the separate portal switch without requiring a database column", () => {
    expect(REQUIRED_DATABASE_SCHEMA.projects).not.toContain("clientPortalCoordinationVisible");
    expect(schemaSource).not.toContain("clientPortalCoordinationVisible");
    expect(projectViewSource).not.toContain("clientPortalCoordinationVisible");
    expect(routerSource).not.toContain("clientPortalCoordinationVisible");
    expect(projectViewSource).toContain("An active coordination sheet is displayed automatically in the Client Portal.");
    expect(projectViewSource).toContain("Only items marked Visible to Client appear.");
  });

  it("renders only the client route in the portal, with a responsive embed and separate full-sheet link", () => {
    expect(portalSource).toContain("{project.clientCoordinationPath && (");
    expect(portalSource).toContain("src={project.clientCoordinationPath}");
    expect(portalSource).toContain('title={`${project.name} client coordination sheet`}');
    expect(portalSource).toContain("Open full sheet");
    expect(portalSource).toContain('style={{ height: "min(65vh, 560px)", minHeight: 320 }}');
  });
});
