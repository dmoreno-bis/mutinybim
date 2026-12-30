import {
  asRevision, branchReviewApprovalsFor, branchReviewRulesOf, changedSettingsKeys, commandSchema,
  DEFAULT_SETTINGS, executeCommand, independentFork, planCommit, readModelSettings, threeWayMergeSettings,
  writeModelSettings, type Command, type ModelState,
} from "../src";

const rules = [
  { pattern: "work/private", approvals: "each_step" },
  { pattern: "work/*", approvals: "none" },
  { pattern: "Lot [2].?", approvals: "none" },
] as const;
const settings = { ...DEFAULT_SETTINGS, branchReviewRules: rules };
const main: ModelState = { modelId: "test", revision: asRevision(0), settings, elements: {}, connections: [] };
const clear = {
  type: "set_branch_approvals", approvals: "each_step", expected: "each_step",
  reviewRules: [], expectedReviewRules: rules,
} as const satisfies Command;

test("source names match in order, case sensitively, without treating punctuation as a regular expression", () => {
  expect(branchReviewApprovalsFor(undefined, "work/a")).toBe("each_step");
  const editOnly = { ...DEFAULT_SETTINGS, branchApprovals: "none" } as const;
  expect(branchReviewApprovalsFor(editOnly, "work/a")).toBe("each_step");
  for (const name of ["work/private", "Work/a", "xwork/a", "Lot 2.X", "Lot [2].AB", "Lot [2]."]) {
    expect(branchReviewApprovalsFor(settings, name)).toBe("each_step");
  }
  for (const name of ["work/", "work/a/b", "Lot [2].🛠"]) expect(branchReviewApprovalsFor(settings, name)).toBe("none");
  expect(branchReviewApprovalsFor({ branchReviewRules: [...rules].reverse() }, "work/private")).toBe("none");
  const any = { branchReviewRules: [{ pattern: "*", approvals: "none" }] } as const;
  for (const name of ["", "Main", "MAIN", " ", "x".repeat(81)]) expect(branchReviewApprovalsFor(any, name)).toBe("each_step");
});

test("a damaged or oversized list cannot grant partial permission", () => {
  const allow = { pattern: "*", approvals: "none" } as const;
  for (const pattern of ["", "  ", " *", "a\nb", "a".repeat(81)]) {
    const reviewRules = [allow, { ...allow, pattern }];
    expect(commandSchema.safeParse({ ...clear, reviewRules }).success).toBe(false);
    expect(branchReviewApprovalsFor({ branchReviewRules: reviewRules }, "x")).toBe("each_step");
  }
  const tooMany = Array.from({ length: 33 }, () => allow);
  expect(branchReviewApprovalsFor({ branchReviewRules: tooMany }, "x")).toBe("each_step");
  expect(() => readModelSettings({ ...settings, branchReviewRules: tooMany })).toThrow(/branchReviewRules/);
  expect(commandSchema.safeParse({ ...clear, reviewRules: [allow, { pattern: "X", approvals: "never" }] }).success).toBe(false);
});

test("the command checks the previous ordered rules, including when edit approvals stay the same", () => {
  expect(executeCommand(main, { ...clear, reviewRules: rules })).toMatchObject({ ok: false, error: { code: "invalid_value" } });
  expect(executeCommand(main, { ...clear, expectedReviewRules: [...rules].reverse() })).toMatchObject({ ok: false, error: { code: "conflict" } });
  expect(executeCommand(main, { ...clear, expectedReviewRules: undefined })).toMatchObject({ ok: false });
  expect(executeCommand({ ...main, modelId: "test~b1" }, clear)).toMatchObject({ ok: false, error: { code: "forbidden" } });
  const cleared = executeCommand(main, clear);
  expect(cleared.ok && branchReviewRulesOf(cleared.model.settings)).toEqual([]);
  const legacy = executeCommand(main, { type: "set_branch_approvals", expected: "each_step", approvals: "none" });
  expect(legacy.ok && branchReviewRulesOf(legacy.model.settings)).toEqual(rules);
});

test("history records changes but neither stale branches nor independent copies can grant permission", () => {
  expect(readModelSettings(writeModelSettings(settings))).toEqual(settings);
  expect(changedSettingsKeys(DEFAULT_SETTINGS, settings)).toEqual(["branchReviewRules"]);
  expect(branchReviewRulesOf(independentFork(main, "copy").settings)).toEqual([]);
  const merged = threeWayMergeSettings(DEFAULT_SETTINGS, DEFAULT_SETTINGS, { ...settings, unitSystem: "metric" });
  expect(merged.changedKeys).toEqual(["unitSystem"]);
  expect(merged.nextSettings?.branchReviewRules).toBeUndefined();
  expect(threeWayMergeSettings(settings, settings, DEFAULT_SETTINGS).nextSettings).toBeNull();
});

test("a branch cannot undo an inherited policy decision from Main", () => {
  const actor = { id: "u-1", name: "Manager", kind: "human" } as const;
  const saved = planCommit(main, [], { actor, command: clear, baseRevision: main.revision, idempotencyKey: "revoke" });
  if (!saved.ok) throw new Error(saved.error.message);
  const context = { actorId: actor.id, history: [saved.changeset] };
  const undo = { type: "undo", revision: saved.model.revision } as const;
  expect(executeCommand(saved.model, undo, context)).toMatchObject({ ok: true, model: { settings } });
  expect(executeCommand({ ...saved.model, modelId: "test~b1" }, undo, context)).toMatchObject({ ok: false, error: { code: "forbidden" } });
});
