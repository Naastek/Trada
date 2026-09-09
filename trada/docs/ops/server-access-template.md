# Server Access Template

This project uses one repository-external shared server information directory for Trada and other projects deployed on the same server.

Do not write passwords, private keys, tokens, or production `.env` values in versioned files.

Local-only shared server information location:

`/Users/junyu/DevProjects/SC Server Info/tencent cloud 1/server-access.md`

Trada-specific deployment env and production Nginx config live under:

`/Users/junyu/DevProjects/SC Server Info/tencent cloud 1/trada/`

Suggested local fields:

- host:
- ssh_user:
- ssh_port:
- auth_method:
- key_path_or_keychain_item:
- production_domain_or_ip:
- reserved_projects_and_resources:
- trada_deploy_env:
- notes:
