// The methods of this realm's types. The types themselves (identity, properties, joins) are declared
// in types/hubspot.yml, and dist/manifest.json lists every method below with the description and the
// schemas a caller sees: change a method here and there together.
import { Entity } from "@embabel/realm-types";

// ─── Data shapes ────────────────────────────────────────────────────────────

/** A HubSpot object the ops return (the slice the verbs read back). */
export interface HubSpotObject {
  id?: string;
  properties?: Record<string, string>;
}

/**
 * The `gateway.hubspot` ops the verbs call, typed (the pack types the slice it
 * uses). Names are the OpenAPI operationIds.
 *
 * Before creating a note or task, the verbs check that the contact still exists.
 */
interface HubSpotGateway {
  hubspot: {
    objectsGet(args: {
      objectType: string;
      objectId: string;
    }): Promise<HubSpotObject>;
    notesCreate(args: { properties: Record<string, string> }): Promise<HubSpotObject>;
    tasksCreate(args: { properties: Record<string, string> }): Promise<HubSpotObject>;
    notesAssociate(args: { noteId: string; toObjectType: string; toObjectId: string }): Promise<unknown>;
    tasksAssociate(args: { taskId: string; toObjectType: string; toObjectId: string }): Promise<unknown>;
  };
}

const DAY_MS = 86_400_000;

// ─── The type ───────────────────────────────────────────────────────────────

/**
 * A HubSpot CRM contact materialized on demand by virtual cypher (see
 * `types/hubspot.yml` + `producers/hubspot.yml`) — keyed by `hs_object_id`. The read
 * brings it in transiently and rolls back; a verb acts on the live source.
 *
 *  - **pure** verbs compute over the node's own scalar fields (name, contact
 *    recency, follow-up need), no I/O.
 *  - **effectful** verbs log a note or a task through `this.gateway.hubspot.*`:
 *    they resolve the numeric id once, create the object, and associate it.
 */
export class HubSpotContact extends Entity {
  declare hs_object_id: string;
  declare email?: string;
  declare firstname?: string;
  declare lastname?: string;
  declare jobtitle?: string;
  declare company?: string;
  declare hubspot_owner_id?: string;
  declare notes_last_contacted?: string;
  declare hs_last_sales_activity_timestamp?: string;

  private get api(): HubSpotGateway {
    return this.gateway as unknown as HubSpotGateway;
  }

  // ── pure verbs: compute over node state, no I/O ──

  /** Best display name from first/last, falling back to email or HubSpot record ID. */
  fullName(): string {
    const name = [this.firstname, this.lastname].filter(Boolean).join(" ").trim();
    return name || this.email || this.hs_object_id;
  }

  /** Days since the contact was last contacted (any logged channel), or null if never. */
  daysSinceContacted(now: number = Date.now()): number | null {
    if (!this.notes_last_contacted) return null;
    return Math.floor((now - Date.parse(this.notes_last_contacted)) / DAY_MS);
  }

  /** Never contacted, or not contacted within `days` (default 30). */
  isStale(days = 30, now: number = Date.now()): boolean {
    const since = this.daysSinceContacted(now);
    return since === null || since > days;
  }

  /** A contact this owner should follow up: stale past `days` (default 14). */
  needsFollowUp(days = 14, now: number = Date.now()): boolean {
    return this.isStale(days, now);
  }

  // ── effectful verbs: log notes and tasks through gateway.hubspot (the source) ──

  private async resolveId(): Promise<string> {
    const found = await this.api.hubspot.objectsGet({ objectType: "contacts", objectId: this.hs_object_id });
    if (!found?.id) throw new Error(`cannot resolve HubSpot contact: ${this.hs_object_id}`);
    return found.id;
  }

  /** Log a note against the contact, associated to it. */
  async logNote(body: string, now: number = Date.now()): Promise<HubSpotObject> {
    const contactId = await this.resolveId();
    const note = await this.api.hubspot.notesCreate({
      properties: { hs_note_body: body, hs_timestamp: new Date(now).toISOString() },
    });
    if (note?.id) {
      await this.api.hubspot.notesAssociate({ noteId: note.id, toObjectType: "contacts", toObjectId: contactId });
    }
    return note;
  }

  /** Create a follow-up task on the contact, due at `dueIso` (default: now). */
  async createFollowUpTask(title: string, dueIso?: string): Promise<HubSpotObject> {
    const contactId = await this.resolveId();
    const task = await this.api.hubspot.tasksCreate({
      properties: {
        hs_task_subject: title,
        // The host stamps an agent's write into hs_task_body (the spec's attribution field), as it does hs_note_body.
        hs_task_body: title,
        hs_timestamp: dueIso ?? new Date().toISOString(),
        hs_task_status: "NOT_STARTED",
        hs_task_type: "TODO",
      },
    });
    if (task?.id) {
      await this.api.hubspot.tasksAssociate({ taskId: task.id, toObjectType: "contacts", toObjectId: contactId });
    }
    return task;
  }
}

/**
 * A HubSpot CRM company materialized on demand (see `types/hubspot.yml`). Its graph
 * identity is the HubSpot object id (`hs_object_id`), so it dedupes whether reached by
 * domain (from an Organization) or by object id (from a contact's primary company).
 * The realm declares no operation that updates a company, so it has no write verb.
 */
export class HubSpotCompany extends Entity {
  declare hs_object_id?: string;
  declare domain: string;
  declare name?: string;
  declare industry?: string;
  declare website?: string;

  /** Whether the company has a usable web domain (its link key to Organization and CustomerAccount). */
  hasDomain(): boolean {
    return !!this.domain && this.domain.trim().length > 0;
  }
}

/**
 * A HubSpot owner (CRM user/seller) materialized on demand (see
 * `types/hubspot.yml`), keyed by the numeric owner `id`. A read-side anchor —
 * its only verb is a pure display helper. A deal or task is assigned to an
 * owner through `dealUpdate` or `tasksCreate` (`hubspot_owner_id`).
 */
export class HubSpotOwner extends Entity {
  // `id` (the numeric owner id, identity) is inherited from Entity.
  declare email?: string;
  declare firstName?: string;
  declare lastName?: string;

  /** Best display name from first/last, falling back to the email or owner id. */
  displayName(): string {
    const name = [this.firstName, this.lastName].filter(Boolean).join(" ").trim();
    return name || this.email || this.id;
  }
}

// ─── Namespaces ─────────────────────────────────────────────────────────────
// A method is called as `<namespace>.<method>`, and the runtime finds its class by the namespace: the
// name of an exported class in lower case. dist/manifest.json calls these namespaces `contact`,
// `company` and `owner`, so each needs a class of that name.

export class Contact extends HubSpotContact {}
export class Company extends HubSpotCompany {}
export class Owner extends HubSpotOwner {}
