# Phone messages

Research for phone message (SMS/MMS) ingestion in `apps/mail` and the provider landscape for supporting phone lines in different countries. This document proposes the first phone-message implementation; final adapter choice is an open question in `docs/architecture.md`.

## Options

| Approach | Examples | Strengths | Limits |
| --- | --- | --- | --- |
| Android gateway webhook | SMS Gateway for Android, Textbee, SmsForwarder | Uses your own SIM in any country, no per-message API fees, incoming webhooks, existing message history | Phone must stay powered and online, carrier plan needed, RCS/iMessage not covered |
| Serial modem gateway | AT Gateway (SMSGate), Gammu SMSD | Always-on Linux host with USB modem, self-contained local API and webhooks | Modem hardware, no MMS over AT commands, 2G/3G sunset needs LTE modem |
| CPaaS inbound SMS | Twilio, Telnyx, Plivo, Vonage, Sinch, Infobip, Bird, AWS, Azure | Rented numbers without hardware, signed webhooks, managed compliance | Country availability and registration differ, per-number and per-message cost, mainland China mostly unsupported |
| China enterprise A2P replies | Alibaba Cloud SMS `SmsUp`, Tencent Cloud `PullSmsReplyStatus`, Volcengine uplink callback | Local Chinese enterprise SMS with reply callbacks | Only replies to business-signed messages, not a personal inbound number; company qualification and signature/template approval |
| Messaging bridges | mautrix-gmessages (Google Messages SMS/RCS), BlueBubbles (iMessage) | Existing phone conversation history in Matrix or iMessage | Extra homeserver or Mac, not an SMS webhook gateway |

### Android gateway webhooks

- **SMS Gateway for Android** (active): Android 6.0+, send and receive SMS, MMS and data SMS, multipart reassembly, multi-SIM and multi-device, local server, cloud server or private server mode. Webhooks sign requests with HMAC-SHA256: `X-Signature = hex(HMAC_SHA256(signing_key, raw_body + X-Timestamp))`; `sms:received` carries `messageId` (content-based ID), `message`, `sender`, `recipient`, `simNumber`, `receivedAt`. Batch events (`sms:batch:received`, up to 100 messages) export historical messages via `POST /inbox/refresh`. Default webhook retry runs about 2 days with exponential backoff. AT Gateway extends the same API to serial AT modems. Sources: https://github.com/capcom6/android-sms-gateway, https://docs.sms-gate.app/features/webhooks/, https://docs.sms-gate.app/at-gateway/.
- **Textbee** (active): Android 7.0+, works without Google services from app 2.12.0, REST API, signed webhooks, MCP server, multi-device and multi-SIM, account-level message history, self-host with Docker Compose or hosted free plan. Webhook signature header `X-Textbee-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<raw_body>")>`; `MESSAGE_RECEIVED` payload includes `smsId`, `message`, `deviceId`. Sources: https://github.com/textbee/textbee, https://www.textbee.dev/docs/webhooks.
- **SmsForwarder**: Chinese Android forwarding app with rule-based forwarding to generic webhooks, email and chat bots; popular for Chinese phones, with events for SMS, calls and app notifications. Android 4.4 to 13.0 in v3.x. Suitable behind the generic signed webhook adapter rather than a dedicated adapter. Source: https://github.com/pppscn/SmsForwarder.

### Serial modem gateways

- **AT Gateway** (SMSGate ecosystem): self-contained gateway for SIM800L-class and 3G/4G AT-command modems; serves the SMSGate API locally with Basic auth, HMAC-SHA256 webhooks, SQLite store, Prometheus metrics and a persistent retry queue. Environment config includes `MODEM__PORT`, `MODEM__DEFAULT_REGION` (ISO country for numbers without `+`), `MESSAGES__MAX_SEGMENTS`. Handles SMS and data SMS; MMS is never received over AT commands. One modem per gateway. Source: https://docs.sms-gate.app/at-gateway/.
- **Gammu SMSD**: mature SMS daemon for many phones and modems; stores received messages in files, SQLite/MySQL/PostgreSQL or ODBC; `RunOnReceive` runs a script per message or multipart group. On POSIX, SMSD waits for the script to exit, so slow scripts delay further message reads. No MMS. Sources: https://docs.gammu.org/smsd/, https://docs.gammu.org/smsd/run.html.

### CPaaS inbound SMS

Global providers rent local, toll-free, short-code or mobile numbers and POST inbound messages to a webhook. Request formats and signature schemes differ per provider; Twilio, for example, sends `application/x-www-form-urlencoded` with `MessageSid`, `From`, `To`, `Body`, `NumMedia` and `NumSegments` and signs requests with `X-Twilio-Signature` (https://www.twilio.com/docs/messaging/guides/webhook-request). Regulatory registration applies: US 10DLC/toll-free verification, India DLT, and country-specific sender ID rules; alphanumeric sender IDs cannot receive inbound messages. Mainland China two-way SMS is not available on Twilio, and Chinese cloud SMS inbound callbacks only cover replies to your business messages.

### China enterprise A2P replies

- **Alibaba Cloud SMS**: inbound reply messages (`SmsUp`) through MNS queues or HTTP batch push. `SmsUp` fields: `dest_code`, `send_time`, `sequence_id`, `phone_number`, `content`. Configure in console under 回执配置 > 上行消息接收. Domestic SMS signatures require mainland China company qualification and real-name filing; Alibaba documentation states personal self-use qualification cannot pass signature real-name filing, while international/HK/Macau/Taiwan SMS needs no qualification, signature or template. Sources: https://help.aliyun.com/zh/sms/developer-reference/configure-delivery-receipts-1, https://help.aliyun.com/zh/sms/developer-reference/smsup/, https://help.aliyun.com/zh/sms/user-guide/qualification-application-description.
- **Tencent Cloud SMS**: `PullSmsReplyStatus` pulls reply status (needs activation through Tencent Cloud SMS assistant; queue mode, each record pulled once; max 100 per call) or use the reply callback. Reply fields include `CountryCode`, `ReplyContent`, `SubscriberNumber`, `ExtendCode`, `ReplyTime`, `PhoneNumber`, `SignName`. Sources: https://cloud.tencent.com/document/api/382/55979.
- **Volcengine SMS**: configure an uplink callback URL in the console under 回执配置; sends a JSON array with `account`, `sub_account`, `signature`, `content`, `mobile`, `channel_type`, `service_id`, `recv_time`, `ext`; retries 10 times over increasing intervals up to 86400 seconds and expects HTTP 200. Source: https://www.volcengine.com/docs/sms-service/sm-suplinkcallback?lang=zh.

These China APIs deliver replies to business SMS sent under an approved signature and template. They do not provision a personal mobile number whose arbitrary inbound SMS can be indexed. For personal Chinese numbers, use a local SIM in an Android gateway or modem gateway.

### Bridges

- **mautrix-gmessages** bridges Google Messages SMS/RCS via device pairing into Matrix. Requires an Android phone with Google Messages and a Matrix homeserver; useful for RCS later, not a direct webhook source.
- **BlueBubbles** reads the iMessage database on macOS. It covers iMessage, not SMS received by an iPhone; iOS has no public API for reading SMS.

## Recommendation

Phone ingestion is number-centric: a line is a phone number, and any gateway holding or terminating that number posts messages to phi over one webhook contract. The first implementation has one device-agnostic source type, `webhook`; the gateway is interchangeable:

1. iPhone: Fwrd or a Shortcuts automation posts JSON (`content`/`text`, optional `sender`/`from`, optional `date`/`timestamp`/`receivedAt`).
2. Android: SMS Gateway for Android, Textbee or SmsForwarder posts JSON or form data (`message`, `sender`, `recipient`, `messageId`, `receivedAt` or equivalent aliases).
3. Serial modem: AT Gateway or Gammu `RunOnReceive` posts the same JSON/form fields.
4. Virtual number or CPaaS: provider inbound webhook posts JSON/form fields (`From`/`To`/`Body`/`MessageSid`/`DateSent` etc.).

Accepted fields are case-insensitive aliases:
- body: `body`, `text`, `message`, `content`, `textMessage`
- sender: `from`, `sender`, `phoneNumber`, `msisdn`
- recipient: `to`, `recipient`, `destination` (missing recipient defaults to the line number)
- id: `Idempotency-Key` header, then `id`, `messageId`, `message_id`, `MessageSid`, `SmsSid`, `smsId`, `sid`; missing id falls back to SHA-256 of the raw body
- timestamp: `receivedAt`, `received_at`, `timestamp`, `date`, `DateSent`, `sentTime`, `time`

Implementation:

- `[mail.sources.<name>]` declares a line with `country`, E.164 `phone_number`, optional `type = "webhook"`, and a token from `token_env` or `token_file`.
- `POST /api/hooks/sms/<source>` resolves the enabled source, verifies the token from `Authorization: Bearer`, `X-Phi-Token` or `?token=`, rejects bodies over 1 MiB, parses JSON or form data, normalizes the sender and inserts with dedupe `(line_id, provider_message_id)`.
- Additional provider-specific types can add HMAC/signature verification or history backfill while the line and message schema stay fixed.
- The REST API stays loopback by default. Remote gateways post to the webhook path through a TLS reverse proxy or tunnel; see `docs/deploy-remote.md`.

## Multi-country model

A line is one phone number in one country. One host holds many lines across countries; each line has its own token and one gateway.

- `lines` table: `id` (source config name), `kind` (`webhook`), `country` (ISO 3166-1 alpha-2), `phone_e164`, optional `device_id`, `sim_slot`, `carrier`, `enabled`, `updated_at`. Multiple lines can share a device or a country.
- `messages` table: `id`, `channel` (`sms`), `line_id`, `provider_message_id`, `direction`, `from_e164`, `from_raw`, `to_e164`, `body`, `received_at` (epoch ms UTC), `raw_payload`, `created_at`; unique on `(line_id, provider_message_id)`.
- `messages_fts` external-content FTS5 table over `body`, `from_e164`, `to_e164` using the trigram tokenizer; triggers keep it synchronized. Substring and CJK terms of three or more characters use the index; shorter terms fall back to `LIKE`.
- Sender numbers are normalized with `libphonenumber-js` to E.164 at ingestion using the line's `country` as default region for national-format input. Non-number senders (short codes, alphanumeric IDs) store in `from_raw` with `from_e164` null. The message's country comes from its line, not the sender prefix.

Source configuration in `phi.toml`:

```toml
[mail.sources.us-line]
type = "webhook"
country = "US"
phone_number = "+12025550123"
token_env = "PHI_US_TOKEN"
# device_id = "gateway-1"

[mail.sources.cn-line]
type = "webhook"
country = "CN"
phone_number = "+8613800138000"
token_env = "PHI_CN_TOKEN"
```

Multi-country deployment:

- Local host: any gateway posts to `http://127.0.0.1:8787/api/hooks/sms/<source>?token=<token>`; gateways that support headers can send `Authorization: Bearer <token>`.
- Remote line in another country: expose only `/api/hooks/sms/<source>` through HTTPS (reverse proxy or tunnel); keep one source per line so tokens and country stay separate.
- The webhook payload may omit recipient; `to_e164` defaults to the configured line number. If present, `to` is normalized against the line country.
- Keep tokens per source in env variables or `0600` files. Structured logs include source, message id and dedupe status without message bodies.
- Store times in UTC. Payload timestamps accept ISO 8601 strings, Unix seconds, Unix milliseconds and numeric strings.

## Provider matrix

Cheap per-country number routes and activation prices are in `docs/phone.md`.

### Global CPaaS

| Provider | Coverage and fit | Inbound mechanism | Notes |
| --- | --- | --- | --- |
| Twilio | Global numbers and per-country guidelines | Webhook, form-encoded; `MessageSid`, `From`, `To`, `Body` | Two-way SMS unsupported in China, Taiwan, India, South Korea, UAE, Saudi Arabia, Turkey, Russia, Indonesia, Vietnam, Nigeria (Twilio country pages); supported in US, Canada, UK, Germany, France, Hong Kong, Singapore, Japan, Brazil, Australia, Mexico, Thailand, Philippines, Malaysia, South Africa. US needs A2P registration. |
| Telnyx | 130+ countries calling, direct carrier presence in 30+ countries, 7M+ numbers | REST messaging webhooks | Check country and number-type support on the coverage page. |
| Plivo | 226 countries delivery, 190+ countries coverage, 1,600+ carriers | Inbound SMS webhook | Coverage page lists outbound and inbound SMS per country. |
| Vonage | Global SMS API | Inbound SMS webhook | Check country coverage before buying numbers. |
| Sinch | Global SMS REST API | Inbound webhook | Global aggregator; country rules vary. |
| Infobip | Local numbers in 150+ countries, two-way SMS | Inbound webhook | Strong in Europe, Middle East, Africa, LATAM, APAC. |
| Bird | Global SMS | Inbound webhooks | Former MessageBird. |
| Bandwidth | U.S. and Canada focus, 10DLC/toll-free/short code | Inbound webhooks | Not the first pick for multi-country outside North America. |
| AWS End User Messaging SMS | Global A2P send, RCS with SMS fallback | Two-way messaging documented separately | Send-focused; verify two-way and number availability per country. |
| Azure Communication Services | Supported countries depend on subscription billing location | Receive SMS events through Azure Event Grid | Toll-free only sends/receives in US, Canada and Puerto Rico; short codes are domestic only. |
| ClickSend | Global SMS API | Inbound webhooks | Self-serve, 190+ countries claimed on site. |
| SMSGlobal | Global SMS API | Inbound webhooks | Australia/APAC base, global reach. |

### Regional providers

| Region | Providers | Notes |
| --- | --- | --- |
| Mainland China | Alibaba Cloud SMS, Tencent Cloud SMS, Volcengine SMS, Huawei Cloud SMS, Baidu Cloud SMS, China Mobile Cloud MAS, China Unicom, Submail, Yunpian | Inbound is business reply callbacks (`SmsUp`, `PullSmsReplyStatus`, uplink callback). Domestic signatures need mainland company qualification; personal Chinese numbers need a SIM gateway. |
| Hong Kong | Twilio (two-way supported), local carriers and CPaaS | Number portability available. |
| Taiwan | Mitake (三竹), Every8d | Twilio two-way unsupported on Taiwan. |
| South Korea | Solapi, CoolSMS, Naver Cloud SENS, Aligo | Twilio two-way unsupported. |
| Japan | Twilio (two-way supported), local providers | |
| India | Gupshup, MSG91, Kaleyra, Exotel, Textlocal | Twilio two-way unsupported; DLT registration applies to Indian A2P SMS. |
| Southeast Asia | Twilio (Singapore, Thailand, Philippines, Malaysia two-way supported; Indonesia, Vietnam unsupported), local CPaaS | Check per-country rules. |
| Middle East | Unifonic, CEQUENS, Infobip | Twilio two-way unsupported in UAE, Saudi Arabia, Turkey. |
| Africa | Africa's Talking, Termii, Infobip, Sinch | Twilio two-way supported in South Africa, unsupported in Nigeria. |
| LATAM | Twilio (Brazil, Mexico two-way supported), Infobip, Sinch, Telnyx | |
| Europe and UK | Twilio, Sinch, Infobip, Vonage, Bird | Twilio two-way supported in UK, Germany, France. |
| Russia | Local carriers or SIM gateway | Twilio two-way unsupported. |

### Twilio two-way SMS snapshot

From the per-country Twilio SMS guidelines pages (`/en-us/guidelines/<cc>/sms`):

- **Two-way supported:** US, CA, GB, DE, FR, HK, SG, JP, BR, AU, MX, TH, PH, MY, ZA.
- **Two-way unsupported:** CN, TW, IN, KR, AE, SA, TR, RU, ID, VN, NG.

### Second-line and virtual number services

These provide numbers without hardware gateways; most have limited or no inbound API.

- **Google Voice**: US numbers, free consumer product, receive SMS in app/web; no public inbound API, not designed for automated indexing.
- **TextNow**: US/Canada numbers, consumer app; no public inbound API.
- **OpenPhone**: US/Canada business phone; not multi-country.
- **Sonetel, Localphone, Zadarma**: virtual numbers in select countries; SMS receiving varies by number and country, APIs are limited.
- **JMP.chat**: numbers delivered over XMPP; check country availability and SMS inbound support per number.
- **NumberBarn**: US/Canada number marketplace and porting; not an API-first inbound SMS service.
- **Mainland China**: mobile virtual operator SIMs (170/171/192 prefixes and similar) still require real-name registration and a physical SIM/device; no public inbound SMS API.
- **Verification-code marketplaces** (5sim, SMS-Activate, SMS-Man, OnlineSIM, SMSPool, Grizzly SMS): temporary recycled numbers for one-off verification; numbers expire and are reused, so they are not durable message sources.

### Choosing by situation

| Situation | Recommended path |
| --- | --- |
| Have an Android phone and a local SIM in the country | SMS Gateway for Android (or Textbee) webhook source |
| Have a spare Linux host and USB LTE modem | AT Gateway or Gammu SMSD via generic webhook |
| Need a US/EU/global number with no hardware | Twilio or another global CPaaS, subject to two-way country support and registration |
| Need a personal Chinese number's inbox | Chinese SIM in an Android/modem gateway; not a cloud SMS API |
| Need business replies to Chinese A2P SMS | Alibaba Cloud SMS / Tencent Cloud SMS / Volcengine with enterprise qualification |
| Need iMessage or RCS later | BlueBubbles / mautrix-gmessages as separate bridges, outside v1 |

## Sources

- SMS Gateway for Android: https://github.com/capcom6/android-sms-gateway, https://docs.sms-gate.app/features/webhooks/, https://docs.sms-gate.app/features/multi-sim/, https://docs.sms-gate.app/features/reading-messages/
- AT Gateway: https://docs.sms-gate.app/at-gateway/, https://docs.sms-gate.app/at-gateway/configuration/
- Textbee: https://github.com/textbee/textbee, https://www.textbee.dev/docs/webhooks, https://www.textbee.dev/docs/self-hosting
- SmsForwarder: https://github.com/pppscn/SmsForwarder
- Gammu SMSD: https://docs.gammu.org/smsd/, https://docs.gammu.org/smsd/run.html
- mautrix-gmessages: https://github.com/mautrix/gmessages; BlueBubbles: https://github.com/BlueBubblesApp/bluebubbles-server
- Twilio: https://www.twilio.com/docs/messaging/guides/webhook-request, https://www.twilio.com/en-us/guidelines/sms, https://www.twilio.com/en-us/guidelines/cn/sms, https://www.twilio.com/en-us/guidelines/us/sms
- Telnyx: https://telnyx.com/coverage; Plivo: https://www.plivo.com/sms/coverage/; Vonage: https://developer.vonage.com/en/messaging/sms/guides; Sinch: https://developers.sinch.com/docs/sms/; Infobip: https://www.infobip.com/coverage, https://www.infobip.com/docs/sms; Bird: https://docs.bird.com/; Bandwidth: https://www.bandwidth.com/products/messaging/; AWS End User Messaging SMS: https://docs.aws.amazon.com/sms-voice/latest/userguide/what-is-sms-mms.html; Azure Communication Services SMS FAQ: https://learn.microsoft.com/en-us/azure/communication-services/concepts/sms/sms-faq; ClickSend: https://www.clicksend.com/us/sms-api/; SMSGlobal: https://www.smsglobal.com/sms-api/
- Alibaba Cloud SMS: https://help.aliyun.com/zh/sms/developer-reference/configure-delivery-receipts-1, https://help.aliyun.com/zh/sms/developer-reference/smsup/, https://help.aliyun.com/zh/sms/user-guide/qualification-application-description
- Tencent Cloud SMS: https://cloud.tencent.com/document/api/382/55979
- Volcengine SMS: https://www.volcengine.com/docs/sms-service/sm-suplinkcallback?lang=zh
- Regional providers: Unifonic https://www.unifonic.com/, CEQUENS https://www.cequens.com/, Africa's Talking https://africastalking.com/, Termii https://termii.com/, MSG91 https://msg91.com/, Solapi https://solapi.com/, Mitake https://www.mitake.com.tw/
- Virtual numbers: Google Voice https://www.google.com/voice, TextNow https://www.textnow.com/, JMP.chat https://jmp.chat/, Sonetel https://www.sonetel.com/, Localphone https://www.localphone.com/, Zadarma https://www.zadarma.com/en/
