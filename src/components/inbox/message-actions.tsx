"use client";

import { useRef, useState, type ReactNode } from "react";
import {
  Check,
  ChevronDown,
  CornerUpLeft,
  Copy,
  Download,
  Forward,
  Pin,
  PinOff,
  SmilePlus,
  Star,
  Trash2,
  ListChecks,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { shouldOpenTouchToolbar } from "@/lib/inbox/context-menu";
import { downloadFilename } from "@/lib/inbox/message-prefs";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { Message } from "@/types";
import { useTranslations } from "next-intl";

// WhatsApp's own quick-reaction bar starts with these six. Picking the same
// set keeps the affordance familiar without pulling in a 300KB emoji library.
const QUICK_EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];

interface MessageActionsProps {
  message: Message;
  onReply: () => void;
  onReact: (emoji: string) => void;
  onForward?: () => void;
  starred?: boolean;
  onToggleStar?: () => void;
  pinned?: boolean;
  onTogglePin?: () => void;
  onDeleteForMe?: () => void;
  /** Multi-select mode: row click toggles, toolbar hides. */
  selecting?: boolean;
  selected?: boolean;
  onToggleSelect?: () => void;
  onStartSelect?: () => void;
  children: ReactNode;
}

/**
 * Hover/long-press toolbar wrapper around a `<MessageBubble>`, mirroring
 * WhatsApp's message menu: react, reply, forward, copy, star, pin,
 * download media, select, delete-for-me. The bubble itself stays a pure
 * presenter — this component owns the action surface.
 */
export function MessageActions({
  message,
  onReply,
  onReact,
  onForward,
  starred,
  onToggleStar,
  pinned,
  onTogglePin,
  onDeleteForMe,
  selecting,
  selected,
  onToggleSelect,
  onStartSelect,
  children,
}: MessageActionsProps) {
  const t = useTranslations("Inbox.actions");

  // Touch devices have no hover. Long-press fires `contextmenu`; we capture
  // it, suppress the native menu, and pin the toolbar open until the user
  // interacts elsewhere.
  const [touchOpen, setTouchOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const lastPointerType = useRef<string | null>(null);

  const isAgent =
    message.sender_type === "agent" || message.sender_type === "bot";

  const handleContextMenu = (e: React.MouseEvent) => {
    if (selecting) return;
    const target = e.target instanceof Element ? e.target : null;
    const openToolbar = shouldOpenTouchToolbar({
      pointerType: lastPointerType.current,
      coarsePointer: window.matchMedia("(hover: none) and (pointer: coarse)").matches,
      onLink: Boolean(target?.closest("a[href]")),
    });
    if (!openToolbar) return;
    e.preventDefault();
    setTouchOpen(true);
  };

  const closeAll = () => {
    setTouchOpen(false);
    setMenuOpen(false);
  };

  const handleCopy = async () => {
    const text = message.content_text ?? "";
    if (!text) {
      toast.error(t("nothingToCopy"));
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t("copied"));
    } catch {
      toast.error(t("copyFailed"));
    }
    closeAll();
  };

  const handleDownload = async () => {
    if (!message.media_url) return;
    try {
      const res = await fetch(message.media_url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = downloadFilename(message);
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      // Cross-origin media without CORS — open it; the browser's own
      // viewer offers save from there.
      window.open(message.media_url, "_blank", "noopener");
    }
    closeAll();
  };

  const run = (fn?: () => void) => () => {
    fn?.();
    closeAll();
  };

  const iconBtn =
    "flex h-6 w-6 items-center justify-center rounded-full text-popover-foreground hover:bg-muted hover:text-foreground";
  const itemCls = "flex items-center gap-2.5 text-sm";

  return (
    <div
      className={cn(
        "flex w-full items-center gap-2 rounded-lg",
        isAgent ? "justify-end" : "justify-start",
        selecting && "cursor-pointer px-1 py-0.5",
        selecting && selected && "bg-black/5 dark:bg-white/10",
      )}
      onPointerDown={(e) => {
        lastPointerType.current = e.pointerType;
      }}
      onContextMenu={handleContextMenu}
      onBlur={() => setTouchOpen(false)}
      onClick={selecting ? onToggleSelect : undefined}
    >
      {selecting && (
        <span
          className={cn(
            "flex h-5 w-5 shrink-0 items-center justify-center rounded-full border",
            selected
              ? "border-transparent bg-[var(--wa-green,#25d366)] text-white"
              : "border-muted-foreground/50 bg-background/60",
            isAgent && "order-2",
          )}
          aria-hidden
        >
          {selected && <Check className="h-3.5 w-3.5" />}
        </span>
      )}
      <div
        className={cn(
          "group/actions relative min-w-0 max-w-[75%]",
          selecting && "pointer-events-none",
        )}
      >
        {children}
        {!selecting && (
          <div
            data-touch-open={touchOpen || pickerOpen || menuOpen ? "true" : undefined}
            className={cn(
              "absolute -top-3 z-10 flex h-8 items-center gap-0.5 rounded-full border border-border bg-popover/95 px-1 shadow-md backdrop-blur-sm transition-opacity",
              "opacity-0 group-hover/actions:opacity-100 group-focus-within/actions:opacity-100",
              "data-[touch-open=true]:opacity-100",
              isAgent ? "right-3" : "left-3",
            )}
          >
            <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
              <PopoverTrigger className={iconBtn} aria-label={t("react")}>
                <SmilePlus className="h-4 w-4" />
              </PopoverTrigger>
              <PopoverContent className="flex w-auto flex-row gap-1 p-1.5" sideOffset={6}>
                {QUICK_EMOJIS.map((e) => (
                  <button
                    key={e}
                    type="button"
                    onClick={() => {
                      onReact(e);
                      setPickerOpen(false);
                      setTouchOpen(false);
                    }}
                    className="flex h-8 w-8 items-center justify-center rounded-full text-lg leading-none transition-transform hover:scale-125 hover:bg-muted"
                    aria-label={t("reactWith", { emoji: e })}
                  >
                    {e}
                  </button>
                ))}
              </PopoverContent>
            </Popover>
            <button type="button" onClick={run(onReply)} className={iconBtn} aria-label={t("reply")}>
              <CornerUpLeft className="h-4 w-4" />
            </button>
            {onForward && (
              <button type="button" onClick={run(onForward)} className={iconBtn} aria-label={t("forward")}>
                <Forward className="h-4 w-4" />
              </button>
            )}
            <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
              <DropdownMenuTrigger className={iconBtn} aria-label={t("forward")}>
                <ChevronDown className="h-4 w-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align={isAgent ? "end" : "start"} className="min-w-52">
                <DropdownMenuItem className={itemCls} onClick={run(onReply)}>
                  <CornerUpLeft className="h-4 w-4" /> {t("reply")}
                </DropdownMenuItem>
                {onForward && (
                  <DropdownMenuItem className={itemCls} onClick={run(onForward)}>
                    <Forward className="h-4 w-4" /> {t("forward")}
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem className={itemCls} onClick={() => void handleCopy()}>
                  <Copy className="h-4 w-4" /> {t("copyText")}
                </DropdownMenuItem>
                {onToggleStar && (
                  <DropdownMenuItem className={itemCls} onClick={run(onToggleStar)}>
                    <Star className={cn("h-4 w-4", starred && "fill-amber-400 text-amber-400")} />
                    {starred ? t("unstar") : t("star")}
                  </DropdownMenuItem>
                )}
                {onTogglePin && (
                  <DropdownMenuItem className={itemCls} onClick={run(onTogglePin)}>
                    {pinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />}
                    {pinned ? t("unpin") : t("pin")}
                  </DropdownMenuItem>
                )}
                {message.media_url && (
                  <DropdownMenuItem className={itemCls} onClick={() => void handleDownload()}>
                    <Download className="h-4 w-4" /> {t("download")}
                  </DropdownMenuItem>
                )}
                {onStartSelect && (
                  <DropdownMenuItem className={itemCls} onClick={run(onStartSelect)}>
                    <ListChecks className="h-4 w-4" /> {t("select")}
                  </DropdownMenuItem>
                )}
                {onDeleteForMe && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      className={cn(itemCls, "text-red-500 focus:text-red-500")}
                      onClick={run(onDeleteForMe)}
                    >
                      <Trash2 className="h-4 w-4" /> {t("deleteForMe")}
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </div>
    </div>
  );
}
