import Link from "next/link";

import { Filament } from "@/components/filament/Filament";
import { Scenes } from "@/components/filament/Scenes";
import { CopyButton } from "@/components/CopyButton";
import { NativePhones } from "@/components/NativePhones";
import { SpoolMark } from "@/components/SpoolMark";
import { imageSrcSet } from "@/lib/images";
import { DEMO_URL, DOCS_URL, GITHUB_URL } from "@/lib/site";

const installCommand = `curl -fsSL https://raw.githubusercontent.com/SchlangeGoto/open-print-dashboard/main/install.sh | bash`;

const jobs = [
  {
    n: "01",
    title: "Printers",
    line: "Nozzle, bed, layers, time left. The state of the machine, not a spinner.",
    src: "/screenshots/printers.jpg",
    alt: "OpenPrintDash printers page with live printer cards",
  },
  {
    n: "02",
    title: "Print jobs",
    line: "Every job, with the receipt: weight, duration, outcome and cost.",
    src: "/screenshots/print-jobs.jpg",
    alt: "Print job history with status, weight, duration and cost",
  },
  {
    n: "03",
    title: "Filaments",
    line: "Brand, material, colour, temperatures. One library instead of six tabs.",
    src: "/screenshots/filaments.jpg",
    alt: "Filament library with materials and colours",
  },
  {
    n: "04",
    title: "Spools",
    line: "Every roll, what is left on it, what it cost, which printer it is in.",
    src: "/screenshots/spools.jpg",
    alt: "Spool inventory with remaining weight and loaded status",
  },
  {
    n: "05",
    title: "Analytics",
    line: "Success rate, material used, money spent. Rolled up from real jobs.",
    src: "/screenshots/analytics.jpg",
    alt: "Print analytics with success rate and material cost",
  },
];

const phoneSteps = [
  {
    n: "01",
    title: "Open the scanner",
    body: "The system camera handles focus, torch and zoom.",
  },
  {
    n: "02",
    title: "Scan the box",
    body: "The barcode is checked against the Bambu catalog.",
  },
  {
    n: "03",
    title: "Spool added",
    body: "The roll is linked to the filament and ready to load.",
  },
];

const faqs = [
  {
    q: "Do I need a Bambu Lab account?",
    a: "Yes. Bambu Cloud is part of the connection and history sync today. The dashboard and your data still run on your own server.",
  },
  {
    q: "Does it work without internet?",
    a: "Not fully today. Cloud features need internet. Your self-hosted data stays on your server either way.",
  },
  {
    q: "Which printers are supported?",
    a: "X1, P1 and A1 series are tested today. The docs keep the current verified list.",
  },
  {
    q: "Where do my credentials live?",
    a: "Bambu Cloud credentials are encrypted at rest with a key derived from your SECRET_KEY.",
  },
];

export default function HomePage() {
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "OpenPrintDash",
    applicationCategory: "UtilitiesApplication",
    operatingSystem: "Docker",
    url: "https://openprintdash.app",
    description:
      "Self-hosted dashboard for Bambu Lab 3D printers with live status, filament and spool inventory, print history and material cost.",
    offers: { "@type": "Offer", price: "0", priceCurrency: "EUR" },
    license: "https://www.gnu.org/licenses/agpl-3.0.html",
  };

  return (
    <div className="fp">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />

      <Filament />
      <Scenes />

      <section className="fp-hero" id="top">
        <span className="strand-anchor strand-anchor--hero-1" data-strand data-strand-hero aria-hidden="true" />
        <span className="strand-anchor strand-anchor--hero-2" data-strand data-strand-hero aria-hidden="true" />
        <span className="strand-anchor strand-anchor--hero-3" data-strand data-strand-hero aria-hidden="true" />
        <span className="strand-anchor strand-anchor--hero-4" data-strand data-strand-hero aria-hidden="true" />

        <h1 className="fp-title">
          <span>Every print.</span>
          <span>Every spool.</span>
          <span className="fp-title__last">Your dashboard.</span>
        </h1>

        <div className="fp-hero__foot">
          <p className="fp-lede">
            Live status, filament stock and the real material cost of every
            print. One Docker stack, on hardware you own.
          </p>
          <div className="fp-actions">
            <a
              className="fp-btn fp-btn--solid"
              href={DEMO_URL}
              target="_blank"
              rel="noreferrer"
            >
              Open the live demo
              <span aria-hidden="true">↗</span>
            </a>
            <Link className="fp-btn" href="/install/">
              Install it yourself
            </Link>
          </div>
        </div>

        <figure className="fp-hero__detail" aria-hidden="true">
          <img
            src="/screenshots/printer-detail.jpg"
            srcSet={imageSrcSet("/screenshots/printer-detail.jpg")}
            sizes="(max-width: 1571px) 21vw, 330px"
            alt=""
            width={1240}
            height={1000}
            loading="lazy"
            decoding="async"
          />
        </figure>

        <figure className="fp-hero__shot">
          <img
            src="/screenshots/overview-1600.jpg"
            alt="OpenPrintDash dashboard with filament stock, current prints and live printer cards"
            width={1600}
            height={1000}
            fetchPriority="high"
          />
        </figure>
      </section>

      <section className="fp-jobs" id="jobs">
        <svg className="strand strand--window" aria-hidden="true" focusable="false">
          <path className="strand__shadow" />
          <path className="strand__line" />
          <path className="strand__core" />
        </svg>

        <div className="fp-jobs__pin">
          <header className="fp-jobs__head">
            <h2 className="fp-h2">
              The whole workshop,
              <br />
              on one <em>surface.</em>
            </h2>
            <div className="fp-jobs__meter" aria-hidden="true">
              <span />
            </div>
          </header>

          <div className="fp-jobs__viewport">
            <ol className="fp-jobs__track">
              {jobs.map((job) => (
                <li className="fp-job" key={job.n}>
                  <div className="fp-job__meta">
                    <span>{job.n}</span>
                    <h3>{job.title}</h3>
                  </div>
                  <div className="fp-job__shot">
                    <img
                      src={job.src}
                      srcSet={imageSrcSet(job.src)}
                      sizes="(max-width: 667px) 84vw, (max-width: 900px) 560px, (max-width: 1433px) 60vw, 860px"
                      alt={job.alt}
                      width={1600}
                      height={1000}
                      loading="lazy"
                      decoding="async"
                    />
                  </div>
                  <p>{job.line}</p>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </section>

      <section className="fp-statement" id="features">
        <span className="strand-anchor strand-anchor--statement" data-strand aria-hidden="true" />
        <h2 className="fp-h2 fp-h2--wide">
          Your prints. Your filament.
          <br />
          <em>Your database.</em>
        </h2>
        <p className="fp-statement__lede">
          OpenPrintDash is software you run, not a service you subscribe to. The
          app, the history and the spools live on your machine. Bambu Cloud is
          part of the printer connection, and we say so plainly.
        </p>
        <dl className="fp-ledger">
          <div>
            <dt>Your server</dt>
            <dd>The app, PostgreSQL, print history, filaments, spools and costs.</dd>
          </div>
          <div>
            <dt>Bambu Cloud</dt>
            <dd>Account login, printer discovery, and history or covers where cloud sync is used.</dd>
          </div>
          <div>
            <dt>Nowhere else</dt>
            <dd>No analytics, no telemetry, no third-party tracking.</dd>
          </div>
        </dl>
      </section>

      <section className="fp-phones" id="app">
        <div className="fp-phones__copy">
          <h2 className="fp-h2">
            Scan the box.
            <br />
            <em>The spool appears.</em>
          </h2>
          <p className="fp-phones__lede">
            Point the native scanner at a Bambu box. A known barcode creates the
            spool; an unknown one asks for the details once. The phone reads the
            same inventory as the dashboard.
          </p>
          <ol className="fp-phones__steps">
            {phoneSteps.map((step) => (
              <li key={step.n}>
                <span>{step.n}</span>
                <div>
                  <strong>{step.title}</strong>
                  <p>{step.body}</p>
                </div>
              </li>
            ))}
          </ol>
          <p className="fp-phones__note">
            Native iOS and Android app, connected to the same dashboard.
          </p>
        </div>

        <div className="fp-phones__deck">
          <NativePhones />
        </div>
      </section>

      <section className="fp-install" id="install">
        <span className="strand-anchor strand-anchor--install" data-strand aria-hidden="true" />
        <div className="fp-install__copy">
          <h2 className="fp-h2">
            One stack.
            <br />
            <em>One command.</em>
          </h2>
          <p className="fp-install__lede">
            Docker, Docker Compose and a Bambu Lab account with the printer bound
            to it. The installer asks the rest.
          </p>
          <div className="fp-terminal">
            <div className="fp-terminal__bar">
              <span>terminal</span>
              <CopyButton value={installCommand} />
            </div>
            <pre>
              <code>{installCommand}</code>
            </pre>
          </div>
          <div className="fp-actions">
            <a
              className="fp-btn fp-btn--solid"
              href={DEMO_URL}
              target="_blank"
              rel="noreferrer"
            >
              Poke around the demo
              <span aria-hidden="true">↗</span>
            </a>
            <Link className="fp-btn" href="/install/">
              Full install guide
            </Link>
          </div>
        </div>

        <div className="fp-finale">
          <div className="fp-finale__mark">
            <SpoolMark className="fp-finale__spool" />
          </div>
          <p>
            Every print.
            <br />
            Every spool.
            <br />
            <span>Your dashboard.</span>
          </p>
          <ul className="fp-finale__links">
            <li>
              <a href={GITHUB_URL} target="_blank" rel="noreferrer">
                GitHub
              </a>
            </li>
            <li>
              <a href={DOCS_URL} target="_blank" rel="noreferrer">
                Docs
              </a>
            </li>
            <li>
              <a href={DEMO_URL} target="_blank" rel="noreferrer">
                Demo
              </a>
            </li>
            <li>
              <a href="https://github.com/sponsors/SchlangeGoto" target="_blank" rel="noreferrer">
                Sponsor
              </a>
            </li>
          </ul>
        </div>
      </section>

      <section className="fp-faq">
        <h2 className="fp-faq__title">Before you install</h2>
        <div className="fp-faq__list">
          {faqs.map((faq) => (
            <details key={faq.q}>
              <summary>{faq.q}</summary>
              <p>{faq.a}</p>
            </details>
          ))}
        </div>
      </section>
    </div>
  );
}
