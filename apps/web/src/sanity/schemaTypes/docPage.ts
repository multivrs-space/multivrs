import { defineArrayMember, defineField, defineType } from "sanity";
import { DOCS_SDKS } from "@/features/docs/sdks";

const SDK_OPTIONS = DOCS_SDKS.map((sdk) => ({
  title: sdk.name,
  value: sdk.id,
}));

/** Blocks a docs page is made of; an SDK section takes the same ones. */
const BODY_MEMBERS = [
  defineArrayMember({
    type: "block",
    styles: [
      { title: "Normal", value: "normal" },
      { title: "Heading 2", value: "h2" },
      { title: "Heading 3", value: "h3" },
      { title: "Heading 4", value: "h4" },
      { title: "Quote", value: "blockquote" },
    ],
    lists: [
      { title: "Bullet", value: "bullet" },
      { title: "Numbered", value: "number" },
    ],
    marks: {
      decorators: [
        { title: "Strong", value: "strong" },
        { title: "Emphasis", value: "em" },
        { title: "Code", value: "code" },
      ],
      annotations: [
        {
          name: "link",
          type: "object",
          title: "Link",
          fields: [
            {
              name: "href",
              type: "url",
              title: "URL",
              validation: (Rule) =>
                Rule.uri({
                  scheme: ["http", "https", "mailto", "tel"],
                  allowRelative: true,
                }),
            },
          ],
        },
      ],
    },
  }),
  defineArrayMember({
    type: "object",
    name: "codeBlock",
    title: "Code Snippet",
    fields: [
      {
        name: "filename",
        title: "Filename or Title",
        type: "string",
        description: "e.g. Terminal, main.rs, multivrs.config.ts",
      },
      {
        name: "language",
        title: "Language",
        type: "string",
        options: {
          list: [
            { title: "TypeScript / TSX", value: "tsx" },
            { title: "Rust", value: "rust" },
            { title: "Bash / Terminal", value: "bash" },
            { title: "JavaScript", value: "javascript" },
            { title: "JSON", value: "json" },
            { title: "TOML", value: "toml" },
            { title: "HTML / CSS", value: "html" },
            { title: "SQL", value: "sql" },
            { title: "Python", value: "python" },
            { title: "Go", value: "go" },
            { title: "Ruby", value: "ruby" },
            { title: "PHP", value: "php" },
            { title: "Java", value: "java" },
            { title: "C#", value: "csharp" },
            { title: "Plain text", value: "text" },
          ],
        },
        initialValue: "tsx",
      },
      {
        name: "code",
        title: "Code",
        type: "text",
        rows: 10,
        validation: (Rule) => Rule.required(),
      },
    ],
    preview: {
      select: {
        title: "filename",
        subtitle: "language",
      },
      prepare({ title, subtitle }) {
        return {
          title: title || "Code Snippet",
          subtitle: subtitle || "text",
        };
      },
    },
  }),
  defineArrayMember({
    type: "object",
    name: "callout",
    title: "Callout Alert",
    fields: [
      {
        name: "tone",
        title: "Alert Tone",
        type: "string",
        options: {
          list: [
            { title: "Tip (Purple/Green)", value: "tip" },
            { title: "Note (Blue)", value: "note" },
            { title: "Warning (Amber)", value: "warning" },
            { title: "Important / Caution (Rose)", value: "caution" },
          ],
        },
        initialValue: "tip",
      },
      {
        name: "title",
        title: "Alert Title",
        type: "string",
      },
      {
        name: "message",
        title: "Message",
        type: "text",
        rows: 3,
        validation: (Rule) => Rule.required(),
      },
    ],
    preview: {
      select: {
        title: "title",
        subtitle: "tone",
      },
      prepare({ title, subtitle }) {
        return {
          title: title || "Alert Callout",
          subtitle: `Tone: ${subtitle}`,
        };
      },
    },
  }),
  defineArrayMember({
    type: "object",
    name: "docTable",
    title: "Table",
    description: "Write `code` between backticks.",
    fields: [
      {
        name: "columns",
        title: "Columns",
        type: "array",
        of: [{ type: "string" }],
        validation: (Rule) => Rule.min(1),
      },
      {
        name: "rows",
        title: "Rows",
        type: "array",
        of: [
          defineArrayMember({
            type: "object",
            name: "row",
            fields: [
              {
                name: "cells",
                title: "Cells",
                type: "array",
                of: [{ type: "string" }],
              },
            ],
            preview: { select: { title: "cells.0", subtitle: "cells.1" } },
          }),
        ],
      },
    ],
    preview: {
      select: { columns: "columns" },
      prepare: ({ columns }) => ({
        title: "Table",
        subtitle: Array.isArray(columns) ? columns.join(" · ") : undefined,
      }),
    },
  }),
  defineArrayMember({
    type: "object",
    name: "quickstartEmbed",
    title: "Quickstart Code Tabs",
    fields: [
      {
        name: "title",
        title: "Section Heading (Optional)",
        type: "string",
        description:
          "Optional heading displayed above the switcher (e.g. Quickstart)",
      },
      {
        name: "packageName",
        title: "Package Name for Install Switcher",
        type: "string",
        initialValue: "@multivrs/mail",
        description: "e.g. @multivrs/mail, multivrs, @multivrs/client",
      },
    ],
    preview: {
      select: {
        title: "title",
        packageName: "packageName",
      },
      prepare({ title, packageName }) {
        return {
          title: title || "Quickstart Code Tabs",
          subtitle: `Package: ${packageName || "@multivrs/mail"}`,
        };
      },
    },
  }),
  defineArrayMember({
    type: "object",
    name: "cardGrid",
    title: "Card Grid",
    description:
      "Links shown as cards, such as Start here, Explore by feature or Explore by framework.",
    fields: [
      {
        name: "layout",
        title: "Layout",
        type: "string",
        options: {
          list: [
            { title: "Boxed cards", value: "cards" },
            { title: "Icon list", value: "list" },
          ],
          layout: "radio",
        },
        initialValue: "cards",
      },
      {
        name: "columns",
        title: "Columns on wide screens",
        type: "number",
        options: { list: [2, 3, 4], layout: "radio" },
        initialValue: 3,
      },
      {
        name: "items",
        title: "Cards",
        type: "array",
        validation: (Rule) => Rule.min(1),
        of: [
          defineArrayMember({
            type: "object",
            name: "card",
            fields: [
              {
                name: "title",
                title: "Title",
                type: "string",
                validation: (Rule) => Rule.required(),
              },
              {
                name: "description",
                title: "Description",
                type: "text",
                rows: 2,
              },
              {
                name: "href",
                title: "Link",
                type: "string",
                description:
                  "A docs path such as /docs/auth/quickstart, or a full https:// address.",
              },
              {
                name: "icon",
                title: "Icon",
                type: "string",
                description:
                  "Lucide icon name, such as key-round. Ignored when an SDK is set.",
              },
              {
                name: "sdk",
                title: "SDK",
                type: "string",
                description:
                  "Shows the SDK's logo, and switches the reader to it when clicked.",
                options: { list: SDK_OPTIONS },
              },
              {
                name: "badge",
                title: "Badge",
                type: "string",
                options: { list: ["Coming soon", "New", "Beta"] },
              },
              {
                name: "showFor",
                title: "Only for these SDKs",
                type: "array",
                of: [{ type: "string" }],
                description:
                  "Leave empty to show the card to everyone. A page with such cards gets a version for each SDK.",
                options: { list: SDK_OPTIONS },
              },
            ],
            preview: { select: { title: "title", subtitle: "href" } },
          }),
        ],
      },
    ],
    preview: {
      select: { items: "items", layout: "layout" },
      prepare({ items, layout }) {
        const count = Array.isArray(items) ? items.length : 0;
        return {
          title: `Card grid · ${count} card${count === 1 ? "" : "s"}`,
          subtitle: layout === "list" ? "Icon list" : "Boxed cards",
        };
      },
    },
  }),
  defineArrayMember({
    type: "object",
    name: "sdkCode",
    title: "Code per SDK",
    description:
      "Code that switches to the reader's SDK. Give every SDK the page is for its version: readers of the others see nothing here.",
    fields: [
      {
        name: "variants",
        title: "Versions",
        type: "array",
        validation: (Rule) => Rule.min(1),
        of: [
          defineArrayMember({
            type: "object",
            name: "variant",
            fields: [
              {
                name: "sdks",
                title: "For these SDKs",
                type: "array",
                of: [{ type: "string" }],
                options: { list: SDK_OPTIONS },
                validation: (Rule) => Rule.min(1),
              },
              {
                name: "filename",
                title: "Filename or Title",
                type: "string",
              },
              { name: "language", title: "Language", type: "string" },
              {
                name: "code",
                title: "Code",
                type: "text",
                rows: 8,
                validation: (Rule) => Rule.required(),
              },
            ],
            preview: {
              select: { sdks: "sdks", filename: "filename" },
              prepare({ sdks, filename }) {
                return {
                  title: Array.isArray(sdks) ? sdks.join(", ") : "No SDK",
                  subtitle: filename,
                };
              },
            },
          }),
        ],
      },
    ],
    preview: {
      select: { variants: "variants" },
      prepare({ variants }) {
        const count = Array.isArray(variants) ? variants.length : 0;
        return {
          title: "Code per SDK",
          subtitle: `${count} version${count === 1 ? "" : "s"}`,
        };
      },
    },
  }),
];

export const docPageType = defineType({
  name: "docPage",
  title: "Documentation Page",
  type: "document",
  fields: [
    defineField({
      name: "title",
      title: "Document Title",
      type: "string",
      validation: (Rule) => Rule.required(),
    }),
    defineField({
      name: "slug",
      title: "Slug Path",
      type: "slug",
      options: {
        source: "title",
        maxLength: 96,
      },
      validation: (Rule) => Rule.required(),
      description: "e.g. cli, swift-rust, anycast-cdn, vrs-pay-ui",
    }),
    defineField({
      name: "category",
      title: "Category / Section",
      type: "reference",
      to: [{ type: "docCategory" }],
      validation: (Rule) => Rule.required(),
    }),
    defineField({
      name: "parent",
      title: "Parent Section / Page",
      type: "reference",
      to: [{ type: "docPage" }],
      description:
        "Optional parent page if this is a sub-page in the sidebar (e.g. under Functions or Sandbox).",
    }),
    defineField({
      name: "sdks",
      title: "Only for some SDKs",
      type: "array",
      of: [{ type: "string" }],
      options: { list: SDK_OPTIONS },
      description:
        "Show this page in the sidebar only when one of these SDKs is picked. Leave empty to show it for every SDK.",
    }),
    defineField({
      name: "section",
      title: "Sidebar Section",
      type: "string",
      description:
        "Which sidebar tab this page (and its sub-pages) sits under. Only used on top-level pages.",
      options: {
        list: [
          { title: "Guides", value: "guides" },
          { title: "Reference", value: "reference" },
        ],
        layout: "radio",
      },
      initialValue: "guides",
    }),
    defineField({
      name: "summary",
      title: "Summary / Subtitle",
      type: "text",
      rows: 2,
      description:
        "A punchy 1-2 sentence description shown in page headers and cards.",
    }),
    defineField({
      name: "badge",
      title: "Status Badge",
      type: "string",
      options: {
        list: [
          { title: "Flagship", value: "Flagship" },
          { title: "New", value: "New" },
          { title: "Beta", value: "Beta" },
          { title: "Coming soon", value: "Coming soon" },
          { title: "Popular", value: "Popular" },
        ],
      },
    }),
    defineField({
      name: "order",
      title: "Display Order in Sidebar",
      type: "number",
      initialValue: 0,
      validation: (Rule) => Rule.required(),
    }),
    defineField({
      name: "icon",
      title: "Icon Name",
      type: "string",
      description:
        "Lucide icon name (e.g. terminal, mail, globe, shield, cpu, zap, package)",
    }),
    defineField({
      name: "body",
      title: "Documentation Body Content",
      type: "array",
      of: [
        ...BODY_MEMBERS,
        defineArrayMember({
          type: "object",
          name: "sdkSection",
          title: "Only for some SDKs",
          description:
            "Text and code shown only to readers of these SDKs, such as each framework's own steps.",
          fields: [
            {
              name: "sdks",
              title: "For these SDKs",
              type: "array",
              of: [{ type: "string" }],
              options: { list: SDK_OPTIONS },
              validation: (Rule) => Rule.min(1),
            },
            {
              name: "body",
              title: "Content",
              type: "array",
              // The page's own blocks, so a section reads like the rest of it.
              of: BODY_MEMBERS,
            },
          ],
          preview: {
            select: { sdks: "sdks" },
            prepare({ sdks }) {
              return {
                title: "Only for some SDKs",
                subtitle: Array.isArray(sdks) ? sdks.join(", ") : "No SDK",
              };
            },
          },
        }),
      ],
    }),
  ],
  orderings: [
    {
      title: "Display Order",
      name: "orderAsc",
      by: [{ field: "order", direction: "asc" }],
    },
  ],
  preview: {
    select: {
      title: "title",
      subtitle: "category.title",
      badge: "badge",
    },
    prepare({ title, subtitle, badge }) {
      return {
        title,
        subtitle: `${subtitle || "Uncategorized"} ${badge ? `[${badge}]` : ""}`,
      };
    },
  },
});
