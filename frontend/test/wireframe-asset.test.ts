import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import {
  ANCHOR_IDS, CONTRACT_VERSION, LIGHT_IDS, OPENING_IDS, PART_IDS, SENSOR_BANDS, SENSOR_IDS, SUBJECTS, WHEEL_IDS, ZONE_IDS,
} from "@/lib/wireframe/manifest";
import { parseLineRole, SOLID_LOOKS } from "@/lib/wireframe/style";

interface GltfNode {
  name: string;
  children?: number[];
  mesh?: number;
  extras?: Record<string, unknown>;
}

/** The JSON chunk of the glb the app ships (a glb is: 12-byte header, then length + type + bytes per chunk). */
function readGlb(): { nodes: GltfNode[] } {
  const glb = readFileSync(new URL("../public/models/grand_modus.glb", import.meta.url));
  assert.equal(glb.toString("latin1", 0, 4), "glTF");
  assert.equal(glb.toString("latin1", 16, 20), "JSON");
  return JSON.parse(glb.toString("utf8", 20, 20 + glb.readUInt32LE(12))) as { nodes: GltfNode[] };
}

describe("the shipped car model against the manifest the renderer is typed by", () => {
  const { nodes } = readGlb();
  const root = nodes.find((n) => n.name === "GrandModus")!;
  // a part is a child of the car, or of the part it is fixed to (a mirror on its door)
  const isPart = (n: GltfNode) => typeof n.extras?.kind === "string";
  const partsUnder = (n: GltfNode): GltfNode[] =>
    (n.children ?? []).map((i) => nodes[i]).filter(isPart).flatMap((p) => [p, ...partsUnder(p)]);
  const parts = partsUnder(root);
  const byName = new Map(parts.map((p) => [p.name, p]));
  const ofKind = (...kinds: string[]) => parts.filter((p) => kinds.includes(String(p.extras?.kind))).map((p) => p.name).sort();

  test("the contract version matches", () => {
    assert.equal(root.extras?.contract_version, CONTRACT_VERSION);
  });

  test("every id of the manifest is a node of the model, and every node is in the manifest", () => {
    assert.deepEqual([...PART_IDS, ...ZONE_IDS, ...ANCHOR_IDS].sort(), parts.map((p) => p.name).sort());
    assert.deepEqual([...OPENING_IDS].sort(), ofKind("opening"));
    assert.deepEqual([...LIGHT_IDS].sort(), ofKind("light"));
    assert.deepEqual([...WHEEL_IDS].sort(), ofKind("wheel"));
    assert.deepEqual([...SENSOR_IDS].sort(), ofKind("sensor"));
    assert.deepEqual([...ANCHOR_IDS].sort(), ofKind("anchor"));
  });

  test("every opening has a hinge, every sensor its three bands and a direction, every anchor a direction", () => {
    for (const id of OPENING_IDS) assert.ok(byName.get(id)?.extras?.hinge, id);
    for (const id of SENSOR_IDS) {
      assert.equal((byName.get(id)?.extras?.direction as number[]).length, 3, id);
      for (const band of SENSOR_BANDS) {
        const zone = byName.get(`${id.replace("sensor_", "zone_")}_${band}`);
        assert.deepEqual([zone?.extras?.sensor, zone?.extras?.band], [id, band]);
      }
    }
    for (const id of ANCHOR_IDS) assert.equal((byName.get(id)?.extras?.direction as number[]).length, 3, id);
  });

  test("every drawable part has geometry, in line roles and materials the renderer knows", () => {
    for (const id of [...PART_IDS, ...ZONE_IDS]) {
      const children = (byName.get(id)?.children ?? []).map((i) => nodes[i]).filter((c) => !isPart(c));
      assert.ok(children.length > 0, `${id} is empty`);
      for (const c of children) {
        const role = c.extras?.wire_role;
        if (role === "surface") assert.ok(String(c.extras?.material) in SOLID_LOOKS, `${c.name}: unknown material`);
        else assert.ok(parseLineRole(role), `${c.name}: unknown line role`);
      }
    }
  });

  test("each mirror rides on its front door, and its repeater lights with that side's indicator", () => {
    for (const side of ["l", "r"]) {
      const under = (id: string) => (byName.get(id)?.children ?? []).map((i) => nodes[i].name);
      assert.ok(under(`door_f${side}`).includes(`mirror_${side}`), `mirror_${side} is not on door_f${side}`);
      assert.ok(under(`mirror_${side}`).includes(`repeater_${side}`), `repeater_${side} is not on mirror_${side}`);
      assert.equal(byName.get(`repeater_${side}`)?.extras?.light, `indicator_${side}`);
    }
    for (const lamp of ofKind("lamp")) assert.ok((LIGHT_IDS as readonly string[]).includes(String(byName.get(lamp)?.extras?.light)), lamp);
  });

  test("every subject is about parts that exist", () => {
    for (const [name, subject] of Object.entries(SUBJECTS)) {
      for (const id of subject.parts) assert.ok(byName.has(id), `${name}: ${id}`);
    }
  });
});
