# Site analysis: network and sync requirements

Analysis for the crowd phone light show: phones join a web app via QR, sync their clocks NTP-style over WebSockets, flash colours to a shared beat, and a live poll picks the effect. Target: 300+ phones at the Hackstage demo.

Measured on 2026-12-12 from Mihai's MacBook on the current Wi-Fi, using read-only commands only (no settings changed).

## Verdict

The sync targets can be met on this Wi-Fi **only if cues are scheduled ahead of time**. The server sends each cue (or the beat grid) 0.5–1 s early with a "fire at" timestamp, and each phone fires on its own synced clock.

"Fire when the message arrives" will **not** work: this connection's tail latency spikes to 100–400 ms, which would smear a single flash across the crowd.

## Technical requirements

| Area | Requirement |
|---|---|
| Perceived sync | All phones flash within ~30 ms of each other (about two frames at 60 Hz). Above 50–80 ms it reads as a ripple, not one flash. |
| Cue delivery | Cues sent 0.5–1 s ahead with a fire time on the shared clock. Network delay only has to be shorter than that lead time. Late cues are dropped, not played late. |
| Clock sync | Each phone within ~10 ms of the server. NTP-style over the WebSocket: 10–20 pings, keep the lowest-RTT samples, re-sync every 10–30 s. Use `performance.now()` + offset. |
| Server scale | 300+ concurrent WebSockets: light work for one Node or Go process. Per cue: 300 tiny messages. Sync: ~1 ping per phone per second. Poll votes go over the same socket. |
| Hosting | Server near the venue (Frankfurt or Bucharest). QR landing page served from a CDN, under ~200 KB, so 300 phones can load it at once. |
| Venue network | Enough APs (roughly one per 50–100 active phones, 5 GHz). DHCP pool larger than 300 (a /24 has only ~250 addresses). No captive portal. WebSockets (wss on 443) allowed. Mobile data as a fallback: its 30–80 ms latency is fine with scheduled cues. |
| Phones / browsers | Current iOS Safari and Android Chrome. Page must stay in the foreground: "tap to start" plus Screen Wake Lock API (iOS 16.4+). The web can't set brightness or go fully fullscreen on iPhone, so use a black UI. iOS Low Power Mode caps at 30 fps, adding up to ~33 ms of error on those phones. |
| Safety | Strobe capped at 2 Hz, no red strobe (from the prep pack). |

## Measurements

### Wi-Fi link

| Field | Value |
|---|---|
| Standard | 802.11ac |
| Band / channel | 5 GHz, channel 116, 40 MHz |
| Signal / noise | −62 dBm / −86 dBm (SNR 24 dB) |
| Transmit rate | 243 Mbps (MCS 5) |
| Security | None (open network) |

A decent link for one laptop.

### Latency

| Target | Samples | Loss | Min | Avg / median | Jitter (stddev) | Tail |
|---|---|---|---|---|---|---|
| Gateway 192.168.80.1 | 100 | 100% | – | – | – | Doesn't answer ICMP, so not testable |
| Cloudflare 1.1.1.1 (Bucharest PoP), 5/s | 100 | 0% | 5.5 ms | 13.7 ms avg | 7.2 ms | max 55 ms |
| Cloudflare 1.1.1.1, 10/s | 200 | ~8.5% | – | 13.1 ms median | – | p95 123 ms, p99 303 ms, max 405 ms |
| Google 8.8.8.8, 5/s | 100 | 0% | 14.0 ms | 20.7 ms avg | 6.2 ms | max 55 ms |

The loss in the faster run may be partly due to the aggressive ping rate.

### Cloud hosts (TCP connect time over 10 tries)

| Region | Median | Range |
|---|---|---|
| AWS eu-central-1 (Frankfurt) | ~48 ms | 39–84 ms |
| AWS eu-west-1 (Ireland) | ~56 ms | 54–110 ms |

## How the numbers map to the targets

- **Clock sync:** a minimum RTT of 5–15 ms bounds the offset error to a few ms, well inside the 10 ms target.
- **Cue delivery:** p99 of about 300 ms and a worst case of about 400 ms fit inside a 0.5–1 s lead time. Occasional lost packets mean the app should resend upcoming cues or send the beat grid in advance, so a single drop doesn't cost a flash.
- **Fire on receipt:** fails. A p95 of 123 ms alone exceeds the 30 ms spread target.

## What this test cannot tell us

- How the venue Wi-Fi behaves with 300 phones competing for airtime. Contention, not link speed, is the usual failure.
- The venue's AP count, DHCP pool size, captive portal and client isolation or firewall rules.
- How mobile data holds up in a dense crowd.
- Display and browser delay differences between phone models (often 10–50 ms), which no network test shows.
- Anything beyond one laptop at one moment.

## Next steps

1. Ask the venue for its network specs: APs, DHCP pool, captive portal, whether WebSockets are allowed.
2. Build a minimal sync prototype and test it with 20–30 phones, ideally at the venue.
