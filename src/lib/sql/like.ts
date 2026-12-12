/** Escapes LIKE wildcards so a term is matched literally (`\` is the default escape). */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}
