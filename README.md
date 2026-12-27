# realm-hubspot

HubSpot CRM for an Embabel World: contacts, companies, deals, tickets and activities (calls,
emails, meetings, notes, tasks), read live through a curated, vendored OpenAPI spec, plus a
few narrow writes that each say what they change.

## 0.7.0: methods run as WebAssembly

The methods of `HubSpotContact`, `HubSpotCompany` and `HubSpotOwner` are now built from
`wasm/handlers.ts` when the realm is installed. Their names, inputs and results are unchanged.

## 0.6.1: manifest correction

The shipped manifest now allows `daysSinceContacted` to return `null` for a contact
that has never been contacted, and describes the string-valued properties returned by
`logNote` and `createFollowUpTask`.

## 0.6.0: breaking

`HubSpotContact` now uses the HubSpot record ID (`hs_object_id`) as its identity instead of
its email. If your scripts saved email addresses as contact IDs, switch to HubSpot record
IDs. Use `email` for email addresses and for matching a contact to its Person.

## What it gives the agent

- **Virtual types** (`types/hubspot.yml`, producers in `producers/hubspot.yml`): `HubSpotContact`,
  `HubSpotCompany`, `HubSpotOwner`, `HubSpotDeal`, `HubSpotTicket`, and `HubSpotActivity` with
  one child per kind (`HubSpotCall`, `HubSpotEmail`, `HubSpotMeeting`, `HubSpotNote`,
  `HubSpotTask`). Nothing is mirrored: a Cypher query that traverses to one fetches it.
  A contact is identified by its HubSpot record ID, so a phone-only contact appears in its
  owner's and deal's lists. An email, when present, links the same record to its Person.
- **The business vocabulary.** `HubSpotDeal` is an `Opportunity`, `HubSpotCompany` a
  `CrmAccount` and `HubSpotContact` an `AccountContact` of
  [realm-business-vocabulary](https://github.com/embabel-worlds/realm-business-vocabulary),
  which must be installed beside this realm. A company's domain keys the `CustomerAccount`
  spine, so HubSpot's record of an account meets the helpdesk's and billing's.
- **The `hubspot-crm` skill** (`skills/hubspot-crm/SKILL.md`): which HubSpot date answers which
  question, the graph's edges, and how to call each operation.
- **The `gateway.hubspot` namespace** (`apis/hubspot-crm.json`).

## Operations

Reads, generalised over object type (`contacts`, `companies`, `deals`, `tickets`, `notes`,
`tasks`, `calls`, `emails`, `meetings`): `objectsList`, `objectsGet`, `objectsSearch`,
`ownersList`, `ownersGet`, `pipelinesList`, `pipelinesListStages`, `associationsGet`.

Writes, each declared with `x-embabel-effect` in the spec and listed in `write-operation-ids`:

| Operation | Does | Tier |
|---|---|---|
| `notesCreate` | logs a note | Effect |
| `tasksCreate` | creates a follow-up task | Effect |
| `notesAssociate`, `tasksAssociate` | attach a note or task to a contact, company, deal or ticket; the source type is fixed in each path | Effect |
| `dealUpdate` | sets a deal's name, amount, close date, owner, next step, description, priority or type; never its stage or pipeline | Effect |
| `dealMoveStage` | moves a deal to another stage | Sensitive, `approval: always`: a person approves each call, in chat too |

Nothing deletes, and nothing creates or updates a contact or company. `apis/apis.yml` exposes
only the operations above. `tests/tiers.test.ts` checks the spec's shape: the list as the host
filters and classifies it, and that the spec declares no route around each rule.

## Setup

1. Install [realm-business-vocabulary](https://github.com/embabel-worlds/realm-business-vocabulary),
   then this realm.
2. In HubSpot, create a
   [Service Key](https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/account-service-keys)
   (Development → Keys → Service keys) with these scopes:

   ```
   crm.objects.contacts.read   crm.objects.companies.read   crm.objects.owners.read
   crm.objects.deals.read      crm.objects.deals.write      crm.objects.tickets.read
   crm.objects.contacts.write
   ```

   A Service Key cannot be given scopes for emails, calls, meetings, notes or tasks: the scope
   picker offers none. HubSpot reads and writes them under the scopes of the records they belong
   to, which is why `crm.objects.contacts.write` is there: it lets the realm create a note or
   task on a contact. The realm declares no operation that changes a contact.
3. Set the key as `HUBSPOT_SERVICE_KEY` on the realm's settings (`keys.yml`). The host checks
   it with `ownersList`.

Webhooks are not part of this realm: Service Keys receive none, and they need a HubSpot app
([#2](https://github.com/embabel-worlds/realm-hubspot/issues/2),
[#3](https://github.com/embabel-worlds/realm-hubspot/issues/3)).

## Sample queries

The HubSpot nodes are virtual, so keep the join in the leading `MATCH` chain and put
`WHERE`, `ORDER BY` and `LIMIT` at the end.

```cypher
// Your open deals and when anyone last reached them
MATCH (me:AssistantUser)-[:HAS_HUBSPOT_OWNER]->(:HubSpotOwner)-[:OWNS_DEAL]->(d:HubSpotDeal)
WHERE d.hs_is_closed = 'false'
RETURN d.dealname, d.dealstage, d.closedate, d.notes_last_contacted
```

```cypher
// Your past-due follow-ups (<today> is today's date, YYYY-MM-DD)
MATCH (me:AssistantUser)-[:HAS_HUBSPOT_OWNER]->(:HubSpotOwner)-[:OWNS_ACTIVITY]->(t:HubSpotTask)
WHERE t.hs_task_status <> 'COMPLETED' AND t.hs_timestamp < '<today>'
RETURN t.hs_task_subject, t.hs_timestamp
```

```cypher
// Every company's open tickets
MATCH (co:HubSpotCompany)-[:HAS_TICKET]->(t:HubSpotTicket)
WHERE t.hs_is_closed = 'false'
RETURN co.name, t.subject, t.hs_ticket_priority
```

```cypher
// Of the contacts you own, the five most worth an outreach about a security product
MATCH (me:AssistantUser)-[:HAS_HUBSPOT_OWNER]->(:HubSpotOwner)-[:OWNS_CONTACT]->(c:HubSpotContact)
WHERE c.notes_last_contacted < '2026-04-01'
RETURN c.email, c.firstname, c.lastname, c.jobtitle
ORDER BY ai.score(c, 'most likely to care about a security and compliance product') DESC LIMIT 5
```

## Why a vendored spec

HubSpot no longer publishes per-API OpenAPI specs at a stable URL, and community specs drift.
`apis/hubspot-crm.json` is a hand-written subset: the reads parameterised by object type, and
one narrow operation per write.

## Development

```bash
npm ci
npm run typecheck && npm test && npm run check:dist
```

The types' methods are the classes in `wasm/handlers.ts`. There is no build to run: the host builds
that file to WebAssembly when it installs the realm. Besides files under `wasm/`, the source imports
only `@embabel/realm-types`, which the host provides and `tests/realm-types.ts` stands in for here.

`dist/manifest.json` is written by hand and committed. It lists each method with the description and
the JSON Schemas a caller sees, so change it together with the class. `npm run check:dist` fails when
a description or schema differs from the source, and prints what the source says. Pull requests and
pushes to `main` run the install, type check, tests and that check (`.github/workflows/checks.yml`).

`sh tests/verify.sh` checks the realm against a live portal and a running Me, read-only: the
stalled, slipping, gone-quiet, past-due and open-ticket sets through the producers must equal
HubSpot's own, and the served write surface must equal `apis/apis.yml`. Its header lists the
environment it needs.

### Opt-in deal write check

`sh tests/verify.sh --writes` runs a separate live check, not the read-only ladder.
Use an isolated local Me serving this checkout's spec and connected to the same **developer test
portal** as `HUBSPOT_TOKEN`. Set `EMBABEL` to its loopback URL and provide `EMBABEL_MCP_TOKEN`.
The direct token needs account details and deal read/write access. Supply secrets through the
environment, not command arguments. Set `HUBSPOT_TEST_PORTAL_ID` and `HUBSPOT_TEST_DEAL_ID`
explicitly. Reserve that disposable deal exclusively for this run: open, in the default pipeline,
with no next step. The check compares the portal and deal through both connections before writing.

The probe sets a temporary next step through `gateway.hubspot.dealUpdate`, then asks the same
operation to set `dealstage` to `closedwon` and, separately, to set `pipeline` alongside a next
step. Both requests must be explicitly refused, not merely leave the deal unchanged. The probe
reads HubSpot directly before and after each call, restores changed fields (including the close
date) and checks the result. A failure exits nonzero. If cleanup cannot be verified, compare the
deal to the printed before state before using it again. **History, timestamps and any workflows
triggered by a stage change cannot be undone.** Never use a production deal.

## Not in this realm

Marketing emails, forms, CMS, files, property metadata, webhooks, and any write beyond the
five above.
