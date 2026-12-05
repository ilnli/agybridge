---
name: partner
description: 'agybridge AGY <-> Codex routing, Orchestrator dual/single plan-execute pairing, shared Artifact workbench, zero-copy nxref delegation, and GPT/AGY model tier workflow; read before slicing work or coordinating with Codex'
---

partner rules = agybridge rules/AGENTS.md + codex MCP instructions (always loaded), not repeated here
orchestrator modes: collaboration.orchestrator_mode = dual (default: dedicated read-only plan Codex w/ Astra + execution Codex w/ Sol) or single (one shared Codex w/ agy_phase plan/execute envelopes). In Plan Mode call codex.consult_partner (readOnlyHint=true) + codex.wait_partner before exit_plan_mode; after exit_plan_mode pass plan Artifact path + nxref:msg:<plan_reply_id> to execute Codex. Override routing via partner_role='plan'|'execute' or phase='plan'|'execute'.
routing summary: AGY owns UI/frontend/styling, multimodal (images/PDF/audio/video/image-generator/browser), wide research/workflow fan-out, and user alignment/Artifacts; Codex owns backend/systems/concurrency/security/hard bug root-causing (Sol = default high-value backend/execute, Astra = hardest systems/architecture/security/plan, Terra = simple scoped slices; effort high/xhigh) and may spawn native Codex subagents (spawn_agent) for independent sub-slices while Root Codex communicates over agybridge.
shared workbench: status exposes self.artifacts_dir + scratch_dir (auto-discovered across CLI antigravity-cli and IDE antigravity) -> write plans/specs/diagrams to artifacts_dir and send file:// or absolute paths to Codex (Codex reads them directly); avoid pasting long specs in messages
nxref detail: PreToolUse hooks and broker expansion resolve bare nxref:msg:<id> (across both plan and execute slots) and nxref:agent:<subagent_conversation_id> in codex.send_message, codex.consult_partner, invoke_subagent (Prompt), send_message (Message), and run_workflow (Args); quoted/backticked refs stay literal
full model profiles & routing matrix: read references/collaboration.md
