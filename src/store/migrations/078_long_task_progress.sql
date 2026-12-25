-- A progress report of a long task that is still waiting. It is a settled child
-- row, so its receipt travels the same queue as any completion; the parent keeps
-- its own single receipt for the final result.
ALTER TABLE long_tasks ADD COLUMN parent_task_id INTEGER REFERENCES long_tasks(id) ON DELETE CASCADE;
CREATE INDEX long_tasks_parent_idx ON long_tasks(parent_task_id) WHERE parent_task_id IS NOT NULL;
