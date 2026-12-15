# Home Assistant sensor bridge

This optional Compose service runs on the same host as Lock In. It fetches eight sleep sensors and an optional Oura HRV sensor every ten minutes. Home Assistant’s SSH app reads its local Supervisor API. The web container can read the resulting JSON file but has no SSH key. The bridge has no published ports, web app database or access to the Cloudflare Docker network.

## What runs where

| Location | Responsibility |
| --- | --- |
| Home Assistant SSH app | [export.py](export.py) reads the configured sensor states and up to 30 days of Oura history. Only the entity ID, state, timestamp, data date and unit leave HA. |
| Unraid ha-bridge | [pull.py](pull.py) checks the SSH host key, downloads the JSON and atomically replaces the previous snapshot. |
| Lock In | [ha.js](../src/ha.js) checks snapshot age and updates the per-night Oura baseline. The Body tab shows the time the readings were collected. |

## Installation notes

Use the [REST configuration](../SETUP.md#home-assistant) if you already have an HA token. For the SSH deployment, leave the server’s HA_TOKEN empty. Keep credentials, sensor IDs and network details in private configuration.

1. In the app directory on the server, create private directories `bridge-private/identity` and `bridge-private/snapshots`. Generate a dedicated Ed25519 key at `bridge-private/identity/id_ed25519`. Store the SSH host public key verified through the trusted HA console in `bridge-private/identity/known_hosts`. Keep the private key readable only by its owner.
2. Install `export.py` and a private `entities.json` in the SSH app’s persistent `/data/lockin` directory, writable only by the administrator. The JSON contains the eight keys named in `FIELDS`, each mapped to its corresponding HA sensor entity ID. Set the corresponding HA_ENTITY_* variables in the server’s private environment. Optionally add `hrv` and set `HA_ENTITY_HRV` to the same Oura nightly average HRV sensor. It must report milliseconds and include `data_date` for historical comparisons. An HRV balance score is unsuitable.
3. Authorize only the bridge public key for this export. Use an OpenSSH restricted key with a fixed source address and a forced command that runs the exporter inside the SSH app’s Supervisor environment. Disable forwarding, interactive login and user startup files for this key. The exporter accepts no client-selected path, entity or script. Keep these restrictions in the SSH app’s persistent configuration.
4. Set `BRIDGE_SSH` to the SSH user and hostname in the private server environment. Use [compose.yaml](compose.yaml) as a Compose override alongside the existing service. A file named `docker-compose.override.yml` in the app root is picked up automatically by the default Compose invocation.
5. Run `docker compose up -d --build`, then verify `docker compose ps`, the Body timestamp and an automatic refresh. With the normal restart policy, both containers start with Docker unless deliberately stopped.

## Operations

The bridge retries after one minute on an error. It preserves the last good file on connection failure. A failed history request still permits current readings. The service reports unhealthy after 30 minutes without a fresh snapshot. Lock In warns at 30 minutes and rejects files aged 24 hours or more.

Run these commands from the deployment directory on Unraid.

```sh
docker compose ps
docker compose logs --tail 5 ha-bridge
docker compose exec -T ha-bridge python3 -I /app/pull.py --once
```

The last command requests an immediate collection. **Body → Refresh readings** reloads the latest file. If the SSH app’s host key changes, verify the new key through the HA console before updating the pin. To retire this bridge, stop the service, remove just its restricted public key from the SSH app and remove its Compose override.

Run the isolated collector tests with `python3 bridge/test_bridge.py`. Application tests run with `npm test`.
