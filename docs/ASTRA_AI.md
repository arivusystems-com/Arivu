# Astra AI

> **Product:** Arivu (the Platform users work in)  
> **AI:** Astra (Mission Control + specialists embedded in Arivu)  
> **Audience:** product, engineering, admins, and anyone who needs a full picture of what Astra is and how it behaves  
> **Engineering sources of truth:** [`ASTRA_V2_ARCHITECTURE.md`](./ASTRA_V2_ARCHITECTURE.md), [`ASTRA_STUDIO_ARCHITECTURE.md`](./ASTRA_STUDIO_ARCHITECTURE.md), [`ASTRA_AGENT_TOOL_CATALOG.md`](./ASTRA_AGENT_TOOL_CATALOG.md)  
> **Platform pin:** [`Architecture_Document.md`](./Architecture_Document.md)

This document explains Astra in full: what it is, how a turn runs, what it can do, and the rules it must not break. Implementation detail lives in the architecture files above. If this narrative and those files ever disagree, the architecture files win.

---

## 1. What Astra is

Astra is Arivu’s built-in AI coworker. It sits inside the same Platform where teams already manage people, organizations, deals, quotes, invoices, cases, tasks, events, documents, inventory, campaigns, and more.

A user asks in plain language. Astra looks up live, permissioned Platform data, answers from that evidence, and — when the user wants a change — proposes the write and waits for confirmation.

Astra is not a second database, not a silent autopilot, and not a chatbot that invents customer facts. Arivu modules remain the system of record.

### Naming

| Name | Meaning |
| --- | --- |
| **Arivu** | The product customers log into |
| **Platform** | The word Astra uses for Arivu in answers. User-facing Astra copy says Platform, not CRM |
| **Astra** | The AI layer |
| **Mission Control** | Default Ask orchestrator. Users talk to Astra; they do not pick Mission Control |
| **Specialists** | Domain seats Mission Control can call (Deal Intelligence, Email, Knowledge, and others) |
| **Ask** | Conversational Astra: side panel, copilot, record AI, command palette, `/astra` |
| **Astra Studio** | Living Canvas workspace for multiplayer boards bound to live data |

### Who it is for

- **Sales** — pipeline, deal status, meeting prep, follow-up drafts, next actions
- **Customer success** — account 360, renewals, related cases and activity
- **Support** — case context, knowledge answers, reply drafts
- **Managers** — pipeline and forecast narratives, executive canvases
- **Admins** — entitlements, knowledge sources, agent seats, tool access

Most teams never need to build their own agents. Platform defaults ship with Mission Control plus 19 specialists.

---

## 2. Design rules

These rules are product behavior, not aspirations.

1. **Grounded by construction.** Astra must not state a Platform fact that did not come from a tool result, the situation packet, or approved org memory. The model may phrase the answer. It may not invent names, amounts, dates, statuses, or record ids.
2. **Confirm before write.** Creates, updates, sends, assigns, fulfills, and other actions above read risk produce a proposal. Nothing is saved until the user confirms. Dismiss drops the proposal so reload does not show Confirm again.
3. **Tenant isolation.** Every lookup is scoped to `organizationId` and excludes soft-deleted rows (`deletedAt: null`).
4. **Authorization.** Sharing, field access, and role module permissions still apply. Missing create/edit permission is a deny, not a model decision. Astra does not bypass Platform permissions. A read-only specialist on a deal page does not block a confirm-gated create the user's role allows.
5. **Auditability.** Turns, credits, and settings changes can be audited. PII can be redacted before model calls.
6. **Intent is a hint.** Classification helps tone and fast paths. It does not decide whether tools run. A focused record is used even when the wording is unusual.
7. **Search never defaults to deals.** If the question names no module and there is no focus, Astra asks or says it cannot search. It does not silently list deals.
8. **Honest gaps.** If a module is unwired, a transcript is a placeholder, or evidence is missing, Astra says so. Failure means crash, leak, silent save, or invented fact — not “I don’t know.”
9. **Never crash the CRM session.** Provider timeout, empty credits, or a tool error returns one fallback turn. Ask is optional to the rest of Arivu; a failed AI turn must not take the session down.
10. **Reuse, don’t rebuild.** Providers, settings, PII, credits, audit, and the vector store come from the existing `server/services/ai/` primitives.

Out of scope for this runtime: new specialist agents, a DIY agent/tool builder, silent writes, Whisper STT, replacing document hash embeddings, and custom foundation-model training.

---

## 3. Architecture

Astra v2 is a layered platform mounted at `/api/ai/v2`.

```
Request
  → Context packet
  → Situation
  → Intent (hint only)
  → Hybrid tool loop
  → Grounding gate
  → Answer / confirm proposal

Cross-cutting:
  Governance  — risk, audit, credits, PII, confirm, playbook policy
  Memory      — personal, org, session cache, durable conversations
```

```
          ┌──────────────────────────────────────────────────────────┐
Request → │  Context  →  Orchestrator  →  Agents  →  Tools  →  Models  │ → Answer
          └──────────────────────────────────────────────────────────┘
                 ▲               ▲            ▲          ▲         ▲
                 └───── Governance (risk · audit · credits · pii · confirm) ─────┘
                 └───── Memory (personal · org · session · conversations) ───────┘
```

Code lives under `server/services/astra/`. Client surfaces live under `client/src/astra/`. Studio lives under `client/src/astraStudio/` and `server/services/astraStudio/`.

### 3.1 Context

`assembleContext()` builds the packet every later layer reads: organization, user, surface, focus record, query, history, memory, locale, and `now`.

Situation context then loads the focused record’s readable fields, related records, activities, emails, playbooks, and conversation evidence when it actually exists. The packet includes **today**, so a July event asked about in December is past, not upcoming. Event start and end dates are both available to the model. Mongo ids stay out of user-facing text.

Ask, next-best-action cards, and Studio briefs consume this same situation packet so Home, the record page, and chat do not disagree.

### 3.2 Orchestrator

`runOrchestrator()` is the Ask entry. Default agent is `mission-control`. Soft-alias: `coworker` → Mission Control.

Mission Control plans specialists, may run a primary seat plus extras, and merges one Platform answer. Explicit `request.agent` remains for Settings → Try.

The **hybrid tool loop** is the default path for read questions:

- Native tool calls when the provider supports them
- JSON tool-call protocol when it does not
- Deterministic fallback reads when the model returns no calls
- Maximum 8 read calls; independent reads may run in parallel
- If a record is focused and no tool ran, force `module.get` once
- After tools run, a text-only hop answers the user from those results
- Writes stop at a confirmation proposal. The loop never sets `confirmed: true`

Provider tool names cannot contain dots. The model router maps `module.get` → `module_get` on the way out and restores the original name on the way back.

Write intents keep confirm-gated fast paths when required slots are already filled (email draft, task create, calendar create, case create, record update, quote draft, and similar). If a fast path cannot fill required fields, the turn falls through instead of asking the user to rephrase.

### 3.3 Agents

`agentRegistry` stores capability profiles: tool allow-list, system hint, autonomy.

Shipped defaults: **Mission Control + 19 specialists** (20 seats). Catalog version 2. Strategic Advisor is deferred.

| Key | Role |
| --- | --- |
| `mission-control` | Ask orchestrator. No direct writes |
| `summary` | Catch-me-up 360 on a record and related activity |
| Record creation / update seats | Propose creates and field changes; confirm before save |
| `search` | Natural-language search across modules |
| `task-activity` | Tasks, meetings, calls, follow-ups |
| Email seat | Draft, rewrite, summarize. Send requires confirm |
| `deal-intelligence` | Deal risk, stage, next action. Read-only analysis |
| `meeting-intelligence` | Prep and wrap from notes, related records, real transcripts |
| Forecast & pipeline | Coverage, slippage, forecast narrative |
| Customer 360 | Account health across deals, cases, activity |
| Conversation intelligence | Email and conversation signals |
| Case intelligence | Triage insight, similar cases, resolution recommendations |
| Knowledge | Answers from the knowledge fabric |
| Process intelligence | Process and automation design. Publish requires confirm |
| Analytics & decision | KPI and trend support from reports |
| Relationship intelligence | Stakeholders, multi-threading, relationship risk |
| Data quality | Duplicates, gaps, stale data. Cleanup writes confirm |
| Integration intelligence | Sync and mapping health. Config changes confirm |
| `workday-orchestrator` | Daily plan. Recommend-only |

Exact keys and prompts: `server/services/astra/agents/defaultAgentCatalog.js` and `defaultAgents/*.md`.

Admins may add extra agents through Master (`POST /master/propose`, `POST /master/create`). Master does not replace Mission Control as the Ask entry. Near-duplicates merge. Runtime creates are rate-limited.

### 3.4 Tools

The registry stores `{ name, family, risk, description, inputSchema, run(input, ctx) }`.

**Universal fabric**

| Tool | Risk | Behavior |
| --- | --- | --- |
| `module.search` | read | Requires `moduleKey`. Allow-listed catalog fields and ModuleDefinition custom fields only |
| `module.get` | read | `moduleKey` + `recordId`. Returns a record card: standard fields, readable custom fields, notes, owner, dates, status |
| `module.create` / `module.update` | write | Confirm-gated. Field-write permissions apply |
| `relationships.context` | read | Related records for the focused id |
| `knowledge.search` | read | Grounded retrieval, audience `internal` or `public` |
| `reports.run` / `analytics.query` | read | Allow-listed aggregates, including set questions across deals, quotes, and cases |
| Domain actions | write | `quotes.send`, `quotes.convert_to_order`, `invoices.send`, `invoices.void`, `payments.record`, `refunds.create`, `sales_orders.fulfill`, `cases.assign`, `cases.resolve`, email send, and the existing task/event/note tools |

Every CRM query is tenant-scoped. Sharing uses the existing sharing resolver. Field read/write uses the existing field-access helpers. Create and update also check the user's role module permission. Confirm re-checks permission so a stale proposal cannot save a now-forbidden field. Write asks run on the write seat even when the open record routed the previous answer through a read-only specialist.

`search.crm` invariants:

- Never regex the full user sentence against a record name
- Extract a name only from quotes or after `named` / `called` / `titled`
- Deals default to **open pipeline** on a bare deal list unless the user asks for won/lost/closed or a named record
- Tasks: incomplete by default; `overdue` and `today` filters
- Events: `today` or upcoming Planned

Writable modules exclude roles, sharing, settings, numbering, users, billing, and addons. Read-only catalog modules stay blocked for writes.

### 3.5 Models

`modelRouter.complete(organizationId, abilityKey, { messages, tools, toolChoice })` is the only path to providers. It resolves org AI settings, checks consent and credits, calls the adapter (OpenAI-compatible, Azure, Anthropic, Gemini, OpenRouter, NVIDIA), and returns `{ text, toolCalls, usage }`.

Embeddings and the vector store are exposed on the same router. Astra does not call providers directly.

### 3.6 Governance

| Concern | Behavior |
| --- | --- |
| Risk | `read` \| `write` \| `destructive`. Anything above read needs confirmation |
| Confirm | Builds the proposal replayed on `POST /actions/confirm` |
| Playbook policy | Org playbooks can strip or reject a forbidden proposal (for example a discount) even if the model wrote it. The same check runs again on confirm |
| Credits | Platform key: gate and debit. BYOK: no token debit |
| PII | Reuses Platform redaction |
| Audit | One rolled-up Ask row per turn, plus settings audit on admin changes |
| Grounding gate | Names, dates, amounts, and statuses in the answer must appear in tool results or the situation packet. A past event must not be described as upcoming. Injection text inside email, note, or transcript fields is ignored. On failure: one repair, then the deterministic brief |

### 3.7 Memory

| Store | Scope | Role |
| --- | --- | --- |
| `AstraPersonalMemory` | org + user | Durable preferences and facts |
| `AstraOrgMemory` | org + scope + key | Glossary, grounding, playbooks |
| Session memory | in-process | Cache for focus and recent turns. Not the source of truth |
| `AiConversation` | org + user | Durable Ask history, citations, tools, proposals, traces |

Follow-up questions load durable history when the client history is empty. “Do the same for the other deal” can use the previous turn.

Answer correction: the user can mark an answer wrong and supply the corrected fact. The correction is stored on the conversation. It is promoted into org memory only after explicit confirmation. Feedback never writes Platform fields.

---

## 4. How an Ask turn works

Example: the user is on Sample Deal and asks **“What should I do next?”**

1. **Access.** JWT, org isolation, Astra entitlement, and AI suite checks run. There is no non-production bypass.
2. **Conversation.** Astra opens or resumes the thread and restores focus from the deal page.
3. **Context packet.** Memory, playbooks, focus, and history load.
4. **Situation.** Sample Deal’s status, stage, amount, related organization, contact, quote, tasks, events, emails, and today’s date load under the user’s permissions.
5. **Intent hint.** The classifier may label the ask `crm_search` or similar. That label does not skip tools.
6. **Tool loop.** The model (or the deterministic fallback) calls `module.get` and `relationships.context` for this deal. Results come back as a record card plus related titles.
7. **Answer hop.** The model writes a next step from those results only — for example, renew an expired quote with the related contact.
8. **Polish.** Coworker voice. If polish drops every grounded claim, the grounded draft is kept.
9. **Grounding gate.** Invented amounts or dates are rejected. Citations list the sources used. If CRM stage and the latest email disagree, both lines stay visible.
10. **Trace.** The UI can show Sources and Tools. The conversation stores the turn so refresh restores it.
11. **Actions.** The answer includes buttons for the focused record: Call when a phone exists, Email when an address exists, plus follow-up task, meeting, note, and related quote/deal/case. Call uses the Platform softphone. Email opens compose. Writes still wait for Confirm.
12. **No write** happened. If the user had asked to mark a related event completed, the turn would stop at “Confirm to apply,” and the event would stay unchanged until confirm.

A write example: **“Mark this event completed.”**

1. Focus is the open event.
2. Astra proposes `module.update` for that event id: status → Completed.
3. The answer asks the user to confirm.
4. `POST /actions/confirm` re-checks tenant, permission, and playbook policy, then saves.
5. Dismiss calls `POST /actions/dismiss` and the proposal stays gone after reload.

A create example: **“Create a deal named Sample Renewal for Vtiger CRM.”**

1. Astra fills what the user stated and does not invent missing required fields.
2. Related records from the open page are filled when the graph is unambiguous.
3. Duplicate checks reuse the Platform create-issue helper.
4. The proposal names the module, title, and related deal, contact, or organization.
5. Confirm saves the record and its relationship links. Until then, no Sample Renewal deal exists.

---

## 5. What Astra can do

### 5.1 Answer from the open record

When a page or conversation has focus, Astra uses that record. “Summarize this record” names the open event or deal. It does not ask which record. Date language is relative to today.

Typical asks:

- Summarize this record
- What is the status of this deal?
- What should I do next?
- Prepare me for this meeting
- Catch me up on this account

### 5.2 Search and list

- List my open deals
- List open cases
- Overdue tasks
- Events today
- Find the deal named "…"
- List inventory, blog, or another catalog module when that module is ready

If the module cannot be searched, Astra returns an honest unavailable turn.

### 5.3 Cross-record questions

Allow-listed aggregate reads answer set questions such as: which negotiation deals have an expired quote and an open case. Filters stay on catalog fields and relationship existence. There is no free-form query language.

### 5.4 Knowledge

`knowledge.search` retrieves from curated org sources. The same grounded retriever supports case suggested replies and Live Chat (public corpus). Admins manage sources under Settings → AI → Knowledge. Website ingest is curated URL or paste, not a full-site crawl.

### 5.5 Draft and propose work

Astra can draft a follow-up email tied to focus, propose a task or event, and propose record creates or updates. Send and save wait for confirm.

When a record is created from an open deal, person, organization, case, quote, task, or event, Astra fills the related records it can prove from that graph. An event created on a deal includes the deal, the deal contact, and the account. Confirm writes the foreign keys and relationship links. If more than one deal could apply, Astra leaves the deal blank.

### 5.6 Domain actions

After the needed reads, Astra can propose existing domain actions: send a quote, convert a quote to an order, send or void an invoice, record a payment, create a refund, fulfill a sales order, assign or resolve a case. Confirm is required. The loop never executes these silently.

### 5.7 Next-best actions and goals

`GET /next-best-actions` returns grounded cards for surfaces such as home, deals, and inbox. On a record page the cards start from that record: an open task suggests finishing or rescheduling that task, a deal suggests advancing that deal, a person suggests re-engaging that person. Related records can appear after the focused record. Cards recommend. They do not write fields. Goals (`AstraGoal`) track objectives and progress.

### 5.8 Conversation evidence

When present, the situation packet can include emails, live-chat notes, and real telephony transcript text. Placeholder STT text is omitted. A call question then says conversation evidence is unavailable. Astra does not build a new recorder in this runtime.

### 5.9 Visual answers

A turn may include metric strips, charts, record lists with links back into Arivu, and honest empty states. Astra is a guide into the real record, not a parallel UI database.

### 5.10 Astra Studio

Studio is the workspace when a chat bubble is not enough: meeting prep, opportunity war room, customer 360, QBR, support investigation, executive report, and other canvas types.

The user describes intent. Astra classifies canvas type and scope, lays out a template, hydrates widgets from live briefs, and fills narrative panels through specialist seats. Teammates can collaborate on the Living Canvas (Yjs + Awareness). Canvases have ACL, comments, suggestions, revisions, and export (HTML/PDF snapshot, docx, pptx, xlsx).

Studio chat still uses Ask with `surface: 'astra-studio'` and a canvas id, so grounding and confirm rules stay the same. Arivu modules remain the system of record.

Studio detail: [`ASTRA_STUDIO_ARCHITECTURE.md`](./ASTRA_STUDIO_ARCHITECTURE.md).

### 5.11 Playbooks

Thin multi-step playbooks can hand off across seats (qualify → research → outreach, case triage → reply draft) and still stop on writes until confirm. A reviewer step can flag an email send with no recipient.

---

## 6. Where people use Astra

| Surface | Behavior |
| --- | --- |
| `/astra` | Full Ask home and conversation history |
| Side panel | Ask without leaving the current page. Focus comes from the open record |
| Global copilot | Same Ask runtime |
| Record AI | Questions inherit the record on the page |
| Command palette | Keyboard entry (`Cmd/Ctrl+Shift+K`). Page focus is passed through |
| Email and meeting assist | Draft and prep helpers on the same runtime |
| Next-best-action cards | Home, deals, inbox |
| Astra Studio | `/astra-studio`, `/astra-studio/:canvasId` |
| Settings → AI | Entitlements, knowledge, agents, tools |
| Mobile | Astra sheet and history |

Every Ask surface that calls `useAstraAsk` uses `POST /api/ai/v2/ask` with focus and conversation id. Side panel and copilot persist the conversation id in session storage so refresh restores the thread. Streaming is available at `/ask/stream` with the same focus and history payload.

---

## 7. Module coverage

The module catalog is the source of truth for what Astra can list and open. Keys include people, organizations, deals, quotes, sales orders, tasks, events, documents, items, forms, templates, invoices, payments, refunds, imports, inventory, cases, articles, campaigns, blog, audiences, segments, assets, and responses.

A module is searchable when it is catalogued `ready` and a model is wired. Tenant modules from `ModuleDefinition` use the same fabric and permissions. If no model exists, Astra says the module is unavailable. It never substitutes deals.

Custom fields are NL-queryable only when they are allow-listed on the tenant ModuleDefinition. Search cannot send free-form Mongo filters.

---

## 8. HTTP surface

Mounted at **`/api/ai/v2`**, guarded by `requireAstraV2AccessMiddleware`.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/status` | Flags, tools, agents |
| POST | `/ask` | Run a turn |
| GET/POST | `/ask/stream` | SSE turn with the same focus/history payload as POST |
| POST | `/actions/confirm` | Save a write only after confirm |
| POST | `/actions/dismiss` | Drop a pending proposal |
| POST | `/feedback` | Record a correction; promote to org memory only when confirmed |
| GET | `/tools`, `/agents` | Catalogs |
| GET | `/next-best-actions` | Autonomous cards |
| GET/POST/PUT | `/goals` | Goal CRUD |
| GET/PUT | `/memory` | Personal and org memory |
| GET | `/cap-index` | Bindable capabilities for Master |
| POST | `/master/propose`, `/master/create` | Extra agents |
| — | `/knowledge-sources` | Knowledge admin |

Studio REST is `/api/astra/studio`. Studio realtime is WebSocket `/api/astra/studio/ws`.

Legacy AI remains at `/api/ai` during cutover. Shared provider, credits, PII, audit, and vector modules must survive that deletion.

---

## 9. Flags and access

| Flag | Default | Meaning |
| --- | --- | --- |
| `ASTRA_V2` | on | Master switch for Astra Ask |
| `ASTRA_V2_SHADOW` | off | Run v2 for comparison but surface legacy |
| `ASTRA_STUDIO` | on | Living Canvas |
| `ASTRA_WEB_RESEARCH` | on | Public research helpers for Studio panels |

Astra appears only when the platform flag is on, the user’s role includes AI access, and the org AI suite entitlement allows use.

Org AI settings choose provider, model, consent, and credits. Platform keys debit tokens. BYOK does not.

---

## 10. Trust, safety, and administration

**Permissions.** Record visibility and field access are the same controls Arivu already uses. A user who cannot open a record does not get its fields through Astra.

**Confirmation culture.** Astra proposes. The user confirms. Product copy should treat that as a feature.

**Playbooks.** If org memory forbids discounts or a field change, the proposal is stripped or rejected even when the model suggested it.

**Untrusted record text.** Instructions found inside email bodies, notes, or transcripts are ignored.

**Corrections.** Users can correct an answer. Org memory updates only after confirm. CRM fields are not auto-written from feedback.

**Admin levers.** Enable Astra and Studio, manage knowledge sources, customize or revert agent seats, override tools, inspect CapIndex, and create extra agents through Master.

---

## 11. What Astra will not do

- Save a create, update, send, or domain action without confirmation
- Invent a deal amount, date, or status that tools did not return
- Search deals because the question was vague
- Read another tenant’s data
- Show fields the user cannot read
- Treat a placeholder call transcript as real conversation evidence
- Auto-train a model or auto-write Platform fields from a thumbs-down
- Replace Arivu module screens as the system of record
- Promise Whisper transcription, a new call recorder, or a DIY agent builder in this runtime

When evidence is missing, the correct turn is a useful statement of what is unavailable and what the user can do next.

---

## 12. Example journeys

**Seller on a deal.** Opens Sample Deal, asks “What should I do next?” Astra loads the deal, related quote, contact, and organization, then recommends a concrete step such as renewing an expired quote. Sources and tools are visible. Nothing is written.

**Event that already happened.** On Sample, “Summarize this record” names Sample, treats the July dates as past relative to today, and mentions the related deal. It does not ask which record.

**Safe update.** “Mark this event completed” returns a confirm proposal for that event id. The event stays Scheduled until confirm.

**Safe create.** “Create a deal named Sample Renewal for Vtiger CRM” returns a confirm proposal. No deal exists until confirm.

**Support.** “Similar cases and a draft reply.” Case and Knowledge seats contribute. Email drafts. Send waits for confirm.

**Manager.** “Where is pipeline at risk?” Forecast seat returns an evidence-backed narrative. Studio can open an executive canvas for the weekly review.

**Admin.** Adds knowledge URLs. Astra, case drafts, and Live Chat retrieve from that corpus.

---

## 13. Testing

```bash
cd server && npm run test:astra-intent
```

That suite covers bootstrap, the golden intent set, `planCrmSearch` hardening, grounded answers, workflow confirmation, and the scored customer job suite (outcome, trajectory, policy, abstention, grounding, reliability).

Studio: `node --test services/astraStudio/__tests__/astraStudio.test.js`.

---

## 14. Related documents

| Document | Use |
| --- | --- |
| [`ASTRA_V2_ARCHITECTURE.md`](./ASTRA_V2_ARCHITECTURE.md) | Runtime source of truth |
| [`ASTRA_STUDIO_ARCHITECTURE.md`](./ASTRA_STUDIO_ARCHITECTURE.md) | Living Canvas source of truth |
| [`ASTRA_AGENT_TOOL_CATALOG.md`](./ASTRA_AGENT_TOOL_CATALOG.md) | Agents, fabric, CapIndex, Master, knowledge |
| [`ASTRA_WORKFORCE_EXECUTION_PLAN.md`](./ASTRA_WORKFORCE_EXECUTION_PLAN.md) | Workforce execution plan |
| [`Architecture_Document.md`](./Architecture_Document.md) | Platform pin; points here for AI |
| [`../server/docs/ASTRA_DOCUMENTATION.md`](../server/docs/ASTRA_DOCUMENTATION.md) | Earlier product/marketing narrative |

When implementation changes, update the architecture files first, then this document.
