# 3. Classes, schedules and rooms (priority 3)

**Purpose:** plan classes, rooms and sessions without clashes and keep everyone informed of changes.
**Users:** branch managers and sales plan and change schedules; teachers see their sessions; parents see the timetable in the portal.

## Rules

- **Scheduling:** each class has a fixed weekly pattern (e.g. Mon and Wed 18:00–19:30). Staff can add, move or cancel one-off sessions. Sessions are generated until the course ends, each linked to the next syllabus lesson.
- **Holidays:** a holiday calendar per center (public holidays, closures). Sessions on closed days are pushed to the end, so no paid session is lost and the end date moves.
- **Trial lessons:** a lead joins a real session tagged "trial"; counts toward capacity; moves the lead to the trial stage.
- **Capacity:** class maximum and room capacity; a session cannot exceed the smaller. Regular, make-up and trial students all count. A manager can override the class maximum but not the room's capacity (assumption).
- **Rooms:** per branch, with capacity (equipment optional). Bookable for classes, separate make-up sessions, placement tests and trials, meetings and events. No double bookings.
- **Opening new classes:** waiting list per planned class with a minimum to open; staff alerted when reached, then confirm start date, teacher and room.
- **Schedule change alerts:** moved, cancelled, holiday push-back, room change or substitute → Zalo message to parents and update in the portal. Changes one person makes within 10 minutes are combined into one message per student; none for sessions more than 60 days ahead (defaults rows 60, 269-274; #139).
- **Next level:** near course end the system proposes a next-level class for the group, tied to the renewal reminder; staff confirm who moves up; each gets a new enrolment.

## Clash checks

- Teacher: not in two sessions at once across all branches, must be available (module 4), travel buffer between branches.
- Room: no double booking.
- Student: not in two sessions at once (make-up and trial).
- Capacity: smaller of class maximum and room capacity.
- Holidays: no sessions on closed days.

## Data

Class (course, teacher, room, weekly pattern, start/end, maximum, minimum to open), waiting list, sessions (date, time, room, teacher, substitute, syllabus lesson, status: scheduled, moved, cancelled, taught), rooms, room bookings (purpose), holiday calendar, roster per session with tags (regular, make-up, trial), schedule change log.

## Key screens

Weekly calendar by room, class or teacher; room calendar; class detail with roster, syllabus progress and waiting list; create-class flow with clash warnings; session editor; holiday calendar; next-level proposal; phone view of today's classes.

## Automation

Session generation from pattern and syllabus; holiday push-back; clash detection; free capacity per session; waiting-list alert; schedule change alerts; next-level proposal.

## Open questions

Rooms per branch and capacity; holidays to preload (e.g. Tết); typical class maximum and minimum; how next-level classes are formed today.
