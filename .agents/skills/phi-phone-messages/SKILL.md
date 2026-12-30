---
name: phi-phone-messages
description: Configure device-agnostic phone/SMS line sources for phi using the generic webhook contract, payload field aliases, token auth and gateway options (Android app, iPhone automation, serial modem, virtual number, CPaaS). Use when configuring phone lines, adding a gateway, or adding a provider-specific adapter.
---

# Phone message sources

Messages belong to a phone number, not a device. `apps/mail` implements one `webhook` source type: any gateway posting JSON or form data to `POST /api/hooks/sms/<source>`. Provider research is in `docs/mail-phone-messages.md`, number routes in `docs/phone.md`, config conventions in `.agents/skills/phi-config/SKILL.md`.

## Line configuration

One `[mail.sources.<name>]` entry per phone number:

```toml
[mail.sources.us-line]
# type = "webhook" # optional; webhook is the built-in source type
country = "US"
phone_number = "+12025550123"
token_env = "PHI_US_TOKEN"
# device_id = "gateway-1"
# sim_slot = 1
# carrier = "carrier-name"
```

Required: `country` (ISO 3166-1 alpha-2), `phone_number` (E.164), `token_env` or `token_file`. Optional: `type = "webhook"`, `device_id`, `sim_slot`, `carrier`, `enabled`.

## Webhook contract

- URL: `POST /api/hooks/sms/<source>`; token as `Authorization: Bearer <token>`, `X-Phi-Token: <token>`, or query `?token=<token>`.
- Content types: `application/json` or `application/x-www-form-urlencoded`.
- Field lookup is case-insensitive:
  - body: `body`, `text`, `message`, `content`, `textMessage`, `text_message`
  - sender: `from`, `sender`, `from_e164`, `phoneNumber`, `msisdn`, `source`
  - recipient: `to`, `recipient`, `to_e164`, `destination`; missing defaults to line `phone_number`
  - id: `Idempotency-Key` header, then `id`, `messageId`, `message_id`, `MessageSid`, `SmsSid`, `smsId`, `sid`; missing falls back to SHA-256 of raw body
  - timestamp: `receivedAt`, `received_at`, `timestamp`, `date`, `DateSent`, `sentTime`, `time`
- Body limit 1 MiB; malformed or unauthenticated requests return 400/401 and are not stored.
- Sender numbers are normalized with libphonenumber-js using the line country; non-number senders stay in `from_raw` with `from_e164` null.
- Dedupe key `(line_id, provider_message_id)`; retries return HTTP 200 with `deduped: true`.

## Gateways

- Android: SMS Gateway for Android, Textbee, SmsForwarder; iPhone: Fwrd or Shortcuts; serial modem: AT Gateway/Gammu; virtual number/CPaaS: provider inbound webhook (Twilio fields accepted directly).
- Remote gateways need HTTPS; expose only `/api/hooks/sms/<source>` through a reverse proxy or tunnel and keep the REST API loopback unless API auth is configured.

## Multi-country rules

- `country` belongs to the line; messages reference `line_id` and join `lines`. Use the configured line country for national-format parsing, never the number prefix; keep raw sender strings in `from_raw`.
- Future provider-specific adapters (HMAC/signature verification, backfill) add `type` values in `packages/shared/src/config.ts` and parsers in `apps/mail/src/adapters.ts` while keeping line and message schema fixed.
- Mainland China personal numbers use a local SIM in a phone/modem gateway; cloud SMS APIs deliver replies only to approved business messages.
