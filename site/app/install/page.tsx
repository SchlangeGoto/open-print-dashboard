import type { Metadata } from "next";
import Link from "next/link";
import { Check } from "lucide-react";

import { CopyButton } from "@/components/CopyButton";
import { DEMO_URL, DOCS_URL, GITHUB_URL } from "@/lib/site";
import "./install.css";

export const metadata: Metadata = {
  title: "Install",
  description:
    "Install OpenPrintDash with one command. Prerequisites, reverse proxy setup, printer credentials, dashboard updates and troubleshooting.",
};

const commands = {
  install: `curl -fsSL https://raw.githubusercontent.com/SchlangeGoto/open-print-dashboard/main/install.sh | bash`,
  update: `# In your install directory (default /opt/openprintdashboard):
# update IMAGE_TAG and APP_VERSION in .env, then:
docker compose --env-file .env -f compose.ghcr.yml pull
docker compose --env-file .env -f compose.ghcr.yml up -d`,
};

const credentials = [
  {
    value: "Serial number",
    where: "Settings, Device, Serial Number (also on the sticker on the back)",
  },
];

function Code({ label, value }: { label: string; value: string }) {
  return (
    <div className="inst-code">
      <div className="inst-code__bar">
        <span>{label}</span>
        <CopyButton value={value} />
      </div>
      <pre>
        <code>{value}</code>
      </pre>
    </div>
  );
}

function Step({
  number,
  title,
  last = false,
  children,
}: {
  number: string;
  title: string;
  last?: boolean;
  children: React.ReactNode;
}) {
  return (
    <section className={`inst-step${last ? " inst-step--last" : ""}`}>
      <span className="inst-step__n" aria-hidden="true">
        {number}
      </span>
      <h2>{title}</h2>
      <div className="inst-step__body">{children}</div>
    </section>
  );
}

export default function InstallPage() {
  return (
    <div className="fp inst">
      <div className="inst-shell">
        <Link href="/" className="inst-back">
          Back to home
        </Link>

        <header className="inst-hero">
          <h1 className="inst-title">
            One Docker stack.
            <br />
            <em>One command.</em>
          </h1>
          <p className="inst-lede">
            OpenPrintDash runs on your machine. You need Docker, a Bambu Lab
            account and your printer&apos;s serial number. The guided installer
            pulls the latest stable release images — no repository clone or
            build step required.
          </p>
          <ul className="inst-facts">
            <li>
              <span>01</span> Docker Engine + Compose
            </li>
            <li>
              <span>02</span> Bambu Lab account
            </li>
            <li>
              <span>03</span> Printer serial number
            </li>
          </ul>
        </header>

        <div className="inst-grid">
          <div className="inst-main">
            <Step number="01" title="Run the installer">
              <p>
                The installer downloads only the release Compose and Caddy
                files, writes{" "}
                <code className="inst-inline-code">.env</code> with generated
                secrets, and starts the published images.
              </p>
              <Code label="Terminal" value={commands.install} />
            </Step>

            <Step number="02" title="Choose your proxy and TLS">
              <p>
                Choose bundled Caddy for automatic TLS, or point the installer
                at an existing reverse proxy (Caddy, Nginx, Traefik) using
                loopback ports. It prints the matching DNS, firewall and proxy
                routes, then waits for the dashboard to become healthy.
              </p>
            </Step>

            <Step number="03" title="Open the dashboard">
              <p>
                Open the domain you entered (or your proxy URL) and sign in with
                the local admin account the installer created.
              </p>
            </Step>

            <Step number="04" title="Connect Bambu Lab and add your printer" last>
              <p>
                Once signed in, connect your Bambu Lab account and pick your
                printer from the list. Credentials are encrypted at rest.
              </p>
              <ol className="inst-wizard">
                {[
                  [
                    "1",
                    "Sign in",
                    "Use the local admin account created during install.",
                  ],
                  [
                    "2",
                    "Connect Bambu Lab",
                    "Used for account and history sync. Encrypted at rest.",
                  ],
                  [
                    "3",
                    "Add printer",
                    "Pick it from the list on your Bambu account.",
                  ],
                ].map(([number, title, body]) => (
                  <li key={number}>
                    <span>{number}</span>
                    <strong>{title}</strong>
                    <p>{body}</p>
                  </li>
                ))}
              </ol>
            </Step>

            <section className="inst-section">
              <h2>Finding your printer</h2>
              <div className="inst-table-wrap">
                <table className="inst-table">
                  <thead>
                    <tr>
                      <th>Value</th>
                      <th>Where to find it</th>
                    </tr>
                  </thead>
                  <tbody>
                    {credentials.map((item) => (
                      <tr key={item.value}>
                        <td>{item.value}</td>
                        <td>{item.where}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <a
                href="https://wiki.bambulab.com/en/general/find-sn"
                target="_blank"
                rel="noreferrer"
                className="inst-link inst-link--quiet"
              >
                Bambu Lab wiki: finding your serial number
                <span aria-hidden="true">↗</span>
              </a>
            </section>

            <section className="inst-section">
              <h2>Updating</h2>
              <p>
                The guided installer enables the optional updater sidecar.
                Superusers can check for the latest stable release and update
                from <strong>Settings → Updates</strong> — the updater takes a
                database backup first and recreates only the backend and
                frontend containers.
              </p>
              <p>
                If you prefer manual updates, update{" "}
                <code className="inst-inline-code">IMAGE_TAG</code> and{" "}
                <code className="inst-inline-code">APP_VERSION</code> in{" "}
                <code className="inst-inline-code">.env</code> and pull the
                release images:
              </p>
              <Code label="Manual update" value={commands.update} />
              <p>
                Data lives in the{" "}
                <code className="inst-inline-code">postgres_data</code> and{" "}
                <code className="inst-inline-code">backend_data</code> Docker
                volumes and survives updates.
              </p>
            </section>

            <section className="inst-section">
              <h2>If something goes wrong</h2>
              <dl className="inst-trouble">
                <div>
                  <dt>Ports 80/443 or 3000/8000 are in use.</dt>
                  <dd>
                    Choose the existing reverse proxy option during install (or
                    pass <code className="inst-inline-code">--port</code> and{" "}
                    <code className="inst-inline-code">--api-port</code>) to
                    bind on free loopback ports.
                  </dd>
                </div>
                <div>
                  <dt>The printer is offline.</dt>
                  <dd>
                    Check that it is online in Bambu Handy, and that your Bambu
                    Lab account is connected in Settings.
                  </dd>
                </div>
                <div>
                  <dt>You want to re-run the installer.</dt>
                  <dd>
                    Pass <code className="inst-inline-code">--force</code> to
                    refresh the Compose files while keeping your database
                    password, encryption keys, admin account and custom{" "}
                    <code className="inst-inline-code">.env</code> settings.
                  </dd>
                </div>
              </dl>
              <div className="inst-links">
                <a
                  href={`${GITHUB_URL}/issues`}
                  target="_blank"
                  rel="noreferrer"
                  className="inst-link"
                >
                  Open an issue
                  <span aria-hidden="true">↗</span>
                </a>
                <a
                  href={DOCS_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inst-link inst-link--quiet"
                >
                  Read the docs
                  <span aria-hidden="true">↗</span>
                </a>
              </div>
            </section>
          </div>

          <aside className="inst-aside">
            <div className="inst-card">
              <h2>Before you start</h2>
              <ul className="inst-checks">
                {[
                  "Docker Engine and Docker Compose",
                  "curl and openssl",
                  "A Bambu Lab account",
                  "A printer bound to that account in Bambu Handy",
                ].map((item) => (
                  <li key={item}>
                    <Check
                      className="size-4 shrink-0 text-[var(--fp-emerald)]"
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                    {item}
                  </li>
                ))}
              </ul>
            </div>

            <div className="inst-card">
              <h2>What runs where</h2>
              <dl className="inst-where">
                <div>
                  <dt>On your server</dt>
                  <dd>
                    The app, PostgreSQL, print history, filament and spool data.
                  </dd>
                </div>
                <div>
                  <dt>Bambu Cloud</dt>
                  <dd>
                    Account login, printer discovery and history or covers where
                    cloud sync is used.
                  </dd>
                </div>
                <div>
                  <dt>Nowhere else</dt>
                  <dd>No analytics, no telemetry, no third-party tracking.</dd>
                </div>
              </dl>
            </div>

            <div className="inst-card inst-card--accent">
              <h2>Not ready to install?</h2>
              <p>
                Open the demo first. It runs the real dashboard with simulated
                printers and seeded data.
              </p>
              <a
                className="inst-card__link"
                href={DEMO_URL}
                target="_blank"
                rel="noreferrer"
              >
                Open the live demo
                <span aria-hidden="true">↗</span>
              </a>
            </div>

            <div className="inst-card">
              <h2>Want it managed?</h2>
              <p>
                The hosted beta is for people who would rather not run Docker, a
                database or updates themselves.
              </p>
              <Link className="inst-card__link" href="/hosting/">
                See managed hosting
                <span aria-hidden="true">→</span>
              </Link>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
