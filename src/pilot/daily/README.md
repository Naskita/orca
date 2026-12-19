# Project-scoped icon builds in Orca Chat

The Mac runs an audited Qt build script in a private staging directory. The paired WSL runtime receives four built assets for independent PNG and ICO validation. A preview also renders five seconds of H.264 in a separate namespace. No project checkout is required on the peer.

This integration uses the installed Orca CLI transport from the parent directory. It leaves the application bundle, user settings, existing pairing and ordinary chat defaults unchanged. The only supported project layout has serviceable Qt 6.10.3 and CPython 3.13 tools and a reviewed two-icon module. The policy accepts changes to six-digit colors within frozen SVG structures. A new script or a structural change requires a new review.

## Local installation layout

The local operator provisions a private directory named `home` next to a dedicated, nonsynchronized Orca folder. The Orca folder contains `run.py`, an empty `成品` directory and project-specific chat instructions. The operator supplies a fresh private `jobs` directory, a copy of `bridge.cjs` under `home/runtime`, and the worker and controller files under `home/runtime/daily`. The live binding and its receipts stay local.

- `project.json` records the reviewed checkout path and inode, commit, source and product digests, normalized SVG hashes and ordered tool digests from `mac_build.toolset`.
- `routes.json` has one existing paired WSL binding as expected by `bridge.cjs`. The worker requires a new private ordinary-user directory under `/var/tmp`, a client marker, a read-only decoy and a test canary. Deploy the two worker programs to that directory and verify their hashes before use.
- `pin.json` captures an independently verified audit of the worker sources, boot generation and binaries. `bound.sha256` is the hex digest of the canonical JSON array containing project, pin and routes in that order. `installed.json` maps the launcher and relative runtime paths to SHA-256 digests.
- Keep the binding and runtime outside the chat folder. The manifest detects drift. A process with unrestricted write access as the same user remains inside the trust boundary.

## Request contract

In the new folder, instruct Chat to map the desired result to exactly one invocation of `python3 -I -B run.py` with the arguments below. The client never supplies a path, a machine, a script body or an arbitrary shell command to the controller.

| Arguments          | Effect                                                               |
| ------------------ | -------------------------------------------------------------------- |
| `build original`   | Build six icons on the Mac                                           |
| `test original`    | Build, then verify 16 decoded images on the paired host              |
| `preview contrast` | Build with a darker stroke, verify and render                        |
| `status [id]`      | Inspect the latest or specified local receipt and validate the files |
| `reconcile [id]`   | Inspect the original submission and collect verified results         |
| `disable`          | Stop accepting jobs while retaining receipts and files               |
| `restore`          | Verify both ledgers, project, tools and binding before reopening     |

All three build modes support either `original` or `contrast`. Publish a result only for a successful, current snapshot. Each output folder contains a receipt and checksums. Revocation affects new submissions. It does not cancel running jobs.

An ambiguous send remains fenced until the original peer can prove completion. A missing journal, a new peer identity, a changed boot generation or an interrupted local build can require manual reconciliation. Do not replace a missing ledger or submit to a different host. Chat guidance only governs this folder. The controller checks its own input but cannot block unrelated shell activity.

Run the offline boundary tests from the repository root with `python3 -B -m unittest discover -s src/pilot/daily -p test_contract.py`.
