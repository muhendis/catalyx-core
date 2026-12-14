# Catalyx Core

Developer and Admin panels with Keycloak sign-in and a Rust API.
K3s first, then OpenShift (`ai-platfom-poc`).

```
browser ──HTTPS──► kgateway (K3s) / Route (OpenShift)
                     ├─ /      → web (React, nginx)
                     ├─ /api   → [JWT check on K3s] → api (Rust/axum, validates token + role)
                     └─ id.*   → Keycloak ──► PostgreSQL
```

## Quick start (K3s on this laptop)

```bash
sudo systemctl start k3s
make up        # infra, registry, build, deploy, Keycloak admin, acceptance tests
make e2e       # browser tests
```

Open `https://catalyx.<laptop-ip>.sslip.io` (trust `.build/tls/ca.crt` first).
Test users `dev1`, `admin1`, `both1`, `norole1` share `CATALYX_TEST_PASSWORD` from `.env`.
The Keycloak admin is `KEYCLOAK_ADMIN_USERNAME` / `KEYCLOAK_ADMIN_PASSWORD` in `.env`.

| Panel | Role | API |
|---|---|---|
| Developer | `catalyx-developer` | `GET /api/core/status` |
| Admin | `catalyx-admin` | `GET /api/admin/status` |
| Models, Workspace | — | Coming soon |

- Design decisions: [docs/decisions.md](docs/decisions.md)
- Versions: [docs/versions.md](docs/versions.md)
- OpenShift move: [docs/openshift.md](docs/openshift.md)
- Working on this repo with Claude Code: [CLAUDE.md](CLAUDE.md)
