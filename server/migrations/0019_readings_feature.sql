-- 0019_readings_feature — the plan feature for the variant readings (qirāʾāt): the corpus routes
-- /readings, /readings/summary and /verses/:key/readings (server/src/plan-features.ts). A
-- read-assist tool, so free to any signed-in account like the others (0013); a maintainer changes
-- that in Admin → Access. Without a rule a feature reads as pro (resource-access.ts fails closed).

INSERT INTO resource_access (kind, "key", min_plan)
  VALUES ('feature', 'readings', 'free')
  ON CONFLICT (kind, "key") DO NOTHING;
