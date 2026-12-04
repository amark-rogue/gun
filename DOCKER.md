# Docker relay, capped at 1 GiB

Run a throwaway public Gun relay peer with Docker, without letting
it fill the host disk. The cap is enforced in JavaScript (`lib/cap.js`),
so the same option works in Node, Docker, and the browser:

```js
Gun({ cap: '1gb' }) // refuse writes when full (default)
Gun({ cap: { size: '1gb', full: 'drop' } }) // drop oldest store files
Gun({ cap: { size: '1gb', full: 'reset', every: '7d' } }) // wipe when full, and/or on a timer
```

## Quick start

```sh
docker compose up -d --build
docker compose ps
docker compose logs --tail=50
```

Peer URL (after you proxy it): `https://<your-host>/gun`, e.g.
`Gun('https://example.com/gun')`. Terminate TLS at your reverse
proxy; this container serves plain HTTP on `127.0.0.1:8765` only.

## The 1 GiB cap

`compose.yaml` sets `GUN_CAP=1gb` and `GUN_FULL=err`. `examples/http.js`
loads `lib/server.js`, which loads `lib/cap.js`. When used size would
pass the cap, puts fail with `ENOSPC`; reads of already-stored data
keep working. Change `GUN_FULL` to `drop` (evict oldest files) or
`reset` (wipe the store) if you want the relay to keep accepting
writes. `GUN_EVERY` (e.g. `7d`) wipes on a timer.

`./data` is a normal directory bind-mounted at `/data` (the container
working directory, where the RAD store writes `radata`). No loop
device, root, or fstab is required.

Logs are also capped: `json-file` logging, `max-size: 10m`, `max-file: 3`.

To wipe and start over:

```sh
bash scripts/clean.sh --yes
docker compose up -d --build
```

## What to watch for when the cap fills

- `docker compose logs` shows `ENOSPC` (or a reset/drop, if configured).
- The relay keeps serving already-stored data in `err` mode; new writes
  are rejected until you wipe or change `GUN_FULL`.

## Browser note

A plain browser GET to `/gun` returns 302 to `/#gun` from Gun
itself. That is normal. A Gun client does a websocket upgrade
to `/gun` and gets 101 Switching Protocols. Test the peer with:

```sh
curl -i -N -H "Connection: Upgrade" -H "Upgrade: websocket" \
  -H "Sec-WebSocket-Version: 13" \
  -H "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==" \
  http://127.0.0.1:8765/gun
```

Expect `HTTP/1.1 101 Switching Protocols`.

In a page, load `lib/cap.js` after Gun (or `lib/rindexed.js`) and pass
`cap` as above. The plugin is a no-op until `cap` / `GUN_CAP` is set.

## Deploying with a wrapper directory

This file assumes the checkout is the working directory (build
context `.`). If you deploy with a wrapper directory (e.g.
`/opt/gun` with the checkout in `./source`), change
`build.context` to `./source` and keep `./data` next to the
wrapper's compose file.
