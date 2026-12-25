<div align="center">

<img src="docs/assets/readme/icon.png" width="72" height="72" alt="OpenPrintDash icon" />

<h1>OpenPrintDash</h1>

**Every print. Every spool. Your dashboard.**

A self-hosted dashboard for Bambu Lab 3D printers. Live status, filament and
spool inventory, print history and material cost — on your own hardware.

[<img src="https://img.shields.io/badge/website-openprintdash.app-059669?style=flat-square" alt="Website" />](https://openprintdash.app)
[<img src="https://img.shields.io/badge/demo-live-059669?style=flat-square" alt="Live demo" />](https://demo.openprintdash.app)
[<img src="https://img.shields.io/badge/version-0.1.0-059669?style=flat-square" alt="Version 0.1.0" />](https://github.com/SchlangeGoto/open-print-dashboard)
[<img src="https://img.shields.io/badge/license-AGPL--3.0-059669?style=flat-square" alt="AGPL-3.0" />](LICENSE)
[<img src="https://img.shields.io/badge/docker-ready-2496ED?style=flat-square&logo=docker&logoColor=white" alt="Docker ready" />](compose.prod.yml)

[Website](https://openprintdash.app) ·
[Live demo](https://demo.openprintdash.app) ·
[Install](https://openprintdash.app/install/) ·
[Docs](docs) ·
[Issues](https://github.com/SchlangeGoto/open-print-dashboard/issues)

</div>

<p align="center">
  <a href="https://demo.openprintdash.app">
    <img src="docs/assets/readme/dashboard.jpg" alt="OpenPrintDash dashboard with demo data" width="100%" />
  </a>
</p>
<p align="center"><sub>The dashboard with demo data. <a href="https://demo.openprintdash.app">Open the live demo</a>.</sub></p>

## What it does

- **Live printer status** — nozzle and bed temperatures, progress, layers, time remaining, fan and speed.
- **Filament library** — brand, material, colour, temperatures and remaining stock, with search over the Open Filament Database catalog.
- **Spool inventory** — individual rolls, remaining weight, price per kilogram and the printer they are loaded in.
- **Print history and cost** — every job with weight, duration, outcome and material cost.
- **Native scanner** — scan a filament box with the iOS or Android app; known barcodes create the spool.
- **One Docker stack** — app, database and migrations in one compose file, with Mailpit available in the development stack.

## Screenshots

| Spools | Analytics |
| :---: | :---: |
| ![Spool inventory](docs/assets/readme/spools.jpg) | ![Print analytics](docs/assets/readme/analytics.jpg) |

### Native companion

The native companion is built with Expo. It scans filament box barcodes and reads
the same inventory as the dashboard. The web dashboard stays complete without it.

To try the native app against the public demo, choose **My own server** and enter
`https://demo.openprintdash.app`. The login screen detects the demo backend and
shows the demo credentials with a **Fill demo credentials** button. Web
visitors to the same URL still get the quick in-browser sandbox; the demo
container proxies `/api/*` to a real seeded backend for the app. See
[`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md#public-site-and-demo).

<p align="center">
  <img src="docs/assets/readme/app-spools.jpg" alt="Spool inventory on the native app" width="240" />
  <img src="docs/assets/readme/app-spool.jpg" alt="Spool detail on the native app" width="240" />
  <img src="docs/assets/readme/app-scan.jpg" alt="Barcode scanner on the native app" width="240" />
</p>

Android ships as a signed APK attached to each
[GitHub Release](https://github.com/SchlangeGoto/open-print-dashboard/releases).
Download `openprint-dashboard-vX.Y.Z.apk` and sideload it. Newer APKs install
over older ones because they use the same signing key. iOS has no equivalent
without a paid Apple Developer account.

## Self-hosted by default

| Where | What lives there |
| --- | --- |
| **Your server** | The app, PostgreSQL, print history, filaments, spools and costs. |
| **Bambu Cloud** | Account login, printer discovery, and history or covers where cloud sync is used. |
| **Open Filament Database** | Public filament catalog downloads for barcode lookup and the Add Filament picker (cached on your server). |
| **Nowhere else** | No analytics, no telemetry, no third-party tracking. |

The app is AGPL-3.0. Bambu Cloud is part of the printer connection, and we
say so plainly. Your dashboard data stays on your hardware.

## Stack

| Layer | Technology |
| --- | --- |
| Web | Next.js 16 · React 19 · TypeScript · Tailwind CSS · shadcn/ui |
| API | FastAPI · Python 3.13 · SQLModel · Pydantic · Alembic |
| Data | PostgreSQL 16 |
| Native | Expo · React Native |
| Deploy | Docker · Docker Compose · GHCR |
| Printer connection | Bambu Cloud account |

## Install without cloning

```bash
curl -fsSL https://raw.githubusercontent.com/SchlangeGoto/open-print-dashboard/main/install.sh | bash
```

The installer uses the latest stable release images, asks whether you already
have a reverse proxy, and prints the matching port-forwarding guide. See
[`docs/INSTALL.md`](docs/INSTALL.md).

## Quick start

You need Docker and Docker Compose, and a Bambu Lab account with your printer
bound to it in Bambu Handy.

```bash
git clone https://github.com/SchlangeGoto/open-print-dashboard.git
cd open-print-dashboard
cp .env.example .env

# Generate a secret and put it in .env
openssl rand -hex 32

docker compose -f compose.prod.yml up -d --build
```

> `compose.yml` is the development stack. Production uses `compose.prod.yml`;
> prebuilt images use `compose.ghcr.yml`. See
> [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) for reverse proxy, TLS, GHCR and
> `NEXT_PUBLIC_API_URL` details.

Open <http://localhost:3000> and follow the setup wizard:

```text
Create account  →  Connect Bambu Lab  →  Add printer
```

> **Just looking?** The [live demo](https://demo.openprintdash.app) opens the
> dashboard with seeded browser-side data. The same hostname also serves a
> real seeded `/api/v1` demo backend for the native app: enter
> `https://demo.openprintdash.app` in the app's normal server URL flow and
> sign in with the credentials shown on the login screen.

### Finding the serial number

Printers on your Bambu Lab account are listed by name, so you usually do not
need the serial number. It is on the printer touchscreen under Settings →
Device, or on the sticker on the back.

Official guide: [Bambu Lab Wiki — finding the serial number](https://wiki.bambulab.com/en/general/find-sn).

## Configuration

<details>
<summary><strong>Ports and services</strong></summary>

| Service | Port | Description |
| --- | --- | --- |
| Web app | `3000` | Next.js dashboard |
| API | `8000` | FastAPI, with Swagger UI at `/docs` |
| PostgreSQL | `5432` | Database (development stack only; not exposed in production) |

Edit the public port in `compose.prod.yml` if 3000 is already taken.

</details>

## Updating

Source build:

```bash
git pull
docker compose -f compose.prod.yml up -d --build
```

Prebuilt images:

```bash
# Set IMAGE_TAG=0.1.0 in .env, then pull and restart. Keep it pinned there:
# Compose reads shell exports before .env, and a stale export would override
# the pin. Never switch to an older tag after the database has been migrated
# without restoring a backup first.
docker compose -f compose.ghcr.yml pull
docker compose -f compose.ghcr.yml up -d
```

Android: download the newer APK from
[Releases](https://github.com/SchlangeGoto/open-print-dashboard/releases) and
install it over the existing app. Keep the dashboard and app on compatible
versions.

The database lives in the `postgres_data` Docker volume and survives updates.
Migrations run automatically in `backend/scripts/start.sh`.

## Development

See [`docs/SETUP.md`](docs/SETUP.md) for local setup, database and printer
configuration. API notes are in [`docs/API.md`](docs/API.md).

CI and release automation: [`docs/CI.md`](docs/CI.md). Production Docker
deployment: [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).

## Contributing

Issues and pull requests are welcome. Read
[`CONTRIBUTING.md`](CONTRIBUTING.md) and
[`docs/CONVENTIONS.md`](docs/CONVENTIONS.md) for contribution, commit, branch,
PR, and issue rules; follow [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md). Make a
focused change, run the relevant checks, and open a PR with a clear
description. Report security issues through [`SECURITY.md`](SECURITY.md), not a
public issue.

Setup, testing and CI notes are in [`docs/SETUP.md`](docs/SETUP.md) and
[`docs/CI.md`](docs/CI.md).

## Managed hosting (beta)

For people who would rather not run Docker, there is a small managed beta at
[openprintdash.app/hosting](https://openprintdash.app/hosting/). It is a
convenience for people who cannot self-host, not a feature gate or the business
model. Self-hosting stays free.

## Support

OpenPrintDash is free and self-hosted. If it saves you time, you can
[sponsor the project on GitHub](https://github.com/sponsors/SchlangeGoto).
Donations cover the demo, the domain and maintenance; self-hosting stays free.

## License

GNU AGPLv3 — see [`LICENSE`](LICENSE). Not affiliated with Bambu Lab.

## Acknowledgements

- MQTT commands adapted from [ha-bambulab](https://github.com/greghesp/ha-bambulab) by greghesp
- Built on top of the unofficial Bambu Lab cloud and MQTT APIs
- Backend structure inspired by the [full-stack-fastapi-template](https://github.com/fastapi/full-stack-fastapi-template)
- Filament data from [Open Filament Database](https://openfilamentdatabase.org), facilitated and maintained by SimplyPrint (MIT). Missing or wrong filament? [Add it there](https://openfilamentdatabase.org/).

<div align="center">

Made with ❤️ for the 3D printing community.

⭐ **Star this repo** if it is useful — it helps others find it.

</div>
