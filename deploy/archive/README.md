# deploy/archive

一次性部署/校验脚本归档（评审 D8，2026-10-23）。

这些脚本针对**当时**的一次性任务（某批次上线、某次迁移、某次故障核对），
引用的接口与路径多已变更 —— 留在 deploy/ 根目录会让人误以为它们还能跑。
历史交付记录见 docs/ 部署记录与批次改造文档；确需复用时以当时的文档为准，
**不要**直接对现在的线上环境执行。

| 脚本 | 当年用途 |
| --- | --- |
| deploy_now.py / deploy_ssh.py / deploy_key.py | publish.ps1 成为一键入口前的手工部署/密钥脚本 |
| final_check.py | 某次大版本上线后的全链路核对 |
| postdeploy_verify.py | BCD 批次上线后的验证（配合 check_indexes.py，后者仍保留） |
| pre-deploy-snapshot.py | 发布前数据库快照 |
| run_terms_migration.py | 学期数据一次性迁移 |
| verify_anon_auth.mjs / verify_app_fix.py / verify_grade_session.py / verify_new_features.py / verify_terms_api.py | 对应批次的功能回归核对 |
