import { KeyRound } from "lucide-react";
import type {
  DatabaseCell,
  DatabaseColumn,
} from "@/features/dashboard/types/database.types";
import { cn } from "@/lib/utils";

/**
 * Rows from Postgres as a grid: sticky column names with their types, row
 * numbers, and NULL told apart from an empty string.
 */
export function DataGrid({
  columns,
  rows,
  firstRowNumber = 1,
  className,
}: {
  columns: (DatabaseColumn & { primary?: boolean; nullable?: boolean })[];
  rows: DatabaseCell[][];
  firstRowNumber?: number;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0 overflow-auto", className)}>
      <table className="w-max min-w-full border-separate border-spacing-0 font-geist-mono text-[12px]">
        <thead className="sticky top-0 z-10">
          <tr>
            <th className="sticky left-0 z-20 w-12 border-b border-hairline bg-card px-3 py-2 text-right font-normal text-muted-foreground/60">
              #
            </th>
            {columns.map((column) => (
              <th
                className="border-b border-l border-hairline bg-card px-3 py-2 text-left align-bottom font-normal"
                key={column.name}
                scope="col"
              >
                <span className="flex items-center gap-1.5 font-medium text-foreground">
                  {column.primary ? (
                    <KeyRound
                      aria-label="Primary key"
                      className="size-3 text-amber-600 dark:text-amber-300"
                    />
                  ) : null}
                  {column.name}
                </span>
                <span className="mt-0.5 block text-[11px] text-muted-foreground">
                  {column.type}
                  {column.nullable === false ? " · not null" : ""}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr
              className="hover:bg-foreground/[0.03]"
              // Rows have no stable id in general; position is their identity here.
              // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional
              key={index}
            >
              <td className="sticky left-0 border-b border-hairline bg-card px-3 py-1.5 text-right text-muted-foreground/60 tabular-nums">
                {firstRowNumber + index}
              </td>
              {row.map((value, column) => (
                <td
                  className="max-w-[28rem] truncate border-b border-l border-hairline px-3 py-1.5"
                  // biome-ignore lint/suspicious/noArrayIndexKey: cells are positional
                  key={column}
                  title={value === null ? "NULL" : String(value)}
                >
                  {value === null ? (
                    <span className="text-muted-foreground/50 italic">
                      NULL
                    </span>
                  ) : typeof value === "boolean" ? (
                    <span
                      className={
                        value
                          ? "text-emerald-700 dark:text-emerald-300"
                          : "text-muted-foreground"
                      }
                    >
                      {String(value)}
                    </span>
                  ) : (
                    String(value)
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
