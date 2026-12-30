'use client'

import { useId, useState } from 'react'
import { branchApprovalsOf, branchReviewRulesOf, branchReviewRulesSchema, sameBranchReviewRules,
  MAX_BRANCH_REVIEW_RULES, MAX_BRANCH_REVIEW_PATTERN_LENGTH, type BranchReviewRule, type BranchApprovals, type ModelState } from '@permitzip/bim-kernel'
import { Alert, AlertDescription, Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Field, Input, Label, NativeSelect } from '@permitzip/bim-ui'
import { usePortalContainer } from '../../ui/overlay-boundary'

export interface BranchApprovalControl {
  /** The confirmed Main model only. A preview or a branch snapshot can carry a different rule. */
  readonly main: ModelState
  readonly pending: boolean
  readonly submit: (rule: BranchApprovals, rules?: readonly BranchReviewRule[]) => string | null
}

export function BranchApprovalDialog({ main, pending, submit, onClose }: BranchApprovalControl & { onClose: () => void }) {
  const portal = usePortalContainer()
  const id = useId()
  const current = branchApprovalsOf(main.settings)
  const [draft, setDraft] = useState<{ revision: number; rule: BranchApprovals; rules: readonly BranchReviewRule[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const stale = draft && draft.revision !== main.revision
  const choice = draft && !stale ? draft.rule : current
  const unattended = choice === 'none'
  const saved = branchReviewRulesOf(main.settings)
  const rules = draft && !stale ? draft.rules : saved
  const changed = !sameBranchReviewRules(saved, rules)
  const invalid = !branchReviewRulesSchema.safeParse(rules).success
  const disabled = pending || invalid || (!changed && choice === current)
  function update(next: readonly BranchReviewRule[], rule = choice) {
    setError(null)
    setDraft({ rule, revision: main.revision, rules: next })
  }
  function replaceAt(index: number, next: BranchReviewRule) {
    update(rules.map((item, i) => i === index ? next : item))
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent container={portal}>
        <DialogHeader>
          <DialogTitle>Branch approvals</DialogTitle>
          <DialogDescription>Choose how agents work on development branches. Editing Main, closing a branch, exports and sign-offs still require approval.</DialogDescription>
        </DialogHeader>
        <p className="text-sm font-medium">Saved rule on Main · Rev {main.revision} · {current === 'none' ? 'unattended work allowed' : 'approval at each step'}</p>
        <Field>
          <Label htmlFor={id}>Agent work on development branches</Label>
          <NativeSelect id={id} value={choice} disabled={pending} onChange={(event) => {
            update(rules, event.currentTarget.value === 'none' ? 'none' : 'each_step')
          }}>
            <option value="each_step">Ask at each step (default)</option>
            <option value="none">Allow unattended work</option>
          </NativeSelect>
        </Field>
        {unattended && <Alert variant="destructive"><AlertDescription>
          Authorized editors’ agents can edit and delete model elements, merge between branches and rebase without asking each time. This includes future eligible branches. Private, shop and submittal copies still require approval.
        </AlertDescription></Alert>}
        <section className="flex flex-col gap-2" aria-label="Submit for review">
          <p className="text-sm font-medium">Submit for review</p>
          <p className="text-sm">First match wins. Names are case-sensitive. Use * for any text or ? for one character. Unmatched branches ask each time.</p>
          <div className="max-h-44 overflow-y-auto">
            {rules.map((rule, index) => (
              <div key={index} className="flex flex-wrap items-center gap-2 py-1">
                <Input aria-label={`Source branch ${index + 1}`} className="min-w-32 flex-1"
                  value={rule.pattern} maxLength={MAX_BRANCH_REVIEW_PATTERN_LENGTH} placeholder="design/*"
                  disabled={pending} onChange={(event) => replaceAt(index, { ...rule, pattern: event.currentTarget.value })} />
                <div className="flex items-center gap-2">
                  <NativeSelect className="w-auto" aria-label={`Review action ${index + 1}`} value={rule.approvals} disabled={pending}
                    onChange={(event) => replaceAt(index, { ...rule, approvals: event.currentTarget.value === 'none' ? 'none' : 'each_step' })}>
                    <option value="each_step">Ask each time</option>
                    <option value="none">Auto-submit</option>
                  </NativeSelect>
                  <Button variant="ghost" size="sm" aria-label={`Remove rule ${index + 1}`} disabled={pending}
                    onClick={() => update(rules.filter((_, i) => i !== index))}>Remove</Button>
                </div>
              </div>
            ))}
          </div>
          {invalid && <p role="alert">Enter a branch name or pattern without spaces at the start or end.</p>}
          <Button className="self-start" size="sm" variant="outline" disabled={pending || rules.length >= MAX_BRANCH_REVIEW_RULES}
            onClick={() => update([...rules, { pattern: '', approvals: 'each_step' }])}>Add rule</Button>
          <p className="text-sm">Auto-submit lets agents open reviews without asking. New saves update those reviews. Merge approval stays separate.</p>
        </section>
        {pending ? <p role="status">Waiting for Main to confirm your edits…</p> : stale ? <p role="alert">Main changed. Review the saved rule and choose again.</p> : error && <p role="alert">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button disabled={disabled} onClick={() => {
            if (disabled) return
            const refusal = changed ? submit(choice, rules) : submit(choice)
            setError(refusal)
            setDraft(null)
          }}>{changed ? 'Save rules' : unattended ? 'Allow unattended work' : 'Require approval at each step'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
