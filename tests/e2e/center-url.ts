// Seeded fake centers (`pnpm db:seed`, scripts/db/seed-data.mts).
export const CENTER_A = { label: "mau-a", name: "Trung tâm Mẫu A", primaryRgb: "rgb(29, 78, 216)" } as const;
export const CENTER_B = { label: "mau-b", name: "Trung tâm Mẫu B", primaryRgb: "rgb(4, 120, 87)" } as const;

/** `<label>.<host of baseURL><path>`, e.g. http://mau-a.localhost:3000/login */
export function centerUrl(baseURL: string | undefined, label: string, path = "/"): string {
  const url = new URL(path, baseURL);
  url.hostname = `${label}.${url.hostname}`;
  return url.toString();
}
