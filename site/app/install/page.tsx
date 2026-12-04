import type { Metadata } from "next";
import Link from "next/link";
import { Check } from "lucide-react";

import { CopyButton } from "@/components/CopyButton";
import { DEMO_URL, DOCS_URL, GITHUB_URL } from "@/lib/site";
import "./install.css";

export const metadata: Metadata = {
  title: "Install",
  description:
    "Install OpenPrintDash with Docker Compose. Prerequisites, setup wizard, printer credentials, updates and troubleshooting.",
};

const commands = {
  clone: `git clone https://github.com/SchlangeGoto/open-print-dashboard.git
cd open-print-dashboard`,
  env: `cp .env.example .env
# set POSTGRES_PASSWORD; SECRET_KEY is generated on first start
# set NEXT_PUBLIC_API_URL and FRONTEND_HOST for a non-localhost install`,
  start: `docker compose -f compose.prod.yml up -d --build`,
  update: `git pull
docker compose -f compose.prod.yml down
docker compose -f compose.prod.yml up -d --build`,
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
            <em>A short setup.</em>
          </h1>
          <p className="inst-lede">
            OpenPrintDash runs on your machine. You need Docker, a Bambu Lab
            account and your printer&apos;s serial number. The first build takes
            a few minutes; later starts are fast.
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
            <Step number="01" title="Clone the repository">
              <p>The only requirement is Git and a terminal.</p>
              <Code label="Terminal" value={commands.clone} />
            </Step>

            <Step number="02" title="Create your environment file">
              <p>
                Copy the example file and set{" "}
                <code className="inst-inline-code">POSTGRES_PASSWORD</code>. A{" "}
                <code className="inst-inline-code">SECRET_KEY</code> is
                generated on first start and kept in the backend data volume, or
                set one yourself with{" "}
                <code className="inst-inline-code">openssl rand -hex 32</code>.
              </p>
              <Code label="Environment" value={commands.env} />
            </Step>

            <Step number="03" title="Start the stack">
              <p>
                Docker builds the frontend and backend and starts PostgreSQL.
                Email is optional and configured separately in the environment
                file.
              </p>
              <Code label="Compose" value={commands.start} />
            </Step>

            <Step number="04" title="Run the setup wizard" last>
              <p>
                Open{" "}
                <a className="inst-link" href="http://localhost:3000">
                  http://localhost:3000
                </a>
                . You will create the local admin account, connect your Bambu
                Lab account, and add the printer.
              </p>
              <ol className="inst-wizard">
                {[
                  [
                    "1",
                    "Create account",
                    "Your local admin. No external identity provider.",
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
                Pull the new code, rebuild the images, and keep your database
                volume:
              </p>
              <Code label="Update" value={commands.update} />
              <p>
                Data lives in the{" "}
                <code className="inst-inline-code">postgres_data</code> Docker
                volume and survives updates.
              </p>
            </section>

            <section className="inst-section">
              <h2>If something goes wrong</h2>
              <dl className="inst-trouble">
                <div>
                  <dt>Port 3000 is in use.</dt>
                  <dd>
                    Change the frontend port mapping in{" "}
                    <code className="inst-inline-code">compose.prod.yml</code>.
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
                  <dt>The first build is slow.</dt>
                  <dd>
                    Docker is building the Next.js and FastAPI images. Later
                    starts are fast.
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
                  "Git",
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
