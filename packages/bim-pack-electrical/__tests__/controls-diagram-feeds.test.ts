/** @jest-environment node */
import { diagramHintsSchema } from "@permitzip/bim-kernel";
import { Building } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { layoutLightingControlsDiagram, lightingControlsDiagramGraph } from "../src/diagrams/controls-diagram";

function controls(withFeeds = true) {
  const b = new Building();
  for (const leg of ["a", "b", "c"]) {
    b.place("light-" + leg, "light", { voltage: 120, load_va: 30, "electrical.switch_leg": leg });
  }
  // Deliberately reverse the panel and zone ordering. Zone C has no circuit.
  if (withFeeds) for (const [leg, panel] of [["a", "LP-2"], ["b", "LP-1"]] as const) {
    b.place(panel, "panel208", { panel_name: panel });
    b.ok({ type: "create_service_link", linkId: "branch-" + leg, sourceId: panel, positions: [1], members: [{ elementId: "light-" + leg }] });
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
