# Poser3D real-world validation and repair harness

This harness is the staged end-to-end validation system for Poser3D. It is built to answer two different questions:

1. Does Poser3D still pass its deterministic synthetic regression suite?
2. Do real third-party GLB assets expose product failures that synthetic fixtures hide?

The harness is **staged but not self-starting**. Running the module without `--execute` only writes the plan and prints the commands. Browser validation starts only when `--execute` is explicitly supplied.

## Safety model

- Real GLB binaries are **not committed** to this repository.
- `tools/realworld_validation/assets.manifest.json` pins every fixture by HTTPS URL, byte size, SHA-256, license, use profile, and provenance.
- Downloaded files live outside the repo in `~/.cache/poser3d-realworld` by default. Override with `POSER3D_REALWORLD_CACHE` or `--cache-root`.
- Downloads are atomic and are accepted only when size and SHA-256 match exactly.
- Optional license-restricted fixtures are isolated in the `extended` profile.
- The browser talks only to a local mock host on `127.0.0.1`; it does not contact asset CDNs during test execution.
- Run artifacts go to `artifacts/realworld_validation/`, which is gitignored.
- Secrets-like keys are redacted in structured logs.
- The repair loop never commits, pushes, resets, rebases, or rewrites git state. If a repair command changes `HEAD`, changes the git index, or deletes tracked files without explicit permission, the loop quarantines the run.

## Profiles

| Profile | Purpose |
|---|---|
| `core` | Fast real-world regression: ingest, animation, morphs, static props, auto-rigging, scene objects, constraints, timeline, BVH, editor surface |
| `full` | Core plus dense/adversarial stress and low-poly adversarial humanoid validation |
| `stress` | Dense mesh, large morph/adversarial performance and stability scenarios |
| `adversarial` | Inputs intended to expose false-positive classification or catastrophic failure modes |
| `extended` | Optional license-restricted Duck and BrainStem fixtures; never run accidentally |

## Quick commands

Run from the repository root.

### Stage only; do not test

```bash
python3 -m tools.realworld_validation.runner --profiles core
python3 -m tools.realworld_validation.repair_loop --profiles core
```

or:

```bash
tools/realworld_validation/stage_realworld_validation.sh core
```

### Validate prerequisites only

```bash
python3 -m tools.realworld_validation.runner --profiles core --preflight-only
```

This checks the manifest, fixture cache, frontend files, scenario registry, Python Playwright install, and Chromium executable. It does not run browser scenarios.

### Fetch pinned fixtures

```bash
python3 -m tools.realworld_validation.asset_manager fetch --profiles core
```

Each machine must fetch once explicitly; the harness then verifies the cache offline before every run.

### Execute validation once, without repair

```bash
python3 -m tools.realworld_validation.runner --profiles core --execute --fetch
```

or:

```bash
tools/realworld_validation/run_realworld_validation.sh
```

Useful variants:

```bash
# Only one scenario
python3 -m tools.realworld_validation.runner \
  --scenarios rw.autorig.cesium_stripped_end_to_end \
  --execute --fetch

# Full dense/adversarial profile
python3 -m tools.realworld_validation.runner --profiles full --execute --fetch

# Optional license-restricted sample assets
python3 -m tools.realworld_validation.runner --profiles extended --execute --fetch

# Skip the existing 45-test synthetic baseline when iterating on one scenario
python3 -m tools.realworld_validation.runner --profiles core --execute --baseline off
```

### Execute the bounded validation/repair loop

```bash
python3 -m tools.realworld_validation.repair_loop \
  --profiles core \
  --execute \
  --fetch \
  --max-iterations 3
```

or:

```bash
tools/realworld_validation/repair_realworld_validation.sh
```

The loop is bounded and evidence-driven:

1. Run the synthetic baseline and real-world scenarios.
2. Read `report.json` and derive stable failure fingerprints.
3. Perform deterministic environment repairs when safe:
   - missing/corrupt fixtures: re-download and hash-verify, only when `--fetch` is explicit;
   - missing Chromium: install Playwright Chromium, only when `--allow-environment-repair` is explicit.
4. For product/source failures, invoke an explicitly configured local semantic repair command.
5. Validate again after repair.
6. Quarantine repeated fingerprints, no-op loops, git safety violations, and runs exceeding the iteration cap.

Semantic repair is intentionally not hard-coded. Provide a local repair command through `--repair-command` or `POSER3D_REALWORLD_REPAIR_COMMAND`. The command receives:

- `POSER3D_REPAIR_ITERATION`
- `POSER3D_REPAIR_REPORT`
- `POSER3D_REPAIR_FAILURE_CLASSES`
- `POSER3D_REPAIR_FINGERPRINTS`
- `POSER3D_REPAIR_ARTIFACT_ROOT`
- `POSER3D_REPO_ROOT`

Example shape:

```bash
python3 -m tools.realworld_validation.repair_loop \
  --profiles core \
  --execute \
  --fetch \
  --repair-command 'python3 /absolute/path/to/local_repair_agent.py'
```

The repair command may edit source files, but it must not commit, stage, push, reset, rebase, or delete tracked files unless `--allow-deletions` is explicitly supplied. A zero exit means the repair completed; the loop always reruns validation instead of trusting the command.

## Coverage model

The coverage matrix is in `tools/realworld_validation/coverage.py` and is emitted to each run as `coverage.json` plus the HTML report.

Evidence levels:

- `strong`: covered by a real-world scenario that passed in this execution plus synthetic/unit evidence that passed in this execution
- `realworld-only`: covered by this harness in this execution, without fast regression evidence that passed in this execution
- `synthetic-only`: fast regression evidence passed in this execution, but no real-world scenario for the feature passed in this execution
- `uncovered`: no executable evidence; this must be fixed before merging feature work

`realworld_scenarios` lists only scenarios that passed in the current run. `declared_realworld_scenarios`, `synthetic_tests_declared`, and `unit_tests_declared` preserve the broader registry mapping for auditability. Registry-only scenarios or tests must not make a row strong unless they actually passed in the execution being audited; `synthetic_tests_present` and `unit_tests_passed` are the counted fast evidence.

The runner executes the existing synthetic frontend suite first by default, so synthetic-only rows are still tested as part of a full harness run. For the complete audit profile, run `--profiles full,userlocal` on a machine that has the private local fixture overlay; that combined selection is what exercises every real-world feature row in one report.

When adding a feature:

1. Add or update a feature key in `coverage.py`.
2. Add a real-world scenario feature tag when applicable.
3. Add or reference executable evidence.
4. Do not use vague manual-only coverage as a substitute for an executable assertion.

## Scenario inventory

Core scenarios cover:

- real UI upload of CesiumMan, skinning/animation preservation, control-pass capture, and portable workflow metadata;
- RiggedFigure animation scrubbing and undo/redo state restoration;
- real morph-target GLB controls, exact mesh weights, reset, and workflow metadata;
- unskinned animated node-transform clips;
- Avocado, SheenChair, and ToyCar static-prop safety and material ingestion;
- stripped real CesiumMan geometry through the complete humanoid auto-rig pipeline;
- low-poly RiggedFigure adversarial auto-rig confidence reporting in `full`;
- stripped Fox geometry through assisted quadruped/nonhumanoid rigging;
- explicit reversible custom-chain rigging on a real static prop;
- timeline keyframes, motion/camera presets, serialization, batched sequence export, and optical flow;
- BVH file-input import, canonical retargeting, scrubbing, and workflow serialization;
- real prop + catalog furniture + hand attachment + metadata/lock workflow restore;
- editor framing, plan/grid/layout aids, lighting, render-camera, orthographic mode, materials, primitives, and capture behavior.

Stress/extended scenarios cover dense static meshes, large adversarial garment geometry, performance ceilings, morph behavior, and optional license-restricted rigged assets.

## Outputs

Each run creates:

```text
artifacts/realworld_validation/<run-id>/
  events.jsonl          # structured append-only event log, including every passed/failed assertion
  preflight.json
  coverage.json
  report.json           # machine summary used by repair recursion
  report.html           # human-readable report with per-scenario assertion counts and code provenance
  synthetic_baseline.log
  unit_baseline.log     # per-file fast unit evidence results used by coverage
  scenarios/<scenario>/
    worker_config.json
    worker_result.json
    worker_stdout.log
    worker_stderr.log
    details.json
    *.png
    trace.zip           # when tracing is enabled/retained
    video/*.webm        # when video is enabled/retained
```

Repair-loop runs additionally create:

```text
artifacts/realworld_validation/<loop-id>/
  repair_journal.json
  runner_iter<N>.log
  staged_repair_loop.json   # written by hold-before-execute staging
artifacts/realworld_validation/repair_memory.json
```

`repair_memory.json` is regression memory. It prevents infinite repair recursion by fingerprint, not by error text alone.

## Failure classes

Important classes include:

- `product_assertion`: Poser3D behavior violated a scenario expectation;
- `browser_timeout`: browser operation or scenario wait timed out;
- `unexpected_error`: harness or product exception requiring triage;
- `asset_missing` / `asset_integrity`: fixture cache is absent or corrupt;
- `browser_unavailable`: Playwright Chromium cannot be launched/found;
- `worker_timeout` / `worker_crashed`: scenario isolation failure;
- `synthetic_regression_failure`: existing deterministic frontend baseline failed;
- `preflight_failure`: execution prerequisites failed before scenarios.

## CI integration

Recommended CI shape once credentials/runner capacity exist:

```bash
python3 -m unittest discover -s tests/realworld_validation -v
python3 -m tools.realworld_validation.runner --profiles core --preflight-only
```

Full browser execution and repair recursion should not run in ordinary PR CI until the runtime cost is measured. A nightly or manually dispatched job is the right initial tier because the full harness intentionally includes the existing browser regression baseline plus real GLB scenarios.

## Private local fixtures

Public fixtures belong in `assets.manifest.json` with pinned HTTPS sources, exact sizes, SHA-256 hashes, license metadata, and cache-only validation. Private or unknown-provenance assets must not be committed or redistributed. They can be described in the untracked overlay `tools/realworld_validation/assets.local.json` using `source.type: "local"` and `redistribution: "cache-only"`; the file is intentionally ignored by git. User-local scenarios use the `userlocal` profile and run only when those private cache entries already exist:

```bash
python3 -m tools.realworld_validation.runner --profiles userlocal --execute --run-id userlocal-validation
```

The current private overlay covers SAM3D/MHR rig detection, complex control/deformation-rig bone mapping, real photo-pose estimator input, conservative classification across humanoid/creature/prop meshes, and a real clothed-humanoid auto-rig benchmark.

## Current validation state

The harness now has both public reproducible fixtures and a private local-only overlay. The default core profile includes the real Yedp fingered-rig posing, editor, output-control, host-contract, workflow-template, and auto-rig safety scenarios. User-local evidence remains machine-local unless the operator explicitly recreates the overlay.

The repair loop has executed successfully for the public core and full profiles. Latest strict combined evidence (`audit-final-0fd251d`, commit `0fd251d`): the synthetic frontend baseline passed 46/46 tests, the combined `full,userlocal` browser suite passed 23/23 scenarios with 379/379 assertions, and execution-scoped coverage reports 64/65 strong plus 1/65 realworld-only. The remaining automated non-strong row is `control_pack.backend_contract` because production ComfyUI-dependent backend tests skip on the Linux validation VM; those backend tests were run separately in the real Windows ComfyUI environment and passed, but out-of-runner evidence is not folded into the automated matrix.
