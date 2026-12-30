import { asElementId, executeCommand, fieldProviderRegistry, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { createPolicyContext, createUnavailablePolicyContext, type LookupTable } from "@permitzip/bim-kernel/policy";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { activePackSet, runPackLint } from "@permitzip/bim-pack";
import {
  BEAM_SERVICEABILITY_RULE_ID,
  STRUCTURAL_CODE_OF_RECORD_KEY,
  STRUCTURAL_DEFLECTION_LIMITS_SLOT,
  evaluateBeamServiceability,
  validateStructuralDeflectionTable,
} from "../src";
import { twoBayFrame } from "./two-bay-frame";

const BEAM_B2 = asElementId("B2");

function sampleTable(liveDenom: number, extra: { readonly totalDenom?: number; readonly codeEdition?: string } = {}): LookupTable {
  const columns = [
    { key: "member_application", label: "Application" },
    { key: "load_case", label: "Load Case" },
    { key: "max_ratio_denominator", label: "L/n" },
    ...(extra.codeEdition ? [{ key: "code_edition", label: "Edition" }] : []),
  ];
  const rows: (string | number | null)[][] = [
    ["floor", "live", liveDenom, ...(extra.codeEdition ? [extra.codeEdition] : [])],
    ...(extra.totalDenom !== undefined ? [["floor", "total", extra.totalDenom, ...(extra.codeEdition ? [extra.codeEdition] : [])]] : []),
  ];
  return {
    id: "project:deflection_limits",
    slot: STRUCTURAL_DEFLECTION_LIMITS_SLOT,
    name: "Synthetic Deflection Table",
    columns,
    rows,
    citation: { source: "Synthetic Firm Policy", section: "Table 1" },
  };
}

function beamFrame(opts: { readonly includeCode?: boolean; readonly beamClassId?: string; readonly creepFactor?: number } = {}): ModelState {
  let model = twoBayFrame();
  const beam = model.elements[BEAM_B2];
  if (beam?.kind === "beam") {
    model = {
      ...model,
      elements: {
        ...model.elements,
        [BEAM_B2]: {
          ...beam,
          ...(opts.beamClassId ? { classId: opts.beamClassId } : {}),
          values: {
            ...(beam.values ?? {}),
            "struct.elastic_modulus": 29_000,
            "struct.serviceability.member_application": "floor",
            ...(opts.creepFactor !== undefined ? { "struct.serviceability.creep_factor": opts.creepFactor } : {}),
          },
        },
      },
    };
  }
  if (opts.includeCode) {
    const cmd: Command = {
      type: "record_determination",
      determinationId: "det-code-struct",
      subject: { kind: "model" },
      key: STRUCTURAL_CODE_OF_RECORD_KEY,
      title: "Structural Code of Record",
      value: "IBC 2024",
      status: "recorded",
      reasoning: "Synthetic test",
      decidedBy: "Test Engineer",
      confidence: "high",
      inputs: [
        { key: "instrument", value: "IBC" },
        { key: "edition", value: "2024" },
      ],
    };
    const r = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
    if (!r.ok) throw new Error(r.error.message);
    model = r.model;
  }
  return model;
}

describe("Structural serviceability pack unit tests", () => {
  it("validates struct.deflection_limits tables strictly", () => {
    expect(validateStructuralDeflectionTable(sampleTable(360))).toEqual([]);
    expect(validateStructuralDeflectionTable(sampleTable(-10)).length).toBeGreaterThan(0);
    const dup = sampleTable(360);
    expect(validateStructuralDeflectionTable({ ...dup, rows: [...dup.rows, ...dup.rows] }).length).toBeGreaterThan(0);
  });

  it("reports explicit missing-data states and live pass/fail recalculation via FieldReadContext and Schedule v2", () => {
    const model = beamFrame({ includeCode: true });
    const beam = model.elements[BEAM_B2];
    if (!beam) throw new Error("missing B2");

    expect(evaluateBeamServiceability(model.elements, beam, undefined).missingDataState).toBe("unavailable_library");
    expect(
      evaluateBeamServiceability(model.elements, beam, createUnavailablePolicyContext({ scopeKey: "project:x" })).missingDataState,
    ).toBe("unavailable_library");
    expect(
      evaluateBeamServiceability(model.elements, beam, createPolicyContext({ scopeKey: "project:x", availability: "ready" })).missingDataState,
    ).toBe("missing_table");

    const passPol = createPolicyContext({
      scopeKey: "project:x",
      lookupTables: { project: [sampleTable(180, { codeEdition: "IBC 2024" })] },
    });
    const failPol = createPolicyContext({
      scopeKey: "project:x",
      lookupTables: { project: [sampleTable(2500, { codeEdition: "IBC 2024" })] },
    });

    expect(evaluateBeamServiceability(model.elements, beam, passPol).status).toBe("pass");
    expect(evaluateBeamServiceability(model.elements, beam, failPol).status).toBe("fail");

    // Pack lint harness runs BEAM_SERVICEABILITY_RULE cleanly with and without policy
    const packSet = activePackSet();
    const noPolicyFindings = runPackLint(model, packSet, { ids: [BEAM_B2] }).filter((f) => f.rule === BEAM_SERVICEABILITY_RULE_ID);
    expect(noPolicyFindings.some((f) => f.elementIds.includes(BEAM_B2) && f.severity === "warning")).toBe(true);
    const passFindings = runPackLint(model, packSet, { ids: [BEAM_B2], policy: passPol }).filter((f) => f.rule === BEAM_SERVICEABILITY_RULE_ID);
    expect(passFindings.filter((f) => f.elementIds.includes(BEAM_B2))).toHaveLength(0);
    const failFindings = runPackLint(model, packSet, { ids: [BEAM_B2], policy: failPol }).filter((f) => f.rule === BEAM_SERVICEABILITY_RULE_ID);
    expect(failFindings.some((f) => f.elementIds.includes(BEAM_B2) && f.severity === "error")).toBe(true);

    const statusField = fieldProviderRegistry().field("struct.beam_steel", "serviceability_status");
    expect(statusField?.read?.(beam, { elements: model.elements, policy: passPol })).toBe("Pass");
    expect(statusField?.read?.(beam, { elements: model.elements, policy: failPol })).toBe("Fail");

    const sched = openScheduleWithFallback(
      model,
      {
        name: "Beams",
        source: { kind: "classes", classes: ["struct.beam"], includeSubclasses: true },
        columns: [{ id: "status", kind: "field", path: "serviceability_status", heading: "STATUS" }],
        filters: [],
        sort: [],
        groups: [],
        grandTotals: false,
        itemize: true,
        presentation: { kind: "list" },
        display: { textSizeMm: 2.3, emptyText: "NONE" },
      },
      { viewId: "v1", revision: 1, policy: passPol },
    );
    const patch = sched.apply({ model, revision: 1, changedIds: [], policy: failPol });
    expect(patch.upserts.some((u) => u.elementId === BEAM_B2 && u.values.status === "Fail")).toBe(true);
  });
});
