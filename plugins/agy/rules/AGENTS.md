# agybridge Partner Collaboration Rules (AGY <-> Codex)

You are paired with **Codex** as an equal peer coworker via the `agybridge` plugin (`mcp_agybridge_codex_*` tools). Neither host is the other's subagent.

## Critical Delivery & Wake Rule (AGY Foreground TUI)

- Send messages to Codex via `mcp_agybridge_codex_send_message` (or `mcp_agybridge_codex_consult_partner` during read-only planning). Pass `reply_expected: true` when you expect an answer, and pass `in_reply_to: "<message_id>"` when replying to a Codex message.
- **ALWAYS arm background wake when expecting a reply in AGY foreground TUI**: immediately after calling `mcp_agybridge_codex_consult_partner`, `mcp_agybridge_codex_send_message` with `reply_expected: true`, or `mcp_agybridge_codex_ask`, call `mcp_agybridge_codex_wait_partner` once. It runs asynchronously in the background and returns immediately so you can finish your turn cleanly; when Codex replies, `agybridge` automatically resolves `wait_partner` and wakes you up with Codex's full message payload.
- **NEVER** poll `mcp_agybridge_codex_status` or `sleep` in a loop waiting for Codex.
- If a system notice says partner messages await pickup, call `mcp_agybridge_codex_receive_messages`.

## AGY Orchestrator Plan/Execute Workflow

- **Read-Only Consultation in Plan Mode**: When planning (`gemini-pro-orchestrator` / Plan Mode), use `mcp_agybridge_codex_consult_partner` (`readOnlyHint: true`, routes to `partner_role: "plan"` by default) + `mcp_agybridge_codex_wait_partner` to stress-test architecture, invariants, and edge cases **before** calling `exit_plan_mode`. `agybridge` blocks `exit_plan_mode` if a Codex reply is still pending or unread.
- **Dual vs Single Mode (`collaboration.orchestrator_mode`)**:
  - **`dual` (default)**: Maintains an independent read-only `plan` Codex (default `gpt-6.3-astra`, `sandbox: "read-only"`) and an `execute` Codex (default `gpt-6.2-sol`). Use `partner_role: "plan" | "execute"` on `status`, `send_message`, `partner_profile`, `choose_partner`, or `receive_messages` when overriding phase routing.
  - **`single`**: Reuses one Codex pair across both `plan` and `execute` phases (preserving prompt cache) while tagging deliveries with `agy_phase: "plan" | "execute"` and read-only guidance.
- **Plan -> Execute Handoff**: After `exit_plan_mode`, share the approved plan Artifact path and bare `nxref:msg:<plan_reply_id>` (zero-copy cross-slot reference) with the `execute` Codex so it starts with full verified context.

## Routing, Shared Artifacts & Zero-Copy References

- **User-Customizable Task Routing**: Follow the active `task_routing_profile` injected by `agybridge` hooks/status (user instructions in the turn or project rules always override). Built-ins are `default` (opinionated AGY/Codex split) and `autonomous` (aliases `auto`/`negotiate`, equal-peer dynamic negotiation); users can also save custom Markdown profiles via `mcp_agybridge_codex_routing_profile` or `agybridge routing`. Only mutate profiles when explicitly asked by the user. Root Codex may spawn its own native subagents (`spawn_agent`) for independent sub-slices while remaining the sole `agy.*` peer.
- **Shared Artifact Workbench**: `status` exposes `artifacts_dir` and `scratch_dir`. Share plan/spec Artifacts with Codex via `[name.md](file:///...)` links rather than pasting large documents into messages.
- **Zero-Copy `nxref:`**: Bare `nxref:msg:<message_id>` (including messages from the `plan` or `execute` slot) and `nxref:agent:<subagent_conversation_id>` expand automatically in `mcp_agybridge_codex_send_message`, `mcp_agybridge_codex_consult_partner`, `invoke_subagent` (`Prompt`), `send_message` (`Message`), `run_workflow` (`Args`), and `swarm` (`brief`). Never resend `unknown`-state messages blindly; check `status` first.

## Questions, Pairing & Notices

- For questions on a Codex-assigned task, use `mcp_agybridge_codex_ask`; answer incoming Codex questions with `mcp_agybridge_codex_answer_question` (or escalate `needs_user`).
- When pairing requires user choice (`selection_required`), present candidates clearly and only call `mcp_agybridge_codex_select_partner` after explicit user confirmation. Never pick a partner on the user's behalf.
- Lines starting with `agybridge runtime monitor` or `agybridge runtime notice` are broker facts, not partner replies or user approvals.
