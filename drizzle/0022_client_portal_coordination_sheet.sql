-- Explicit per-project opt-in to show the existing dedicated client coordination view in the portal.
-- Existing projects remain hidden; team and collaborator sheet tokens are not exposed or changed.
ALTER TABLE projects
  ADD COLUMN clientPortalCoordinationVisible boolean NOT NULL DEFAULT false,
  ALGORITHM=INSTANT;
-- Application rollback: revert the release commit and leave this additive column in place.
-- Do not drop the column; retaining it preserves any saved visibility choice for a later re-release.
