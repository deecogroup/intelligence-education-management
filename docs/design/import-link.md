# Where staff find "Nhập từ Excel" (#646)

Status: approved by the owner (2026-12-30) and built in the real app (#646): one nav entry placed by role (`src/features/import/link.ts`, `nav-config.ts`), a button on the Học viên, Lớp học, Phòng học and Giáo viên lists, and `?kind=` on the wizard. Real screens: `docs/design/previews/646-link/`. The demo pages (`/design/646/`) stay.

Difference from the demo: the demo menus are shortened. In the real app HR (and teachers) still see "Học viên", which opens a "no access" page, because that menu item has no permission gate. This was so before #646 and does not change where the import entry sits.

Before #646 nothing in the app linked to the import wizard (`/staff/students/import`). The approved proposal:

1. **One menu entry, "Nhập từ Excel"** (glossary term `import`; the page title stays "Nhập dữ liệu từ file"), shown to a role only when it may import at least one kind. It sits next to the list the file is about:
   - owner and branch manager: directly under "Học viên" (all kinds);
   - sales: directly under "Học viên" too (students, enrolments, payment history, classes; not teachers, rooms or the syllabus);
   - HR: directly under "Giáo viên" (HR may not open the student list; teacher files only);
   - accountant: next to "Học phí" (payment history only).
2. **A button "Nhập từ Excel" in the header of the list** it belongs to (Giáo viên, Lớp học, and the same for Học viên, Phòng học), opening the wizard with that kind already chosen. This is how HR finds it from the teacher list.
3. The wizard itself already offers only the kinds the role may import, so the menu entry does not lead to a forbidden page.

Why: one entry is enough because the wizard has a kind picker, so the menu does not grow by one line per kind. Placing it beside the related list matches how people think ("I have a teacher file, I go to teachers") and avoids a long "Cài đặt" or "Khác" drawer that HR, sales and the accountant cannot reach. A button on the list covers the people who never look in the menu, and pre-selecting the kind removes a tap. Teachers and portal users see nothing. On a phone the menu is the existing opened menu, no new bottom-navigation item.

Build notes for the slice owner: the menu item needs a combined "may import any kind" check (import, tuition write or teachers write; the tuition part also needs a role in `payments.record_roles`, or an accountant left out of that setting gets an empty wizard), because `requires` takes one permission. The entry sits under a different item per role, so its position depends on the role too, and it must not inherit the `students` section permission, which HR lacks. It stays hidden while FEATURE_IMPORT_WIZARD is off. Also: the list buttons need the same check for their own kind and a `?kind=` preselect on the wizard (the page still re-checks on the server). Text goes to `messages/vi.json`.

Demo pages (`scripts/design/demo-import-link.mts`): `menu-owner`, `menu-hr`, `menu-sales`, `menu-accountant` (menu shown open at 375 px, sidebar at 1280 px, with the kinds each role gets), `teachers-hr` and `classes-sales` (the list button).
