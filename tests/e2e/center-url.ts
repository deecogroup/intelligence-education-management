// Seeded fake centers (`pnpm db:seed`, scripts/db/seed-data.mts).
// Branch ids are fixed in the seed: the branch manager works in branch 1, sales in branch 2.
export const CENTER_A = {
  label: "mau-a",
  name: "Trung tâm Mẫu A",
  primaryRgb: "rgb(29, 78, 216)",
  branch1: "00000000-0000-4000-8000-00000000a011",
  branch2: "00000000-0000-4000-8000-00000000a012",
} as const;
export const CENTER_B = { label: "mau-b", name: "Trung tâm Mẫu B", primaryRgb: "rgb(4, 120, 87)" } as const;

/** `<label>.<host of baseURL><path>`, e.g. http://mau-a.localhost:3000/login */
export function centerUrl(baseURL: string | undefined, label: string, path = "/"): string {
  const url = new URL(path, baseURL);
  url.hostname = `${label}.${url.hostname}`;
  return url.toString();
}
