// Input checks for the merge actions (#171). The role is checked before these run.
import { z } from "zod";
import { GUARDIAN_MERGE_FIELDS, STUDENT_MERGE_FIELDS } from "@/lib/audit/actions";

const id = z.uuid().transform((v) => v.toLowerCase());
const choice = z.enum(["kept", "merged"]);
const version = z.number().int().min(1).max(2_147_483_647);

const pair = { keptId: id, mergedId: id };
const differ = (v: { keptId: string; mergedId: string }) => v.keptId !== v.mergedId;

const studentChoices = z.partialRecord(z.enum(STUDENT_MERGE_FIELDS), choice);
const guardianChoices = z.partialRecord(z.enum(GUARDIAN_MERGE_FIELDS), choice);

export const previewSchema = z.strictObject(pair).refine(differ);
export const mergeStudentsSchema = z.strictObject({ ...pair, keptVersion: version, mergedVersion: version, choices: studentChoices }).refine(differ);
export const mergeGuardiansSchema = z.strictObject({ ...pair, keptVersion: version, mergedVersion: version, choices: guardianChoices }).refine(differ);
export const candidatesSchema = z.strictObject({ id, q: z.string().trim().max(100).default("") });
export const listMergesSchema = z.strictObject({ kind: z.enum(["student", "guardian"]), id });
