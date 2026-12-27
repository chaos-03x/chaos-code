# Chaos Connect troubleshooting

A Chaos Connect connection passes through four stages:

1. **This device** reaches Chaos Connect over the internet.
2. **Chaos Connect** verifies your sign-in and host link.
3. **The host's tunnel** (`cloudflared`) forwards the request to the host.
4. **Chaos on the host** answers.

When a connection fails, open **Settings → Environments**, select the environment, and choose **Details**—the first failed stage identifies the cause below. On the host itself, run `chaos connect status` or check **Settings → Sharing & access**.

## The host's tunnel is offline

Chaos Connect could not reach the host's tunnel (host is asleep/offline, Chaos isn't running, or outbound port 7844 is blocked).

1. Confirm the host is awake and running Chaos.
2. Run `chaos connect status` on the host.
3. If the host was offline for 7+ days on an older version, start and update Chaos on the host to recreate its tunnel.

## Port 7844 is blocked on the host

`cloudflared` connects outbound to Cloudflare on **TCP and UDP port 7844** (normal web traffic still works when 7844 is blocked).

- **Tailscale exit node**: Run `tailscale set --exit-node=` on the host or allow outbound 7844 on the exit node.
- **Work VPN / firewall**: Allow outbound TCP/UDP 7844, or bypass Chaos Connect by adding a direct Tailscale route ([Reach one machine several ways](./remote-access.md#reach-one-machine-several-ways)).

## The tunnel works, but T3 Code does not answer

The tunnel is up, but Chaos didn't respond on `127.0.0.1` (crashed, starting up, port changed, or `T3CODE_HOST` bound only a non-loopback IP).

Restart Chaos on the host (`chaos service restart` for a background service) and run `chaos connect status`.

## T3 Code on the host returned an error

The host answered but couldn't complete the request. A full disk on the host is one cause.

1. Check that the host has free disk space.
2. Restart Chaos on the host (`chaos service restart` for a background service).
3. If it keeps failing, copy the diagnostics from **Details** and look for the trace ID in Chaos's log on the host.

## The T3 Connect address does not resolve or answer

The host's Chaos Connect address failed DNS, TLS, connection, or timed out.

1. Confirm the host is online and run `chaos connect status`.
2. If only the host fails, check DNS/VPN/proxy (stale DNS caches clear in ~30 minutes).
3. If the address is missing from public DNS, wait: the host asks Chaos Connect to publish it again after 5 minutes, and it can take 30 more to appear everywhere.
4. If the address no longer points to this host, re-link it: toggle **Chaos Connect** off and on in **Settings → Sharing & access**, or run `chaos connect link` and restart the server.

## This device can't reach T3 Connect

The issue is on the client device's network:

1. Check for captive portals or dead Wi-Fi.
2. Temporarily disable VPNs, firewalls, ad blockers, or DNS filters (on iPhone, test turning off Wi-Fi **Connectivity Assist**).
3. Try another network or add a direct Tailscale route ([Reach one machine several ways](./remote-access.md#reach-one-machine-several-ways)).

## Sign-in, account, or link problems

- **Different account**: Sign in to the same Chaos Connect account on both sides (on host: `chaos connect logout && t3 connect`).
- **Chaos Connect disabled on host**: Turn on **Settings → Sharing & access → Chaos Connect** or run `chaos connect`.
- **Link not yet applied**: Restart Chaos on the host (`chaos service restart` or restart desktop app).
- **Expired session**: Sign out of Chaos Connect and sign back in.
- **Waiting for device approval**: Approve the displayed code from an existing device or run `chaos auth connect-device approve <code>` on the host ([Approve new devices](./remote-access.md#approve-new-devices)).
- **Machine limit reached**: Deregister an unused host or [link a paid T3 Chat account](./remote-access.md#more-machines-with-t3-chat), then restart the host.

## The clock is off

Chaos Connect uses short-lived signed proofs. Enable automatic date and time on both the host and client device, then retry.

## The host runs an older T3 Code

Update Chaos on the host machine ([Updating Chaos](./updating.md)).

## T3 Connect returned an error

| Error                                            | Fix                                                                                                                           |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `environment_link_limit_exceeded` / tunnel limit | Deregister an unused host or link a paid T3 Chat account, then restart the host.                                              |
| `auth_invalid` / `invalid_bearer`                | Run `chaos connect login` (or `chaos connect logout && t3 connect`), then restart the server.                                       |
| Expired or invalid link proof                    | Sync system clock, update Chaos, and restart.                                                                               |
| HTTP 403 (unrecognized)                          | If device approval is on, update the client and approve it; otherwise check proxies/firewalls and save any Cloudflare Ray ID. |
| HTTP 408, 429, or 5xx                            | Temporary—wait a few minutes for automatic retry.                                                                             |

After fixing a permanent error, restart the host (`chaos service restart` or restart `chaos serve`). If Chaos stops when SSH disconnects, see [background-service troubleshooting](./background-service.md#troubleshooting).

## Report a problem

Open an issue on [GitHub](https://github.com/pingdotgg/t3code/issues) with:

- **Copy diagnostics** from the environment's **Details**
- Output of `chaos connect status` on the host
- Trace ID (if shown)
- `~/.chaos-code/userdata/logs/relay-client.ndjson` (tunnel tokens are already stripped)
