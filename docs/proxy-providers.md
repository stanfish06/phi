# Proxy and VPN providers

Public ways to obtain proxy egress for phi's proxy engines, with list prices and compatibility notes. Prices are the public prices shown on the linked provider pages; promotional discounts, currencies, taxes and plan names change, so treat them as planning figures and re-check before buying.

## Compatibility with phi

phi's shared proxy model supports `socks`, `http`, `shadowsocks`, `vmess`, `vless`, `trojan` and `wireguard` nodes, groups (`select`, `url-test`, `fallback`), rules (`domain`, `domain_suffix`, `ip_cidr`), local mixed/socks/http inbounds and TUN inbound on sing-box/clash (dae is system-wide eBPF). Provider `.ovpn` profiles are supported through `[proxy.engines.openvpn] config_file = "provider.ovpn"` using the external `openvpn` binary system-wide (no groups/rules; `api_port`/TUN-layering unsupported). For site-specific routing, set `final = "direct"` and add rules targeting a group or node; for system-wide routing use `final = "proxy"` or `[proxy.inbound] tun = true` (TUN needs root or `CAP_NET_ADMIN`; xray rejects TUN).

Two provider families fit differently:

- **Proxy subscription panels (airports, V2Board/Xboard-style)**: usually publish Clash/sing-box subscriptions with `ss`/`vmess`/`vless`/`trojan` nodes, which map to phi's node types. phi has no subscription-URL importer yet, so extract nodes/rules from the subscription into `[proxy.nodes.*]`/`[proxy.groups.*]`.
- **Consumer VPN providers**: distribute WireGuard/OpenVPN profiles and apps. WireGuard profiles map to `[proxy.nodes.<name>] type = "wireguard"` (private/peer keys via `*_env`/`*_file`, `addresses`, optional `mtu`/`reserved`) and work with groups/rules/TUN. OpenVPN `.ovpn` files run through `[proxy.engines.openvpn]` (`binary`, `config_file`) as a system-wide profile; they cannot join groups/rules. Both require root or `CAP_NET_ADMIN` for the TUN device.

## Proxy subscription / airport providers

| Provider | Public price | Plan shape | Notes and phi fit |
| --- | --- | --- | --- |
| [ClaudeBorder / AI云边](https://www.claudeborder.com) | Pricing not publicly visible; login required | Subscription panel (AI云边); notices say subscription settings changed and no refunds | Direct page shows login/register only; registration requires an email from a whitelist (`gmail.com`, `outlook.com`, `qq.com`, `163.com`, `proton.me`, etc.); site displays "本站不支持退款，请试用满意后再购买" (no refunds; try before buying) and "站点有调整，请更新订阅" (update subscription). Verify plan, traffic quota, protocols and price inside an account before relying on it. |
| [Just My Socks](https://justmysocks.net/) | LA 500 GB/mo $5.88; LA 1000 GB/mo $9.88; LA 5000 GB/mo $48.99; LA 10000 GB/mo $93.99; London 500 $6.80; London 1000 $11.29; London 5000 $59.99; HK China Mobile 500 $8.99; HK CM 1000 $14.90; HK CM 5000 $59.99; Tokyo 100 $29.99; Tokyo 500 $135.99; Tokyo 1000 $239; Tokyo 5000 $1135; Premium HK 100 $34.99; Premium HK 500 $149.99; Premium HK 1000 $279.99 | Monthly recurring proxy/Socks subscription from BandwagonHost; device limits vary (3, 5 or unlimited); HK CMI = China Mobile transit only, Premium HK = CT+CU+CM | Public store page lists all prices; site announcements reference updating the subscription and Xray core. Good low-friction proxy option for China/HK/LA; map delivered Socks/Shadowsocks/Xray node settings into phi. |
| [Astrill](https://www.astrill.com/pricing) | 1 month $30/mo; 1 year $15/mo billed $180 (list $360); 2 years $12.50/mo billed $300 (list $720); Private IP $5/mo each; VIP add-on from $10/mo | Consumer VPN with China-oriented StealthVPN/OpenWeb/WireGuard/OpenVPN; servers in 50+ countries; unlimited household devices | Most expensive monthly option here, but explicitly markets bypassing censorship and sells dedicated private IPs. Treat as emergency fallback; pricing is frequent promo-driven. |

ClaudeBorder's panel uses `user/plan/fetch`, which requires an authenticated account; there is no public guest price list to quote.

## Consumer VPN providers

| Provider | Public price | Plans / refund | Protocols and notes |
| --- | --- | --- | --- |
| [Mullvad](https://mullvad.net/en/pricing) | €5/month flat (forcing page quotes ~$5.30, £4.17, SEK 56.12, A$8.19, CA$7.65) including VAT; 1 month, 1 year and 1 decade all €5/month | No long-term discount; 14-day money-back guarantee except cash; account number, no email required | WireGuard/OpenVPN profiles; payments include cash, Bitcoin, Bitcoin Cash, Monero, bank wire, card, PayPal, Swish, EPS, Bancontact, iDEAL, Przelewy24. Strong privacy default; no port-forwarding feature. |
| [IVPN](https://www.ivpn.net/en/pricing/) | Standard: $2/week, $6/month, $60/year; Plus (DNS/email privacy): $3/week, $8/month, $80/year; Pro Suite: $4/week, $10/month, $100/year | 30-day money-back guarantee; no email required to register; payments card/PayPal/Bitcoin/Monero/cash | WireGuard/OpenVPN/IKEv2; Gibraltar operator. Standard is a low-commitment privacy option. |
| [Proton VPN](https://protonvpn.com/pricing) | Free $0; VPN Plus $9.99/month, promo 2-year $3.49/month billed $83.76 for first 24 months then $83.88/year; $1 first-month promo; Unlimited $12.99/month, 2-year $7.99/month billed $191.76 first 24 months then $119.88/year | 30-day money-back guarantee; Free tier (1 device); payment card/PayPal/Proton credits | 140+ countries; WireGuard/OpenVPN/IKEv2 clients. Free tier is useful for testing; paid plans are long-term discounted. |
| [AirVPN](https://airvpn.org/plans/) | 3 days €2; 1 month €7; 3 months €15 (€5/mo); 6 months €29 (€4.83/mo); 1 year €49 → €39.20 (€3.27/mo); 2 years €79 → €63.20 (€2.63/mo); 3 years €99 → €79.20 (€2.20/mo) | Discounts shown via coupon (`XMAS2026` at research time); account required before purchase; payment processors listed: Bitcoin, Litecoin, Bitcoin Cash, Dogecoin, Monero | WireGuard/OpenVPN; crypto-only checkout on plans page. Cheap long-term privacy option. |
| [PIA](https://www.privateinternetaccess.com/buy-vpn-online) | 1 month $11.95/mo; 1 year $3.99/mo billed $47.88/year; 3 years + 3 months $2.03/mo billed $79 every 3 years | 30-day money-back guarantee (new subscribers); promotional pricing | Port forwarding explicitly advertised; dedicated IP/antivirus add-ons; WireGuard/OpenVPN. Good if inbound port forwarding matters. |
| [Windscribe](https://windscribe.com/upgrade) | Monthly $9/mo; yearly $69/year ($5.75/mo); Build A Plan $1/location/mo, $3 minimum; free tier available | Auto-renews; partial refund for unused days when changing plans; payment card/PayPal/crypto/local payments | OpenVPN/IKEv2/WireGuard config generator; 69 countries/112 cities; R.O.B.E.R.T ad/tracker blocking. Flexible build-a-plan and free tier. |
| [hide.me](https://hide.me/en/pricing) | 1 month $11.99/mo; 15 months $54.99 ($3.67/mo); 29 months $69.99 ($2.41/mo); Free $0 no card | 30-day money-back guarantee on paid plans; payment card/PayPal/Google Pay/Apple Pay/SEPA/SOFORT/bank/crypto | WireGuard, port forwarding, multihop, split tunneling; free tier capped. |
| [Surfshark](https://surfshark.com/pricing) | Starter $2.09/mo + 3 extra months ($56.43 first 27 months); One $2.39/mo ($64.53 first 27 months); One+ $3.99/mo ($107.73 first 27 months) | 30-day money-back guarantee; renewal at regular rate; VAT may apply | VPN plus identity/data-removal bundles in One/One+; 4500+ servers in 100 countries; WireGuard/OpenVPN apps. |
| [ExpressVPN](https://www.expressvpn.com/order) | Basic $2.99/mo (2 years + 4 months; $83.72 first 28 months, then $99.95/year); Advanced $4.49/mo ($125.72 then $119.95/year); Pro $7.49/mo ($209.72 then $199.95/year); VIP $8.49/mo ($237.72 then $219.95/year) | 30-day money-back guarantee for new users; long-term promo pricing | Consumer apps, eSIM/identity bundles on higher tiers; WireGuard/OpenVPN/Lightway. |
| [CyberGhost](https://www.cyberghostvpn.com/en_US/order) | 1 month $12.99/mo; 6 months $6.99/mo billed $41.94 every 6 months; 2 years + 2 months $2.19/mo billed $56.94 first 2 years then $56.94/year | 45-day money-back guarantee on 2-year+ plans, 14-day on monthly; promotional pricing | Large server network; streaming-oriented; apps and OpenVPN/WireGuard profiles. |
| [AzireVPN](https://www.azirevpn.com/pricing) | 1 month €5/mo; 3 months €12 (€4/mo); 12 months €45 (€3.75/mo) | 7-day money-back guarantee on 3/12-month plans; Swedish provider | WireGuard-focused; small network; good low-cost privacy option. |
| [OVPN](https://www.ovpn.com/en/pricing) | 1 month $12/mo; 12 months $4.99/mo (-71%); 36 months $4.22/mo (-75%) | 10-day money-back guarantee; device limits 4/5/7 for 1/12/36 months; port forwarding and multihop included | OpenVPN/WireGuard; diskless servers in 32 cities; Sweden-based. |

## How the prices compare

- **Lowest entry cost**: hide.me Free $0, Proton Free $0, AirVPN 3-day €2, IVPN 1-week $2.
- **Lowest long-term effective monthly price**: AirVPN 3-year promo €2.20/mo, PIA 3-year+3mo $2.03/mo, Surfshark Starter 27mo $2.09/mo, CyberGhost 2yr+2mo $2.19/mo, hide.me 29mo $2.41/mo, AirVPN 2-year €2.63/mo, Proton Plus 2-year $3.49/mo.
- **Flat/no-lock-in pricing**: Mullvad €5/mo, IVPN Standard $6/mo or $60/year, Windscribe monthly $9/mo, OVPN monthly $12/mo, Astrill monthly $30/mo.
- **Crypto/cash-friendly**: Mullvad (cash/BTC/BCH/XMR/card/PayPal), AirVPN (BTC/LTC/BCH/DOGE/XMR), IVPN (BTC/XMR/card/PayPal/cash), hide.me (multi-coin + cards), Windscribe (crypto/PayPal/card/local).
- **China/HK egress**: Astrill (StealthVPN/OpenWeb), Just My Socks (LA/London/HK/Tokyo; HK CMI and Premium HK), ClaudeBorder (login-gated; verify quota/protocol before buying) — local Chinese regulations and provider availability change; test before committing to a long plan.
- **Port forwarding**: PIA explicitly advertises it; OVPN includes it; hide.me lists it as a feature; Atom/IVPN/Mullvad do not market a port-forwarding product on their pricing pages (check current docs if inbound peers are required).

## Sources

- ClaudeBorder: https://www.claudeborder.com (login/register; public API config `GET /api/v1/guest/comm/config`)
- Just My Socks: https://justmysocks.net/ and https://justmysocks.net/members/cart.php?gid=1
- Mullvad: https://mullvad.net/en/pricing
- IVPN: https://www.ivpn.net/en/pricing/
- Proton VPN: https://protonvpn.com/pricing
- AirVPN: https://airvpn.org/plans/
- PIA: https://www.privateinternetaccess.com/buy-vpn-online
- Windscribe: https://windscribe.com/upgrade
- hide.me: https://hide.me/en/pricing
- Surfshark: https://surfshark.com/pricing
- ExpressVPN: https://www.expressvpn.com/order
- CyberGhost: https://www.cyberghostvpn.com/en_US/order
- AzireVPN: https://www.azirevpn.com/pricing
- OVPN: https://www.ovpn.com/en/pricing
- Astrill: https://www.astrill.com/pricing
