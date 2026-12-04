"use client";

import { useEffect } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";

gsap.registerPlugin(ScrollTrigger);

export function Scenes() {
  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce) return;

    const mm = gsap.matchMedia();

    const ctx = gsap.context(() => {
      gsap
        .timeline({ defaults: { ease: "power3.out" } })
        .from(".fp-nav", { y: -14, opacity: 0, duration: 0.6 }, 0)
        .fromTo(
          ".fp-title span",
          { clipPath: "inset(130% -30% -30% -30%)", y: 26 },
          {
            clipPath: "inset(-30% -30% -30% -30%)",
            y: 0,
            duration: 1.05,
            stagger: 0.1,
          },
          0.2
        )
        .from(".fp-hero__shot", { y: 54, opacity: 0, duration: 1.15 }, 0.45)
        .from(".fp-hero__detail", { y: 38, opacity: 0, duration: 0.95 }, 0.75)
        .from(
          ".fp-hero__foot > *",
          { y: 16, opacity: 0, duration: 0.7, stagger: 0.08 },
          0.6
        );

      gsap.utils
        .toArray<HTMLElement>(".fp-statement .fp-h2, .fp-install .fp-h2, .fp-phones .fp-h2")
        .forEach((el) => {
          gsap.from(el, {
            clipPath: "inset(0 0 100% 0)",
            y: 26,
            duration: 1,
            ease: "power3.out",
            scrollTrigger: { trigger: el, start: "top 86%", once: true },
          });
        });

      gsap.utils
        .toArray<HTMLElement>(".fp-statement__lede, .fp-ledger > div, .fp-faq details")
        .forEach((el, i) => {
          gsap.from(el, {
            y: 22,
            opacity: 0,
            duration: 0.7,
            delay: (i % 3) * 0.06,
            ease: "power3.out",
            scrollTrigger: { trigger: el, start: "top 90%", once: true },
          });
        });

      gsap.utils
        .toArray<HTMLElement>(
          ".fp-phones__lede, .fp-phones__steps > li, .fp-phones__note, .fp-phones__deck"
        )
        .forEach((el, i) => {
          gsap.from(el, {
            y: 24,
            opacity: 0,
            duration: 0.8,
            delay: (i % 4) * 0.05,
            ease: "power3.out",
            scrollTrigger: { trigger: el, start: "top 90%", once: true },
          });
        });

      mm.add("(min-width: 901px)", () => {
        const section = document.querySelector<HTMLElement>(".fp-jobs");
        const track = document.querySelector<HTMLElement>(".fp-jobs__track");
        if (!section || !track) return;

        const meter = document.querySelector<HTMLElement>(".fp-jobs__meter span");
        const distance = () => Math.max(0, track.scrollWidth - window.innerWidth);

        gsap.to(track, {
          x: () => -distance(),
          ease: "none",
          scrollTrigger: {
            trigger: section,
            start: "top top",
            end: () => `+=${distance()}`,
            pin: true,
            scrub: 0.7,
            anticipatePin: 1,
            invalidateOnRefresh: true,
            onUpdate: (self) => {
              if (meter) {
                meter.style.transform = `scaleX(${0.06 + self.progress * 0.94})`;
              }
            },
          },
        });

        // Hero layers separate as the page leaves the fold: the headline drifts
        // up faster than the cards, the small detail card sinks and turns.
        gsap
          .timeline({
            scrollTrigger: {
              trigger: ".fp-hero",
              start: "top top",
              end: "bottom top",
              scrub: 0.6,
            },
          })
          .to(
            ".fp-title span",
            { yPercent: (i: number) => -3 - i * 3.5, ease: "none" },
            0
          )
          .to(
            ".fp-hero__detail",
            { yPercent: 17, rotate: -2.6, ease: "none" },
            0
          )
          .to(
            ".fp-hero__foot",
            { yPercent: 12, opacity: 0.3, ease: "none" },
            0
          );

        gsap.to(".fp-hero__shot", {
          yPercent: 10,
          xPercent: 1.6,
          ease: "none",
          scrollTrigger: {
            trigger: ".fp-hero",
            start: "top top",
            end: "bottom top",
            scrub: true,
          },
        });

        gsap.to(".fp-finale__spool", {
          rotate: 120,
          ease: "none",
          scrollTrigger: {
            trigger: ".fp-install",
            start: "top bottom",
            end: "bottom top",
            scrub: 1,
          },
        });
      });

      mm.add("(max-width: 900px)", () => {
        gsap.utils.toArray<HTMLElement>(".fp-job").forEach((el) => {
          gsap.from(el, {
            y: 26,
            opacity: 0,
            duration: 0.7,
            ease: "power3.out",
            scrollTrigger: { trigger: el, start: "top 88%", once: true },
          });
        });
      });
    });

    return () => {
      mm.revert();
      ctx.revert();
    };
  }, []);

  return null;
}
