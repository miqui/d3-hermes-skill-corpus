import { useEffect, useMemo, useRef, useState } from 'react';
import {
  arc as d3Arc,
  cluster,
  curveBundle,
  hierarchy,
  lineRadial,
  pointer,
  select,
  zoom,
  zoomIdentity,
  zoomTransform,
  type HierarchyPointNode,
} from 'd3';
import type { SkillMarkers } from '../lib/skillStatus.mjs';
import type { CorpusNode, SkillLink } from '../types';
import { markerNote, paintMarkers } from './SkillMarker';

type EdgeBundleViewProps = {
  tree: CorpusNode;
  relatedLinks: SkillLink[];
  overlaps: SkillLink[] | null; // null until scored
  markers: SkillMarkers | null; // null when switched off
  selectedSkillId: string | null;
  onSelectSkill: (skillId: string) => void;
};

type LinkMode = 'related' | 'overlap';
type RingNode = HierarchyPointNode<CorpusNode>;
type RingLink = { source: RingNode; target: RingNode; across: boolean };
type CategoryBand = { name: string; count: number; start: number; end: number };

const NO_LINKS: SkillLink[] = [];
const TOP_LEVEL = 'top level';
const LABEL_SPACE = 150; // room outside the ring for skill names
const MARKER_OFFSET = 14; // between the category band and the names
const LABEL_OFFSET = 20;
const MIN_LABEL_PX = 7.5; // hide ordinary names until zoom makes them this tall on screen
const FOCUS_LABEL_PX = 11;
const CATEGORY_CLEARANCE = 0.2; // radians a category name keeps from a skill name
const MAX_ZOOM = 8;

const categoryOf = (node: RingNode) => {
  const top = node.ancestors().find((ancestor) => ancestor.depth === 1);
  return top && top.data.type === 'group' ? top.data.name : TOP_LEVEL;
};

function truncate(value: string, max = 26) {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

export function EdgeBundleView({
  markers,
  onSelectSkill,
  overlaps,
  relatedLinks,
  selectedSkillId,
  tree,
}: EdgeBundleViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const applyFocusRef = useRef<(() => void) | null>(null);
  const resetViewRef = useRef<(() => void) | null>(null);
  const drawnTreeRef = useRef<CorpusNode | null>(null);
  const [sizeVersion, setSizeVersion] = useState(0);
  const [mode, setMode] = useState<LinkMode>('related');

  const onSelectSkillRef = useRef(onSelectSkill);
  onSelectSkillRef.current = onSelectSkill;
  const selectedSkillIdRef = useRef(selectedSkillId);
  selectedSkillIdRef.current = selectedSkillId;
  const markersRef = useRef(markers);
  markersRef.current = markers;
  const applyMarkersRef = useRef<(() => void) | null>(null);

  const links = mode === 'related' ? relatedLinks : overlaps ?? NO_LINKS;
  const visibleLinkCount = useMemo(() => {
    const visible = new Set(hierarchy(tree).leaves().map((leaf) => leaf.data.skillId));
    return links.filter((link) => visible.has(link.source) && visible.has(link.target)).length;
  }, [links, tree]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let lastWidth = container.clientWidth;
    let lastHeight = container.clientHeight;
    const observer = new ResizeObserver(() => {
      const { clientHeight, clientWidth } = container;
      if (clientWidth !== lastWidth || clientHeight !== lastHeight) {
        lastWidth = clientWidth;
        lastHeight = clientHeight;
        setSizeVersion((version) => version + 1);
      }
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    const svgElement = svgRef.current;
    const tooltip = tooltipRef.current;
    if (!container || !svgElement || !tooltip) return;

    const width = container.clientWidth;
    const height = container.clientHeight;
    if (!width || !height) return;

    const outerRadius = Math.min(width, height) / 2 - 8;
    const radius = Math.max(60, outerRadius - LABEL_SPACE);

    // Folders first, so loose top-level skills form one block instead of splitting categories.
    const root = cluster<CorpusNode>()
      .size([2 * Math.PI, radius])
      .separation((a, b) => (a.parent === b.parent ? 1 : 2))(
      hierarchy(tree).sort((a, b) => Number(a.data.type === 'skill') - Number(b.data.type === 'skill')),
    );
    const leaves = root.leaves().filter((leaf) => leaf.data.skillId);
    if (leaves.length === 0) return;
    const leafById = new Map(leaves.map((leaf) => [leaf.data.skillId as string, leaf]));
    const spacing = (2 * Math.PI) / leaves.length;

    const ringLinks = links.flatMap<RingLink>((link) => {
      const source = leafById.get(link.source);
      const target = leafById.get(link.target);
      return source && target ? [{ source, target, across: categoryOf(source) !== categoryOf(target) }] : [];
    });
    const linksByLeaf = new Map<RingNode, RingLink[]>(leaves.map((leaf) => [leaf, []]));
    ringLinks.forEach((link) => {
      linksByLeaf.get(link.source)!.push(link);
      linksByLeaf.get(link.target)!.push(link);
    });

    // Counted over all links, so a search never makes a linked skill look unlinked.
    const degree = new Map<string, number>();
    links.forEach(({ source, target }) => {
      degree.set(source, (degree.get(source) ?? 0) + 1);
      degree.set(target, (degree.get(target) ?? 0) + 1);
    });
    const degreeOf = (leaf: RingNode) => degree.get(leaf.data.skillId ?? '') ?? 0;

    const bands: CategoryBand[] = [];
    leaves.forEach((leaf) => {
      const name = categoryOf(leaf);
      const last = bands[bands.length - 1];
      if (last?.name === name) {
        last.end = leaf.x;
        last.count += 1;
      } else {
        bands.push({ name, count: 1, start: leaf.x, end: leaf.x });
      }
    });

    const svg = select(svgElement);
    svg.selectAll('*').remove();
    svg.attr('viewBox', `${-width / 2} ${-height / 2} ${width} ${height}`);
    const g = svg.append('g');

    const line = lineRadial<RingNode>()
      .curve(curveBundle.beta(0.85))
      .angle((node) => node.x)
      .radius((node) => node.y);
    const linkGroup = g.append('g').attr('class', `edge-bundle-links ${mode}`);
    const linkPath = linkGroup
      .selectAll('path')
      .data([...ringLinks].sort((a, b) => Number(a.across) - Number(b.across)))
      .join('path')
      .attr('class', 'edge-bundle-link')
      .classed('across', (link) => link.across)
      .attr('d', (link) => line(link.source.path(link.target) as RingNode[]));

    const bandPadding = Math.min(spacing * 0.35, 0.05);
    const bandArc = d3Arc<CategoryBand>()
      .innerRadius(radius + 7)
      .outerRadius(radius + 10)
      .startAngle((band) => band.start - bandPadding)
      .endAngle((band) => band.end + bandPadding);
    g.append('g').selectAll('path').data(bands).join('path').attr('class', 'edge-bundle-band').attr('d', bandArc);

    const dotRadius = Math.max(1.4, Math.min(4, (spacing * radius) / 2 - 0.8));
    const position = (leaf: RingNode) => `rotate(${(leaf.x * 180) / Math.PI - 90}) translate(${leaf.y},0)`;
    const dot = g
      .append('g')
      .selectAll('circle')
      .data(leaves)
      .join('circle')
      .attr('class', 'edge-bundle-dot')
      .classed('unlinked', (leaf) => degreeOf(leaf) === 0)
      .attr('transform', position)
      .attr('r', dotRadius);

    // Names of the larger categories, hidden where individual skill names need the space.
    const category = g
      .append('g')
      .selectAll<SVGTextElement, CategoryBand>('text')
      .data(
        bands
          .filter((band) => (band.end - band.start + spacing) * (radius + 20) > 16)
          .sort((a, b) => b.count - a.count),
      )
      .join('text')
      .attr('class', 'edge-bundle-category')
      .attr('dy', '0.35em')
      .attr('text-anchor', (band) => ((band.start + band.end) / 2 < Math.PI ? 'start' : 'end'))
      .attr('x', (band) => Math.sin((band.start + band.end) / 2) * (radius + 20))
      .attr('y', (band) => -Math.cos((band.start + band.end) / 2) * (radius + 20))
      .text((band) => `${band.name} (${band.count})`);

    // Bands are placed largest first; a name that would overlap an earlier one is dropped.
    const placed: DOMRect[] = [];
    category.each(function placeOrDrop() {
      const box = this.getBBox();
      const collides = placed.some(
        (other) =>
          box.x < other.x + other.width + 6 &&
          other.x < box.x + box.width + 6 &&
          box.y < other.y + other.height &&
          other.y < box.y + box.height,
      );
      if (collides) this.remove();
      else placed.push(box);
    });

    const label = g
      .append('g')
      .selectAll('text')
      .data(leaves)
      .join('text')
      .attr('class', 'edge-bundle-label')
      .attr('dy', '0.35em')
      .attr('text-anchor', (leaf) => (leaf.x < Math.PI ? 'start' : 'end'))
      .attr(
        'transform',
        (leaf) =>
          `rotate(${(leaf.x * 180) / Math.PI - 90}) translate(${leaf.y + LABEL_OFFSET},0)${leaf.x < Math.PI ? '' : ' rotate(180)'}`,
      )
      .text((leaf) => truncate(leaf.data.name));

    const markerSize = Math.max(1.3, Math.min(3, (spacing * (radius + MARKER_OFFSET)) / 2 - 0.5));
    const marker = g
      .append('g')
      .selectAll<SVGPathElement, RingNode>('path')
      .data(leaves)
      .join('path')
      .attr(
        'transform',
        (leaf) => `rotate(${(leaf.x * 180) / Math.PI - 90}) translate(${leaf.y + MARKER_OFFSET},0) scale(${markerSize})`,
      );
    const applyMarkers = () => paintMarkers(marker, markersRef.current, (leaf) => leaf.data.skillId);
    applyMarkers();
    applyMarkersRef.current = applyMarkers;

    let scale = 1;
    let hovered: RingNode | null = null;

    const applyFocus = () => {
      const focus = hovered ?? leafById.get(selectedSkillIdRef.current ?? '') ?? null;
      const active = new Set(focus ? linksByLeaf.get(focus) : []);
      const neighbors = new Set([...active].map((link) => (link.source === focus ? link.target : link.source)));

      linkGroup.classed('focused', active.size > 0);
      linkPath.classed('active', (link) => active.has(link));
      linkPath.filter((link) => active.has(link)).raise();
      dot.classed('focus', (leaf) => leaf === focus).classed('neighbor', (leaf) => neighbors.has(leaf));

      const naturalSize = Math.min(11, spacing * (radius + LABEL_OFFSET) * 0.95);
      const showAll = naturalSize * scale >= MIN_LABEL_PX;
      const focusSize = Math.max(naturalSize, FOCUS_LABEL_PX / scale);

      // Zoomed out, only the focus and its neighbors are named, skipping names that would collide.
      const shown = new Set<RingNode>();
      if (!showAll && focus) {
        const minGap = (focusSize * 1.15) / (radius + LABEL_OFFSET);
        const candidates = [focus, ...[...neighbors].sort((a, b) => a.x - b.x)];
        candidates.forEach((leaf) => {
          const clear = [...shown].every((other) => {
            const gap = Math.abs(other.x - leaf.x);
            return Math.min(gap, 2 * Math.PI - gap) >= minGap;
          });
          if (clear) shown.add(leaf);
        });
      }

      label
        .classed('focus', (leaf) => leaf === focus)
        .classed('neighbor', (leaf) => neighbors.has(leaf))
        .attr('font-size', showAll ? naturalSize : focusSize)
        .attr('display', (leaf) => (showAll || shown.has(leaf) ? null : 'none'));
      category.attr('display', (band) => {
        const middle = (band.start + band.end) / 2;
        const collides = [...shown].some((leaf) => {
          const gap = Math.abs(leaf.x - middle);
          return Math.min(gap, 2 * Math.PI - gap) < CATEGORY_CLEARANCE;
        });
        return showAll || collides ? 'none' : null;
      });
    };

    const hideTooltip = () => {
      tooltip.style.opacity = '0';
    };

    const zoomBehavior = zoom<SVGSVGElement, unknown>()
      .extent([
        [-width / 2, -height / 2],
        [width / 2, height / 2],
      ])
      .translateExtent([
        [-width / 2, -height / 2],
        [width / 2, height / 2],
      ])
      .scaleExtent([1, MAX_ZOOM])
      .on('zoom', (event) => {
        g.attr('transform', event.transform);
        hideTooltip();
        if (event.transform.k !== scale) {
          scale = event.transform.k;
          applyFocus();
        }
      });
    svg.call(zoomBehavior);
    resetViewRef.current = () => {
      svg.call(zoomBehavior.transform, zoomIdentity);
    };

    // Dots are only a few pixels apart, so the whole ring is the target and the nearest skill wins.
    const nearestLeaf = (event: PointerEvent | MouseEvent) => {
      const [x, y] = pointer(event, g.node());
      const angle = (Math.atan2(x, -y) + 2 * Math.PI) % (2 * Math.PI);
      const distance = (leaf: RingNode) => {
        const gap = Math.abs(leaf.x - angle);
        return Math.min(gap, 2 * Math.PI - gap);
      };
      return leaves.reduce((best, leaf) => (distance(leaf) < distance(best) ? leaf : best));
    };

    g.append('path')
      .attr('class', 'edge-bundle-hit')
      .attr(
        'd',
        d3Arc()({ innerRadius: radius - 12, outerRadius, startAngle: 0, endAngle: 2 * Math.PI }),
      )
      .on('pointermove', (event: PointerEvent) => {
        const leaf = nearestLeaf(event);
        if (leaf !== hovered) {
          hovered = leaf;
          applyFocus();
        }
        const bounds = container.getBoundingClientRect();
        tooltip.innerHTML = `<strong></strong><span></span><span class="tooltip-status"></span>`;
        tooltip.querySelector('strong')!.textContent = leaf.data.name;
        tooltip.querySelector('span')!.textContent =
          `${categoryOf(leaf)} · ${plural(degreeOf(leaf), mode === 'related' ? 'related skill' : 'overlap')}`;
        tooltip.querySelector('.tooltip-status')!.textContent = markerNote(markersRef.current, leaf.data);
        tooltip.style.left = `${Math.min(event.clientX - bounds.left + 14, width - 220)}px`;
        tooltip.style.top = `${Math.min(event.clientY - bounds.top + 14, height - 70)}px`;
        tooltip.style.opacity = '1';
      })
      .on('pointerleave', () => {
        hovered = null;
        hideTooltip();
        applyFocus();
      })
      .on('click', (event: MouseEvent) => {
        const { skillId } = nearestLeaf(event).data;
        if (skillId) onSelectSkillRef.current(skillId);
      });

    // d3 keeps the zoom on the <svg>, so carry it over to the redrawn content. Switching link type or
    // resizing keeps the view; a search lays out a different ring, so it starts zoomed out.
    const keepView = drawnTreeRef.current === tree;
    drawnTreeRef.current = tree;
    svg.call(zoomBehavior.transform, keepView ? zoomTransform(svgElement) : zoomIdentity);

    applyFocus();
    applyFocusRef.current = applyFocus;

    return () => {
      applyFocusRef.current = null;
      applyMarkersRef.current = null;
      resetViewRef.current = null;
      hideTooltip();
      svg.on('.zoom', null);
      svg.selectAll('*').remove();
    };
  }, [links, mode, sizeVersion, tree]);

  useEffect(() => {
    applyFocusRef.current?.();
  }, [selectedSkillId]);

  useEffect(() => {
    applyMarkersRef.current?.();
  }, [markers]);

  return (
    <div className="edge-bundle-wrapper" ref={containerRef}>
      <svg
        className="edge-bundle-svg"
        ref={svgRef}
        role="img"
        aria-label={`Skills arranged in a ring by category, joined by ${visibleLinkCount} ${mode === 'related' ? 'related-skill' : 'overlap'} links`}
      />
      <div className="diagram-toggle edge-bundle-mode" role="group" aria-label="Links to show">
        <button
          aria-pressed={mode === 'related'}
          className={mode === 'related' ? 'active' : ''}
          onClick={() => setMode('related')}
          type="button"
        >
          Related skills
        </button>
        <button
          aria-pressed={mode === 'overlap'}
          className={mode === 'overlap' ? 'active' : ''}
          onClick={() => setMode('overlap')}
          type="button"
        >
          Overlaps
        </button>
      </div>
      <div className="edge-bundle-legend">
        <strong>
          {mode === 'overlap' && !overlaps
            ? 'Overlaps not available yet'
            : `${plural(visibleLinkCount, mode === 'related' ? 'related link' : 'overlap')} shown`}
        </strong>
        <span>
          <span className="legend-line" />
          Same category
        </span>
        <span>
          <span className="legend-line across" />
          Different categories
        </span>
        <span>
          <span className="legend-ring" />
          {mode === 'related' ? 'No related skills' : 'No overlaps'}
        </span>
      </div>
      <button className="circle-pack-reset" onClick={() => resetViewRef.current?.()} type="button">
        Reset view
      </button>
      <div className="edge-bundle-tooltip" ref={tooltipRef} />
    </div>
  );
}
