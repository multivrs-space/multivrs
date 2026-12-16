"use client";

import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from "@codemirror/autocomplete";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import { PostgreSQL, sql } from "@codemirror/lang-sql";
import {
  bracketMatching,
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language";
import { Compartment, EditorState } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  placeholder,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import type { DatabaseSchemaOutline } from "@/features/dashboard/types/database.types";

/** What the SQL editor asks of the code editor. */
export interface CodeEditorHandle {
  /** The selected text and where it starts, or all of it from 0. */
  runnable(): { text: string; offset: number };
  setValue(value: string): void;
  focus(): void;
  /** Put the cursor at a line and column, counted from 1. */
  goTo(line: number, column: number): void;
}

const theme = EditorView.theme({
  "&": {
    height: "100%",
    color: "var(--foreground)",
    backgroundColor: "transparent",
    fontSize: "13px",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "inherit", lineHeight: "1.65" },
  ".cm-content": { padding: "10px 0", caretColor: "var(--foreground)" },
  ".cm-gutters": {
    backgroundColor: "transparent",
    color: "color-mix(in oklab, var(--muted-foreground) 70%, transparent)",
    border: "none",
  },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 12px 0 16px" },
  ".cm-activeLine, .cm-activeLineGutter": {
    backgroundColor: "color-mix(in oklab, var(--foreground) 4%, transparent)",
  },
  ".cm-cursor": { borderLeftColor: "var(--foreground)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection":
    {
      backgroundColor:
        "color-mix(in oklab, var(--primary) 28%, transparent) !important",
    },
  ".cm-tooltip": {
    backgroundColor: "var(--popover)",
    color: "var(--popover-foreground)",
    border: "1px solid var(--hairline)",
    borderRadius: "10px",
    overflow: "hidden",
  },
  ".cm-tooltip-autocomplete > ul > li": { padding: "3px 10px" },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "color-mix(in oklab, var(--primary) 22%, transparent)",
    color: "var(--foreground)",
  },
  ".cm-placeholder": { color: "var(--muted-foreground)" },
});

const highlight = HighlightStyle.define([
  {
    tag: [tags.keyword, tags.operatorKeyword],
    color: "var(--primary)",
    fontWeight: "500",
  },
  {
    tag: [tags.string, tags.special(tags.string)],
    color: "oklch(0.62 0.13 155)",
  },
  { tag: [tags.number, tags.bool, tags.null], color: "oklch(0.7 0.14 65)" },
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment],
    color: "var(--muted-foreground)",
    fontStyle: "italic",
  },
  {
    tag: [tags.typeName, tags.standard(tags.name)],
    color: "oklch(0.65 0.12 230)",
  },
  { tag: tags.punctuation, color: "var(--muted-foreground)" },
]);

/**
 * Tables and columns as lang-sql's namespace, with public as the default
 * schema. Only real lists of column names go in: lang-sql walks anything else
 * key by key, and a string's characters are strings again, without end.
 */
function namespaceOf(outline: DatabaseSchemaOutline) {
  const namespace: Record<string, Record<string, string[]>> = {};
  for (const { schema, table, columns } of outline) {
    if (!Array.isArray(columns)) continue;
    namespace[schema] ??= {};
    (namespace[schema] as Record<string, string[]>)[table] = columns.filter(
      (column): column is string => typeof column === "string",
    );
  }
  return namespace;
}

/**
 * CodeMirror set up for Postgres: highlighting, suggestions from this
 * database's own tables and columns, ⌘/Ctrl+Enter to run, ⌘/Ctrl+S to save.
 */
export const CodeEditor = forwardRef<
  CodeEditorHandle,
  {
    initialValue: string;
    outline: DatabaseSchemaOutline;
    onChange: (value: string) => void;
    onRun: () => void;
    onSave: () => void;
  }
>(function CodeEditor({ initialValue, outline, onChange, onRun, onSave }, ref) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const language = useRef(new Compartment());
  // Handlers change every render; the editor reads the latest through refs.
  const handlers = useRef({ onChange, onRun, onSave });
  handlers.current = { onChange, onRun, onSave };

  // biome-ignore lint/correctness/useExhaustiveDependencies: the editor is made once; its value and schema change through the view
  useEffect(() => {
    if (!host.current) return;
    const editor = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: initialValue,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          drawSelection(),
          history(),
          indentOnInput(),
          bracketMatching(),
          closeBrackets(),
          autocompletion(),
          syntaxHighlighting(highlight),
          placeholder("Write SQL here. ⌘↵ runs it."),
          language.current.of(
            sql({ dialect: PostgreSQL, upperCaseKeywords: false }),
          ),
          keymap.of([
            {
              key: "Mod-Enter",
              preventDefault: true,
              run: () => {
                handlers.current.onRun();
                return true;
              },
            },
            {
              key: "Mod-s",
              preventDefault: true,
              run: () => {
                handlers.current.onSave();
                return true;
              },
            },
            ...closeBracketsKeymap,
            ...completionKeymap,
            ...historyKeymap,
            indentWithTab,
            ...defaultKeymap,
          ]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              handlers.current.onChange(update.state.doc.toString());
            }
          }),
          theme,
        ],
      }),
    });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = null;
    };
  }, []);

  // Suggestions follow the database's tables as they load or change.
  useEffect(() => {
    view.current?.dispatch({
      effects: language.current.reconfigure(
        sql({
          dialect: PostgreSQL,
          upperCaseKeywords: false,
          schema: namespaceOf(outline),
          defaultSchema: "public",
        }),
      ),
    });
  }, [outline]);

  useImperativeHandle(ref, () => ({
    runnable() {
      const editor = view.current;
      if (!editor) return { text: "", offset: 0 };
      const { from, to } = editor.state.selection.main;
      return from === to
        ? { text: editor.state.doc.toString(), offset: 0 }
        : { text: editor.state.sliceDoc(from, to), offset: from };
    },
    setValue(value) {
      const editor = view.current;
      if (!editor) return;
      editor.dispatch({
        changes: { from: 0, to: editor.state.doc.length, insert: value },
        selection: { anchor: value.length },
      });
    },
    focus() {
      view.current?.focus();
    },
    goTo(line, column) {
      const editor = view.current;
      if (!editor) return;
      const target = editor.state.doc.line(
        Math.min(Math.max(1, line), editor.state.doc.lines),
      );
      const position = Math.min(target.from + column - 1, target.to);
      editor.dispatch({
        selection: { anchor: position },
        effects: EditorView.scrollIntoView(position, { y: "center" }),
      });
      editor.focus();
    },
  }));

  return <div className="h-full min-h-0 font-geist-mono" ref={host} />;
});
