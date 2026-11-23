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
    const tip = svg.querySelector<SVGGElement>(".strand__tip");
    if (!line || !shadow || !core || !tip) return;

    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const mobile = window.matchMedia("(max-width: 860px)").matches;

    if (reduce || mobile) {
      svg.style.display = "none";
      return;
    }

    let length = 0;
    let introLength = 0;
    let frame = 0;
    const state = { p: 0 };
    const intro = { p: 0 };

    const draw = () => {
      const introduced = introLength > 0 && length > 0 ? (intro.p * introLength) / length : 0;
      const value = Math.max(state.p, introduced);
      const shown = Math.max(0, Math.min(1, value));

      if (length <= 0) return;
      const offset = length * (1 - shown);
      line.style.strokeDasharray = `${length} ${length}`;
      line.style.strokeDashoffset = String(offset);
      shadow.style.strokeDasharray = `${length} ${length}`;
      shadow.style.strokeDashoffset = String(offset);
      core.style.strokeDasharray = `${length} ${length}`;
      core.style.strokeDashoffset = String(offset);

      const at = length * shown;
      const visible = shown > 0.001 && shown < 0.999;
      tip.style.opacity = visible ? "1" : "0";
      if (!visible) return;

      const point = line.getPointAtLength(at);
      const ahead = line.getPointAtLength(Math.min(length, at + 2));
      const angle = (Math.atan2(ahead.y - point.y, ahead.x - point.x) * 180) / Math.PI;
      tip.setAttribute(
        "transform",
        `translate(${point.x.toFixed(2)} ${point.y.toFixed(2)}) rotate(${angle.toFixed(2)})`
      );
    };

    const build = () => {
      const box = main.getBoundingClientRect();
      const width = main.clientWidth;
      const height = main.scrollHeight;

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
      <g className="strand__tip">
        <path className="strand__nozzle" d="M -14 -6 L -2 -3 L 0 0 L -2 3 L -14 6 Z" />
        <circle className="strand__bead" r="4.2" />
        <circle className="strand__bead-core" r="1.5" />
      </g>
    </svg>
  );
}
