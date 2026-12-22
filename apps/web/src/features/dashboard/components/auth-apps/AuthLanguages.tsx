"use client";

import { useState } from "react";
import { DASH_FIELD } from "@/components/dashboard/menu";
import { LiveEarth, LivePlus, LiveTrash } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  SettingsCard,
  SettingsCardBody,
  SettingsCardFooter,
} from "@/features/dashboard/components/settings/SettingsCard";
import type {
  AuthAppDetail,
  AuthWording,
} from "@/features/dashboard/types/auth-app.types";
import { useAuthResource, useAuthSettings } from "./auth-api";

interface Row {
  key: number;
  english: string;
  said: string;
}

function languageName(code: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
}

const rowsOf = (words: Record<string, string> | undefined): Row[] =>
  Object.entries(words ?? {}).map(([english, said], key) => ({
    english,
    key,
    said,
  }));

/** The languages sign-in speaks, and the app's own words over ours. */
export function AuthLanguages({ app }: { app: AuthAppDetail }) {
  const { data, error } = useAuthResource<{ words: AuthWording }>(
    `/${app.id}/words`,
    "The languages didn't load",
  );
  const { busy, save } = useAuthSettings(app.id);
  const [stored, setStored] = useState<AuthWording>(app.settings.wording ?? {});
  const [language, setLanguage] = useState("en");
  const [code, setCode] = useState("");
  const [rows, setRows] = useState<Row[]>(() => rowsOf(stored.en));
  const [changed, setChanged] = useState(false);
  const ours = Object.keys(data?.words ?? {}).sort();
  const languages = [
    ...new Set(["en", ...ours, ...Object.keys(stored).sort(), language]),
  ];
  const phrases = Object.keys(Object.values(data?.words ?? {})[0] ?? {}).sort();
  const codeOk = /^[a-z]{2,3}$/.test(code.trim().toLowerCase());

  function pick(next: string, words = stored) {
    setLanguage(next);
    setRows(rowsOf(words[next]));
    setChanged(false);
  }

  function edit(next: Row[]) {
    setRows(next);
    setChanged(true);
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!changed || busy) return;
    const words = Object.fromEntries(
      rows
        .filter((row) => row.english.trim() && row.said.trim())
        .map((row) => [row.english.trim(), row.said.trim()]),
    );
    const saved = await save(
      { wording: { ...stored, [language]: words } },
      `${languageName(language)} saved`,
    );
    if (!saved) return;
    setStored(saved.wording ?? {});
    pick(language, saved.wording ?? {});
  }

  return (
    <SettingsCard id="languages">
      <form onSubmit={submit}>
        <SettingsCardBody
          description="Pages, forms and emails follow each visitor's browser, or the language prop on <MultivrsProvider>. Change any phrase here, or add a language of your own."
          icon={LiveEarth}
          title="Languages and wording"
        >
          <div className="grid min-w-0 gap-5">
            {error ? (
              <p className="text-[13px] text-rose-700 dark:text-rose-300">
                {error}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              {languages.map((one) => (
                <Button
                  aria-pressed={one === language}
                  disabled={busy || (changed && one !== language)}
                  key={one}
                  onClick={() => pick(one)}
                  size="xs"
                  title={
                    changed && one !== language
                      ? "Save or undo your changes first"
                      : undefined
                  }
                  type="button"
                  variant={one === language ? "raised" : "quiet"}
                >
                  {languageName(one)}
                </Button>
              ))}
              <Input
                aria-label="Code of another language"
                className={`${DASH_FIELD} h-7 w-32`}
                disabled={changed}
                maxLength={3}
                onChange={(event) => setCode(event.target.value)}
                placeholder="Code, e.g. it"
                value={code}
              />
              <Button
                disabled={!codeOk || changed}
                onClick={() => {
                  pick(code.trim().toLowerCase());
                  setCode("");
                }}
                size="xs"
                type="button"
                variant="raised"
              >
                Add
              </Button>
            </div>
            <datalist id="auth-phrases">
              {phrases.map((phrase) => (
                <option key={phrase} value={phrase} />
              ))}
            </datalist>
            {rows.length ? (
              <ul className="grid gap-2">
                {rows.map((row) => (
                  <li
                    className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
                    key={row.key}
                  >
                    <Input
                      aria-label="In our English"
                      autoComplete="off"
                      className={`${DASH_FIELD} max-sm:col-span-2`}
                      list="auth-phrases"
                      maxLength={500}
                      onChange={(event) =>
                        edit(
                          rows.map((other) =>
                            other === row
                              ? { ...row, english: event.target.value }
                              : other,
                          ),
                        )
                      }
                      placeholder="Our words, exactly"
                      value={row.english}
                    />
                    <Input
                      aria-label={`In ${languageName(language)}`}
                      autoComplete="off"
                      className={DASH_FIELD}
                      lang={language}
                      maxLength={1000}
                      onChange={(event) =>
                        edit(
                          rows.map((other) =>
                            other === row
                              ? { ...row, said: event.target.value }
                              : other,
                          ),
                        )
                      }
                      placeholder={
                        data?.words[language]?.[row.english] ??
                        (row.english || "Your words")
                      }
                      value={row.said}
                    />
                    <Button
                      aria-label={`Remove ${row.english || "phrase"}`}
                      data-icon-trigger
                      onClick={() =>
                        edit(rows.filter((other) => other !== row))
                      }
                      size="icon-sm"
                      type="button"
                      variant="quiet"
                    >
                      <LiveTrash className="size-3.5" />
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[13px] text-muted-foreground">
                {language === "en"
                  ? "Everything is in our words."
                  : ours.includes(language)
                    ? "Everything is in our translation."
                    : "Nothing translated yet. What you leave out shows in English."}
              </p>
            )}
            <Button
              className="justify-self-start"
              data-icon-trigger
              onClick={() =>
                edit([
                  ...rows,
                  {
                    english: "",
                    key: Math.max(-1, ...rows.map((row) => row.key)) + 1,
                    said: "",
                  },
                ])
              }
              size="xs"
              type="button"
              variant="raised"
            >
              <LivePlus strokeWidth={2} />
              Change a phrase
            </Button>
          </div>
        </SettingsCardBody>
        <SettingsCardFooter
          action={
            <div className="flex gap-2">
              {changed ? (
                <Button
                  disabled={busy}
                  onClick={() => pick(language)}
                  size="sm"
                  type="button"
                  variant="quiet"
                >
                  Undo
                </Button>
              ) : null}
              <Button
                disabled={!changed || busy}
                size="sm"
                type="submit"
                variant="hero"
              >
                {busy ? "Saving…" : "Save"}
              </Button>
            </div>
          }
          helperText="Keep names in braces, such as {app}, as they are."
        />
      </form>
    </SettingsCard>
  );
}
