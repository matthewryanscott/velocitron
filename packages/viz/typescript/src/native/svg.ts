import type {NetDocument} from "./model.js";
import {layout, type Command, type Label, type LayoutOptions, type LayoutScene, type LegendItem} from "./scene.js";
import type {Marking} from "../schema/types.js";
import {canonical, compare} from "./util.js";

const INK = "#203650", TEAL = "#007666";
const ARCS = {
  consume: [INK, ""], produce: [TEAL, ""],
  read: ["#245dcc", ' stroke-dasharray="5 3"'], inhibit: ["#bd304c", ' stroke-dasharray="2 3"'],
};

function escape(text: string): string {
  return text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/gu, "\ufffd")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#x27;");
}

function rect([x,y,w,h]: number[]): string {
  return `x="${x}" y="${y}" width="${w}" height="${h}"`;
}

function path(commands: Command[]): string {
  return commands.map(([op, ...coords]) => op + coords.join(" ")).join(" ");
}

function fontSize(value: string, width: number, size = 10): string {
  // Layout reserves 0.6 em per character. Reduce compact lines in tenths of a point.
  const length = [...value].length;
  if (!length || width >= 6 * size * length / 10) return "";
  const fitted = Math.floor(width * 100 / (6 * length)) / 10;
  return ` font-size="${fitted}"`;
}

function text(line: Label["lines"][number], size = 10): string {
  const fit = fontSize(line.text, line.width, size);
  return `<text x="${line.x}" y="${line.y}"${fit}>${escape(line.text)}</text>`;
}

function label(out: string[], item: Label, color: string): void {
  const weight = item.kind === "name" ? ' font-size="11" font-weight="600"' : "";
  out.push(`<g class="${item.kind}" fill="${color}"${weight}>`);
  if (item.kind === "callout") {
    const [start,end] = item.leader!;
    out.push(`<path d="M${start.join(" ")} L${end.join(" ")}" stroke="#559a8e"/>`);
    out.push(`<rect ${rect(item.box)} rx="6" fill="#eaf8f5" stroke="#70ada1"/>`);
  }
  for (const line of item.lines) out.push(text(line, item.kind === "name" ? 11 : 10));
  out.push("</g>");
}

function placeStyle(copy: boolean, fusion: boolean): string {
  const stroke = copy || fusion ? "#66717f" : INK;
  const dash = fusion ? ' stroke-dasharray="5 3"' : "";
  return `stroke="${stroke}"${dash} stroke-width="1.5" fill="white"`;
}

function glyph(kind: LegendItem["kind"]): string {
  if (kind === "place" || kind === "copy" || kind === "fusion") {
    const style = placeStyle(kind === "copy", kind === "fusion");
    return `<circle cx="12" cy="8" r="6.5" ${style}/>`;
  }
  if (kind === "transition") return `<rect x="9" y="1" width="6" height="14" fill="${INK}"/>`;
  if (kind === "token") return `<circle cx="12" cy="8" r="3" fill="${TEAL}"/>`;
  if (kind === "count") return `<text x="12" y="12" fill="${TEAL}">×n</text>`;
  const [color, dash] = ARCS[kind];
  const shaft = `<path d="M1 8 H17" stroke="${color}"${dash} stroke-width="1.6"/>`;
  if (kind === "inhibit") {
    return shaft + `<circle cx="19" cy="8" r="3.5" fill="white" stroke="${color}" stroke-width="1.6"/>`;
  }
  return shaft + `<polygon points="23 8 14 4 16 8 14 12" fill="${color}"/>`;
}

type Place = LayoutScene["places"][number];

function markedPlace(place: Place, marking: Marking): Place {
  const name = place.detail.name as string;
  const tokens = Object.hasOwn(marking, name) ? marking[name]! : [];
  const detail = {...place.detail, initialMarking: tokens.map(({type, data}) => ({type, data}))};
  const tags = place.tags.map(tag => {
    if (tag.kind !== "callout") return tag;
    const types = [...new Set(tokens.map(token => token.type))].sort(compare);
    const line = tag.lines[0]!;
    const count = `• ×${tokens.length}`;
    const full = types.length ? `${count} ${types.join(" | ")}` : count;
    // Keep the count if the type list would need less than six-point text.
    const text = 3.6 * [...full].length <= line.width ? full : count;
    return {...tag, lines: [{...line, text}]};
  });
  return {...place, detail, tokens: tokens.length, tags};
}

/** Paint a complete marking without changing the scene geometry or legend. */
export function renderSvg(scene: LayoutScene, {marking}: {marking?: Marking} = {}): string {
  const view = scene.viewBox;
  const family = scene.options.fontFamily ?? "Menlo,Consolas,monospace";
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${view[2]}pt" height="${view[3]}pt" viewBox="${view.join(" ")}" role="img">`,
    `<title>${escape(scene.name)}</title>`,
    '<desc>Circles are places. Bars are transitions. Dark arrows consume, green arrows produce, dashed blue arrows read and red circles inhibit.</desc>',
    `<rect ${rect(view)} fill="white"/>`,
    `<g font-family="${escape(family)}" font-size="10" text-anchor="middle">`,
  ];
  for (const [i, arc] of scene.arcs.entries()) {
    const {kind, arrow} = arc;
    const [color, dash] = ARCS[kind];
    const source = escape(arc.source), target = escape(arc.target);
    out.push(`<g class="arc" data-kind="${kind}" data-source="${source}" data-target="${target}" data-detail="${escape(canonical(arc.detail))}">`);
    out.push(`<title>${source} → ${target} (${kind}): ${escape(arc.inscription)}</title>`);
    let mask = "";
    if (arc.gaps.length) {
      out.push(`<mask id="under-${i}" maskUnits="userSpaceOnUse" ${rect(view)}><rect ${rect(view)} fill="white"/>`);
      for (const b of arc.gaps) out.push(`<rect ${rect(b)} fill="black"/>`);
      out.push("</mask>");
      mask = ` mask="url(#under-${i})"`;
    }
    out.push(`<path d="${path(arc.commands)}" fill="none" stroke="${color}"${dash}${mask} stroke-linejoin="round" stroke-width="1.6"/>`);
    if (dash && arc.bridges.length) {
      out.push(`<path d="${path(arc.bridges)}" fill="none" stroke="${color}" stroke-width="1.6"/>`);
    }
    if (arrow.kind === "circle") {
      out.push(`<circle cx="${arrow.center[0]}" cy="${arrow.center[1]}" r="${arrow.radius}" fill="white" stroke="${color}" stroke-width="1.6"/>`);
    } else {
      const points = arrow.points.map(p => p.join(" ")).join(" ");
      out.push(`<polygon points="${points}" fill="${color}"/>`);
    }
    if (arc.label) label(out, arc.label, color);
    out.push("</g>");
  }
  const places = marking === undefined ? scene.places : scene.places.map(p => markedPlace(p, marking));
  for (const nodes of [places, scene.transitions]) {
    for (const node of nodes) {
      const kind = "center" in node ? "place" : "transition";
      const name = escape(node.detail.name as string);
      out.push(`<g class="${kind}" data-kind="${kind}" data-id="${escape(node.id)}" data-name="${name}" data-detail="${escape(canonical(node.detail))}"><title>${name}</title>`);
      if ("center" in node) {
        const style = placeStyle(node.copy, node.fusion);
        const count = node.tokens;
        out.push(`<g transform="translate(${node.center.join(" ")})" fill="${TEAL}"><circle r="${node.radius}" ${style}/>`);
        if (count <= 3) {
          for (let j = 0; j < count; j++) out.push(`<circle cx="${(2*j-count+1)*4}" r="3"/>`);
        } else {
          const badge = `×${count}`;
          out.push(`<text y="4"${fontSize(badge, 22)}>${badge}</text>`);
        }
        out.push("</g>");
      } else {
        out.push(`<rect ${rect(node.box)} fill="${INK}"/>`);
      }
      label(out, node.label, INK);
      for (const tag of node.tags) label(out, tag, tag.kind === "callout" ? "#005f54" : tag.kind === "type" ? "#486380" : "#844d21");
      out.push("</g>");
    }
  }
  if (scene.legend) {
    out.push(`<g class="legend" fill="${INK}">`);
    out.push(`<rect ${rect(scene.legend.box)} rx="6" fill="#f8fafc" stroke="#d4dee8"/>`);
    for (const item of scene.legend.items) {
      const [x, y] = item.glyph;
      out.push(`<g data-kind="${item.kind}">`);
      out.push(`<g transform="translate(${x} ${y})">${glyph(item.kind)}</g>`);
      out.push(text(item.label));
      out.push("</g>");
    }
    out.push("</g>");
  }
  out.push("</g>", "</svg>", "");
  return out.join("\n");
}

export function netToSvg(raw: NetDocument, options: LayoutOptions = {}): string {
  return renderSvg(layout(raw, options));
}
