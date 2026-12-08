"use client";

import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { SyllabusLessonView, SyllabusView } from "@/features/syllabus/service";
import type { AppError } from "@/lib/errors";
import { saveSyllabusAction } from "../../actions";

type Draft = Omit<SyllabusLessonView, "id" | "sequenceNo" | "vocabulary" | "grammar" | "skills" | "plannedExercises"> & {
  /** Stored id; absent for a lesson added in this edit. */
  id?: string;
  /** Stable React key. */
  key: string;
  vocabulary: string;
  grammar: string;
  skills: string;
  plannedExercises: { title: string; instructions: string }[];
};

const textarea =
  "w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none aria-invalid:border-destructive md:text-sm";

let nextKey = 0;
const newKey = () => `new-${++nextKey}`;

function toDraft(l: SyllabusLessonView): Draft {
  return {
    ...l,
    key: l.id,
    vocabulary: l.vocabulary ?? "",
    grammar: l.grammar ?? "",
    skills: l.skills ?? "",
    plannedExercises: l.plannedExercises.map((e) => ({ title: e.title, instructions: e.instructions ?? "" })),
  };
}

// Issue #90: the whole syllabus in one form. Lessons are reordered with the arrow buttons
// (keyboard and touch friendly) and saved together; a taught lesson cannot be removed (AC3).
export function SyllabusEditor({ view }: { view: SyllabusView }) {
  const t = useTranslations("courses.syllabus");
  const te = useTranslations("errors");
  const router = useRouter();
  const ids = useId();
  const [pending, startTransition] = useTransition();
  const [lessons, setLessons] = useState<Draft[]>(() => view.lessons.map(toDraft));
  const [error, setError] = useState<AppError | null>(null);
  const [saved, setSaved] = useState(false);
  const readOnly = !view.canEdit;
  // After a save the page re-renders with the stored syllabus (new ids, version): take it over.
  const [loadedVersion, setLoadedVersion] = useState(view.version);
  if (loadedVersion !== view.version) {
    setLoadedVersion(view.version);
    setLessons(view.lessons.map(toDraft));
  }

  const fieldError = (path: string) => error?.fields?.[path];
  const errorText = (path: string) =>
    fieldError(path) ? (
      <p className="text-sm text-destructive" id={`${ids}-${path}-error`}>
        {te(fieldError(path)! as never)}
      </p>
    ) : null;
  const aria = (path: string) => (fieldError(path) ? { "aria-invalid": true, "aria-describedby": `${ids}-${path}-error` } : {});

  const update = (i: number, patch: Partial<Draft>) => {
    setSaved(false);
    setLessons((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  };
  const move = (i: number, by: -1 | 1) => {
    setSaved(false);
    setLessons((ls) => {
      const next = [...ls];
      [next[i], next[i + by]] = [next[i + by], next[i]];
      return next;
    });
  };

  const mismatch = view.sessionCount !== null && lessons.length > 0 && lessons.length !== view.sessionCount;

  const save = () => {
    setSaved(false);
    startTransition(async () => {
      const r = await saveSyllabusAction({
        courseId: view.courseId,
        version: view.version,
        lessons: lessons.map((l) => ({
          ...(l.id ? { id: l.id } : {}),
          title: l.title,
          vocabulary: l.vocabulary,
          grammar: l.grammar,
          skills: l.skills,
          materials: l.materials,
          plannedExercises: l.plannedExercises,
        })),
      });
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setError(null);
      setSaved(true);
      router.refresh();
    });
  };

  const field = (path: string, label: string, input: ReactNode, hint?: string) => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`${ids}-${path}`}>{label}</Label>
      {input}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      {errorText(path)}
    </div>
  );

  return (
    <div className="flex flex-col gap-4" data-testid="syllabus-editor">
      <p className="text-sm text-muted-foreground" data-testid="syllabus-count">
        {t("count", { count: lessons.length })}
      </p>
      {mismatch && (
        <p role="status" className="rounded-md border border-warning bg-warning/10 px-3 py-2 text-sm" data-testid="syllabus-mismatch">
          {t("mismatch", { sessions: view.sessionCount!, lessons: lessons.length })}
        </p>
      )}
      {lessons.length === 0 && <p className="text-sm text-muted-foreground">{t("empty")}</p>}

      <ol className="flex flex-col gap-4">
        {lessons.map((l, i) => {
          const p = `lessons.${i}`;
          return (
            <li key={l.key}>
              <Card data-testid="syllabus-lesson">
                <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
                  <CardTitle>
                    <h2 className="flex items-center gap-2 text-base font-semibold">
                      {t("lesson", { number: i + 1 })}
                      {l.taught && <Badge variant="secondary">{t("taught")}</Badge>}
                    </h2>
                  </CardTitle>
                  {!readOnly && (
                    <div className="flex gap-1">
                      <Button type="button" variant="ghost" size="icon" aria-label={t("moveUp")} disabled={i === 0 || pending} onClick={() => move(i, -1)}>
                        <ArrowUpIcon aria-hidden />
                      </Button>
                      <Button type="button" variant="ghost" size="icon" aria-label={t("moveDown")} disabled={i === lessons.length - 1 || pending} onClick={() => move(i, 1)}>
                        <ArrowDownIcon aria-hidden />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={t("removeLesson")}
                        title={l.taught ? t("taughtHint") : undefined}
                        disabled={l.taught || pending}
                        onClick={() => {
                          setSaved(false);
                          setLessons((ls) => ls.filter((_, j) => j !== i));
                        }}
                      >
                        <Trash2Icon aria-hidden />
                      </Button>
                    </div>
                  )}
                </CardHeader>
                <CardContent className="flex flex-col gap-4">
                  {l.taught && !readOnly && <p className="text-xs text-muted-foreground">{t("taughtHint")}</p>}
                  {readOnly ? (
                    <ReadOnlyLesson lesson={l} />
                  ) : (
                    <>
                      {field(
                        `${p}.title`,
                        t("lessonTitle"),
                        <Input id={`${ids}-${p}.title`} value={l.title} maxLength={200} required onChange={(e) => update(i, { title: e.target.value })} {...aria(`${p}.title`)} />,
                      )}
                      <div className="grid gap-4 md:grid-cols-3">
                        {(["vocabulary", "grammar", "skills"] as const).map((k) => (
                          <div key={k}>
                            {field(
                              `${p}.${k}`,
                              t(k),
                              <textarea
                                id={`${ids}-${p}.${k}`}
                                className={textarea}
                                rows={3}
                                maxLength={2000}
                                value={l[k]}
                                onChange={(e) => update(i, { [k]: e.target.value })}
                                {...aria(`${p}.${k}`)}
                              />,
                              t("lineHint"),
                            )}
                          </div>
                        ))}
                      </div>
                      <fieldset className="flex flex-col gap-2">
                        <legend className="text-sm font-medium">{t("materials")}</legend>
                        {l.materials.map((m, k) => (
                          <div key={k} className="grid gap-2 sm:grid-cols-[1fr_2fr_auto] sm:items-end">
                            {field(
                              `${p}.materials.${k}.label`,
                              t("materialLabel"),
                              <Input
                                id={`${ids}-${p}.materials.${k}.label`}
                                value={m.label}
                                maxLength={120}
                                onChange={(e) => update(i, { materials: l.materials.map((x, j) => (j === k ? { ...x, label: e.target.value } : x)) })}
                              />,
                            )}
                            {field(
                              `${p}.materials.${k}.url`,
                              t("materialUrl"),
                              <Input
                                id={`${ids}-${p}.materials.${k}.url`}
                                type="url"
                                inputMode="url"
                                value={m.url}
                                maxLength={500}
                                onChange={(e) => update(i, { materials: l.materials.map((x, j) => (j === k ? { ...x, url: e.target.value } : x)) })}
                                {...aria(`${p}.materials.${k}.url`)}
                              />,
                            )}
                            <Button type="button" variant="ghost" onClick={() => update(i, { materials: l.materials.filter((_, j) => j !== k) })}>
                              {t("remove")}
                            </Button>
                          </div>
                        ))}
                        <div>
                          <Button type="button" variant="outline" size="sm" onClick={() => update(i, { materials: [...l.materials, { label: "", url: "" }] })}>
                            <PlusIcon aria-hidden />
                            {t("addMaterial")}
                          </Button>
                        </div>
                      </fieldset>
                      <fieldset className="flex flex-col gap-2">
                        <legend className="text-sm font-medium">{t("homework")}</legend>
                        {l.plannedExercises.map((x, k) => (
                          <div key={k} className="grid gap-2 sm:grid-cols-[1fr_2fr_auto] sm:items-end">
                            {field(
                              `${p}.plannedExercises.${k}.title`,
                              t("homeworkTitle"),
                              <Input
                                id={`${ids}-${p}.plannedExercises.${k}.title`}
                                value={x.title}
                                maxLength={200}
                                onChange={(e) => update(i, { plannedExercises: l.plannedExercises.map((y, j) => (j === k ? { ...y, title: e.target.value } : y)) })}
                                {...aria(`${p}.plannedExercises.${k}.title`)}
                              />,
                            )}
                            {field(
                              `${p}.plannedExercises.${k}.instructions`,
                              t("homeworkInstructions"),
                              <Input
                                id={`${ids}-${p}.plannedExercises.${k}.instructions`}
                                value={x.instructions}
                                maxLength={500}
                                onChange={(e) => update(i, { plannedExercises: l.plannedExercises.map((y, j) => (j === k ? { ...y, instructions: e.target.value } : y)) })}
                              />,
                            )}
                            <Button type="button" variant="ghost" onClick={() => update(i, { plannedExercises: l.plannedExercises.filter((_, j) => j !== k) })}>
                              {t("remove")}
                            </Button>
                          </div>
                        ))}
                        <div>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => update(i, { plannedExercises: [...l.plannedExercises, { title: "", instructions: "" }] })}
                          >
                            <PlusIcon aria-hidden />
                            {t("addHomework")}
                          </Button>
                        </div>
                      </fieldset>
                    </>
                  )}
                </CardContent>
              </Card>
            </li>
          );
        })}
      </ol>

      {!readOnly && (
        <div className="flex flex-col gap-3">
          <div>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setSaved(false);
                setLessons((ls) => [...ls, { key: newKey(), title: "", vocabulary: "", grammar: "", skills: "", materials: [], plannedExercises: [], taught: false }]);
              }}
            >
              <PlusIcon aria-hidden />
              {t("addLesson")}
            </Button>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {te((error.fields?.form ?? error.fields?.lessons ?? (error.fields ? "validation.invalid" : error.code)) as never)}
            </p>
          )}
          {saved && (
            <p role="status" className="text-sm" data-testid="syllabus-saved">
              {t("saved")}
            </p>
          )}
          <div className="sticky bottom-0 -mx-1 bg-background/95 px-1 py-3">
            <Button type="button" onClick={save} disabled={pending} aria-busy={pending || undefined}>
              {pending ? t("saving") : t("save")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function ReadOnlyLesson({ lesson: l }: { lesson: Draft }) {
  const t = useTranslations("courses.syllabus");
  const block = (label: string, text: string) =>
    text ? (
      <div>
        <p className="text-sm font-medium">{label}</p>
        <p className="text-sm whitespace-pre-line">{text}</p>
      </div>
    ) : null;
  return (
    <div className="flex flex-col gap-3">
      <p className="font-medium">{l.title}</p>
      <div className="grid gap-3 md:grid-cols-3">
        {block(t("vocabulary"), l.vocabulary)}
        {block(t("grammar"), l.grammar)}
        {block(t("skills"), l.skills)}
      </div>
      {l.materials.length > 0 && (
        <div>
          <p className="text-sm font-medium">{t("materials")}</p>
          <ul className="text-sm">
            {l.materials.map((m, k) => (
              <li key={k}>
                <a href={m.url} target="_blank" rel="noopener noreferrer nofollow" className="text-primary underline-offset-4 hover:underline">
                  {m.label || m.url}
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
      {l.plannedExercises.length > 0 && (
        <div>
          <p className="text-sm font-medium">{t("homework")}</p>
          <ul className="text-sm">
            {l.plannedExercises.map((x, k) => (
              <li key={k}>
                {x.title}
                {x.instructions ? ` · ${x.instructions}` : ""}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
