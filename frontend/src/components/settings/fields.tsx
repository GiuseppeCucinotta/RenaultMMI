/**
 * One small component per `FieldKind`, plus the kind -> component switch.
 *
 * These are intentionally dumb: each receives a `PlannedField` (already resolved
 * label/help/value/options) and an `onChange`, and knows nothing about
 * categories, schemas or the service. Adding a new setting is therefore a
 * backend-only change; adding a new *kind* is one addition to {@link FieldRenderer}.
 *
 * Every row wraps its control in a `[data-settings-focusable]` element carrying
 * `data-settings-row-kind`, which is the contract `useSettingsNavigation` reads:
 * arrows adjust `slider`/`stepper` rows and move focus everywhere else.
 */

import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, Minus, Pencil, Plus } from "lucide-react";

import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { Segmented } from "@/components/ui/segmented";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { VirtualKeyboard } from "@/components/ui/virtual-keyboard";
import {
  formatNumericValue,
  stepNumericValue,
  type PlannedField,
} from "@/lib/settings-layout";
import type {
  FieldValue,
  SelectField,
  SliderField,
  StepperField,
  SubpageField,
  TextField,
  ToggleField,
  ValueFieldDef,
} from "@/types/settings";

export interface FieldProps<T extends ValueFieldDef> {
  planned: PlannedField & { field: T };
  onChange: (value: T["default"]) => void;
}

/**
 * Shared row chrome: focus target, label, help text and the control slot.
 *
 * The row is `tabIndex={0}` so it is reachable by keyboard; clicking it bubbles
 * to the control, so touch users never have to aim at a 32px switch.
 */
function FieldRow({
  planned,
  label,
  help,
  control,
  controlClassName,
  onRowClick,
}: {
  planned: PlannedField;
  label: string;
  help?: string;
  control: ReactNode;
  controlClassName?: string;
  onRowClick?: () => void;
}) {
  return (
    <div
      data-settings-focusable
      data-settings-field={planned.field.id}
      data-settings-row-kind={planned.field.kind}
      tabIndex={0}
      onClick={onRowClick}
      className={cn(
        "group flex items-center justify-between gap-6 rounded-2xl py-2",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/70",
        onRowClick && !planned.field.readOnly && "cursor-pointer",
        planned.field.readOnly && "opacity-45",
      )}
    >
      <div className="min-w-0">
        <p className="truncate text-base tracking-wide text-warm-50">{label}</p>
        {help ? <p className="truncate text-sm text-warm-100/50">{help}</p> : null}
      </div>
      <div className={cn("flex shrink-0 items-center gap-3", controlClassName)}>{control}</div>
    </div>
  );
}

function ToggleControl({ planned, onChange }: FieldProps<ToggleField>) {
  const { field, value, label, help } = planned;
  const checked = value === true;
  const disabled = field.readOnly === true;

  const toggle = () => {
    if (!disabled) onChange(!checked);
  };

  return (
    <FieldRow
      planned={planned}
      label={label}
      help={help}
      onRowClick={disabled ? undefined : toggle}
      control={
        <Switch
          checked={checked}
          disabled={disabled}
          aria-label={label}
          onClick={(event) => {
            event.stopPropagation();
            toggle();
          }}
        />
      }
    />
  );
}

function formatPlannedNumeric(planned: PlannedField & { field: SliderField | StepperField }, value: number): string {
  return formatNumericValue(value, planned.field.step, planned.unit ?? planned.field.unitKey);
}

function SliderControl({ planned, onChange }: FieldProps<SliderField>) {
  const { field, value, label, help } = planned;
  const numeric = typeof value === "number" ? value : field.default;
  const disabled = field.readOnly === true;
  const formatted = formatPlannedNumeric(planned, numeric);

  return (
    <FieldRow
      planned={planned}
      label={label}
      help={help}
      controlClassName="w-64"
      control={
        <>
          <NumericStepButton
            label={label}
            direction="down"
            srOnly
            disabled={disabled || numeric <= field.min}
            onClick={() => onChange(stepNumericValue(numeric, field.min, field.max, field.step, -1))}
          />
          <Slider
            value={[numeric]}
            min={field.min}
            max={field.max}
            step={field.step}
            disabled={disabled}
            aria-label={label}
            aria-valuetext={formatted}
            onValueChange={([next]) => onChange(next)}
            className="flex-1"
            trackClassName="bg-white/10 h-1.5"
            rangeClassName="bg-warm-500"
            thumbClassName="border-warm-500 bg-warm-50 size-4"
          />
          <span className="min-w-14 whitespace-nowrap text-right text-sm text-warm-50 [font-variant-numeric:tabular-nums]">
            {formatted}
          </span>
          <NumericStepButton
            label={label}
            direction="up"
            srOnly
            disabled={disabled || numeric >= field.max}
            onClick={() => onChange(stepNumericValue(numeric, field.min, field.max, field.step, 1))}
          />
        </>
      }
    />
  );
}

function SelectControl({ planned, onChange }: FieldProps<SelectField>) {
  const { field, value, label, help } = planned;
  const selected = typeof value === "string" ? value : field.default;

  return (
    <FieldRow
      planned={planned}
      label={label}
      help={help}
      control={
        <Segmented
          aria-label={label}
          value={selected}
          disabled={field.readOnly === true}
          // Labels are resolved by the planner, so an untranslated option
          // degrades to its id instead of surfacing a raw key.
          options={
            planned.options ??
            field.options.map((option) => ({ value: option.value, label: option.value }))
          }
          onChange={onChange}
        />
      }
    />
  );
}

function NumericStepButton({
  label,
  direction,
  disabled,
  onClick,
  srOnly = false,
}: {
  label: string;
  direction: "up" | "down";
  disabled: boolean;
  onClick: () => void;
  /** Sliders hide their stepping buttons: the arrow-key path is invisible. */
  srOnly?: boolean;
}) {
  const Icon = direction === "up" ? Plus : Minus;
  return (
    <button
      type="button"
      data-settings-step={direction}
      disabled={disabled}
      aria-label={`${label} ${direction}`}
      onClick={onClick}
      className={cn(
        "items-center justify-center rounded-full border border-white/10 text-warm-100",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80",
        "disabled:cursor-not-allowed disabled:opacity-30",
        srOnly ? "hidden" : "flex size-8",
      )}
    >
      <Icon className="size-4" />
    </button>
  );
}

function StepperControl({ planned, onChange }: FieldProps<StepperField>) {
  const { field, value, label, help } = planned;
  const numeric = typeof value === "number" ? value : field.default;
  const disabled = field.readOnly === true;

  const step = (direction: -1 | 1) => {
    const next = stepNumericValue(numeric, field.min, field.max, field.step, direction);
    if (next !== numeric) onChange(next);
  };

  return (
    <FieldRow
      planned={planned}
      label={label}
      help={help}
      control={
        <>
          <NumericStepButton
            label={label}
            direction="down"
            disabled={disabled || numeric <= field.min}
            onClick={() => step(-1)}
          />
          <span className="min-w-14 whitespace-nowrap text-center text-base text-warm-50 [font-variant-numeric:tabular-nums]">
            {formatPlannedNumeric(planned, numeric)}
          </span>
          <NumericStepButton
            label={label}
            direction="up"
            disabled={disabled || numeric >= field.max}
            onClick={() => step(1)}
          />
        </>
      }
    />
  );
}

function SubpageControl({
  planned,
  onOpenSubpage,
}: {
  planned: PlannedField & { field: SubpageField };
  onOpenSubpage?: (subpageId: string, label: string) => void;
}) {
  const { field, label, help, badge } = planned;
  const disabled = field.readOnly === true;

  const open = () => {
    if (disabled) return;
    onOpenSubpage?.(planned.subpageId ?? field.subpageId, label);
  };

  return (
    <FieldRow
      planned={planned}
      label={label}
      help={help}
      onRowClick={disabled ? undefined : open}
      control={
        <>
          {badge ? (
            <span className="rounded-full border border-warm-500/35 bg-warm-500/15 px-2.5 py-0.5 text-xs font-medium tracking-wide text-warm-300">
              {badge}
            </span>
          ) : null}
          <ChevronRight
            aria-hidden="true"
            className="size-5 text-warm-100/45 transition-colors group-hover:text-warm-50"
          />
        </>
      }
    />
  );
}

function TextControl({ planned, onChange }: FieldProps<TextField>) {
  const { t } = useI18n();
  const { field, value, label, help, placeholder } = planned;
  const current = typeof value === "string" ? value : field.default;
  const disabled = field.readOnly === true;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(current);

  const openEditor = () => {
    if (disabled) return;
    setDraft(current);
    setEditing(true);
  };

  const clampDraft = (next: string) =>
    field.maxLength !== undefined ? next.slice(0, field.maxLength) : next;

  const commit = () => {
    const normalized = clampDraft(draft).trim();
    setEditing(false);
    if (normalized !== current) {
      onChange(normalized);
    }
  };

  const modal =
    editing && typeof document !== "undefined"
      ? createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={label}
            className="fixed inset-0 z-50 flex flex-col justify-between bg-black/90 px-12 py-6 backdrop-blur-md"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="mx-auto flex w-full max-w-4xl items-center gap-4">
              <div className="min-w-0 flex-1">
                <p className="mb-1 text-xs uppercase tracking-[0.18em] text-warm-100/50">{label}</p>
                <input
                  type="text"
                  value={draft}
                  maxLength={field.maxLength}
                  placeholder={placeholder}
                  autoFocus
                  onChange={(event) => setDraft(clampDraft(event.target.value))}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") commit();
                    if (event.key === "Escape") setEditing(false);
                  }}
                  className="w-full rounded-xl border border-warm-500/40 bg-warm-950/90 px-4 py-2.5 text-xl text-warm-50 placeholder:text-warm-100/35 focus:border-warm-400 focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="mt-5 rounded-xl border border-white/15 bg-white/5 px-6 py-3 text-base font-medium text-warm-100 active:bg-white/15"
              >
                {t("settings.textEditor.cancel")}
              </button>
              <button
                type="button"
                onClick={commit}
                className="mt-5 rounded-xl border border-warm-400/60 bg-warm-500 px-7 py-3 text-base font-semibold text-warm-950 active:bg-warm-400"
              >
                {t("settings.textEditor.save")}
              </button>
            </div>
            <div className="mx-auto w-full max-w-4xl">
              <VirtualKeyboard
                value={draft}
                onChange={(next) => setDraft(clampDraft(next))}
                onClose={() => setEditing(false)}
                allowShift
                compact
              />
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <>
      <FieldRow
        planned={planned}
        label={label}
        help={help}
        onRowClick={disabled ? undefined : openEditor}
        control={
          <span className="inline-flex max-w-52 items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3.5 py-1.5 text-sm text-warm-50 transition-colors group-hover:border-warm-500/40">
            <span className={cn("truncate", !current && "text-warm-100/40")}>
              {current || placeholder || "--"}
            </span>
            <Pencil aria-hidden="true" className="size-3.5 shrink-0 text-warm-300/75" />
          </span>
        }
      />
      {modal}
    </>
  );
}

/** Defensive row for a `kind` this build does not know yet. */
function UnsupportedControl({ planned }: { planned: PlannedField }) {
  return (
    <FieldRow
      planned={planned}
      label={planned.label}
      help={planned.help}
      control={<span className="text-sm text-warm-100/50">{planned.field.kind}</span>}
    />
  );
}

export function FieldRenderer({
  planned,
  onChange,
  onOpenSubpage,
}: {
  planned: PlannedField;
  onChange: (value: FieldValue) => void;
  onOpenSubpage?: (subpageId: string, label: string) => void;
}) {
  switch (planned.field.kind) {
    case "toggle":
      return (
        <ToggleControl planned={planned as FieldProps<ToggleField>["planned"]} onChange={onChange} />
      );
    case "slider":
      return (
        <SliderControl planned={planned as FieldProps<SliderField>["planned"]} onChange={onChange} />
      );
    case "select":
      return (
        <SelectControl planned={planned as FieldProps<SelectField>["planned"]} onChange={onChange} />
      );
    case "stepper":
      return (
        <StepperControl planned={planned as FieldProps<StepperField>["planned"]} onChange={onChange} />
      );
    case "text":
      return (
        <TextControl planned={planned as FieldProps<TextField>["planned"]} onChange={onChange} />
      );
    case "subpage":
      return (
        <SubpageControl
          planned={planned as PlannedField & { field: SubpageField }}
          onOpenSubpage={onOpenSubpage}
        />
      );
    default:
      return <UnsupportedControl planned={planned} />;
  }
}
