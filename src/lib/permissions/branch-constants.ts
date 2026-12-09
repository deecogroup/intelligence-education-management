// Dependency-free on purpose: client components (the branch switcher) import this without
// pulling zod or the permission map into the browser bundle.
/** The branch selection meaning "every branch the user may see". */
export const ALL_BRANCHES = "all";
