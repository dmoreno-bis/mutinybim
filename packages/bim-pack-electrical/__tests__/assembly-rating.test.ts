/** @jest-environment node */
import { strict as assert } from "node:assert";
import { Building, distributionType } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { faultCurrentAt } from "../src/calc/fault-current";
import { ELECTRICAL_FIELD_RESOLVER } from "../src/fields/electrical-resolver";

test("a required or verified assembly rating cannot satisfy the interrupting check", () => {
  for (const family of ["Switchboard", "Panelboard"]) {
    for (const aic of [0, 10_000, 65_000]) {
      const b = new Building();
      const base = distributionType(family, "800A 480Y/277V", 480, "3", 30, 800, "800A MCB");
      const values = { sccr: 65_000, required_sccr_ka: 65, verified_sccr_ka: 85, available_fault_current: 22_000, ...(aic ? { aic } : {}) };
      const params = Object.keys(values).map(name => ({ name, label: name, kind: "number" as const, min: 0 }));
      b.ok({ type: "place_part", partId: "p", typeId: "t", partType: { ...base, instanceParams: [...base.instanceParams, ...params] },
        levelId: "lvl-1", position: { x: 0, y: 0 }, mark: "P", values: { panel_name: "P", ...values } });
      const field = (path: string) => ELECTRICAL_FIELD_RESOLVER.resolve(b.head.elements, "p", path, {}, 0)?.text;
      assert.equal(field("kaic"), aic ? aic / 1000 + " kAIC" : "");
      assert.equal(field("required_sccr_ka"), "65 kA SCCR required");
      assert.equal(field("verified_sccr_ka"), "85 kA SCCR verified");
      assert.match(field("rating_review") ?? "", /legacy SCCR/);
      assert.equal(faultCurrentAt(b.head.elements, "p")?.passes, aic ? aic >= 22_000 : null);
    }
  }
});
