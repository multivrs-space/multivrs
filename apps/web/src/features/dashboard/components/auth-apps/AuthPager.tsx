import { Button } from "@/components/ui/button";

const count = new Intl.NumberFormat("en");
export const AUTH_PAGE = 50;

/** "1 to 50 of 356", with Previous and Next when there's more than a page. */
export function AuthPager({
  offset,
  shown,
  total,
  loading,
  onMove,
}: {
  offset: number;
  shown: number;
  total: number;
  loading: boolean;
  onMove: (offset: number) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 border-t border-hairline px-5 py-2.5 text-[12px] text-muted-foreground">
      <p>
        {count.format(offset + 1)} to {count.format(offset + shown)} of{" "}
        {count.format(total)}
      </p>
      {total > AUTH_PAGE ? (
        <div className="flex gap-2">
          <Button
            disabled={offset === 0 || loading}
            onClick={() => onMove(Math.max(0, offset - AUTH_PAGE))}
            size="xs"
            variant="raised"
          >
            Previous
          </Button>
          <Button
            disabled={offset + AUTH_PAGE >= total || loading}
            onClick={() => onMove(offset + AUTH_PAGE)}
            size="xs"
            variant="raised"
          >
            Next
          </Button>
        </div>
      ) : null}
    </div>
  );
}
