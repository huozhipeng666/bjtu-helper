/**
 * 学校站点的**中间证书**（内置一份，供 tlsTrust.ts 校验后补进信任链）。
 *
 * ## 为什么要在代码里内置一张证书
 *
 * 2026-11-17 学校把 `*.bjtu.edu.cn` 的证书换成了 DigiCert 签发的新证书
 * （有效期 2026-11-17 ~ 2027-06-03），但 **mis / citel / aa / www 这几个
 * nginx 只下发了叶子证书，没有下发中间证书**（`sso` 与 `bksy` 两台下发正常）。
 *
 * 浏览器的处理方式是：内置/缓存过的中间证书、或按叶子证书里的
 * `CA Issuers - URI` 去 AIA 抓一张，所以用户在浏览器里毫无感觉。
 * 但 Node 的 TLS 栈（`fetch` / `node:https`）**不做 AIA 抓取**，
 * 于是握手直接失败在 `UNABLE_TO_VERIFY_LEAF_SIGNATURE`：
 *
 * ```
 * fetch https://mis.bjtu.edu.cn/...   → TypeError: fetch failed
 *                                       cause: UNABLE_TO_VERIFY_LEAF_SIGNATURE
 * ```
 *
 * 这正是「课程平台作业 / 课件下载 / 成绩 / 考试 / 邮箱 / 数据同步」等一切
 * 走 MIS 与 CITEL 的功能同时挂掉的原因（教务 SSO 入口、CITEL 快照都在这些域上）。
 *
 * ## 为什么内置而不是让运维去放文件
 *
 * 本项目的产物只有一个 `server/dist/index.cjs`（`deploy/publish.ps1` 也只上传
 * `server/dist` 与 `web/dist`）。证书若放在 `deploy/` 或数据目录，**换机/回滚时
 * 会静默丢失**，而症状是"整个教务模块全挂"，排查成本远高于把 2.5KB 的公开证书
 * 打进 bundle。证书本身是公开信息（任何人都能从学校站点取到），不构成秘密。
 *
 * ## 安全性
 *
 * 这张中间证书**不会被无条件信任**：`tlsTrust.ts` 会先用系统根证书校验它的签名，
 * 只有「确实由已受信的根签发」才会补进链。也就是说它只是把浏览器本来就会做的
 * 链补全做掉，**没有引入新的信任锚**（根证书仍然是操作系统/Node 自带那一套）。
 *
 * ## 什么时候可以删
 *
 * 学校把中间证书补下发之后，这段代码仍然无害（重复补装同一张证书不影响校验）；
 * 等到该证书 2032-12-14 过期，`tlsTrust.ts` 的日期校验会让它自动失效并打日志。
 * 处理方式见 `docs/修复记录_20261123_学校证书链与DDL动画.md`。
 */

/**
 * DigiCert GeoTrust G2 TLS CN RSA4096 SHA256 2022 CA1
 *
 * - subject : C=US, O="DigiCert, Inc.", CN=GeoTrust G2 TLS CN RSA4096 SHA256 2022 CA1
 * - issuer  : C=US, O=DigiCert Inc, OU=www.digicert.com, CN=DigiCert Global Root G2
 * - 有效期  : 2022-12-15 ~ 2032-12-14
 * - SHA-256 : 05:DC:9E:DC:0F:DD:FA:97:5A:14:32:EF:80:6E:C7:80:
 *             07:8B:53:62:AD:45:AF:76:DB:15:C9:07:63:0D:B2:5D
 */
export const GEOTRUST_G2_INTERMEDIATE = `-----BEGIN CERTIFICATE-----
MIIFxjCCBK6gAwIBAgIQDwa7CTBhSCZ/yhtxwduAfTANBgkqhkiG9w0BAQsFADBh
MQswCQYDVQQGEwJVUzEVMBMGA1UEChMMRGlnaUNlcnQgSW5jMRkwFwYDVQQLExB3
d3cuZGlnaWNlcnQuY29tMSAwHgYDVQQDExdEaWdpQ2VydCBHbG9iYWwgUm9vdCBH
MjAeFw0yMjEyMTUwMDAwMDBaFw0zMjEyMTQyMzU5NTlaMFsxCzAJBgNVBAYTAlVT
MRcwFQYDVQQKEw5EaWdpQ2VydCwgSW5jLjEzMDEGA1UEAxMqR2VvVHJ1c3QgRzIg
VExTIENOIFJTQTQwOTYgU0hBMjU2IDIwMjIgQ0ExMIICIjANBgkqhkiG9w0BAQEF
AAOCAg8AMIICCgKCAgEAn1dxOo4OzYa4O1EJd0nhFI5QB/kXAJTHRI6C1J2Gz86B
Ge9+DD8R4vexG7/QnUvV+5887o+G4enlkDwJV1Pehq4i0n+X6VKIPg5cThCx6/o0
3bUkLWld7slhi3Hli/MaosZZuytdU1uCzQlGpaLB2TiTZbDImiVaykdfwl8V6AXP
0Ab4wIcvPggl4qlwyPsBY6NODbP884BmL1ntdXfzecGst30FnAtm4w+PTo0I1T3F
ITYXaNuIJnKonD1xXaN4Ar/rvcpKpntxVyZQ2T1Lb7vlfYISqNF+1ugpTzKnI1z7
xV7tSqXd2vs6Csy6yFN+QLWwMnGWuQkvrO1m+F7V85S9ECpbqn9qNtKl8gIQ7JeZ
BmBdLroW+4j1PDzBWmSWKB+gvRubVSTuoDR3VCtlI4G/Uh+ObF4UStbhKjr1SNCW
JcrB1oF+wWBl8Bvozm4xflyyGDY47KCP/Fn9X5GHDNLQA9R0zqDKRumipp1UXswF
uzH0I+gOuqSdZSsYID9XSVq6adcJ3rIMAcTuODcrPrJssOFKGFUbmY/VxbxMgYHI
/07Zfdxoa+q0osWpofbMhLPZz9UuJFBCLsjgSckkSU02/4itmLm9e3lt6E/4q9Mc
MCaS8+qrLWKG9wQtviC8zGynEXpxjEQE8WyrfeYKyXwZFCPB4rpTw1joJmGFeLUC
AwEAAaOCAX4wggF6MBIGA1UdEwEB/wQIMAYBAf8CAQAwHQYDVR0OBBYEFEFOjmmd
9G4l7HgUHH7XzR2Zz/lrMB8GA1UdIwQYMBaAFE4iVCAYlebjbuYP+vq5Eu0GF485
MA4GA1UdDwEB/wQEAwIBhjAdBgNVHSUEFjAUBggrBgEFBQcDAQYIKwYBBQUHAwIw
dAYIKwYBBQUHAQEEaDBmMCMGCCsGAQUFBzABhhdodHRwOi8vb2NzcC5kaWdpY2Vy
dC5jbjA/BggrBgEFBQcwAoYzaHR0cDovL2NhY2VydHMuZGlnaWNlcnQuY24vRGln
aUNlcnRHbG9iYWxSb290RzIuY3J0MEAGA1UdHwQ5MDcwNaAzoDGGL2h0dHA6Ly9j
cmwuZGlnaWNlcnQuY24vRGlnaUNlcnRHbG9iYWxSb290RzIuY3JsMD0GA1UdIAQ2
MDQwCwYJYIZIAYb9bAIBMAcGBWeBDAEBMAgGBmeBDAECATAIBgZngQwBAgIwCAYG
Z4EMAQIDMA0GCSqGSIb3DQEBCwUAA4IBAQAkpDVI+nCKnAEEpDfldytHXUYOr2ys
aGeboE3d1KAN4Gt+eioRvgNdmDKbVFCYY0C6ErIXIvSGXafsprU2dclka/kmH+9U
4q3v5Acx6KwcnEuYLN0QOtrlQ9s3Z4IbIzdYUv8IauXC27a3x99x2WMVxNu1KGJy
0r1Z+Xya1adf9/e1LFj1CGdq9HfQ/HFWP2khzxQZ4u62sOHuZdPgtNidFOhQLC+2
5cNsPgqsaCrGLbSjzni7VN7NhAbTsLhA1oz41vHHB+q4ZzNlC01elmPBOtupe2HM
/lqMA/J/nTxc718THdxpszFllAET1/lFEolnqihpUFPaPjRwU7yZIseS
-----END CERTIFICATE-----`

/**
 * 内置的候选中继证书（每项都会被 tlsTrust 校验后才采用）。
 *
 * 再出现「学校只发叶子证书」这类事故时，往这里加一张即可 —— 不需要改部署流程。
 */
export const BUILTIN_SCHOOL_INTERMEDIATES: readonly string[] = [GEOTRUST_G2_INTERMEDIATE]
