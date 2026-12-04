import type { Metadata } from "next";
import Link from "next/link";
import { Check } from "lucide-react";

import {
  HOSTED_URL,
  HOSTING_BETA_MAILTO,
  SITE_FULL_NAME,
} from "@/lib/site";
import "./hosting.css";

export const metadata: Metadata = {
  title: "Managed hosting",
  description:
    "Managed hosting for OpenPrintDash: €2.90 a month for one workspace with up to two printers, while self-hosting stays free.",
};

const plans = [
  {
    name: "Hosted",
    status: "Launch plan",
    price: "€2.90",
    period: "per month",
    body: "The full dashboard, hosted and updated for you. One workspace, up to two printers.",
    details: [
      "One workspace, up to 2 printers",
      "Unlimited spools, filament and print history",
      "Server, database and updates handled for you",
      "Export your data whenever you want",
    ],
    active: true,
    action: "beta",
  },
  {
    name: "Self-hosted",
    status: "Free",
    price: "€0",
    period: "open source",
    body: "Run the same dashboard on your own hardware. It stays AGPL-3.0.",
    details: [
      "Docker Compose, about five minutes",
      "Your data never leaves your server",
      "Install guide, updates and backups documented",
    ],
    active: false,
    action: "install",
  },
];

const points = [
  {
    n: "01",
    title: "Same product",
    body: "The managed instance runs the same dashboard, not a cut-down hosted edition.",
  },
  {
    n: "02",
    title: "We run the boring parts",
    body: "The container, database and updates are handled for you during the beta.",
  },
  {
    n: "03",
    title: "Self-hosting stays free",
    body: "The AGPL-3.0 app remains available to run yourself. The beta is an option, not a replacement.",
  },
];

const faqs = [
  {
    q: "Is self-hosting going away?",
    a: "No. Self-hosting is the default, stays free, and remains AGPL-3.0. The hosted beta is for people who would rather not run a server.",
  },
  {
    q: "How much does it cost?",
    a: "€2.90 a month for one workspace with up to two printers, including VAT. Beta seats are invitation-only; billing starts when the beta ends. Self-hosting stays free.",
  },
  {
    q: "What happens after I register?",
    a: "The beta has limited seats. We will reply when a slot opens. Registering does not create an account or start a subscription.",
  },
  {
    q: "Can I still install it myself?",
    a: "Yes. The install guide covers Docker Compose, credentials and updates, and the live demo runs without a backend.",
  },
  {
    q: "Can I move back to self-hosting?",
    a: "Yes. The hosted beta includes a one-click export, so you can take your data and run the same stack yourself.",
  },
];

export default function HostingPage() {
  return (
    <div className="fp host">
      <div className="host-shell">
        <Link href="/" className="host-back">
          Back to home
        </Link>

        <header className="host-hero">
          <h1 className="host-title">
            The dashboard,
            <br />
            <em>without the server.</em>
          </h1>
          <p className="host-lede">
            {SITE_FULL_NAME}, hosted for you. For people who want the product
            without Docker, a database or update chores. Self-hosting stays
            free.
          </p>
          <div className="host-actions">
            <a
              className="fp-btn fp-btn--solid"
              href={HOSTED_URL}
              target="_blank"
              rel="noreferrer"
            >
              Open the hosted app
              <span aria-hidden="true">↗</span>
            </a>
            <a className="fp-btn" href={HOSTING_BETA_MAILTO}>
              Register beta interest
            </a>
          </div>
          <p className="host-meta">
            €2.90 a month once billing starts. Beta seats are invitation-only.
            You can <Link href="/install/">keep self-hosting</Link> instead.
          </p>
        </header>

        <section className="host-plans" aria-label="Hosting plans">
          {plans.map((plan) => (
            <article
              key={plan.name}
              className={`host-plan${plan.active ? " host-plan--active" : ""}`}
            >
              <div className="host-plan__head">
                <h2>{plan.name}</h2>
                <span className="host-plan__status">{plan.status}</span>
              </div>
              <p className="host-plan__body">{plan.body}</p>
              <p className="host-plan__price">
                <span>{plan.price}</span>
                <small>{plan.period}</small>
              </p>
              <ul className="host-plan__list">
                {plan.details.map((detail) => (
                  <li key={detail}>
                    {plan.active ? (
                      <Check
                        className="size-4 shrink-0 text-[var(--fp-emerald)]"
                        strokeWidth={2}
                        aria-hidden="true"
                      />
                    ) : (
                      <span className="host-plan__dot" aria-hidden="true" />
                    )}
                    {detail}
                  </li>
                ))}
              </ul>
              <div className="host-plan__action">
                {plan.action === "beta" ? (
                  <a className="host-plan__link" href={HOSTING_BETA_MAILTO}>
                    Register beta interest
                    <span aria-hidden="true">→</span>
                  </a>
                ) : (
                  <Link className="host-plan__link" href="/install/">
                    Install it yourself
                    <span aria-hidden="true">→</span>
                  </Link>
                )}
              </div>
            </article>
          ))}
        </section>

        <p className="host-note">
          €2.90 a month, incl. VAT, for one workspace with up to two printers.
          Beta seats are invitation-only and are not billed while the beta runs.
          Self-hosting stays free, today and after.
        </p>

        <section className="host-section">
          <h2>A small beta, run properly.</h2>
          <p className="host-section__lede">
            The beta is for people who want to try the product without running
            the stack themselves. It is a convenience, not a feature gate or the
            business model; the app stays AGPL-3.0 and self-hosting stays free.
            We are keeping the beta small so feedback has somewhere to go.
          </p>
          <div className="host-points">
            {points.map((point) => (
              <div className="host-point" key={point.n}>
                <span className="host-point__n">{point.n}</span>
                <h3>{point.title}</h3>
                <p>{point.body}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="host-section">
          <h2>The questions we can answer today.</h2>
          <div className="host-faq">
            {faqs.map((faq) => (
              <details key={faq.q}>
                <summary>{faq.q}</summary>
                <p>{faq.a}</p>
              </details>
            ))}
          </div>
        </section>

        <section className="host-cta">
          <div>
            <h2>Want a beta slot?</h2>
            <p>
              Tell us you are interested. The beta is small, so we will reply
              when a seat opens.
            </p>
          </div>
          <a className="fp-btn fp-btn--solid" href={HOSTING_BETA_MAILTO}>
            Register beta interest
          </a>
        </section>
      </div>
    </div>
  );
}
