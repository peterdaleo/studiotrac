-- PMs can mark projects for admin review without deleting project data.
ALTER TABLE projects
  ADD COLUMN deletionRequestedAt timestamp NULL,
  ADD COLUMN deletionRequestedById int NULL,
  ALGORITHM=INSTANT;

-- Apply this additive migration before starting the version that uses these fields.
