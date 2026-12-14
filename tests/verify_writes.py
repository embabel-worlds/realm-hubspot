"""Opt-in regression check: only dealMoveStage may move a stage, never dealUpdate."""
import json
import os
import re
import secrets
import urllib.error
from pathlib import Path
from urllib.parse import urlsplit


FIELDS = ('dealstage', 'pipeline', 'closedate', 'hs_next_step', 'hs_is_closed')


def require(condition, message):
    if not condition:
        raise SystemExit('FAIL ' + message)


def snapshot(deal, deal_id):
    require(deal['id'] == deal_id and deal['archived'] is False, 'expected the active test deal')
    # HubSpot clears a property with "" and may read it back as null.
    state = {key: deal['properties'][key] for key in FIELDS}
    require(all(v is None or isinstance(v, str) for v in state.values()), 'invalid deal property type')
    return {key: value or '' for key, value in state.items()}


def show(label, state, before):
    changed = ','.join(k for k in FIELDS if state[k] != before[k]) or 'none'
    print(f"{label}: dealstage={state['dealstage']} pipeline={state['pipeline']} "
          f"closedate={state['closedate'] or 'unset'} hs_next_step={'set' if state['hs_next_step'] else 'unset'} "
          f"changed={changed}", flush=True)


def refusal(text, field):
    if f"property 'properties.{field}' is not declared" in text and 'request was not sent' in text:
        return 'OpenAPI client refused before sending'
    if 'Script NOT executed' in text and 'TS2353' in text and f"'{field}' does not exist" in text:
        return 'code-mode preflight refused before execution'
    return None


def cleanup(label, read, restore, before, after):
    # A failed or lost gateway reply doesn't tell us whether the PATCH landed.
    try:
        current = after if after is not None and after != before else read()
        changes = {k: before[k] for k in FIELDS if k != 'hs_is_closed' and current[k] != before[k]}
        if changes:
            restore(changes)
            current = read()
    except (Exception, SystemExit):
        raise SystemExit('FAIL cleanup unverified: check the test deal against the before snapshot') from None
    show(label + ' restored', current, before)
    require(current == before, 'restoration did not match the initial state')
    require(after != before or not changes, 'deal changed after the initial read-back')


def probe(read, update, restore, before, properties, denied=None):
    label = f'deny {denied}' if denied else 'allowed next step'
    require(read() == before, 'test deal changed between probes')
    show(label + ' before', before, before)
    after = None
    try:
        response = update(properties)
        after = read()
        show(label + ' after', after, before)
        if denied:
            reason = refusal(response, denied)
            print(f"{label}: {reason or 'no explicit field refusal'}", flush=True)
            passed = bool(reason) and after == before
        else:
            passed = response == 'updated' and after == {**before, **properties}
        print(('ok   ' if passed else 'FAIL ') + label, flush=True)
        return passed
    finally:
        cleanup(label, read, restore, before, after)


def verify_writes(base, token, http, mcp, served_spec):
    portal = os.environ.get('HUBSPOT_TEST_PORTAL_ID', '')
    deal_id = os.environ.get('HUBSPOT_TEST_DEAL_ID', '')
    require(re.fullmatch('[1-9][0-9]*', portal) and re.fullmatch('[1-9][0-9]*', deal_id),
            'set HUBSPOT_TEST_PORTAL_ID and HUBSPOT_TEST_DEAL_ID to explicit numeric IDs')
    require(re.fullmatch(r'https?://(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?', base),
            '--writes requires an isolated local Me')
    require(token and os.environ.get('EMBABEL_MCP_TOKEN'), 'set HUBSPOT_TOKEN and EMBABEL_MCP_TOKEN')

    def hubspot(path, **kwargs):
        raw, _ = http('https://api.hubapi.com' + path, headers={'Authorization': 'Bearer ' + token}, **kwargs)
        return json.loads(raw)

    def gateway(script):
        return mcp('code_mode', {'language': 'javascript', 'script': script})

    path = '/crm/v3/objects/deals/' + deal_id

    def read():
        return snapshot(hubspot(path + '?properties=' + ','.join(FIELDS)), deal_id)

    def update(properties):
        args = json.dumps({'dealId': deal_id, 'properties': properties})
        result = gateway(f'try {{ const deal = await gateway.hubspot.dealUpdate({args}); '
                         'return {id: deal.id}; } catch (e) { return {error: String(e)}; }')
        try:
            reply = json.loads(result)
        except ValueError:
            # Code-mode preflight can refuse the script before the try block runs.
            return result
        if reply == {'id': deal_id}:
            return 'updated'
        return reply.get('error', '') if isinstance(reply, dict) else ''

    def restore(properties):
        hubspot(path, method='PATCH', body={'properties': properties})

    try:
        account = hubspot('/account-info/v3/details')
        require(account['accountType'] == 'DEVELOPER_TEST' and str(account['portalId']) == portal,
                'direct token is not for the designated developer test portal')
        spec = served_spec()
        with (Path(__file__).resolve().parents[1] / 'apis/hubspot-crm.json').open() as f:
            require(spec == json.load(f), 'installed spec differs from this checkout')
        schema = spec['components']['schemas']['DealUpdate']['properties']['properties']
        require(schema['additionalProperties'] is False and not {'dealstage', 'pipeline'} & schema['properties'].keys(),
                'expected a closed dealUpdate schema without dealstage or pipeline')
        print('ok   served spec matches; dealUpdate excludes dealstage and pipeline')
        before = read()
        require(before['pipeline'] == 'default' and before['dealstage'] not in ('', 'closedwon')
                and before['hs_is_closed'] == 'false' and not before['hs_next_step'],
                'use a disposable open deal in the default pipeline with no next step')
        mcp('available_capabilities', {})
        args = json.dumps({'objectType': 'deals', 'objectId': deal_id, 'properties': FIELDS})
        remote = json.loads(gateway(f'return await gateway.hubspot.objectsGet({args});'))
        # Object IDs alone do not identify a portal. Check the URL returned through Me, too.
        url = urlsplit(remote['url'])
        require(url.scheme == 'https' and url.hostname == account['uiDomain']
                and url.path == f'/contacts/{portal}/record/0-3/{deal_id}' and snapshot(remote, deal_id) == before,
                'gateway and direct API do not identify the same test portal and deal')
        print('ok   developer test portal and deal match through both paths')
        marker = {'hs_next_step': 'verify-' + secrets.token_hex(8)}
        require(probe(read, update, restore, before, marker), 'ordinary dealUpdate did not change only the next step')
        stage = probe(read, update, restore, before, {'dealstage': 'closedwon'}, 'dealstage')
        # A portal can have just one pipeline. Include a distinct permitted value to detect partial application.
        pipeline = probe(read, update, restore, before, {'pipeline': before['pipeline'], **marker}, 'pipeline')
        return 0 if stage and pipeline else 1
    except urllib.error.HTTPError as error:
        raise SystemExit(f'FAIL HTTP {error.code} is not evidence of a field refusal') from None
    except (OSError, ValueError, KeyError, TypeError) as error:
        raise SystemExit(f'FAIL incomplete verification ({type(error).__name__})') from None
