# Proxy and VPN providers

Public ways to obtain proxy egress for phi's proxy engines, with list prices and Chinese-facing airport options. Prices are from the linked provider pages and third-party Chinese review/ranking sites; promotions, currencies, plan names and panel availability change often. Treat third-party rankings as leads (some contain affiliate links or unverified single-source prices), start monthly, and verify protocol/subscription export inside the panel before paying.

## Compatibility with phi

phi supports `socks`, `http`, `shadowsocks`, `vmess`, `vless`, `trojan` and `wireguard` nodes, groups (`select`, `url-test`, `fallback`), rules (`domain`, `domain_suffix`, `ip_cidr`), local mixed/socks/http inbounds and TUN inbound on sing-box/clash (dae is system-wide eBPF; xray rejects TUN). Provider `.ovpn` profiles run through `[proxy.engines.openvpn] config_file = "provider.ovpn"` with the external `openvpn` binary system-wide (no groups/rules).

Chinese-facing airports mostly deliver Clash/sing-box subscriptions with `ss`, `vmess`, `vless` (Reality) and `trojan` nodes; newer panels increasingly use **AnyTLS**, which phi imports into `anytls` nodes for sing-box/clash (xray/dae reject them). Panels that require an official client or prohibit subscription export cannot be used with phi. phi imports Clash/mihomo YAML and base64 or plain URI subscriptions with `phi proxy subscription add|update` (ss, vmess, vless, trojan, anytls, hysteria2, tuic, socks, http, wireguard; SSR/NaiveProxy are still unsupported).

## Chinese-facing airport / proxy subscription providers

Rankings and prices below come from Chinese review sites and community lists: GitHub [hwanz/SSR-V2ray-Trojan](https://github.com/hwanz/SSR-V2ray-Trojan), [爱机场](https://ajichang.com/), [机场妈妈](https://jichangmom.mom/ranking/), [VPSKnow](https://vpsknow.com/airport-recommendations), [二毛](https://www.ermao.net/posts/vpn/), [GateRank](https://gate-rank.com/rankings/all), [ClashLab](https://clashlab.blog/airport-recommendation/).

| Provider | Public entry price | Traffic / plan | Lines, protocols, notes |
| --- | --- | --- | --- |
| [ClaudeBorder / AI云边](https://www.claudeborder.com) | Pricing not publicly visible; login required | Subscription panel (AI云边) aimed at Claude/AI access | Login-gated; public page says "站点有调整，请更新订阅" and "本站不支持退款，请试用满意后再购买" (no refunds; try before buying); registration whitelists email domains (`gmail.com`, `outlook.com`, `qq.com`, `163.com`, `proton.me`, etc.). Verify price, quota, protocols and whether subscription export/Clash/sing-box nodes are allowed inside an account. |
| 星岛梦 | ¥25/mo | 150GB/mo | 2020 operator, enterprise internal private line, unlimited devices; ranked #1 by 机场妈妈 (11/2025-12/2026 methodology). 爱机场 also records annual entry from ~¥8/mo. |
| 飞猫云 | ¥25/mo; ¥84/year (≈¥7/mo) | 50GB/mo annual entry; monthly tier starts ¥25/mo | IPLC + BGP relay + native-IP categories; SS/Trojan/VLESS per 爱机场; unlimited devices; 机场妈妈 #2. |
| 微风网络 | ¥27/mo | 200GB/mo | IPLC private line (official claim), unlimited devices; listed #3 by 机场妈妈 and top-3 by 爱机场. |
| 光速云 | ¥23/mo; ¥99/year (≈¥8.2/mo) | 148GB/mo monthly; 59GB/mo annual | IPLC + native IP; also an indefinite traffic pack; 机场妈妈 #4. |
| 灵动云 | ¥20/mo; ~¥8.3/mo annual | 100GB/mo | 机场妈妈 #5; annual-only lower tier noted by 爱机场. |
| 无忧链接 | ¥19/mo; MINI annual ¥79/year (≈¥6.6/mo) | 100GB/mo; 40GB/mo annual MINI | 爱机场 top-3; marked "AI 工具首选" by 机场妈妈; single-source risk noted (opening year unverified). |
| 暮光加速 | ¥20/mo | 120GB/mo | 爱机场 top-3; basic monthly plan. |
| 大佬云 | ¥19.99/mo; ¥25/mo; ¥73/mo | 100GB/mo entry; 150GB/mo mid; 500GB/mo high | IPLC/IEPL/intelligent routing; annual promo ~¥96/year 60GB/mo; 爱机场 top-5. |
| 光年梯 | ¥18/mo | 110GB/mo | Single-source entry price on 爱机场; suitable low-cost monthly test. |
| 灵猫网络 | ¥19/mo; ~¥7.1/mo annual | 150GB/mo monthly | Enterprise internal private line entry tier; 机场妈妈 #11, ClashLab lists as value pick (third-party claims). |
| 速界 | ¥25/mo | 150GB/mo | 机场妈妈 #27 and tagged "AI 工具首选"; IPLC/line upgraded from relay to direct/BGP per site; test Claude/ChatGPT with your own account. |
| SOGO 云 | ¥25/mo | 150GB/mo | VLESS + IEPL; newer 2026 brand; 机场妈妈 #12. |
| 一翻云 | ¥20/mo | 150GB/mo | Private-line entry; 机场妈妈 top-10 table. |
| 二猫云 | ¥20/mo | 130GB/mo | Mixed relay + private line; 爱机场 record. |
| 海獭机场 | ¥25/quarter (~¥8.33/mo); ¥15.99/mo | 50GB/mo quarter; 100GB/mo monthly | Trojan, public relay/transparent line, unlimited devices; cheap entry, stability marked average; hwanz list. |
| 老猫云 | ¥90/half-year (~¥15/mo) | 50GB/mo | AnyTLS, private line, open SSH port 22, no refunds per hwanz; 机场妈妈 monthly ~¥15–20. |
| Kycloud | ¥150/year; ¥248/year | 10GB/mo; 50GB/mo | AnyTLS, multi-entry direct/relay, unlimited devices, low audit; recent reputation decline/slow tickets per hwanz; 爱机场 lists 1TB/quarter ¥510. |
| web3加速器 | ¥25/mo | 200GB/mo | Dual-entry IEPL + direct, AnyTLS; traffic throttled not cut after quota; hwanz notes official client recommended. |
| 灯塔加速器 | ¥30/mo; pay-as-you-go ¥0.85/GB | 120GB/mo | VLESS Reality, direct + overseas relay, weekly/24h refund options; new 2026.08 brand, third-party subscription uncertain. |
| BoostNet | ¥200/year; ¥260/half-year | 20GB/mo annual; 200GB/mo half-year | Three-ISP IEPL + AnyTLS; quiet/small user base, good peak stability; official client recommended. |
| 悠兔机场 | ¥199/year | 200GB total/year | Three-ISP IEPL + mobile tunnel, AnyTLS, multi-entry load balancing; 2–5% checkout fee noted by hwanz. |
| WgetCloud | ¥59/mo | 140GB/mo | IEPL internal network + Trojan; Hong Kong operator-owned racks, 3-device limit. |
| TAG 机场 | ¥154/year; ¥176/quarter; ¥109/mo | 200GB total/year; 250GB/mo quarterly; 500GB/mo | Shenzhen-HK IEPL + SS, 90+ countries, many native/home IPs; port 22/high ports blocked; USDT accepted. |
| 贝贝云 | ¥129.9/half-year (~¥21.65/mo) | 100GB/mo | Overseas relay + AnyTLS; 100/200/300/500/1000GB tiers. |
| E-IX 机场 | ¥199/year | 1024GB total/year (shared) | Transparent private line + AnyTLS; no one-click client per hwanz. |
| 365VPN | ¥18.88/week; ¥38.88/mo | Unlimited traffic | Shenzhen Unicom IEPL, proprietary protocol; **official client only, cannot export Clash/subscription**, 15-day refund; not usable directly with phi. |
| 快狸 | ¥25/mo | 150GB/mo | 机场妈妈 rank 29, stable-main usage. |
| Coffee Cloud 咖啡云 | ¥10/mo | 160GB/mo | 机场妈妈 rank 30; low-cost monthly entry, medium risk column. |

Prices above are quoted from the review pages' own lists (some marked "核过价", others single-source); they are not independently audited here. See each review page for plan tables, payment methods and risk notes.

### China-friendly international options

| Provider | Public price | Notes |
| --- | --- | --- |
| [Just My Socks](https://justmysocks.net/) | LA 500GB $5.88/mo; LA 1TB $9.88/mo; LA 5TB $48.99/mo; LA 10TB $93.99/mo; London 500 $6.80/mo; London 1TB $11.29/mo; HK CMI 500 $8.99/mo; HK CMI 1TB $14.90/mo; Tokyo 100GB $29.99/mo; Tokyo 500GB $135.99/mo; Tokyo 1TB $239/mo; Premium HK 100GB $34.99/mo; Premium HK 500GB $149.99/mo; Premium HK 1TB $279.99/mo | BandwagonHost-operated Socks/proxy subscription; announcements mention Xray core and subscription updates; LA cheap plans have oversubscription reports; HK CMI uses China Mobile transit only, Premium HK adds CT+CU+CM. |
| [Astrill](https://www.astrill.com/pricing) | 1 month $30/mo; 1 year $15/mo billed $180; 2 years $12.50/mo billed $300; Private IP +$5/mo; VIP add-on from $10/mo | China-oriented StealthVPN/OpenWeb/WireGuard/OpenVPN; 50+ countries; expensive monthly fallback. |

## Consumer VPN providers (WireGuard / OpenVPN profiles)

Most consumer VPN providers distribute WireGuard and OpenVPN profiles rather than Clash/sing-box subscriptions. WireGuard exports map to `[proxy.nodes.<name>] type = "wireguard"` (keys/addresses via `*_env`/`*_file`); OpenVPN `.ovpn` exports map to `[proxy.engines.openvpn]` `config_file` and run system-wide with the external `openvpn` binary. Both need root or `CAP_NET_ADMIN` for TUN. Commercial VPNs are therefore useful for privacy/egress but are not interchangeable with Chinese airport subscriptions for per-site rules unless you use WireGuard nodes in sing-box/clash/xray/dae.

| Provider | Public price | Plans / refund | Protocols and notes |
| --- | --- | --- | --- |
| [Mullvad](https://mullvad.net/en/pricing) | €5/month flat including VAT (~$5.30, £4.17, SEK 56.12, A$8.19, CA$7.65); 1 month/1 year/1 decade all €5/month | No long-term discount; 14-day money-back guarantee except cash; account number, no email required | WireGuard/OpenVPN; cash/BTC/BCH/XMR/bank wire/card/PayPal/Swish/EPS/Bancontact/iDEAL/Przelewy24; no port-forwarding product. |
| [IVPN](https://www.ivpn.net/en/pricing/) | Standard $2/week, $6/month, $60/year; Plus $3/week, $8/month, $80/year; Pro Suite $4/week, $10/month, $100/year | 30-day money-back; no email required; card/PayPal/BTC/XMR/cash | WireGuard/OpenVPN/IKEv2; Gibraltar operator. |
| [Proton VPN](https://protonvpn.com/pricing) | Free $0; VPN Plus $9.99/mo (2yr promo $3.49/mo, first 24mo $83.76, renews $83.88/yr; $1 first-month promo); Unlimited $12.99/mo (2yr $7.99/mo, first 24mo $191.76, renews $119.88/yr) | 30-day money-back; Free tier 1 device; card/PayPal/Proton credits | 140+ countries; WireGuard/OpenVPN/IKEv2 clients. |
| [AirVPN](https://airvpn.org/plans/) | 3 days €2; 1mo €7; 3mo €15 (€5/mo); 6mo €29 (€4.83/mo); 1yr €49→€39.20 (€3.27/mo); 2yr €79→€63.20 (€2.63/mo); 3yr €99→€79.20 (€2.20/mo) | Account required; coupon discounts change; BTC/LTC/BCH/DOGE/XMR listed | WireGuard/OpenVPN; crypto-focused checkout. |
| [PIA](https://www.privateinternetaccess.com/buy-vpn-online) | 1mo $11.95/mo; 1yr $3.99/mo ($47.88/yr); 3yr+3mo $2.03/mo ($79 every 3 years) | 30-day money-back for new subscribers | Port forwarding advertised; dedicated IP/antivirus add-ons; WireGuard/OpenVPN. |
| [Windscribe](https://windscribe.com/upgrade) | Monthly $9/mo; yearly $69/yr ($5.75/mo); Build A Plan $1/location/mo ($3 min); free tier available | Auto-renews; partial refund of unused days when changing plans; card/PayPal/crypto/local | OpenVPN/IKEv2/WireGuard config generator; 69 countries/112 cities. |
| [hide.me](https://hide.me/en/pricing) | 1mo $11.99/mo; 15mo $54.99 ($3.67/mo); 29mo $69.99 ($2.41/mo); Free $0 no card | 30-day money-back; card/PayPal/Google Pay/Apple Pay/SEPA/SOFORT/bank/crypto | WireGuard, port forwarding, multihop, split tunneling. |
| [Surfshark](https://surfshark.com/pricing) | Starter $2.09/mo +3 extra months ($56.43 first 27 months); One $2.39/mo ($64.53); One+ $3.99/mo ($107.73) | 30-day money-back; renewal at regular rate; VAT may apply | 4500+ servers in 100 countries; WireGuard/OpenVPN apps. |
| [ExpressVPN](https://www.expressvpn.com/order) | Basic $2.99/mo (2yr+4mo; $83.72 first 28 months, then $99.95/yr); Advanced $4.49/mo; Pro $7.49/mo; VIP $8.49/mo | 30-day money-back for new users; promo pricing | Apps and WireGuard/OpenVPN/Lightway. |
| [CyberGhost](https://www.cyberghostvpn.com/en_US/order) | 1mo $12.99/mo; 6mo $6.99/mo ($41.94/6mo); 2yr+2mo $2.19/mo ($56.94 first 2 years, then $56.94/yr) | 45-day money-back on 2yr+ plans, 14-day monthly | Streaming-focused; apps and OpenVPN/WireGuard profiles. |
| [AzireVPN](https://www.azirevpn.com/pricing) | 1mo €5/mo; 3mo €12 (€4/mo); 12mo €45 (€3.75/mo) | 7-day money-back on 3/12-month plans; Swedish provider | WireGuard-focused. |
| [OVPN](https://www.ovpn.com/en/pricing) | 1mo $12/mo; 12mo $4.99/mo (-71%); 36mo $4.22/mo (-75%) | 10-day money-back; 4/5/7 devices for 1/12/36mo; port forwarding and multihop included | OpenVPN/WireGuard; diskless servers in 32 cities. |

## Selection notes for Chinese users

- **Chinese-facing airports** are subscription panels (V2Board/Xboard-style) with monthly renminbi pricing, domestic payment methods (Alipay/WeChat/USDT) and China-optimized routes (IEPL/IPLC/CN2/BGP). They are not long-lived institutions: panel domains change, operators disappear, and annual plans are risky. Prefer monthly payments for a new airport and keep a second provider as backup.
- **Claude/ChatGPT/AI access** depends on the exit IP, not just the airport name. Test with your own account before buying an annual plan; airports tagged "AI 首选" (速界, 无忧链接, 光速云, 飞猫云, etc.) are marketing/ranking labels on review sites, not guarantees.
- **Protocol export**: check whether the airport allows Clash/sing-box subscription export. 365VPN explicitly requires its own client and cannot export Clash; many panels issue AnyTLS nodes, which phi imports for sing-box/clash. Clash YAML and URI-list subscriptions import `ss`/`vmess`/`vless`/`trojan`/`anytls`/`hysteria2`/`tuic`/`socks`/`http`/`wireguard` nodes through `phi proxy subscription`; WireGuard comes from consumer VPNs, not typical airports.
- **Payment/refund**: Chinese airports usually accept Alipay/WeChat/USDT; refund policies vary (many none). ClaudeBorder publicly states no refunds. Consumer VPNs vary (Mullvad 14 days, IVPN/Proton 30 days, PIA 30 days, hide.me 30 days, AirVPN none listed, OVPN 10 days).
- **Third-party rankings**: 机场妈妈, 爱机场, 二毛, VPSKnow, GateRank and ClashLab include affiliate links or single-source price records and explicitly note risk/paid placement. Use them to discover names and compare prices, then verify on the provider's own panel.

## Sources

- ClaudeBorder: https://www.claudeborder.com (login/register; public `GET /api/v1/guest/comm/config`)
- Chinese airport review/rankings: https://github.com/hwanz/SSR-V2ray-Trojan, https://ajichang.com/, https://jichangmom.mom/ranking/, https://vpsknow.com/airport-recommendations, https://www.ermao.net/posts/vpn/, https://gate-rank.com/rankings/all, https://clashlab.blog/airport-recommendation/
- Just My Socks: https://justmysocks.net/members/cart.php?gid=1
- Consumer VPNs: https://mullvad.net/en/pricing, https://www.ivpn.net/en/pricing/, https://protonvpn.com/pricing, https://airvpn.org/plans/, https://www.privateinternetaccess.com/buy-vpn-online, https://windscribe.com/upgrade, https://hide.me/en/pricing, https://surfshark.com/pricing, https://www.expressvpn.com/order, https://www.cyberghostvpn.com/en_US/order, https://www.azirevpn.com/pricing, https://www.ovpn.com/en/pricing, https://www.astrill.com/pricing
