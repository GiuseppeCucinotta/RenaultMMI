/**
 * Renderer-side mirror of the settings schema.
 *
 * The backend owns the schema (`settings-service/types.ts`); the renderer keeps
 * its own structural copy on purpose, so the two halves of the feature evolve
 * independently (the same split the repo already uses for jukebox types).
 *
 * Nothing here may name a category id, a field id or a label: the UI is a pure
 * function of whatever schema the service reports (spec invariant I1).
 */

export type SettingsCategoryId = string;

export type FieldValue = boolean | number | string;
export type SettingsValues = Record<string, FieldValue>;

/** Predicate over the *same category's* values (spec invariant I3). */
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
  /** Id of the model shown beside the controls; the schema names it, the view never does. */
  artwork?: string;
  groups?: CategoryGroup[];
  fields: FieldDef[];
}

export interface SettingsState {
  categories: CategoryDef[];
  values: Record<SettingsCategoryId, SettingsValues>;
}

export type SettingsMode = "service" | "mock" | "loading";

/** Response bodies of the settings service routes. */
export interface SettingsCategoriesBody {
  categories: CategoryDef[];
}

export interface SettingsValuesBody {
  values: Record<SettingsCategoryId, SettingsValues>;
}

export interface SettingsCategoryValuesBody {
  categoryId: SettingsCategoryId;
  values: SettingsValues;
}
