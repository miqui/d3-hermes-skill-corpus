import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  arc as d3Arc,
  hierarchy,
  interpolate,
  interpolateHcl,
  partition,
  select,
  zoom,
  zoomIdentity,
  zoomTransform,
  type HierarchyRectangularNode,
} from 'd3';
import type { SkillMarkers } from '../lib/skillStatus.mjs';
import {
  arcMiddle,
  arcShown,
  fitText,
  focusArc,
  maxZoom,
  placeName,
  resolvePath,
  ringEdges,
  visiblePart,
  type Arc,
  type PlacedName,
} from '../lib/sunburstLayout.mjs';
import type { CorpusNode } from '../types';
import { markerNote, paintMarkers, SkillMarker } from './SkillMarker';

type SunburstViewProps = {
  tree: CorpusNode;
  highlightedSkillIds: Set<string>;
  markers: SkillMarkers | null; // null when switched off
  openPath: string[]; // ids from the root to the opened folder
  onOpen: (path: string[]) => void;
  selectedSkillId: string | null;
  onSelectSkill: (skillId: string) => void;
};

type SunburstNode = HierarchyRectangularNode<CorpusNode> & { color: string };
type Named = { node: SunburstNode; name: PlacedName };

const OPEN_DURATION = 550;
const LABEL_SIZE = 11; // px on screen at any zoom
const FEW_SKILLS = 20; // up to this many, names are drawn larger
const CENTER_SIZE = 15;
const FONT = 'Inter, ui-sans-serif, system-ui, sans-serif';

const measureContext = document.createElement('canvas').getContext('2d');
function textWidth(text: string, size: number, weight = 400) {
  if (!measureContext) return text.length * size * 0.6;
  measureContext.font = `${weight} ${size}px ${FONT}`;
  return measureContext.measureText(text).width;
}
const labelWidth = (text: string) => textWidth(text, LABEL_SIZE);

const skillCount = (count: number) => `${count} skill${count === 1 ? '' : 's'}`;
const pathIds = (node: SunburstNode) => node.ancestors().reverse().map(({ data }) => data.id);

function buildLayout(tree: CorpusNode) {
  const root = hierarchy(tree)
    .sum((d) => (d.type === 'skill' ? 1 : 0))
    // Biggest folder first, and folders before single skills.
    .sort((a, b) => (b.value ?? 0) - (a.value ?? 0) || Number(!a.children) - Number(!b.children));
  partition<CorpusNode>().size([2 * Math.PI, root.height + 1])(root);

  const categories = root.children ?? [];
  root.each((node) => {
    const category = node.ancestors().find(({ depth }) => depth === 1);
    const position = categories.length > 1 && category ? categories.indexOf(category) / (categories.length - 1) : 0.5;
    const base = interpolateHcl('#38bdf8', '#c4b5fd')(position);
    (node as SunburstNode).color = interpolateHcl(base, '#1e293b')(Math.min(0.48, Math.max(0, node.depth - 1) * 0.16));
  });
  return root as SunburstNode;
}

export function SunburstView({
  highlightedSkillIds,
  markers,
  onOpen,
  onSelectSkill,
  openPath,
  selectedSkillId,
  tree,
}: SunburstViewProps) {
  const chartRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const [sizeVersion, setSizeVersion] = useState(0);
  const [hasNames, setHasNames] = useState(true); // whether any skill name is on screen

  const root = useMemo(() => buildLayout(tree), [tree]);
  const path = useMemo(() => resolvePath(root, openPath), [openPath, root]);
  const focus = path[path.length - 1];

  // What the drawing below reads, so that it is only redrawn for a new tree or size.
  const latest = useRef({ focus, highlightedSkillIds, markers, onOpen, onSelectSkill, selectedSkillId });
  latest.current = { focus, highlightedSkillIds, markers, onOpen, onSelectSkill, selectedSkillId };
  const drawingRef = useRef<{
    applyHighlight: () => void;
    applyMarkers: () => void;
    hoverArc: (id: string | null) => void;
    open: (node: SunburstNode) => void;
    resetViewport: () => void;
  } | null>(null);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;

    let lastWidth = chart.clientWidth;
    let lastHeight = chart.clientHeight;
    const observer = new ResizeObserver(() => {
      const { clientHeight, clientWidth } = chart;
      if (clientWidth !== lastWidth || clientHeight !== lastHeight) {
        lastWidth = clientWidth;
        lastHeight = clientHeight;
        setSizeVersion((version) => version + 1);
      }
    });
    observer.observe(chart);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    const svgElement = svgRef.current;
    const tooltip = tooltipRef.current;
    if (!chart || !svgElement || !tooltip) return;

    const width = chart.clientWidth;
    const height = chart.clientHeight;
    const outer = Math.min(width, height) / 2 - 8;
    if (outer <= 0) return;

    const nodes = root.descendants().slice(1) as SunburstNode[];
    const center = ringEdges(1, outer)[0];
    const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : OPEN_DURATION;
    let opened = latest.current.focus;
    let moving = false;
    let current = new Map<SunburstNode, Arc>();
    const arcsFor = (node: SunburstNode) => {
      const edges = ringEdges(node.height, outer);
      return new Map(nodes.map((item) => [item, focusArc(item, node, edges)]));
    };

    const scale = () => zoomTransform(svgElement).k;
    // Gaps between arcs only a few pixels wide blur into a false pattern.
    const gapShown = (d: Arc) => ((d.x1 - d.x0) * (d.r0 + d.r1) * scale()) / 2 >= 3;
    const arcGen = d3Arc<Arc>()
      .startAngle((d) => d.x0)
      .endAngle((d) => d.x1)
      .padAngle((d) => (gapShown(d) ? Math.min((d.x1 - d.x0) * 0.15, 0.004 / scale()) : 0))
      .padRadius(outer * 0.6)
      .innerRadius((d) => d.r0)
      .outerRadius((d) => Math.max(d.r0, d.r1 - 1.5));

    const svg = select(svgElement);
    svg.selectAll('*').remove();
    svg.attr('viewBox', `${-width / 2} ${-height / 2} ${width} ${height}`);
    const defs = svg.append('defs');
    const g = svg.append('g');

    const markRow = (node: SunburstNode | null) => {
      const list = listRef.current;
      if (!list) return;
      list.querySelector('[data-hovered]')?.removeAttribute('data-hovered');
      const item = node?.ancestors().find(({ parent }) => parent === opened);
      const row = item && list.querySelector<HTMLElement>(`[data-id="${CSS.escape(item.data.id)}"]`);
      if (!row) return;
      row.setAttribute('data-hovered', '');
      // Scrolls the list only, never the page.
      const listBox = list.getBoundingClientRect();
      const rowBox = row.getBoundingClientRect();
      if (rowBox.top < listBox.top) list.scrollTop -= listBox.top - rowBox.top;
      else if (rowBox.bottom > listBox.bottom) list.scrollTop += rowBox.bottom - listBox.bottom;
    };

    const showTooltip = (event: PointerEvent, node: SunburstNode) => {
      const bounds = chart.getBoundingClientRect();
      tooltip.innerHTML = `<strong></strong><span></span><span class="tooltip-status"></span>`;
      tooltip.querySelector('strong')!.textContent = node.data.name;
      tooltip.querySelector('span')!.textContent =
        node.data.type === 'skill' ? node.data.description ?? 'skill' : skillCount(node.value ?? 0);
      tooltip.querySelector('.tooltip-status')!.textContent = markerNote(latest.current.markers, node.data);
      const left = Math.min(event.clientX - bounds.left + 14, width - tooltip.offsetWidth - 8);
      const below = event.clientY - bounds.top + 14;
      const above = event.clientY - bounds.top - tooltip.offsetHeight - 10;
      const fitsBelow = below + tooltip.offsetHeight <= height - 4;
      tooltip.style.left = `${Math.max(4, left)}px`;
      tooltip.style.top = `${fitsBelow ? below : Math.max(4, above)}px`;
      tooltip.style.opacity = '1';
    };
    const hideTooltip = () => {
      tooltip.style.opacity = '0';
    };

    const arcPath = g
      .append('g')
      .selectAll('path')
      .data(nodes)
      .join('path')
      .attr('class', 'sunburst-arc')
      .attr('fill', (d) => d.color)
      .attr('fill-opacity', (d) => (d.children ? 0.72 : 0.55))
      .on('pointerenter', (_event, d) => markRow(d))
      .on('pointermove', (event: PointerEvent, d) => showTooltip(event, d))
      .on('pointerleave', () => {
        hideTooltip();
        markRow(null);
      })
      .on('click', (_event, d) => {
        if (d.data.skillId) latest.current.onSelectSkill(d.data.skillId);
        else latest.current.onOpen(pathIds(d));
      });

    const marker = g
      .append('g')
      .attr('pointer-events', 'none')
      .selectAll<SVGPathElement, SunburstNode>('path')
      .data(nodes.filter((d) => d.data.skillId))
      .join('path');
    const labels = g
      .append('g')
      .attr('class', 'sunburst-labels')
      .attr('font-size', LABEL_SIZE)
      .attr('pointer-events', 'none');

    const centerTarget = g
      .append('circle')
      .attr('class', 'sunburst-center')
      .attr('r', center)
      .attr('fill', 'transparent')
      .on('click', () => {
        if (opened.parent) latest.current.onOpen(pathIds(opened.parent as SunburstNode));
      });
    const centerLabel = g.append('g').attr('pointer-events', 'none').attr('text-anchor', 'middle');

    const drawCenter = () => {
      const { name } = opened.data;
      const room = center * 1.7;
      const size = Math.max(LABEL_SIZE, Math.min(CENTER_SIZE, (CENTER_SIZE * room * 0.98) / textWidth(name, CENTER_SIZE, 600)));
      const text = fitText(name, room, (value) => textWidth(value, size, 600)) ?? '';
      const lines = [
        { text, y: -4, size, name: 'sunburst-center-label' },
        { text: skillCount(opened.value ?? 0), y: 15, size: 12.5, name: 'sunburst-center-sub' },
        ...(opened.parent ? [{ text: '↑ up', y: 33, size: 11.5, name: 'sunburst-center-sub' }] : []),
      ];
      centerLabel
        .selectAll('text')
        .data(lines)
        .join('text')
        .attr('class', (d) => d.name)
        .attr('font-size', (d) => d.size)
        .attr('y', (d) => d.y)
        .text((d) => d.text);
      centerTarget.style('cursor', opened.parent ? 'pointer' : 'default');
    };

    let drawnAt = 1;
    let shownArcs = arcPath;
    let shownMarkers = marker;
    // Everything else stays hidden and untouched, which keeps zooming smooth in a big corpus.
    const showOnly = (shown: (node: SunburstNode) => boolean) => {
      shownArcs = arcPath.attr('display', (d) => (shown(d) ? null : 'none')).filter(shown);
      shownMarkers = marker.attr('display', (d) => (shown(d) ? null : 'none')).filter(shown);
    };
    const drawArcs = () => {
      const k = scale();
      drawnAt = k;
      shownArcs
        // A full-width gap line would swallow the thin arcs of a big folder.
        .attr('stroke-width', (d) => {
          const arc = current.get(d)!;
          return gapShown(arc) ? Math.min(1, (arc.x1 - arc.x0) * arc.r0 * k * 0.15) : 0;
        })
        .attr('d', (d) => arcGen(current.get(d)!));
      drawMarkers();
    };

    const visibleBox = () => {
      const transform = zoomTransform(svgElement);
      const [x0, y0] = transform.invert([-width / 2, -height / 2]);
      const [x1, y1] = transform.invert([width / 2, height / 2]);
      return { x0, x1, y0, y1 };
    };

    // At the outer end of the part of the skill that is on screen.
    const drawMarkers = () => {
      const k = scale();
      const view = visibleBox();
      shownMarkers.each(function place(d) {
        const arc = current.get(d)!;
        const seen = visiblePart(arc, k, view);
        const item = select(this).attr('display', seen ? null : 'none');
        if (!seen) return;
        const distance = Math.max(seen.r0, seen.r1 - 9 / k);
        const size = Math.max(1.4, Math.min(4.5, (arc.x1 - arc.x0) * distance * k * 0.36)) / k;
        const turn = (arcMiddle(arc) * 180) / Math.PI - 90;
        item.attr('transform', `rotate(${turn}) translate(${distance},0) scale(${size})`);
      });
    };

    // Names keep their size on screen, so zooming in makes room for more of them.
    const drawNames = () => {
      const view = visibleBox();
      // Larger names are the same as names of the usual size on a chart zoomed in less.
      const k = scale() / ((opened.value ?? 0) <= FEW_SKILLS ? 1.3 : 1);
      const named: Named[] = [];
      nodes.forEach((node) => {
        const arc = current.get(node)!;
        if (!arcShown(arc)) return;
        const name = placeName(arc, node.data.name, {
          k,
          isSkill: Boolean(node.data.skillId),
          measure: labelWidth,
          view,
        });
        if (name) named.push({ node, name });
      });

      const upsideDown = ({ name }: Named) => name.angle > Math.PI / 2 && name.angle < (3 * Math.PI) / 2;
      const curved = named.filter(({ name }) => name.along);
      const curveId = ({ node }: Named) => `sunburst-curve-${nodes.indexOf(node)}`;
      defs
        .selectAll('path')
        .data(curved)
        .join('path')
        .attr('id', curveId)
        .attr('d', (d) => {
          const flip = upsideDown(d);
          const radius = d.name.r * k + (flip ? 1 : -1) * LABEL_SIZE * 0.36;
          const half = Math.min(Math.PI * 0.98, (labelWidth(d.name.text) / radius) * 0.6);
          const from = d.name.angle + (flip ? half : -half);
          const to = d.name.angle + (flip ? -half : half);
          const point = (angle: number) => `${Math.sin(angle) * radius},${-Math.cos(angle) * radius}`;
          return `M${point(from)}A${radius},${radius} 0 ${half > Math.PI / 2 ? 1 : 0} ${flip ? 0 : 1} ${point(to)}`;
        });

      // Drawn at full size and scaled down: tiny system fonts are spaced wider than they were measured.
      const shrink = `scale(${1 / k})`;
      labels
        .selectAll<SVGTextElement, Named>('text.along')
        .data(curved, (d) => d.node.data.id)
        .join((enter) => {
          const text = enter.append('text').attr('class', 'sunburst-label along');
          text.append('textPath').attr('startOffset', '50%');
          return text;
        })
        .attr('transform', shrink)
        .select('textPath')
        .attr('href', (d) => `#${curveId(d)}`)
        .text((d) => d.name.text);
      labels
        .selectAll<SVGTextElement, Named>('text.outwards')
        .data(
          named.filter(({ name }) => !name.along),
          (d) => d.node.data.id,
        )
        .join('text')
        .attr('class', 'sunburst-label outwards')
        .attr('dy', '0.35em')
        .attr('transform', ({ name }) => {
          const turn = (name.angle * 180) / Math.PI;
          return `rotate(${turn - 90}) translate(${name.r},0) rotate(${turn < 180 ? 0 : 180}) ${shrink}`;
        })
        .text((d) => d.name.text);

      setHasNames(named.some(({ node }) => node.data.skillId));
    };

    let frame = 0;
    const zoomBehavior = zoom<SVGSVGElement, unknown>()
      .extent([
        [-width / 2, -height / 2],
        [width / 2, height / 2],
      ])
      .translateExtent([
        [-width / 2, -height / 2],
        [width / 2, height / 2],
      ])
      .on('zoom', (event) => {
        g.attr('transform', event.transform);
        hideTooltip();
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          if (moving) return;
          if (drawnAt === scale()) drawMarkers();
          else drawArcs();
          drawNames();
        });
      });
    svg.call(zoomBehavior).on('dblclick.zoom', null); // a double click on a folder should only open it

    const settle = () => {
      moving = false;
      showOnly((node) => arcShown(current.get(node)!));
      drawArcs();
      drawNames();
    };

    const show = (node: SunburstNode) => {
      opened = node;
      current = arcsFor(node);
      zoomBehavior.scaleExtent([1, maxZoom(node.value ?? 0, outer)]);
      drawCenter();
      settle();
    };

    const open = (node: SunburstNode) => {
      if (node === opened) return;
      const from = current;
      const to = arcsFor(node);
      opened = node;
      moving = true;
      hideTooltip();
      drawCenter();
      labels.interrupt().attr('opacity', 0);
      zoomBehavior.scaleExtent([1, maxZoom(node.value ?? 0, outer)]);
      svg.transition().duration(duration).call(zoomBehavior.transform, zoomIdentity);

      const involved = (item: SunburstNode) => arcShown(from.get(item)!) || arcShown(to.get(item)!);
      showOnly(involved);
      const steps = nodes
        .filter(involved)
        .map((item) => [item, interpolate({ ...from.get(item)! }, to.get(item)!)] as const);
      g.transition()
        .duration(duration)
        .tween('arcs', () => (t) => {
          current = new Map(to);
          if (t < 1) steps.forEach(([item, step]) => current.set(item, { ...step(t) }));
          drawArcs();
        })
        .on('end', () => {
          settle();
          labels.transition().duration(duration / 3).attr('opacity', 1);
        });
    };

    const applyHighlight = () => {
      const { highlightedSkillIds: related, selectedSkillId: selected } = latest.current;
      arcPath
        .classed('selected', (d) => Boolean(d.data.skillId) && d.data.skillId === selected)
        .classed('related', (d) => Boolean(d.data.skillId && related.has(d.data.skillId)));
      // On top, so that the neighbours do not cover half of the outline.
      arcPath.filter('.related').raise();
      arcPath.filter('.selected').raise();
    };
    const applyMarkers = () => paintMarkers(marker, latest.current.markers, (node) => node.data.skillId);

    show(opened);
    applyHighlight();
    applyMarkers();
    drawingRef.current = {
      applyHighlight,
      applyMarkers,
      hoverArc: (id) => arcPath.classed('hovered', (d) => d.data.id === id),
      open,
      resetViewport: () => svg.call(zoomBehavior.transform, zoomIdentity),
    };

    return () => {
      drawingRef.current = null;
      cancelAnimationFrame(frame);
      hideTooltip();
      labels.interrupt();
      g.interrupt();
      svg.interrupt().on('.zoom', null);
      svg.property('__zoom', zoomIdentity);
      svg.selectAll('*').remove();
    };
  }, [root, sizeVersion]);

  useEffect(() => {
    drawingRef.current?.open(focus);
  }, [focus]);

  useEffect(() => {
    drawingRef.current?.applyHighlight();
  }, [highlightedSkillIds, selectedSkillId]);

  useEffect(() => {
    drawingRef.current?.applyMarkers();
  }, [markers]);

  const hoverArc = useCallback((id: string | null) => drawingRef.current?.hoverArc(id), []);

  const items = (focus.children ?? []) as SunburstNode[];

  return (
    <div className="sunburst-wrapper">
      <div className="sunburst-bar">
        <nav aria-label="Open folder">
          {path.map((node, index) => (
            <span key={node.data.id}>
              {index > 0 && <span aria-hidden="true"> › </span>}
              {node === focus ? (
                <strong aria-current="location">{node.data.name}</strong>
              ) : (
                <button onClick={() => onOpen(pathIds(node))} type="button">
                  {node.data.name}
                </button>
              )}
            </span>
          ))}
        </nav>
        <button className="sunburst-reset" onClick={() => drawingRef.current?.resetViewport()} type="button">
          Reset zoom
        </button>
      </div>
      <div className="sunburst-body">
        <div className="sunburst-chart" ref={chartRef}>
          <svg className="sunburst-svg" ref={svgRef} role="img" aria-label="Zoomable sunburst of the skill corpus" />
          <div className="sunburst-tooltip" ref={tooltipRef} />
        </div>
        <div className="sunburst-list">
          <p>
            <strong>{skillCount(focus.value ?? 0)}</strong>
            {!hasNames && (
              <span>
                No room for skill names here. Zoom in
                {items.some((node) => node.children) ? ' or open a folder.' : ' or use this list.'}
              </span>
            )}
          </p>
          <ul key={focus.data.id} onPointerLeave={() => hoverArc(null)} ref={listRef}>
            {items.map((node) => {
              const { id, name, skillId } = node.data;
              return (
                <li key={id}>
                  <button
                    aria-current={skillId && skillId === selectedSkillId ? 'true' : undefined}
                    className={skillId && highlightedSkillIds.has(skillId) ? 'related' : undefined}
                    data-id={id}
                    onBlur={() => hoverArc(null)}
                    onClick={() => (skillId ? onSelectSkill(skillId) : onOpen(pathIds(node)))}
                    onFocus={() => hoverArc(id)}
                    onPointerEnter={() => hoverArc(id)}
                    title={[name, markerNote(markers, node.data)].filter(Boolean).join('\n')}
                    type="button"
                  >
                    {skillId ? (
                      <svg aria-hidden="true" height="12" viewBox="-6 -6 12 12" width="12">
                        <SkillMarker r={4.5} status={markers?.status(skillId) ?? 'absent'} />
                      </svg>
                    ) : (
                      <span aria-hidden="true" className="sunburst-swatch" style={{ background: node.color }} />
                    )}
                    <span className="sunburst-item-name">{name}</span>
                    {!skillId && <span className="sunburst-item-count">{node.value} ›</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </div>
  );
}
