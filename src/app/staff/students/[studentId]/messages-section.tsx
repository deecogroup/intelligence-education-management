import Link from "next/link";
import { getTranslations } from "next-intl/server";
import type { StudentMessagesPage } from "@/features/message-log/types";
import { MessageCards, MessageTable } from "../../messages/message-list";

// Student profile → Messages (issue #131 AC5): the student's latest messages (every status but
// forwarded) with a link to the log filtered by the student. Present only for the owner and branch
// managers of the student's branch; other roles get no section (and no 403 on the profile). Opening
// a message from here writes `message.viewed` with source `student_profile`.
export async function MessagesSection({ studentId, page, timeZone }: { studentId: string; page: StudentMessagesPage; timeZone: string }) {
  const t = await getTranslations("messageLog");
  const view = { timeZone, showBranch: false, showStudent: false, fromStudent: true };
  return (
    <div className="flex flex-col gap-4" data-testid="student-messages">
      {page.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground" data-testid="student-messages-empty">
          {t("student.empty")}
        </p>
      ) : (
        <>
          <MessageTable rows={page.rows} view={view} />
          <MessageCards rows={page.rows} view={view} />
        </>
      )}
      <Link
        href={`/staff/messages?student=${studentId}&from=2000-01-01`}
        className="inline-flex min-h-touch items-center text-sm text-primary-text underline-offset-4 hover:underline md:min-h-8"
        data-testid="student-messages-all"
      >
        {t("student.viewAll")}
      </Link>
    </div>
  );
}
