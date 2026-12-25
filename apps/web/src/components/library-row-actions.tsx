import * as Menu from "@radix-ui/react-dropdown-menu";
import { Archive, Bookmark, Ellipsis } from "lucide-react";
import { cn } from "@/lib/utils";

export const rowMarginSlot =
  "[@media(hover:hover)_and_(min-width:1024px)]:absolute [@media(hover:hover)_and_(min-width:1024px)]:left-full [@media(hover:hover)_and_(min-width:1024px)]:top-2.5 [@media(hover:hover)_and_(min-width:1024px)]:pl-2 [@media(hover:hover)_and_(min-width:1024px)]:w-max";

export const rowConfirmControls = {
  trigger:
    "flex h-8 items-center rounded-md px-2 text-[12px] text-[var(--reader-muted)] underline-offset-[3px] decoration-[var(--reader-border-strong)] hover:text-[var(--ink)] hover:underline focus-visible:text-[var(--ink)] focus-visible:underline disabled:pointer-events-none",
  confirm:
    "flex h-8 items-center rounded-md px-2 text-[12px] text-[var(--danger)] underline-offset-[3px] hover:underline focus-visible:underline",
  keep: "flex h-8 items-center rounded-md px-2 text-[12px] text-[var(--reader-muted)] underline-offset-[3px] hover:text-[var(--ink)] hover:underline focus-visible:underline",
};

const iconButton =
  "flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--reader-muted)] transition-[opacity,background-color,color] duration-150 hover:bg-[var(--reader-chip)] hover:text-[var(--ink)] focus-visible:bg-[var(--reader-chip)] focus-visible:text-[var(--ink)] disabled:pointer-events-none";

const reveal =
  "[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/row:opacity-100 [@media(hover:hover)]:group-focus-within/row:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100";

const menuItem =
  "flex min-h-11 cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-[13.5px] outline-none data-[disabled]:opacity-40 data-[highlighted]:bg-[var(--reader-chip)]";

export function LibraryRowActions({
  title,
  saved,
  onToggleSave,
  onArchive,
}: {
  title: string;
  saved: boolean | undefined;
  onToggleSave: (saved: boolean) => void;
  onArchive: () => void;
}) {
  const toggle = () => {
    if (saved !== undefined) onToggleSave(saved);
  };
  return (
    <>
      <div
        className={cn(
          "hidden [@media(hover:hover)_and_(min-width:1024px)]:flex [@media(hover:hover)_and_(min-width:1024px)]:flex-col",
          rowMarginSlot,
        )}
      >
        <button
          type="button"
          disabled={saved === undefined}
          onClick={toggle}
          data-nav-action="save"
          aria-pressed={saved}
          aria-label={`Save ${title} for later`}
          title="Save for later"
          className={cn(iconButton, saved ? "text-[var(--ink)]" : reveal)}
        >
          <Bookmark
            size={15}
            strokeWidth={1.6}
            fill={saved ? "currentColor" : "none"}
          />
        </button>
        <button
          type="button"
          onClick={onArchive}
          data-nav-action="archive"
          aria-label={`Archive ${title}`}
          title="Archive"
          className={cn(iconButton, reveal)}
        >
          <Archive size={15} strokeWidth={1.6} />
        </button>
      </div>
      <div className="-my-1.5 -mr-2 flex shrink-0 items-center [@media(hover:hover)_and_(min-width:1024px)]:hidden">
        {saved && (
          <Bookmark
            size={13}
            strokeWidth={1.6}
            fill="currentColor"
            role="img"
            aria-label="Saved"
            className="text-[var(--ink)]"
          />
        )}
        <Menu.Root modal={false}>
          <Menu.Trigger
            aria-label={`Actions for ${title}`}
            className={cn(iconButton, "h-9 w-9")}
          >
            <Ellipsis size={16} strokeWidth={1.6} />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Content
              align="end"
              className="reader-menu z-50 min-w-48 p-1 font-sans"
            >
              <Menu.Item
                disabled={saved === undefined}
                onSelect={toggle}
                className={menuItem}
              >
                <Bookmark
                  size={15}
                  strokeWidth={1.6}
                  fill={saved ? "currentColor" : "none"}
                />
                {saved ? "Remove from saved" : "Save for later"}
              </Menu.Item>
              <Menu.Item onSelect={onArchive} className={menuItem}>
                <Archive size={15} strokeWidth={1.6} />
                Archive
              </Menu.Item>
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>
      </div>
    </>
  );
}
