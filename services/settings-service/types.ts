/**
 * Settings schema types — the contract between the settings service, its
 * registry/store and the renderer.
 *
 * A category is a self-contained plugin: it declares its own fields, their
 * defaults, constraints and (optional) same-category `showWhen` gates. Nothing
 * here knows about hardware, and nothing may reference another category.
 */

export type SettingsCategoryId = string;

export type FieldValue = boolean | number | string;
export type SettingsValues = Record<string, FieldValue>;

/**
 * Predicate over the SAME category's values. Every comparator that is present
 * must pass; a missing referenced field makes the field invisible.
 */
export interface ShowWhen {
  field: string;
  equals?: FieldValue;
  notEquals?: FieldValue;
  greaterThan?: number;
  lessThan?: number;
}

export type CategoryIcon =
  | { kind: "asset"; src: string }
  | { kind: "lucide"; name: string };

interface FieldBase {
  id: string;
  labelKey: string;
  helpKey?: string;
  default: FieldValue;
  readOnly?: boolean;
  showWhen?: ShowWhen;
  /** When set, the field is edited inside that dedicated subpage instead of the top-level category list. */
  subpage?: string;
}

export interface ToggleField extends FieldBase {
  kind: "toggle";
  default: boolean;
}

export interface SliderField extends FieldBase {
  kind: "slider";
  default: number;
  min: number;
  max: number;
  step: number;
  unitKey?: string;
}

export interface SelectField extends FieldBase {
  kind: "select";
  default: string;
  options: { value: string; labelKey: string }[];
}

export interface StepperField extends FieldBase {
  kind: "stepper";
  default: number;
  min: number;
  max: number;
  step: number;
  unitKey?: string;
}

export interface TextField extends FieldBase {
  kind: "text";
  default: string;
  maxLength?: number;
  placeholderKey?: string;
}

export interface SubpageField {
  id: string;
  kind: "subpage";
  labelKey: string;
  helpKey?: string;
  /** Registered subpage id opened by the renderer's SubpageHost. */
  subpageId: string;
  /** Optional right-side badge translation key. */
  badgeKey?: string;
  readOnly?: boolean;
  showWhen?: ShowWhen;
}

export type ValueFieldDef = ToggleField | SliderField | SelectField | StepperField | TextField;
export type FieldDef = ValueFieldDef | SubpageField;
export type FieldKind = FieldDef["kind"];

/** `true` for value-bearing persisted fields; excludes `subpage` navigation triggers. */
export function isValueField(field: FieldDef): field is ValueFieldDef {
  return field.kind !== "subpage";
}

/** Optional presentation grouping inside a category's center column. */
export interface CategoryGroup {
  id: string;
  labelKey?: string;
  /** Optional 3D wireframe model id shown when this group is active while scrolling. */
  artwork?: string;
  fields: FieldDef[];
}

export interface CategoryDef {
  id: SettingsCategoryId;
  labelKey: string;
  titleKey: string;
  icon: CategoryIcon;
  /**
   * The model shown beside the category's controls, by the renderer's model id (`MODEL_IDS` in
   * `frontend/src/lib/wireframe/props.ts`). An id the renderer does not know shows the empty slot.
   */
  artwork?: string;
  /**
   * Presentation-only grouping. `fields` is the flat, authoritative list used
   * for validation, defaults and planning; a group may only repeat entries
   * from it.
   */
  groups?: CategoryGroup[];
  fields: FieldDef[];
}

export interface SettingsState {
  categories: CategoryDef[];
  values: Record<SettingsCategoryId, SettingsValues>;
}
