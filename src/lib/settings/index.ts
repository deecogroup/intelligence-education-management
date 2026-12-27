// Tenant settings (issue #78, ADR 0013). Server code imports from here; client components import
// the pure registry from "@/lib/settings/registry".
import "server-only";
export * from "./registry";
export {
  getTenantSetting,
  getTenantSettings,
  readStoredSettings,
  SettingNotReadableError,
  type StoredSetting,
} from "./read";
export {
  CENTER_RULES_MAX_CHANGES,
  listCenterRules,
  listOwnerAlertSettings,
  listWeeklySummarySettings,
  saveCenterRules,
  saveCenterRulesSchema,
  type CenterRule,
  type CenterRulesSaved,
  type CenterRulesView,
  type SaveCenterRulesInput,
  type SettingsDeps,
} from "./service";
export {
  lockMessageSettings,
  readTuitionRemindersEnabled,
  setTuitionReminders,
  TUITION_REMINDER_TYPES,
} from "./tuition-reminders";
