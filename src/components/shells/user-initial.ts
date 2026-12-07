/**
 * The letter shown in the avatar circle: the first letter of the given name, which is the last
 * word of a Vietnamese full name. Words that do not start with a letter, such as the "(Mẫu)"
 * marker on sample data or stray punctuation, are skipped. Undefined when there is no letter.
 */
export function userInitial(name: string | null | undefined): string | undefined {
  const words = name?.trim().split(/\s+/) ?? [];
  for (let i = words.length - 1; i >= 0; i--) {
    const letter = words[i].match(/\p{L}/u)?.[0];
    if (letter && /^\p{L}/u.test(words[i])) return letter.toLocaleUpperCase("vi");
  }
  return undefined;
}
