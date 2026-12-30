/** One answer for a link that is unknown, used or expired (ADR 0027 §3). */
export function SetupExpired({ title, body }: { title: string; body: string }) {
  return (
    <>
      <h1 className="text-2xl font-semibold">{title}</h1>
      <p>{body}</p>
    </>
  );
}
