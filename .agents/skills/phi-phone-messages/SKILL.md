---
name: phi-phone-messages
description: Configure phone/SMS message sources for phi across countries: Android gateways (SMS Gateway for Android, Textbee), serial modems, generic webhooks and CPaaS inbound providers. Use when adding or editing phone message ingestion in apps/mail, phone sources in phi.toml, or webhook verification.
---

# Phone message sources

Phone messages (SMS) enter `apps/mail` through webhook source adapters and are stored with the email messages in SQLite. Research, provider coverage and the multi-country model are in `docs/mail-phone-messages.md` (Recommendation, Multi-country model, Provider matrix). Common config conventions are in `.agents/skills/phi-config/SKILL.md`.

## Source types

One source per phone line. Use `[mail.sources.<line-name>]`:

| Type | Gateway | Inbound verification | Required fields |
| --- | --- | --- | --- |
| `sms-gateway-android` | SMS Gateway for Android (SMSGate) or AT Gateway | HMAC-SHA256: `X-Signature = hex(HMAC(secret, raw_body + X-Timestamp))` | `country`, `phone_number`, `signing_key_env` or `signing_key_file`, optional `device_id` |
| `textbee` | Textbee Android gateway | `X-Textbee-Signature: t=<unix>,v1=<hex HMAC(secret, "<t>.<raw_body>")>` | `country`, `phone_number`, `device_id`, `webhook_secret_env` or `webhook_secret_file` |
| `sms-webhook` | SmsForwarder or custom forwarder | Bearer token plus optional HMAC | `country`, `phone_number`, `token_env` or `token_file`, optional `hmac_secret_env` |
| `cpaas` (later) | Twilio, Telnyx, Plivo, Vonage, Infobip, Sinch, etc. | Provider-specific signature (for example `X-Twilio-Signature`) | `provider`, `country`, `phone_number`, provider credentials via `*_env` |

Rules:

- `phone_number` is E.164 (`+<country code><number>`); `country` is ISO 3166-1 alpha-2 and belongs to the line, not to individual messages.
- One line per country/number; multiple SIMs can live on one device (`sim_slot`) and multiple lines can share a `device_id`.
- A remote phone pushes webhooks to the host over HTTPS or a tunnel; keep the REST API loopback and expose only `/api/hooks/sms/<source>` through a TLS reverse proxy or tailnet.
- Verify signatures on the raw body before JSON parsing, reject timestamps older than a few minutes, cap body size, return 2xx quickly, and process idempotently with dedupe key `(source, provider_message_id)`.
- Secrets come from `*_env` or `*_file` only. Message bodies are not logged by default; phone messages contain OTPs.

## Example lines

```toml
[mail.sources.phone-us]
type = "sms-gateway-android"
country = "US"
phone_number = "+12025550123"
signing_key_env = "PHI_SMSGATE_US_KEY"
# device_id = "..." # when one SMSGate account has several devices

[mail.sources.phone-cn]
type = "textbee"
country = "CN"
phone_number = "+8613800000000"
device_id = "textbee-device-id"
webhook_secret_env = "PHI_TEXTBEE_CN_SECRET"

[mail.sources.phone-gb]
type = "sms-webhook"
country = "GB"
phone_number = "+447700900000"
token_env = "PHI_SMS_GB_TOKEN"
```

## Payload mapping

- SMSGate `sms:received`: `messageId` -> provider_message_id, `message` -> body, `sender`/`recipient` -> E.164 via libphonenumber-js with the line country as default region, `simNumber` -> sim_slot, `receivedAt` -> UTC timestamp. Handle `sms:batch:received` for history export; ignore outgoing events for inbound indexing. MMS events can be stored raw for later.
- Textbee `MESSAGE_RECEIVED`: `smsId` -> provider_message_id, `message` -> body, `deviceId` -> device, sender/recipient fields per webhook event reference, normalize to E.164.
- SmsForwarder/custom: map configurable fields to the shared inbound payload; if a sender omits `+`, parse with the line's country.

Backfill: SMSGate `GET /inbox` returns stored messages; `POST /inbox/refresh` emits batch webhooks (up to 100 messages) for history export. Textbee exposes account message history via its API. Dedupe absorbs replays, so backfill can run on every start or on demand.

## Choosing a provider or gateway

- Default for personal numbers in any country: Android gateway (SMS Gateway for Android or Textbee) with a local SIM. Works in mainland China where foreign CPaaS two-way SMS is unavailable.
- No Android device: AT Gateway (same SMSGate API/webhook format) or Gammu `RunOnReceive` via the generic webhook.
- Number without hardware: CPaaS adapter, after checking two-way SMS support for that country in `docs/mail-phone-messages.md` (Provider matrix). Mainland China personal numbers cannot be provisioned through foreign CPaaS.
- Chinese business A2P replies: Alibaba Cloud `SmsUp`, Tencent Cloud `PullSmsReplyStatus` or Volcengine uplink callback; they only receive replies to approved business templates and require mainland company qualification.
- Verification-code marketplaces are not supported as sources.
