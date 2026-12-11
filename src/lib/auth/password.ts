import { hash, parseOptions, verify, type Algorithm, type Options } from "@node-rs/argon2";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "./config";

// Passwords (0004 §3): argon2id, 19 MiB, 2 passes, parallelism 1. Never logged.

/** `Algorithm.Argon2id`; the enum is `const` in the typings, which isolatedModules cannot read. */
const ARGON2ID = 2 as Algorithm;

export const ARGON2_PARAMS = {
  algorithm: ARGON2ID,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const satisfies Options;

export function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2_PARAMS);
}

/** Whether a new password meets the length rules. Sign-in does not apply these. */
export function isAcceptablePassword(password: string): boolean {
  const length = [...password].length;
  return length >= PASSWORD_MIN_LENGTH && length <= PASSWORD_MAX_LENGTH;
}

/**
 * True when a stored hash was made with other settings than ARGON2_PARAMS (or is not argon2id),
 * so it should be replaced after the next successful sign-in.
 */
export function needsRehash(stored: string): boolean {
  try {
    const o = parseOptions(stored);
    return (
      o.algorithm !== ARGON2_PARAMS.algorithm ||
      o.memoryCost !== ARGON2_PARAMS.memoryCost ||
      o.timeCost !== ARGON2_PARAMS.timeCost ||
      o.parallelism !== ARGON2_PARAMS.parallelism
    );
  } catch {
    return true;
  }
}

let dummyHash: Promise<string> | undefined;

/**
 * A hash of a random throwaway password, made once per process with the current settings.
 * Unknown accounts are verified against it so that the answer takes as long as for a real
 * account and timing does not reveal which emails exist.
 */
function getDummyHash(): Promise<string> {
  dummyHash ??= hash(crypto.randomUUID(), ARGON2_PARAMS);
  return dummyHash;
}

/**
 * Checks `password` against `stored`. With `stored` null (unknown account or no password set)
 * the dummy hash is verified instead and the result is always false.
 */
export async function verifyPassword(
  stored: string | null,
  password: string,
): Promise<{ ok: boolean; needsRehash: boolean }> {
  if (stored === null) {
    await verify(await getDummyHash(), password).catch(() => false);
    return { ok: false, needsRehash: false };
  }
  let ok: boolean;
  try {
    ok = await verify(stored, password);
  } catch {
    // A malformed stored hash: treat as a wrong password, never throw details to the caller.
    ok = false;
  }
  return { ok, needsRehash: ok && needsRehash(stored) };
}
