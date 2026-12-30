---
name: phi-phone-messages
description: Configure phone/SMS message sources for phi across countries using iphone and virtual-phone webhooks, payload field mappings, token auth and future provider adapters. Use when adding or editing phone ingestion in apps/mail, phone sources in phi.toml, or webhook adapters.
---

# Phone message sources

Phone messages enter `apps/mail` through per-line webhook sources and are stored in SQLite with the email-compatible message schema. Research, provider coverage and the multi-country model are in `docs/mail-phone-messages.md` (Recommendation, Multi-country model, Provider matrix). Common config conventions are in `.agents/skills/phi-config/SKILL.md`.

## Implemented source types

One `[mail.sources.<line-name>]` entry per phone line. Required fields: `country` (ISO 3166-1 alpha-2), `phone_number` (E.164), `token_env` or `token_file`; optional `device_id`, `sim_slot`, `carrier`.

| Type | Sender | Accepted payload | Message id |
| --- | --- | --- | --- |
| `iphone` | Fwrd, iOS Shortcuts automation, other iPhone forwarder posting JSON | JSON object with `content`/`text`/`message`/`body`, optional `sender`/`from`, optional `date`/`timestamp`/`receivedAt` | `Idempotency-Key` header, then payload `id`/`messageId`/`message_id`/`smsId`, else SHA-256 of raw body |
| `virtual-phone` | Virtual number provider or forwarder posting JSON or form data | JSON or `application/x-www-form-urlencoded`: `body`/`text`/`message`/`content`/`textMessage`, optional `from`/`sender`/`phoneNumber`/`msisdn`, `to`/`recipient`, `id`/`messageId`/`MessageSid`/`SmsSid`/`smsId`, `timestamp`/`DateSent`/`receivedAt`/`time` | Payload id field, else SHA-256 of raw body |

Both adapters accept the source token as `Authorization: Bearer <token>`, `X-Phi-Token: <token>`, or `?token=<token>`. Put the token in the URL for senders such as Fwrd that cannot set headers.

## iPhone setup

- Fwrd posts JSON `{"content":"<text>","text":"<text>","sender":"<sender if enabled>"}` with an `Idempotency-Key` header; use `http://<host>:8787/api/hooks/sms/<source>?token=<token>` as its webhook endpoint.
- An iOS Shortcuts automation can POST the message text and optional sender as JSON to the same URL. Include `date` if the shortcut has the timestamp; otherwise the mail daemon uses arrival time.
- If the sender is missing, `from_raw` is null and `from_e164` is null; body and timestamp indexing still work.
- The line's `country` parses national-format senders such as `(202) 555-0100` to E.164. Alphanumeric or short-code senders stay in `from_raw` with `from_e164` null.

Example lines:

```toml
[mail.sources.iphone]
type = "iphone"
country = "US"
phone_number = "+12025550123"
token_env = "PHI_IPHONE_TOKEN"

[mail.sources.virtual-cn]
type = "virtual-phone"
country = "CN"
phone_number = "+8613800138000"
token_env = "PHI_VIRTUAL_TOKEN"
# device_id = "provider-device-id"
```

## Virtual phone setup

- Point the provider's inbound message webhook at `http://<host>:8787/api/hooks/sms/<source>?token=<token>` or attach the bearer header.
- JSON bodies and form-encoded provider callbacks both parse; field lookup is case-insensitive and supports nested-free flat payloads such as Twilio-style `MessageSid`, `From`, `To`, `Body`, `DateSent`.
- Missing `to` defaults to the configured `phone_number`; if `to` is present it is normalized with the line country and stored in `to_e164`.
- Provider signature verification is not implemented yet; the per-source token authenticates the request. Provider-specific HMAC/signature adapters can be added in `apps/mail/src/adapters.ts` while keeping the same line and message schema.

## Multi-country rules

- `country` belongs to the line, not individual messages; messages reference `line_id` and joins expose country/line phone. Multiple lines per country and multiple countries per host are supported by separate `[mail.sources.*]` tables.
- Normalize sender numbers with libphonenumber-js using the line country; store raw input in `from_raw`. Never infer line country from the number prefix.
- Webhook idempotency comes from `(line_id, provider_message_id)`; repeated webhooks return the existing id with `deduped: true`.
- For remote lines, expose only `/api/hooks/sms/<source>` through HTTPS (reverse proxy or tunnel) and keep the mail REST API loopback-only unless API auth is configured. See `docs/deploy-remote.md`.

## Future adapters and providers

- Additional gateway providers attach as new `type` values in `packages/shared/src/config.ts` and parsers in `apps/mail/src/adapters.ts`: SMS Gateway for Android and Textbee webhooks (HMAC), serial modem AT Gateway/Gammu, CPaaS inbound webhooks (Twilio, Telnyx, Plivo, Vonage, Infobip, Sinch).
- Provider coverage, two-way SMS support per country, Chinese enterprise A2P reply APIs and regional providers are tabulated in `docs/mail-phone-messages.md` (Provider matrix). Mainland China personal numbers use a local SIM with an iPhone/Android/modem gateway; Chinese cloud SMS APIs deliver replies to approved business messages, not personal inboxes.
