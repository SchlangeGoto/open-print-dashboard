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
    "OpenPrintDash managed hosting is in beta. A managed dashboard without Docker, a database or update chores, while self-hosting stays free.",
};

const plans = [
  {
    name: "Beta",
    status: "By invitation",
    body: "A managed OpenPrintDash instance for the first testers.",
    details: [
      "The same dashboard and data model",
      "The server, database and updates handled for you",
      "A direct feedback line while the beta is small",
      "Limited seats",
    ],
    active: true,
  },
  {
    name: "Standard",
    status: "After beta",
    body: "The regular managed plan once the beta settles.",
    details: ["Details to be announced", "Pricing to be announced"],
    active: false,
  },
  {
    name: "Team",
    status: "Later",
    body: "For shared setups and small print farms.",
    details: ["Details to be announced", "Pricing to be announced"],
    active: false,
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
    q: "How much will it cost?",
    a: "Pricing is not decided yet. It will be published before the beta starts billing, and the beta is for testing the hosted setup, not a hidden subscription.",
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
            Beta seats are limited. Pricing is published before billing starts.
            You can{" "}
            <Link href="/install/">keep self-hosting</Link>.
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
                {plan.active ? (
                  <a className="host-plan__link" href={HOSTING_BETA_MAILTO}>
                    Register interest
                    <span aria-hidden="true">→</span>
                  </a>
                ) : (
                  <p className="host-plan__later">Details after the beta.</p>
                )}
              </div>
            </article>
          ))}
        </section>

        <p className="host-note">
          Only the beta is open today. Standard and Team are placeholders while
          the hosted product is being shaped; pricing will be published after
          the beta.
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
