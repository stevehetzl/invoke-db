# The pipeline's workflows

Covers how `.github/workflows/` moves an issue to production. A table of every workflow, its secrets
and its alerts: `docs/OPERATIONS.md` "Delivery". Deploys: `deploy/README.md`.

`agent-queue`, `implement`, `review`, `automerge`, `revise`, `repair`, `resolve`, `security-fix`,
`deps-update` and `triage` are thin callers of the reusable workflows in
[stevehetzl/agent-pipeline](https://github.com/stevehetzl/agent-pipeline), pinned to `@v1`. The
comment at the top of each file there is its full description. Change how they work there, and try it
in one repo before `v1` moves. InvokeDB's settings are the callers' `with:` inputs. `ci.yml`,
`cd.yml` and `e2e.yml` live here.

## Tokens and CI

- **A push with the workflow token starts no CI, and a dispatched CI run doesn't count toward a PR's
  required checks** (#40, #42). So workflows where Claude pushes check out with
  `persist-credentials: false`, and the push uses the Claude app's token.
- A branch with no PR gets no CI. A Markdown-only push to `main` runs none and doesn't deploy (#51).
- **A PR that changes `review.yml` gets no Claude review**: the action refuses to run when the
  workflow differs from `main`'s.

## The queue

- It starts one issue at a time, in board order. The next starts when that PR merges or is parked
  (`needs-owner`, `hold`). `Blocked by #5` in an issue's body makes it wait.
- A stuck issue or PR gets `agent-stuck` (no PR, failed CI, 2 hours idle, or review changes after the
  last round) and the queue moves on, but it holds once two agent PRs are stuck.
- Closing an agent PR without merging marks its issue `agent-stuck`. Removing the label is a retry.
- Only issues the owner opened, or the Claude app opened and the owner labelled `agent`, are worked
  (and the two kinds below). The agent sees the body and the owner's comments only, because anyone
  can comment on a public repo.
- `agent-found` bugs and documentation are queued by themselves (#196). Everything else, and anything
  labelled `security`, waits for the owner to add `agent`.
- `triage.yml` closes the `error-report` issues from error tracking, queues them (rewritten, labelled
  `triaged` and `agent`, never with `security`) or leaves them to the owner (`you`). Their text comes
  from the public, so it is untrusted, and no person need have read it first.

## After the PR

- **Auto-merge:** a merge refused because `main` just moved is tried again on every push to `main`
  (#353).
- **Revise:** at most two rounds per PR, then `agent-stuck`. A finding is fixed or answered in its
  thread; an answered point isn't raised again. On the owner's own PRs it runs only with `agent-fix`
  or by hand. On a Dependabot PR it fixes or declines the update, and never sees the PR's body, which
  quotes upstream text (#89).
- **Repair:** on an agent PR it pushes the fix onto that branch (#135). Anywhere else, and after 2
  pushes or once the PR is `agent-stuck`, it opens a `claude/fix-*` PR, so a failing fix can't loop.
  If the cause isn't in the code it opens an issue: treat it like any other bug.
- **Resolve:** merges `main` into a conflicting PR, one attempt per PR per `main` commit. It covers
  agent, repair, Dependabot, `deps/*` and `security/*` PRs, and the owner's own; `no-resolve` opts
  one out.

## Dependencies and security

- Monthly, `deps-update.yml` opens a minor and a majors PR, following `docs/DEPENDENCY_PINS.md`. A
  major that fails is dropped and tried again next month.
- Dependabot opens only npm security PRs and Actions updates. **Never use `@dependabot ignore`.**
- `security-fix.yml` fixes CodeQL alerts, or dismisses a false positive with a reason (#104, #124).
- **Leaked secrets are never automated:** only the owner can rotate a credential.
