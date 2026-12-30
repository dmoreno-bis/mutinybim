/** @jest-environment node */
import { diagramHintsSchema } from "@permitzip/bim-kernel";
import { Building } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { layoutLightingControlsDiagram, lightingControlsDiagramGraph } from "../src/diagrams/controls-diagram";

function controls(withFeeds = true, shared = false) {
  const b = new Building();
  for (const leg of ["a", "b", "c"]) {
    b.place("light-" + leg, "light", { voltage: 120, load_va: 30, "electrical.switch_leg": leg });
  }
  // Deliberately reverse the panel and zone ordering. Zone C has no circuit.
  if (withFeeds) for (const [leg, panel] of [["a", "LP-2"], ["b", "LP-1"]] as const) {
    b.place(panel, "panel208", { panel_name: panel });
    b.ok({ type: "create_service_link", linkId: "branch-" + leg, sourceId: panel, positions: [1], members: [{ elementId: "light-" + leg }] });
  }
  if (shared) {
    b.place("extra", "light", { voltage: 120, load_va: 30, "electrical.switch_leg": "a" });
    b.ok({ type: "create_service_link", linkId: "extra-branch", sourceId: "LP-1", positions: [3], members: [{ elementId: "extra" }] });
  }
  const hints = diagramHintsSchema.parse({});
  const { elements } = b.head;
  const graph = lightingControlsDiagramGraph(elements, hints);
  const drawing = layoutLightingControlsDiagram({ elements, graph, hints, roots: graph.roots });
  return { graph, drawing };
}

it("puts each zone under its own panel and leaves the unfed zone at the root", () => {
  const { graph } = controls();
  expect(graph.roots.map(node => [node.id, node.children.map(child => child.id)])).toEqual([
    ["LP-1", ["zone:b"]],
    ["LP-2", ["zone:a"]],
    ["zone:c", []],
  ]);
});

it("draws breaker taps only for zones with a modeled panel feed", () => {
  const { drawing } = controls();
  const busY = drawing.entries!["LP-1"]!.y;
  const taps = drawing.items.flatMap(item => item.shape === "line" && item.nodeId.startsWith("zone:") && item.points[1].y === busY
    ? [[item.nodeId, item.points[0].x]] : []);
  expect(taps).toEqual([["zone:a", drawing.entries!["LP-2"]!.x], ["zone:b", drawing.entries!["LP-1"]!.x]]);
});

it("keeps the zone cards without inventing a panel or voltage for an unwired design", () => {
  const { drawing } = controls(false);
  expect(drawing.nodes.map(node => node.id)).toEqual(["zone:a", "zone:b", "zone:c"]);
  expect(drawing.items.filter(item => item.shape === "text" && item.lines.some(line => line.text === "CKT TBD"))).toHaveLength(3);
});

it("keeps one zone card and shows both supplies without tying the panels together", () => {
  const { graph, drawing } = controls(true, true);
  const shared = graph.roots.find(node => node.id === "zone:a");
  expect(shared?.lines).toContainEqual({ text: "FEEDS: LP-1, LP-2" });
  expect(drawing.nodes.filter(node => node.id === "zone:a")).toHaveLength(1);
  const busY = drawing.entries!["LP-1"]!.y;
  const taps = drawing.items.flatMap(item => item.shape === "line" && item.nodeId === "zone:a" && item.points[1].y === busY
    ? [item.points[0].x] : []);
  expect(taps).toHaveLength(2);
  expect(Math.min(...taps)).toBeLessThan(drawing.entries!["LP-1"]!.x);
  expect(taps).toContain(drawing.entries!["LP-2"]!.x);
  const ends = drawing.items.flatMap(item => item.nodeId === "zone:a" && (item.shape === "line" || item.shape === "polyline") &&
    item.points.at(-1)?.y === drawing.entries!["zone:a"]!.y && item.points[0].y === busY ? [item.points.at(-1)!.x] : []);
  expect(new Set(ends).size).toBe(2);
});
