// Liveness check for containers and load balancers. Returns no personal data.
export function GET() {
  return Response.json({ status: "ok" });
}
