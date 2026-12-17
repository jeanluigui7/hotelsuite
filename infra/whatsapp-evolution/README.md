# WhatsApp · Evolution API (self-hosted)

Evolution API v2.3.8 (open source, Apache 2.0 + attribution: https://github.com/EvolutionAPI/evolution-api).
Do **not** upgrade to 2.4.x without review: it requires license activation.

On the VPS it lives in `/root/whatsapp-evolution/` (separate compose project, memory-capped, no public ports;
it joins the `hotelsuite_default` network so the PMS backend reaches it at `http://evolution-api:8080`).

## First install (on the VPS)

```bash
mkdir -p /root/whatsapp-evolution && cd /root/whatsapp-evolution
# copy docker-compose.yml from this folder, then generate the secrets (never committed):
umask 077
K=$(openssl rand -hex 32); P=$(openssl rand -hex 24); W=$(openssl rand -hex 32)
printf "AUTHENTICATION_API_KEY=%s\nPOSTGRES_PASSWORD=%s\nDATABASE_CONNECTION_URI=postgresql://evolution:%s@evolution-postgres:5432/evolution?schema=evolution_api\n" "$K" "$P" "$P" > evolution.secrets
printf "EVOLUTION_URL=http://evolution-api:8080\nEVOLUTION_API_KEY=%s\nWA_WEBHOOK_SECRET=%s\nWA_WEBHOOK_BASE=http://hotelsuite-backend-prod:3000\n" "$K" "$W" > pms.secrets
docker compose up -d
```

The PMS backend loads `../whatsapp-evolution/pms.secrets` (see `docker-compose.prod.yml`); recreate it after
changing secrets: `docker compose -f docker-compose.prod.yml up -d backend`.

Diagnostics (local only): `curl http://127.0.0.1:8081/` on the VPS, or an SSH tunnel to port 8081 for the manager UI.
