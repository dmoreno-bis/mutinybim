import { z } from "zod";
import type { BranchApprovals, ModelSettings } from "./types";

/** Main's owner controls submission for review independently of edits or permission to merge. */
export type BranchReviewRule = {
  readonly pattern: string;
  readonly approvals: BranchApprovals;
};

export const MAX_BRANCH_REVIEW_RULES = 32;
export const MAX_BRANCH_REVIEW_PATTERN_LENGTH = 80; // Same bound as a hosted branch name.
export const branchApprovalsSchema = z.enum(["each_step", "none"]);
const pattern = z.string().min(1).max(MAX_BRANCH_REVIEW_PATTERN_LENGTH)
  .refine(value => value.trim() === value && !/\p{Cc}/u.test(value), "Remove leading or trailing spaces and control characters.");
export const branchReviewRulesSchema = z.array(z.strictObject({
  pattern, approvals: branchApprovalsSchema,
})).max(MAX_BRANCH_REVIEW_RULES).readonly();

type ReviewSettings = Pick<ModelSettings, "branchReviewRules">;

/** Never use the valid part of a malformed list. Even a later rule could have been a restriction. */
export function branchReviewRulesOf(settings: ReviewSettings | undefined): readonly BranchReviewRule[] {
  const rules = settings?.branchReviewRules;
  if (!Array.isArray(rules) || rules.length > MAX_BRANCH_REVIEW_RULES) return [];
  const checked = branchReviewRulesSchema.safeParse(rules);
  return checked.success ? checked.data : [];
}

export function sameBranchReviewRules(a: readonly BranchReviewRule[], b: readonly BranchReviewRule[]): boolean {
  return a.length === b.length && a.every((rule, i) => rule.pattern === b[i]?.pattern && rule.approvals === b[i]?.approvals);
}

// Try the shortest match for each star. On a miss only the last star can grow.
// At most pattern length × name length comparisons, with no dynamic regular expression.
function matches(pattern: string, name: readonly string[]): boolean {
  const tokens = [...pattern];
  let p = 0, n = 0, star = -1, retry = 0;
  while (n < name.length) {
    if (tokens[p] === "*") {
      star = p++;
      retry = n;
    } else if (tokens[p] === "?" || tokens[p] === name[n]) {
      p++;
      n++;
    } else if (star >= 0) {
      p = star + 1;
      n = ++retry;
    } else return false;
  }
  while (tokens[p] === "*") p++;
  return p === tokens.length;
}

/** Consult live Main settings and the verified source name. This never approves or lands a merge. */
export function branchReviewApprovalsFor(settings: ReviewSettings | undefined, sourceBranchName: string): BranchApprovals {
  if (!pattern.safeParse(sourceBranchName).success || sourceBranchName.toLowerCase() === "main") return "each_step";
  const name = [...sourceBranchName];
  return branchReviewRulesOf(settings).find(rule => matches(rule.pattern, name))?.approvals ?? "each_step";
}
