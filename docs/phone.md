# Phone

Cheap ways to obtain phone numbers for service registrations by country, and how each route feeds into phi's `webhook` phone-line sources.

## Cheap number routes

| Route | Providers | Typical cost | Reuse | Automation | Registration fit |
| --- | --- | --- | --- | --- | --- |
| Activation marketplace | 5SIM, Grizzly SMS, SMS-Man, OnlineSIM, SMSPool, Tiger SMS | $0.01-$0.60 per social/AI code; $0.50-$4 for Telegram/WhatsApp/Google; rentals 1 hour to 30 days | One number per activation, recycled afterwards | HTTP API (5SIM, Grizzly, OnlineSIM, SMS-Man, SMSPool) | Social, chat, AI, marketplace signups; numbers accepted where provider number range is accepted |
| Consumer VoIP number | Google Voice (US, free), TextNow (US/CA, free ad-supported or paid), Burner, Hushed (US/CA/UK), JMP.chat ($4.99/month US/CA over XMPP) | $0-$10/month | Long-term | Varies; JMP uses XMPP, others mostly apps | Daily-driver US/CA numbers; some services reject VoIP ranges |
| Business virtual number | Sonetel (Basic free + per-number, 170 countries), Zadarma (numbers from $4/month, 110 countries, SMS on mobile numbers), Localphone, OpenPhone | $1-$10/month per number plus usage | Long-term | Web dashboards, SIP, some APIs | Local presence in many countries; SMS reception depends on the number type |
| CPaaS number | Twilio, Telnyx, Plivo, Vonage, Infobip, Sinch | Monthly number fee + inbound SMS per message (Twilio US inbound $0.0083/message; Telnyx SMS from $0.004/part) | Long-term | Webhook APIs | Programmable inbound SMS with webhooks; country and two-way support varies |
| Local prepaid SIM or eSIM | Local carriers per country; see Country options | $1-$20/month, some tourist prepaids $5-$30 for 7-30 days | Long-term while topped up | Forward from phone or modem gateway | Highest acceptance for banks, local apps and government services |

Activation marketplaces sell one code from a selected service and country; 5SIM's price page shows rental periods of 1 hour, 3 hours, 24 hours, 3 days, 1 week and 1 month. Grizzly lists over 180 countries; 5SIM's public guest country list contains 153 countries.

## Country options

Approximate costs and common providers by country. For each region: activation marketplaces for one-off registrations, reusable numbers for long-term use, and local SIM/eSIM for the highest acceptance.

| Country/region | Activation marketplaces | Cheap reusable numbers | Local prepaid SIM / eSIM | Registration notes |
| --- | --- | --- | --- | --- |
| United States | 5SIM, Grizzly, SMS-Man, SMSPool, OnlineSIM | Google Voice (free), TextNow, JMP.chat ($4.99/mo), Twilio, Telnyx, Plivo | Tello, US Mobile, Mint Mobile, Lyca Mobile, prepaid eSIM/physical $5-$15/mo | US numbers accepted by most services; banks and some signup flows reject VoIP ranges; CPaaS inbound works through webhooks |
| Canada | 5SIM, Grizzly, SMS-Man | TextNow, JMP.chat | Lucky Mobile, Public Mobile, Chatr, prepaid eSIM | Same +1 format as US; some US-only services reject CA numbers; Twilio two-way supported |
| United Kingdom | Grizzly, SMS-Man, OnlineSIM | Twilio, Sonetel, Zadarma | Giffgaff (plans from £6/mo), Lebara, Lyca Mobile | Cheap long-term local SIM; +44 accepted by most services; Twilio two-way supported |
| Germany / France / Spain / Netherlands / Poland | 5SIM, Grizzly, SMS-Man, OnlineSIM | Twilio, Infobip, Sinch, Zadarma, Sonetel | Lebara, Lyca Mobile, Digi, Vodafone, O2, Free Mobile | Local SIM best for EU banking; activation prices lower in France/Poland than Germany; Twilio two-way supported in DE/FR/ES/NL |
| Mainland China | No +86 stock in 5SIM's public list; physical SIM route | Hong Kong/Taiwan numbers for some international services | China Mobile, China Unicom, China Telecom physical SIM, real-name registration; low monthly retention plans | +86 required for WeChat Pay, Alipay, banking and most Chinese apps; foreign CPaaS two-way SMS unsupported in China |
| Hong Kong | 5SIM, Grizzly, SMS-Man | Twilio (two-way supported), Sonetel, Zadarma | CMHK, 3, csl, SmarTone prepaid SIMs at convenience stores (~HK$30-100) | HK numbers (+852) widely accepted by global services and many mainland apps; Twilio two-way supported |
| Taiwan | 5SIM, Grizzly, SMS-Man | Sonetel, Zadarma | Chunghwa Telecom, Taiwan Mobile, FarEasTone prepaid (passport/ARC, ~NT$300-500) | Local SIM for Taiwanese banking/apps; Twilio two-way unsupported |
| Japan | Grizzly, SMS-Man, OnlineSIM | Sonetel, Zadarma | povo2.0 (au) base 0 yen voice+SMS with identity verification; IIJmio, BIC SIM, Rakuten Mobile | Local Japanese number needed for many Japanese apps; Twilio two-way supported |
| South Korea | Limited stock on activation markets | Local SIM | KT, SKT, LGU+ prepaid at airports with passport (~KRW 30,000-50,000 for 30 days) | Local carrier number needed for Korean verification flows; Twilio two-way unsupported |
| India | 5SIM, Grizzly, SMS-Man | Twilio/Plivo reachable with +91 where supported | Jio, Airtel, Vi prepaid (~₹200-350/mo), KYC required | +91 accepted by many global services; local SIM for UPI/banking; Twilio two-way unsupported |
| Southeast Asia | 5SIM, Grizzly, SMS-Man, OnlineSIM | Local numbers via providers | Indonesia: Telkomsel, Indosat; Philippines: Globe, Smart; Vietnam: Viettel, Vinaphone, Mobifone; Thailand: AIS, True, DTAC; Malaysia: Maxis, Celcom, U Mobile | Very cheap activations in Indonesia/Philippines/Vietnam; local SIM for Grab, Gojek, Shopee, Lazada; Twilio two-way supported in SG/TH/PH/MY, unsupported in ID/VN |
| Brazil / Mexico / LATAM | 5SIM, Grizzly, SMS-Man | Local virtual numbers via CPaaS | Brazil: Vivo, Claro, TIM (CPF); Mexico: Telcel, AT&T; Argentina: Claro, Movistar | Cheap TikTok/Instagram activations in Brazil/Mexico/Argentina; local SIM needed for Pix, Mercado Pago and banking; Twilio two-way supported in BR/MX |
| UAE / Saudi Arabia / Turkey | Grizzly, SMS-Man, 5SIM (Saudi Arabia) | Sonetel, Zadarma | Tourist/prepaid SIMs: du, Etisalat, STC, Mobily, Turkcell (passport) | Local SIM for regional apps and banking; Twilio two-way unsupported in AE/SA/TR |
| Africa | 5SIM, Grizzly, SMS-Man | Local providers | Nigeria: MTN, Airtel, Glo; Egypt: Vodafone, Orange, Etisalat; South Africa: Vodacom, MTN, Telkom; Kenya: Safaricom | Egypt/Nigeria very cheap for social/AI activations; local SIM for mobile money and banking; Twilio two-way supported in ZA, unsupported in NG |
| Australia | 5SIM, Grizzly, SMS-Man | Twilio, Sonetel, Zadarma | Amaysim, Boost, Optus, Telstra prepaid (from ~AUD 10-30/mo) | Activation prices are high on 5SIM (Telegram $3.22, WhatsApp $4.62); local prepaid SIM is cheaper long-term |

Cheapest activation corners on 5SIM's public price API for Google: Philippines ($0.07), Kenya ($0.09), Latvia ($0.09), Romania ($0.10), Indonesia ($0.10), Canada ($0.11), Bangladesh ($0.13), Argentina ($0.13), Poland ($0.14), Colombia ($0.16). For Telegram: Colombia ($0.10), Indonesia ($0.25), Croatia/Serbia ($0.30), Ghana ($0.32). Stock changes continuously.

## Payment methods

Payment methods for every paid service listed in this document. Regional availability means the method list shown at checkout depends on the account billing country.

| Service | Accepted payment methods | Cards and bank accounts by region | Crypto |
| --- | --- | --- | --- |
| 5SIM | Visa/Mastercard cards, crypto, digital payment systems, bank transfer | Method list depends on account region; cards and local methods vary by country | Yes (multiple coins; count varies by account) |
| Grizzly SMS | Bank cards, e-wallets, crypto, Alipay, local payment methods; minimum $3 ($2.5 with Alipay) | Region-dependent card/wallet options; Alipay for China; crypto global | Yes |
| SMS-Man | Bank cards, Coinbase, Cryptomus, Payeer, AdvCash; minimum $1 | Cards international; Coinbase/Cryptomus crypto global; Payeer/AdvCash region-dependent | Yes |
| OnlineSIM | Bank cards, crypto, mobile phone balance | Method list depends on region; mobile balance where carrier billing is available | Yes |
| SMSPool | Cards, cryptocurrency, Perfect Money | International cards; crypto and Perfect Money global | Yes |
| Tiger SMS | VISA, Mastercard, Russian bank cards, SBP, crypto, Alipay, WeChat Pay, PayPal, Trybit, Solkett, FreeKassa, Payop | Russian cards/SBP and Chinese wallets plus international PayPal/cards; crypto global | Yes |
| TextNow | Credit card on the web account; App Store or Google Play for in-app purchases | US/Canada service, USD/CAD card billing | No crypto listed |
| Burner | Credit card on web app; App Store or Google Play in-app billing | US/Canada numbers, USD web card billing | No crypto listed |
| Hushed | App Store/Google Play; direct credit card via app.hushed.com and Bitcoin, both location-dependent | US/Canada/UK numbers; card/BTC availability depends on location | Yes (Bitcoin, certain locations) |
| JMP.chat | Credit/debit cards via Braintree; Bitcoin via Electrum/Electron Cash | US/Canada numbers; plans billed in USD $4.99 or CAD $6.59 per month | Yes (Bitcoin) |
| Sonetel | Card, Google Pay, PayPal, bank transfer (USD/EUR), Bankgiro (Sweden) | Method list depends on account country; country sets currency and VAT and is locked after first payment | No crypto listed |
| Zadarma | Visa, Mastercard, Maestro, PayPal, Apple Pay, Google Pay, bank transfer | International cards/PayPal/wallets; account currencies include USD, EUR, GBP, PLN, UAH | No crypto listed |
| Localphone | Visa, Mastercard, Maestro, PayPal | UK company; account currencies GBP, USD, EUR | No crypto listed |
| OpenPhone / Quo | Credit/debit card in Plan & billing; iOS App Store billing for in-app purchases | US/Canada business service; card billing in USD/CAD | No crypto listed |
| Twilio | Credit/debit cards; invoicing for approved accounts | Billing country determines billing entity, currency and tax and is locked after setup; contact support to change | No crypto listed |
| Telnyx | Credit card, PayPal, Bitcoin (BTC on Bitcoin network, minimum $100), ACH Direct Debit (US bank accounts, USD); minimum payment $10; auto-recharge | Cards/PayPal international; ACH US bank accounts only; Bitcoin global | Yes (BTC only, minimum $100) |
| Plivo | Visa, Mastercard, American Express, Discover; ACH Direct Debit (US only); USD bank transfer; PayPal not supported; 3% card fee; minimum $25 | ACH US only, 5 business day settlement; India-issued cards rejected on US data-region accounts (use India region or USD bank transfer); data region locked on signup | No crypto listed |
| Vonage | PayPal, Visa, Mastercard, bank transfer via Braintree | Cards/PayPal international, billing address must match the card/PayPal account; bank transfer via dashboard; USD prepaid supports PayPal/Braintree | No crypto listed |
| Sinch | Mastercard, Visa, PayPal; AMEX for US accounts previously upgraded with AMEX (region-dependent) | US/Canada cards pay in USD/CAD only; PayPal supports AUD, BRL, CAD, CHF, CZK, DKK, EUR, GBP, HKD, HUF, ILS, INR, JPY, MXN, MYR, NOK, NZD, PHP, PLN, RUB, SEK, SGD, THB, TWD, USD | No crypto listed |
| Infobip | Contract funding via sales/support; funding terms set in account agreement | Method list not published for self-serve | No crypto listed |

Google Voice is free for US numbers; TextNow has an ad-supported free tier; Burner has a free trial before paid plans.

Local prepaid SIM/eSIM payment is handled in country: carrier app/store, local debit/credit cards, cash top-up at convenience stores or agents, and local wallets. China Mobile, China Unicom and China Telecom accept Alipay, WeChat Pay and UnionPay. US/Canada carriers commonly require a US/Canada billing address for online eSIM purchase. UK/EU carriers accept cards, Apple Pay and Google Pay. India accepts UPI, cards and netbanking. Southeast Asia, Africa and LATAM carriers accept local wallets, cash agents and mobile money. Carrier sites list cards, cash, wallets and mobile money, not crypto.

## Provider information requirements

What each provider asks for at signup and before activating a number. Information requests happen at three stages: account signup (email/phone), payment/verification (card, billing address), and number regulatory verification (identity, address proof, business registration, use case).

| Provider | Signup and account | Number / regulatory verification | Fields and documents |
| --- | --- | --- | --- |
| 5SIM | Email or Google sign-in | None for activation numbers | No document upload; payment processor may ask card 3DS or wallet verification |
| Grizzly SMS | Register and confirm email | None for activation numbers | No document upload; bulk/wholesale handled through support/Telegram |
| SMS-Man | Email/password or social login | None for activation numbers | No document upload; card payments use Visa processing |
| OnlineSIM | Email or social login | None for activation numbers | No document upload |
| SMSPool | Email/password account | None for activation numbers | No document upload |
| Tiger SMS | Email account | None for activation numbers | No document upload |
| Google Voice | Google account | US account and phone verification | Existing US phone number for verification; no document upload |
| TextNow | Email/phone account | None | No document upload |
| Burner | Account and main phone number | None | No document upload; purchase through App Store/Google Play or web card |
| Hushed | Email account | None | No document upload |
| JMP.chat | Jabber/XMPP ID | None | New accounts must receive one message from a person before sending; no document upload |
| Sonetel | Account and email | Some number countries require a local address in that country; identity verification for caller ID features | Account/billing details, local address or ID documents for those countries |
| Zadarma | Account and email | Documents required for certain number countries | Identity/address documents uploaded in the dashboard; verification takes time shown in the dashboard |
| Localphone | Account and email | Number rental | Account/billing details; no document upload documented for standard numbers |
| OpenPhone / Quo | Email code, first/last name, account type, real mobile number verification (landline/Skype/virtual rejected), card | Government ID verification through Stripe | Government-issued photo ID, selfie/face match, name, date of birth, ID number; verification required before full use |
| Twilio | Email, phone/account verification, use-case details, billing address/card | Regulatory Compliance bundle for regulated number countries; UK local numbers require a bundle; US local numbers generally do not | UK individual: name, government ID/passport, valid UK address plus proof (government ID with local address, utility bill, tax notice, rent receipt or title deed), mobile number that is not from a CPaaS like Twilio, email. UK business: business name, registration authority/number, website, UK address, authorized representative name/mobile/work email, business classification. Bundle review up to 3 business days. US outbound A2P messaging additionally uses 10DLC brand/campaign registration. |
| Telnyx | Email verification gives Level 1; contact number, company name and payment method for Level 2; newer accounts use Trial/Paid/Verified/Enterprise levels | Accounts created after 2025-03-24 at Level 1 can order local numbers only in their account country; Level 2 or Verified unlocks international numbers | Level 2 form under Account Settings > Verifications (up to 48h review); business verification for TPVE Verified; addresses for E911/regulatory; international numbers upload country-specific documents and wait for approval before inbound activation; freemail accounts created after 2025-09-22 cannot order +1 toll-free |
| Plivo | Account and billing | Regulated numbers show a Regulatory Information popup in Buy Number; create a Compliance Application if shown | Documents vary by country and number type (for example utility bill for proof of address); one application per country; review before provisioning; India numbers use India KYC |
| Vonage | Account email and billing; dashboard account upgrade | Regulatory requirements shown during number search/purchase; vary by country and number type | Country-specific regulatory bundle or address documents; account currency/billing setup in dashboard |
| Sinch | Sinch Build account email | Numbers > Supporting Documentation: create a regulatory bundle or brand | Country/number type, simplified or full registration, bundle/brand name, company details, financial details, contact details; new brand creation or import an existing 10DLC brand; manual approval can occur |
| Infobip | Enterprise account and contract via sales/support | Compliance review for numbers and use case | Business details, use case and country-specific number documents handled with the account team |
| Local prepaid SIM/eSIM | In-country carrier KYC | Required in many countries | China: real-name ID; India: Aadhaar/passport KYC; many tourist SIMs: passport; UK/EU prepaid SIMs generally need no documents; see Country options for carrier notes |

## Service fit

| Service type | Activation marketplace | Reusable VoIP / virtual | Best route |
| --- | --- | --- | --- |
| Telegram, TikTok, Instagram, Discord, X, Facebook | Wide stock; 5SIM cheapest country table below | Works on some ranges; reused numbers can hit existing accounts | Activation marketplace for one-off; local SIM for accounts to keep |
| OpenAI / ChatGPT | Stock in most 5SIM countries, $0.04-$0.40 | Works on many VoIP numbers; some ranges blocked | Cheap activation in Indonesia/Philippines/Poland/Argentina/Colombia |
| Google / Gmail / YouTube | Stock in most countries, $0.07-$0.75; number reuse and locale mismatch trigger extra checks | Google Voice works for some services; some signup flows reject VoIP | Fresh activation from a matching country or local SIM |
| WhatsApp | Stock in most countries, $0.25-$4.62; needs a number not already on WhatsApp | Fresh number required; reused numbers already registered | New activation from a high-stock operator or local SIM |
| Amazon, Uber, marketplaces | Activation works for some, local number preferred | Often accepted | Local prepaid SIM/eSIM or local virtual number |
| WeChat, Alipay, Taobao, mainland services | +86 usually not stocked | HK/TW numbers work for some accounts | Mainland physical SIM (+86) with real-name |
| Banks, payments, government | Mostly not accepted | VoIP ranges usually rejected | Local mobile SIM/eSIM or postpaid number |
| China A2P replies | N/A | N/A | Alibaba Cloud `SmsUp`, Tencent Cloud `PullSmsReplyStatus`, Volcengine uplink callback |

## 2FA with virtual numbers

A virtual number can receive SMS 2FA codes, but acceptance depends on the number type and the service's number checks. One-time activation numbers are for creating an account; accounts that require 2FA on every login need a number that stays active and receives repeated messages.

| Number type | 2FA use | Persistence | Main limitation |
| --- | --- | --- | --- |
| CPaaS numbers (Twilio, Telnyx, Plivo, Vonage) | Repeated inbound SMS while the monthly number is rented | Persistent while rented | Services may classify the range as VoIP or reused |
| Activation marketplaces (5SIM, Grizzly, SMS-Man, SMSPool) | One-off OTP for registration | Usually one SMS per purchase; rentals from 1 hour to 30 days | Numbers are recycled after the order; short-term rental numbers expire |
| Consumer VoIP (Google Voice, TextNow, JMP.chat, Hushed, Burner) | Repeated SMS while the number stays active | Persistent while account/subscription stays active | Number is VoIP; banks and some signup flows reject VoIP ranges |
| Business virtual numbers (Sonetel, Zadarma, Localphone) | Repeated SMS where the number type supports inbound SMS | Persistent while number is rented | SMS reception depends on country and number type |
| Local prepaid SIM/eSIM | Repeated SMS | Persistent while topped up | Requires a SIM/eSIM and local KYC in many countries |

Service acceptance by category:

| Service type | Virtual number | Notes |
| --- | --- | --- |
| Telegram, TikTok, Instagram, Discord, X, OpenAI | Usually accepted | Activation stock and prices vary by country; fresh numbers have higher success |
| Google/Gmail/YouTube | Often accepted with a fresh number | Google checks number reuse, VoIP line type and country/IP mismatch |
| WhatsApp | Fresh number needed | Numbers already linked to a WhatsApp account cannot be reused |
| Banks, payments, government | Often rejected for VoIP | Use a local physical SIM/eSIM or postpaid number |
| WeChat, Alipay, Taobao, mainland services | Usually require +86 physical SIM | HK/TW numbers work for some accounts only |

Mechanics that affect 2FA delivery:

- Services can check line type (mobile, fixed VoIP, non-fixed VoIP), number age, number reuse and country. A number matching the service's country and the account's locale/IP is less likely to be rejected.
- SMS 2FA requires the number to stay reachable. If a rented or activation number expires, account login and recovery through that number stop working.
- Services with voice OTP fallback can call numbers that support voice (Twilio, Google Voice, business virtual numbers); activation-only numbers generally cannot receive calls.
- Keeping one line per number in phi preserves per-number message history: query `messages` joined on `line_id` for codes and timestamps. Stored message bodies include OTP values, so database and log access stay local and file permissions remain `0600`.

## Activation price examples

5SIM cheapest in-stock operator per activation, USD, from the public guest price endpoint (`https://5sim.net/v1/guest/prices?product=<service>`):

| Country | Google | Telegram | WhatsApp | OpenAI | Instagram | TikTok |
| --- | --- | --- | --- | --- | --- | --- |
| US | 0.45 | 0.75 | 1.80 | 0.18 | 0.20 | 0.17 |
| Canada | 0.11 | 0.34 | 0.51 | - | 0.11 | 0.06 |
| France | 0.19 | 2.49 | 2.99 | 0.19 | 0.14 | 0.10 |
| Germany | 0.60 | 3.50 | 4.00 | 0.40 | 0.33 | 0.20 |
| Hong Kong | 0.25 | 0.70 | 0.99 | - | 0.15 | 0.36 |
| Taiwan | 0.25 | 2.00 | 2.00 | 0.30 | - | 0.21 |
| India | 0.26 | 0.90 | 1.75 | 0.14 | 0.15 | 0.09 |
| Indonesia | 0.10 | 0.25 | 0.25 | 0.05 | 0.03 | 0.02 |
| Philippines | 0.07 | 0.43 | 0.48 | 0.08 | 0.06 | 0.06 |
| Vietnam | 0.19 | 0.55 | 0.60 | 0.10 | 0.05 | 0.08 |
| Thailand | 0.24 | 0.62 | 0.79 | 0.08 | 0.11 | 0.24 |
| Malaysia | 0.23 | 0.99 | 1.00 | 0.08 | 0.16 | 0.25 |
| Brazil | 0.20 | 0.69 | 1.30 | 0.11 | 0.09 | 0.11 |
| Mexico | 0.22 | 0.44 | 1.98 | 0.08 | 0.10 | 0.12 |
| Saudi Arabia | 0.26 | - | - | 0.08 | 0.30 | 0.20 |
| Egypt | 0.19 | 0.70 | 1.00 | 0.08 | 0.14 | 0.11 |
| Nigeria | 0.34 | 0.32 | 0.28 | 0.08 | 0.16 | 0.27 |
| South Africa | 0.23 | - | 0.49 | 0.08 | 0.11 | 0.26 |
| Australia | 0.75 | 3.22 | 4.62 | 0.42 | 0.22 | 0.32 |
| Poland | 0.14 | 1.19 | 1.82 | 0.06 | 0.08 | 0.06 |
| Argentina | 0.13 | 0.59 | 0.25 | 0.07 | 0.05 | 0.02 |
| Colombia | 0.16 | 0.10 | 0.60 | 0.08 | 0.13 | 0.08 |

5SIM's public guest country list does not include China, the UK, Japan, South Korea, Singapore, Switzerland, Turkey, Russia or the UAE; Grizzly, SMS-Man, OnlineSIM and SMSPool list additional countries.

## Using with phi

One `[mail.sources.<name>]` entry per number. Example for a US virtual number fed by an activation provider's API or a reusable number provider webhook:

```toml
[mail.sources.us-number]
# type = "webhook"  # optional; webhook is the built-in source type
country = "US"
phone_number = "+12025550124"
token_env = "PHI_US_NUMBER_TOKEN"
```

Activation marketplaces return codes through their HTTP APIs; poll or subscribe through the provider and post each message to phi:

```bash
curl -X POST "http://127.0.0.1:8787/api/hooks/sms/us-number?token=$PHI_US_NUMBER_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"id":"5sim:activation-12345","from":"Google","to":"+12025550124","text":"G-123456","timestamp":"2026-01-03T04:05:06Z"}'
```

- Use the provider activation id as `id` so retries dedupe on `(line_id, provider_message_id)`.
- `from` can be a service name or sender id; non-number senders store in `from_raw` with `from_e164` null.
- Any gateway (iPhone automation, Android app, modem, virtual provider, CPaaS) can post directly if it can send JSON or form data to `POST /api/hooks/sms/<source>?token=<token>`; the generic adapter authenticates with the per-line token and accepts common field aliases.
- 5SIM API docs: `https://5sim.net/docs`; public prices: `https://5sim.net/v1/guest/prices?product=<service>`; Grizzly API docs: `https://grizzlysms.com/docs`; OnlineSIM API: `https://onlinesim.io/api`.

Query across countries:

```bash
bun run phi -- db query "SELECT l.country, l.phone_e164, count(*) AS n FROM messages m JOIN lines l ON l.id = m.line_id GROUP BY l.id ORDER BY n DESC" --format table
```

## Sources

- Activation marketplaces: 5SIM https://5sim.net/prices, https://5sim.net/docs, Grizzly SMS https://grizzlysms.com/, SMS-Man https://sms-man.com/, OnlineSIM https://onlinesim.io/, SMSPool https://www.smspool.net/, Tiger SMS https://tiger-sms.com/
- Reusable numbers: Google Voice https://voice.google.com/, TextNow https://www.textnow.com/, JMP.chat https://jmp.chat/, Sonetel https://www.sonetel.com/pricing, Zadarma https://www.zadarma.com/en/, Localphone https://www.localphone.com/, Burner https://www.burnerapp.com/
- CPaaS: Twilio SMS pricing https://www.twilio.com/en-us/sms/pricing/us, Telnyx messaging pricing https://telnyx.com/pricing/messaging, Plivo https://www.plivo.com/pricing/, Infobip https://www.infobip.com/coverage, Sinch https://developers.sinch.com/docs/sms/
- Local prepaid examples: Giffgaff https://www.giffgaff.com/sim-only-plans, povo2.0 https://povo.jp/, IIJmio https://www.iijmio.jp/, Airtel https://www.airtel.in/prepaid, Jio https://www.jio.com/
- Verification sources: Twilio regulatory console https://www.twilio.com/docs/phone-numbers/regulatory/getting-started/console-create-new-bundle.md, Twilio UK regulatory https://www.twilio.com/en-us/guidelines/gb/regulatory, Twilio US regulatory https://www.twilio.com/en-us/guidelines/us/regulatory, Telnyx account verification https://support.telnyx.com/en/articles/1130595-account-verification, Telnyx ordering restrictions https://support.telnyx.com/en/articles/10715715-phone-number-ordering-restrictions, Telnyx international documents https://support.telnyx.com/en/articles/5469551-international-numbers-required-documents, Plivo console compliance https://www.plivo.com/blog/phone-number-compliance-in-console/, Sinch supporting documentation https://support.sinch.com/hc/en-us/articles/56856164687251-Supporting-documentation-for-virtual-numbers, Quo sign-up https://support.quo.com/getting-started/sign-up.md, Sonetel country coverage https://sonetel.com/en/help/help-topics/telephony/countries-supported/
- Payment sources: 5SIM payment/FAQ https://5sim.net/faq, Grizzly FAQ https://grizzlysms.com/faq, SMS-Man help https://sms-man.com/help, OnlineSIM balance article https://onlinesim.io/instructions/money-isnt-showing-up-in-my-balance, SMSPool FAQ https://www.smspool.net/faq, Tiger SMS payments https://tiger-sms.com/payments, TextNow payments article https://help.textnow.com/hc/en-us/articles/360042980433-Managing-Payments-and-Adding-Funds, Burner payment article https://support.burnerapp.com/article/308-updating-payment-menthods, Hushed payment article https://support.hushed.com/hc/en-us/articles/4408711376653, JMP pay source https://git.sr.ht/~singpolyma/jmp-pay, Sonetel billing https://sonetel.com/en/help/help-topics/billing/how-can-i-pay/, Zadarma top-up https://www.zadarma.com/en/support/faq/zadarma/how-to-top-up-account/, Localphone help https://www.localphone.com/help, Quo billing https://support.quo.com/core-concepts/administration/billing/managing-your-subscription, Twilio billing https://www.twilio.com/docs/usage/billing, Telnyx billing guide https://support.telnyx.com/en/articles/4280500-billing-setup-billing-groups, Plivo payments https://www.plivo.com/docs/faq/billing-and-invoices/payments/, Vonage payments https://developer.vonage.com/en/account/guides/payments, Sinch payment options https://support.sinch.com/hc/en-us/articles/54887212557203-What-payment-options-are-available
