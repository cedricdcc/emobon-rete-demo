import React from "react";
import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  AccordionTrigger,
} from "@ui-sdk/react/accordion";
import {
  Combobox,
  ComboboxClear,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxItemIndicator,
  ComboboxItemText,
  ComboboxList,
  ComboboxTrigger,
} from "@ui-sdk/react/combobox";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@ui-sdk/react/popover";
import {
  Tabs,
  TabsIndicator,
  TabsList,
  TabsPanel,
  TabsTab,
} from "@ui-sdk/react/tabs";
import { Check, ChevronDown, ChevronsUpDown, X } from "lucide-react";
import { cn } from "@/lib/utils";

export interface ProgressiveAccordionStep {
  id: string;
  stepNumber: number;
  title: string;
  summary: React.ReactNode;
  completed?: boolean;
  disabled?: boolean;
  badge?: React.ReactNode;
  content: React.ReactNode;
}

export function ProgressiveAccordion({
  steps,
  openIds,
  onOpenIdsChange,
  className,
}: {
  steps: ProgressiveAccordionStep[];
  openIds: string[];
  onOpenIdsChange: (nextIds: string[]) => void;
  className?: string;
}) {
  return (
    <Accordion
      multiple
      value={openIds}
      onValueChange={(next) => onOpenIdsChange(next)}
      className={cn("flex flex-col gap-2.5", className)}
    >
      {steps.map((step) => {
        const isOpen = openIds.includes(step.id);
        return (
          <AccordionItem
            key={step.id}
            value={step.id}
            disabled={step.disabled}
            className={cn(
              "rounded-xl border bg-card/95 text-card-foreground shadow-sm transition-colors",
              isOpen
                ? "border-primary/40 ring-1 ring-primary/15"
                : step.completed
                  ? "border-border hover:border-primary/30"
                  : "border-border/70 opacity-85",
            )}
          >
            <AccordionHeader className="m-0">
              <AccordionTrigger
                className={cn(
                  "flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors cursor-pointer select-none",
                  "hover:bg-accent/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-xl",
                  isOpen && "rounded-b-none border-b border-border/70 bg-muted/25",
                )}
              >
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <span
                    className={cn(
                      "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold transition-colors",
                      isOpen
                        ? "bg-primary text-primary-foreground"
                        : step.completed
                          ? "bg-primary/15 text-primary border border-primary/30"
                          : "bg-muted text-muted-foreground",
                    )}
                  >
                    {step.completed && !isOpen ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      step.stepNumber
                    )}
                  </span>
                  <span className="text-sm font-semibold shrink-0">
                    {step.title}
                  </span>
                  <div className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                    {step.summary}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {step.badge}
                  <span className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground">
                    <span>{isOpen ? "Collapse" : step.completed ? "Edit" : "Open"}</span>
                    <ChevronDown
                      className={cn(
                        "h-3.5 w-3.5 transition-transform duration-150",
                        isOpen && "rotate-180",
                      )}
                    />
                  </span>
                </div>
              </AccordionTrigger>
            </AccordionHeader>
            <AccordionPanel className="ui-sdk-accordion-panel">
              <div className="p-4">{step.content}</div>
            </AccordionPanel>
          </AccordionItem>
        );
      })}
    </Accordion>
  );
}

export interface AnimatedTabItem<T extends string = string> {
  value: T;
  label: string;
  icon?: React.ReactNode;
  badge?: React.ReactNode;
  content?: React.ReactNode;
}

export function AnimatedTabs<T extends string = string>({
  value,
  onValueChange,
  items,
  rightSlot,
  className,
  listClassName,
  panelClassName,
}: {
  value: T;
  onValueChange: (val: T) => void;
  items: AnimatedTabItem<T>[];
  rightSlot?: React.ReactNode;
  className?: string;
  listClassName?: string;
  panelClassName?: string;
}) {
  return (
    <Tabs
      value={value}
      onValueChange={(next) => {
        if (next) onValueChange(next as T);
      }}
      className={cn("flex flex-col", className)}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <TabsList
          className={cn(
            "relative inline-flex items-center rounded-lg border border-border bg-muted/70 p-1",
            listClassName,
          )}
        >
          <TabsIndicator className="ui-sdk-tabs-indicator pointer-events-none absolute top-1 bottom-1 rounded-md bg-background shadow-xs border border-border/60" />
          {items.map((item) => {
            const active = value === item.value;
            return (
              <TabsTab
                key={item.value}
                value={item.value}
                className={cn(
                  "relative z-10 inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors cursor-pointer select-none",
                  active
                    ? "text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {item.icon}
                <span>{item.label}</span>
                {item.badge}
              </TabsTab>
            );
          })}
        </TabsList>
        {rightSlot}
      </div>

      {items.map(
        (item) =>
          item.content !== undefined && (
            <TabsPanel
              key={item.value}
              value={item.value}
              className={cn("mt-3 outline-none", panelClassName)}
            >
              {item.content}
            </TabsPanel>
          ),
      )}
    </Tabs>
  );
}

export interface SearchComboboxOption {
  value: string;
  label: string;
  detail?: string;
  badge?: string;
}

export function SearchCombobox({
  options,
  value,
  onSelect,
  placeholder = "Search...",
  emptyText = "No matching items",
  clearOnSelect = false,
  className,
}: {
  options: SearchComboboxOption[];
  value?: string | null;
  onSelect: (val: string) => void;
  placeholder?: string;
  emptyText?: string;
  clearOnSelect?: boolean;
  className?: string;
}) {
  const [query, setQuery] = React.useState("");
  const optionMap = React.useMemo(
    () => new Map(options.map((o) => [o.value, o])),
    [options],
  );

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options.slice(0, 40);
    return options
      .filter(
        (o) =>
          o.label.toLowerCase().includes(q) ||
          o.value.toLowerCase().includes(q) ||
          (o.detail?.toLowerCase().includes(q) ?? false),
      )
      .slice(0, 40);
  }, [options, query]);

  return (
    <Combobox
      value={value ?? null}
      query={query}
      onQueryChange={(nextQ) => setQuery(nextQ)}
      filter={false}
      onValueChange={(nextVal) => {
        if (typeof nextVal === "string" && nextVal) {
          onSelect(nextVal);
          if (clearOnSelect) setQuery("");
          else setQuery(optionMap.get(nextVal)?.label ?? nextVal);
        }
      }}
    >
      <div
        className={cn(
          "relative flex items-center rounded-md border border-input bg-background px-2.5 h-8 text-xs focus-within:ring-2 focus-within:ring-ring",
          className,
        )}
      >
        <ComboboxInput
          placeholder={placeholder}
          className="flex-1 bg-transparent outline-none placeholder:text-muted-foreground min-w-0"
        />
        {query && (
          <ComboboxClear
            aria-label="Clear search"
            className="ml-1 text-muted-foreground hover:text-foreground cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </ComboboxClear>
        )}
        <ComboboxTrigger
          aria-label="Toggle options"
          className="ml-1 text-muted-foreground hover:text-foreground cursor-pointer"
        >
          <ChevronsUpDown className="h-3.5 w-3.5" />
        </ComboboxTrigger>
      </div>

      <ComboboxContent
        sideOffset={4}
        className="z-50 min-w-[260px] max-w-[420px] rounded-lg border border-border bg-popover text-popover-foreground shadow-lg p-1"
      >
        <ComboboxList className="max-h-60 overflow-y-auto space-y-0.5">
          {filtered.length === 0 ? (
            <ComboboxEmpty className="px-3 py-2 text-xs text-muted-foreground">
              {emptyText}
            </ComboboxEmpty>
          ) : (
            filtered.map((opt) => (
              <ComboboxItem
                key={opt.value}
                value={opt.value}
                className="flex items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-xs cursor-pointer select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <ComboboxItemIndicator className="text-primary">
                      <Check className="h-3 w-3" />
                    </ComboboxItemIndicator>
                    <ComboboxItemText className="font-medium truncate">
                      {opt.label}
                    </ComboboxItemText>
                  </div>
                  {opt.detail && (
                    <div className="text-[10px] text-muted-foreground font-mono truncate">
                      {opt.detail}
                    </div>
                  )}
                </div>
                {opt.badge && (
                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-mono text-muted-foreground">
                    {opt.badge}
                  </span>
                )}
              </ComboboxItem>
            ))
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}

export function ActionPopover({
  trigger,
  title,
  description,
  children,
  open,
  onOpenChange,
  align = "center",
}: {
  trigger: React.ReactNode;
  title?: string;
  description?: string;
  children: React.ReactNode;
  open?: boolean;
  onOpenChange?: (next: boolean) => void;
  align?: "start" | "center" | "end";
}) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger render={(triggerProps) => (
        <span {...triggerProps} className="inline-flex">
          {trigger}
        </span>
      )} />
      <PopoverContent
        align={align}
        sideOffset={6}
        className="z-50 w-72 rounded-xl border border-border bg-popover p-3.5 text-popover-foreground shadow-xl"
      >
        {title && (
          <PopoverTitle className="text-xs font-semibold text-foreground">
            {title}
          </PopoverTitle>
        )}
        {description && (
          <PopoverDescription className="mt-0.5 text-[11px] text-muted-foreground">
            {description}
          </PopoverDescription>
        )}
        <div className={cn((title || description) && "mt-2.5")}>{children}</div>
      </PopoverContent>
    </Popover>
  );
}
