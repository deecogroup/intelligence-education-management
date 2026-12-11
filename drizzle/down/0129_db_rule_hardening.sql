-- Rollback of 0129_db_rule_hardening (#196). Applied by `pnpm db:rollback` as the owner role.
-- Drops the enrolment_roster_closed constraint trigger and its function (enrolments may again be
-- finished or cancelled by hand with an open roster place; app_enrolment_end still closes them),
-- the three anonymous-actor SELECT policies on teacher, course and tenant_setting and
-- app_setting_portal_readable (the anonymous context reads every row of the three tables again,
-- as after 0118). Nothing to clear: 0129 adds no audit action and stores no data. user_branch is
-- not touched by 0129 (0118 / 0127 own its rules). Safe with any app version: the #196 app code
-- only lists the portal-readable keys.
DROP TRIGGER enrolment_roster_closed ON enrolment;
DROP FUNCTION enrolment_roster_closed_guard();
DROP POLICY tenant_setting_anonymous_read ON tenant_setting;
DROP POLICY course_not_anonymous ON course;
DROP POLICY teacher_not_anonymous ON teacher;
DROP FUNCTION app_setting_portal_readable(text);
