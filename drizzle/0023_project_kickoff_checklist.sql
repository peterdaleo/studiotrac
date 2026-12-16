-- Store kickoff readiness alongside the existing project; old projects remain unclassified and untouched.
ALTER TABLE projects
  ADD COLUMN projectType enum('new_building', 'addition', 'retrofit_ti') NULL,
  ADD COLUMN kickoffChecklist json NULL,
  ALGORITHM=INSTANT;
-- Rollback: revert the application release and retain these nullable columns so saved checklist data is preserved.
