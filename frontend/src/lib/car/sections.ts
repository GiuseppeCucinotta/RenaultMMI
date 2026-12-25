/**
 * The Car app is a list of sections; each one says how it wants the car shown, or that it does
 * not want the car at all (pure).
 *
 * A section is data: an id, the key of its name, and a `stage`. `stage: null` hides the car and
 * gives the section the whole screen. Everything the shell needs to decide — which section is
 * active, what the rail lists, where the camera goes, which parts stand out — is worked out here,
 * so adding a section never means touching the shell.
 */
import { PRESETS, type CameraPose, type PresetId } from "@/lib/wireframe/camera";
import { SUBJECTS, type OpeningId, type PartId, type SubjectId } from "@/lib/wireframe/manifest";
import type { Tone } from "@/lib/wireframe/state";

/** Where the camera stands: a subject of the model, one of the stock views, or any pose. */
export type StageView = { subject: SubjectId } | { preset: PresetId } | { pose: CameraPose };

export interface CarStageSpec {
  view: StageView;
  /** Parts to make stand out. Left out, a `subject` view brings its own; `[]` means none. */
  highlight?: readonly PartId[];
  /** What the section holds open on the model, whatever the car itself reports (the bonnet, say). */
  open?: readonly OpeningId[];
  /**
   * The picture is composed (the car cut by the edge of the screen, say) and must stay as it is:
   * a finger does not turn the car. Left out, it does.
   */
  still?: boolean;
}

/** What every section declares, whatever its panel is. `K` is the type of a translation key. */
export interface CarSectionMeta<K extends string = string> {
  id: string;
  labelKey: K;
  /** How the car is shown while this section is up; `null` = no car, the panel takes the screen. */
  stage: CarStageSpec | null;
  /**
   * Which side of the car the section's panel sits on. The car always has the whole stage and the
   * panel lies over one half of it, so the view decides where the car is. Left out: `left`.
   */
  panelSide?: "left" | "right";
}

export interface CarRailItem {
  id: string;
  label: string;
  active: boolean;
}

/** The section to show: the one asked for, or the first when that id is unknown. */
export function activeSection<S extends CarSectionMeta>(sections: readonly S[], id: string | null): S | null {
  return sections.find((section) => section.id === id) ?? sections[0] ?? null;
}

export function sectionRail<K extends string>(
  sections: readonly CarSectionMeta<K>[],
  activeId: string | null,
  translate: (key: K) => string,
): CarRailItem[] {
  const active = activeSection(sections, activeId);
  return sections.map((section) => ({
    id: section.id,
    label: translate(section.labelKey),
    active: section === active,
  }));
}

/** Ids that appear more than once: a list of sections must have none. */
export function duplicateSectionIds(sections: readonly CarSectionMeta[]): string[] {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const { id } of sections) (seen.has(id) ? twice : seen).add(id);
  return [...twice];
}

/** What the stage does for a spec: where the camera flies, which parts stand out, whether it turns. */
export interface StageTarget {
  pose: CameraPose;
  highlight: readonly PartId[];
  open: readonly OpeningId[];
  still: boolean;
}

export function viewPose(view: StageView): CameraPose {
  if ("subject" in view) return SUBJECTS[view.subject].view;
  if ("preset" in view) return PRESETS[view.preset];
  return view.pose;
}

/**
 * A section's stage, with the view its panel may have asked for instead (`override`). The panel
 * moves the camera; what stands out is the section's `highlight` when it gave one, otherwise the
 * parts of the subject being looked at.
 */
export function stageTarget(spec: CarStageSpec, override: StageView | null = null): StageTarget {
  const view = override ?? spec.view;
  const highlight = spec.highlight ?? ("subject" in view ? SUBJECTS[view.subject].parts : []);
  return { pose: viewPose(view), highlight, open: spec.open ?? [], still: spec.still ?? false };
}

/** What is open on the model: what the car reports open, and what the section holds open. */
export function shownOpen(car: Record<OpeningId, boolean>, held: readonly OpeningId[]): Record<OpeningId, boolean> {
  if (held.length === 0) return car;
  const open = { ...car };
  for (const id of held) open[id] = true;
  return open;
}

/** How each part that is not plain should look: a problem shows over a part that merely stands out. */
export function partTones(highlight: readonly PartId[], problems: readonly PartId[]): Map<PartId, Tone> {
  const tones = new Map<PartId, Tone>();
  for (const id of highlight) tones.set(id, "accent");
  for (const id of problems) tones.set(id, "warning");
  return tones;
}

/** Going from one set of tones to the next: only the parts whose tone changes, with their new tone. */
export function toneChanges(from: ReadonlyMap<PartId, Tone>, to: ReadonlyMap<PartId, Tone>): [PartId, Tone][] {
  const changes: [PartId, Tone][] = [];
  for (const [id, tone] of to) if (from.get(id) !== tone) changes.push([id, tone]);
  for (const id of from.keys()) if (!to.has(id)) changes.push([id, "normal"]);
  return changes;
}
