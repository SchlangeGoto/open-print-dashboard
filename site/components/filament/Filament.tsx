"use client";

import { useEffect, useRef } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";

gsap.registerPlugin(ScrollTrigger);

type Point = { x: number; y: number };

function smoothPath(points: Point[], last = points.length - 1): string {
  if (points.length < 2) return "";
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < last; i += 1) {
    const p0 = points[i - 1] ?? points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] ?? p2;
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

export function Filament() {
  const svgRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;

    const main = svg.closest(".fp") as HTMLElement | null;
    if (!main) return;

    const line = svg.querySelector<SVGPathElement>(".strand__line");
    const shadow = svg.querySelector<SVGPathElement>(".strand__shadow");
    const core = svg.querySelector<SVGPathElement>(".strand__core");
    if (!line || !shadow || !core) return;

    const windowSvg = main.querySelector<SVGSVGElement>(".strand--window");
    const windowPaths = windowSvg
      ? [
          windowSvg.querySelector<SVGPathElement>(".strand__line"),
          windowSvg.querySelector<SVGPathElement>(".strand__shadow"),
          windowSvg.querySelector<SVGPathElement>(".strand__core"),
        ].filter((el): el is SVGPathElement => el !== null)
      : [];
    const windowSection = main.querySelector<HTMLElement>(".fp-jobs");
    const statementSection = main.querySelector<HTMLElement>(".fp-statement");

    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const mobile = window.matchMedia("(max-width: 860px)").matches;

    if (reduce || mobile) {
      svg.style.display = "none";
      if (windowSvg) windowSvg.style.display = "none";
      return;
    }

    let length = 0;
    let introLength = 0;
    let windowLength = 0;
    let windowStartY = 0;
    let windowSpan = 0;
    let frame = 0;
    const state = { p: 0 };
    const intro = { p: 0 };

    const draw = () => {
      if (length <= 0) return;

      // The intro tween draws the hero segment. Scrolling then extends the
      // line immediately from there instead of waiting for the page progress
      // to catch up with the already drawn part.
      const base = introLength > 0 ? introLength / length : 0;
      const target = base + state.p * (1 - base);
      const shown = Math.max(0, Math.min(1, intro.p * target));
      const offset = length * (1 - shown);

      const apply = (el: SVGPathElement | null, total: number, dash: number) => {
        if (!el) return;
        el.style.strokeDasharray = `${total} ${total}`;
        el.style.strokeDashoffset = String(dash);
      };

      apply(line, length, offset);
      apply(shadow, length, offset);
      apply(core, length, offset);

      if (windowLength > 0 && windowSpan > 0) {
        const tip = line.getPointAtLength(length * shown);
        const f = Math.max(0, Math.min(1, (tip.y - windowStartY) / windowSpan));
        const windowOffset = windowLength * (1 - f);
        windowPaths.forEach((el) => apply(el, windowLength, windowOffset));
      }
    };

    const build = () => {
      const box = main.getBoundingClientRect();

      const anchors = Array.from(
        main.querySelectorAll<HTMLElement>("[data-strand]")
      ).map((el) => {
        const r = el.getBoundingClientRect();
        return {
          x: r.left + r.width / 2 - box.left,
          y: r.top + r.height / 2 - box.top,
          hero: el.hasAttribute("data-strand-hero"),
        };
      });

      if (anchors.length < 2) return;

      const heroPoints = anchors.filter((a) => a.hero);
      if (heroPoints.length > 1) {
        const probe = document.createElementNS("http://www.w3.org/2000/svg", "path");
        probe.setAttribute("d", smoothPath(anchors, heroPoints.length - 1));
        introLength = probe.getTotalLength();
      }

      const d = smoothPath(anchors);
      line.setAttribute("d", d);
      shadow.setAttribute("d", d);
      core.setAttribute("d", d);

      length = line.getTotalLength();

      // The pinned jobs section hides the strand, so its crossing is drawn by a
      // separate copy inside the section. The copy is shaped locally so it can
      // stay put while the section is pinned; its ends inherit the main line's
      // position and tangent at the section's top edge and the statement's top
      // edge, so both joins are seamless.
      if (windowSvg && windowSection && statementSection && windowPaths.length === 3) {
        const holder = windowSection.parentElement?.classList.contains("pin-spacer")
          ? windowSection.parentElement
          : windowSection;
        const holderRect = holder.getBoundingClientRect();
        const statementRect = statementSection.getBoundingClientRect();
        const windowHeight = windowSvg.getBoundingClientRect().height;

        const pointAtY = (targetY: number) => {
          let lo = 0;
          let hi = length;
          for (let i = 0; i < 24; i += 1) {
            const mid = (lo + hi) / 2;
            if (line.getPointAtLength(mid).y < targetY) lo = mid;
            else hi = mid;
          }
          const at = (lo + hi) / 2;
          const p = line.getPointAtLength(at);
          const ahead = line.getPointAtLength(Math.min(length, at + 1));
          const dx = ahead.x - p.x;
          const dy = ahead.y - p.y;
          const m = Math.hypot(dx, dy) || 1;
          return { x: p.x, tx: dx / m, ty: dy / m };
        };

        windowStartY = holderRect.top - box.top;
        const endY = statementRect.top - box.top;
        windowSpan = endY - windowStartY;

        const start = pointAtY(windowStartY);
        const end = pointAtY(endY);
        const k = windowHeight * 0.45;
        const windowD = [
          `M ${start.x.toFixed(1)} 0`,
          `C ${(start.x + start.tx * k).toFixed(1)} ${(start.ty * k).toFixed(1)}`,
          `${(end.x - end.tx * k).toFixed(1)} ${(windowHeight - end.ty * k).toFixed(1)}`,
          `${end.x.toFixed(1)} ${windowHeight.toFixed(1)}`,
        ].join(" ");

        windowPaths.forEach((el) => el.setAttribute("d", windowD));
        windowLength = windowPaths[0].getTotalLength();
      }

      draw();
    };

    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(build);
    };

    build();

    const trigger = ScrollTrigger.create({
      trigger: main,
      start: "top top",
      end: "bottom bottom",
      onUpdate: (self) => {
        state.p = self.progress;
        draw();
      },
    });

    const introTween = reduce
      ? null
      : gsap.to(intro, {
          p: 1,
          duration: 1.9,
          delay: 0.25,
          ease: "power2.inOut",
          onUpdate: draw,
        });

    const refresh = () => {
      ScrollTrigger.refresh();
      schedule();
    };

    window.addEventListener("resize", schedule);
    document.fonts?.ready.then(schedule).catch(() => undefined);
    const ro = new ResizeObserver(schedule);
    ro.observe(main);

    return () => {
      cancelAnimationFrame(frame);
      introTween?.kill();
      trigger.kill();
      ro.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, []);

  return (
    <svg ref={svgRef} className="strand" aria-hidden="true" focusable="false">
      <path className="strand__shadow" />
      <path className="strand__line" />
      <path className="strand__core" />
    </svg>
  );
}
